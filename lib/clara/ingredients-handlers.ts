// The work behind GET/PUT /api/clara/ingredients, with the database and the catalog
// read passed in so it runs under test without Clerk or Next (the same split as
// app/api/stripe/webhook/handlers.ts). The route keeps sign-in, the rate limit,
// loading the patient and JSON parsing.
import type { Prisma, PrismaClient } from "@prisma/client";
import type { DietMatchers, PatientDietGraph } from "@/lib/diet-match";
import { ingredientBanCheck } from "@/lib/ingredient-bans";
import { nameKey, ingredientsPayload, type IngredientsPayload } from "./ingredients-payload";
import { parseSaveBody, planSave } from "./ingredients-save";
import type { CatalogRow } from "./kept-foods";

export const MAX_IDS = 300;

export type IngredientsDb = Pick<PrismaClient, "patientPantryItem" | "patientIngredientPreference" | "$transaction">;

export interface IngredientsDeps {
  db: IngredientsDb;
  loadCatalogRows: (patientId: string, matchers: DietMatchers) => Promise<CatalogRow[]>;
}

/** The signed-in person: the patient with its diet graph (dislikes included) and the Good matchers. */
export interface IngredientsCaller {
  patientId: string;
  patient: Omit<PatientDietGraph, "ingredientPreferences"> & { ingredientPreferences: { ingredientId: string; liked: boolean; ingredient: { name: string } }[] };
  /** Built without the person's own dislikes: Bad is where a "not for me" is seen and undone. */
  matchers: DietMatchers;
}

export interface Reply { status: number; body: unknown }

function payload(c: IngredientsCaller, rows: CatalogRow[], dislikes: { id: string; name: string }[]): IngredientsPayload {
  return ingredientsPayload(rows, dislikes, ingredientBanCheck(c.patient).rules);
}

/** GET: the catalog the diet allows, grouped, with the person's marks, plus the Bad block. */
export async function getIngredients(c: IngredientsCaller, deps: IngredientsDeps): Promise<IngredientsPayload> {
  return payload(
    c,
    await deps.loadCatalogRows(c.patientId, c.matchers),
    c.patient.ingredientPreferences.map((p) => ({ id: p.ingredientId, name: p.ingredient.name })),
  );
}

/** The statements that mark foods at home and take them off; none for an empty list. */
export function pantryWrites(db: IngredientsDb, patientId: string, add: readonly string[], remove: readonly string[]): Prisma.PrismaPromise<unknown>[] {
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  if (add.length) {
    writes.push(db.patientPantryItem.createMany({
      data: add.map((ingredientId) => ({ patientId, ingredientId })),
      skipDuplicates: true,
    }));
  }
  if (remove.length) {
    writes.push(db.patientPantryItem.deleteMany({ where: { patientId, ingredientId: { in: [...remove] } } }));
  }
  return writes;
}

/**
 * PUT: saves the marks (and, when `bad` is sent, the person's own bans) for the foods
 * shown; anything else they have is left alone. Answers with the whole list, read fresh.
 */
export async function putIngredients(c: IngredientsCaller, raw: unknown, deps: IngredientsDeps): Promise<Reply> {
  const body = parseSaveBody(raw);
  if (!body) return { status: 400, body: { error: "Body must be { atHome: string[], favorites: string[], bad?: string[] }" } };
  if (body.atHome.length > MAX_IDS || body.favorites.length > MAX_IDS || (body.bad?.length ?? 0) > MAX_IDS || (body.badWas?.length ?? 0) > MAX_IDS) {
    return { status: 422, body: { error: `At most ${MAX_IDS} ingredients per list.` } };
  }

  const { db } = deps;
  const patientId = c.patientId;
  // The person's own "not for me" foods stay visible to the save, so they can be moved back.
  // A catalog food the screen hides because an old dislike has its name (ingredients-payload.ts)
  // is NOT visible: the phone cannot send its marks, so a save must not read their absence as
  // "unticked" and clear them (found 2026-12-17).
  const dislikedIds = new Set(c.patient.ingredientPreferences.map((p) => p.ingredientId));
  const dislikedNames = new Set(c.patient.ingredientPreferences.map((p) => nameKey(p.ingredient.name)));
  const visible = new Set([
    ...(await deps.loadCatalogRows(patientId, c.matchers))
      .filter((r) => dislikedIds.has(r.id) || !dislikedNames.has(nameKey(r.name)))
      .map((r) => r.id),
    ...c.patient.ingredientPreferences.map((p) => p.ingredientId),
  ]);
  const [pantry, prefs] = await Promise.all([
    db.patientPantryItem.findMany({ where: { patientId }, select: { ingredientId: true } }),
    db.patientIngredientPreference.findMany({ where: { patientId }, select: { ingredientId: true, liked: true } }),
  ]);
  const plan = planSave(
    visible,
    { pantry: new Set(pantry.map((p) => p.ingredientId)), liked: new Map(prefs.map((p) => [p.ingredientId, p.liked])) },
    body,
  );

  // Only the statements with work to do, so a save without `bad` touches no ban.
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  writes.push(...pantryWrites(db, patientId, plan.pantryAdd, plan.pantryRemove));
  for (const ingredientId of plan.likeUpsert) {
    writes.push(db.patientIngredientPreference.upsert({
      where: { patientId_ingredientId: { patientId, ingredientId } },
      create: { patientId, ingredientId, liked: true },
      update: { liked: true },
    }));
  }
  if (plan.likeDelete.length) {
    writes.push(db.patientIngredientPreference.deleteMany({
      where: { patientId, ingredientId: { in: plan.likeDelete }, liked: true },
    }));
  }
  for (const ingredientId of plan.badUpsert) {
    writes.push(db.patientIngredientPreference.upsert({
      where: { patientId_ingredientId: { patientId, ingredientId } },
      create: { patientId, ingredientId, liked: false },
      update: { liked: false },
    }));
  }
  if (plan.badDelete.length) {
    // Keeps the liked:false filter so a food moved back to Good and hearted in the same save survives.
    writes.push(db.patientIngredientPreference.deleteMany({
      where: { patientId, ingredientId: { in: plan.badDelete }, liked: false },
    }));
  }
  if (writes.length) await db.$transaction(writes);

  // The whole answer, read fresh: the Good groups and the Bad block.
  const [rows, dislikes] = await Promise.all([
    deps.loadCatalogRows(patientId, c.matchers),
    db.patientIngredientPreference.findMany({
      where: { patientId, liked: false },
      select: { ingredientId: true, ingredient: { select: { name: true } } },
    }),
  ]);
  return {
    status: 200,
    body: payload(c, rows, dislikes.map((p) => ({ id: p.ingredientId, name: p.ingredient.name }))),
  };
}
