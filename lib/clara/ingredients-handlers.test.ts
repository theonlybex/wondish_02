import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDietMatchers, derivePatientBans } from "@/lib/diet-match";
import { getIngredients, putIngredients, type IngredientsCaller, type IngredientsDb, type IngredientsDeps } from "./ingredients-handlers";
import type { IngredientsPayload } from "./ingredients-payload";
import type { CatalogRow } from "./kept-foods";

// A tiny in-memory stand-in for the two tables the route writes. Statements are
// built lazily (as Prisma's are) and only run when $transaction commits them.
type Stmt = { op: string; args: any; run: () => void };
interface Pref { ingredientId: string; liked: boolean }

const NAMES: Record<string, string> = { mushrooms: "Mushrooms", spinach: "Spinach", salmon: "Salmon", kale: "Kale" };
const CATALOG = [
  { id: "mushrooms", groupKey: "veg", groupTitle: "Vegetables" },
  { id: "spinach", groupKey: "veg", groupTitle: "Vegetables" },
  { id: "salmon", groupKey: "fish", groupTitle: "Fish" },
];

function world(start: { pantry?: string[]; prefs?: Pref[] } = {}) {
  let pantry = new Set(start.pantry ?? []);
  let prefs: Pref[] = [...(start.prefs ?? [])];
  const committed: Stmt[] = [];
  const stmt = (op: string, args: any, run: () => void): Stmt => ({ op, args, run });
  const db = {
    patientPantryItem: {
      findMany: async () => [...pantry].map((ingredientId) => ({ ingredientId })),
      createMany: (args: any) => stmt("pantry.createMany", args, () => args.data.forEach((d: any) => pantry.add(d.ingredientId))),
      deleteMany: (args: any) => stmt("pantry.deleteMany", args, () => {
        pantry = new Set([...pantry].filter((id) => !args.where.ingredientId.in.includes(id)));
      }),
    },
    patientIngredientPreference: {
      findMany: async (args: any) =>
        prefs
          .filter((p) => args.where.liked === undefined || p.liked === args.where.liked)
          .map((p) => ({ ...p, ingredient: { name: NAMES[p.ingredientId] } })),
      upsert: (args: any) => stmt("pref.upsert", args, () => {
        const { ingredientId } = args.where.patientId_ingredientId;
        prefs = [...prefs.filter((p) => p.ingredientId !== ingredientId), { ingredientId, liked: args.create.liked }];
      }),
      deleteMany: (args: any) => stmt("pref.deleteMany", args, () => {
        prefs = prefs.filter((p) => !(args.where.ingredientId.in.includes(p.ingredientId) && p.liked === args.where.liked));
      }),
    },
    $transaction: async (stmts: Stmt[]) => {
      for (const s of stmts) {
        committed.push(s);
        s.run();
      }
    },
  };
  // What loadCatalogRows does: the catalog with the person's marks. The diet's own
  // bans are already left out of CATALOG here.
  const loadCatalogRows = async (): Promise<CatalogRow[]> =>
    CATALOG.map((c) => ({
      ...c,
      name: NAMES[c.id],
      atHome: pantry.has(c.id),
      favorite: prefs.some((p) => p.ingredientId === c.id && p.liked),
    }));
  const deps: IngredientsDeps = { db: db as unknown as IngredientsDb, loadCatalogRows };
  // The patient as the route loads it: a peanut allergy, and the dislikes it had at sign-in.
  const caller = (): IngredientsCaller => {
    const patient = {
      foodAllergies: [{ food: { name: "Peanuts", bannedIngredients: [{ name: "peanut butter" }] } }],
      foodToAvoid: [],
      healthConditions: [],
      foodPreferences: [],
      motivations: [],
      ingredientPreferences: prefs
        .filter((p) => !p.liked)
        .map((p) => ({ ...p, ingredient: { name: NAMES[p.ingredientId] } })),
    };
    return { patientId: "pat_1", patient, matchers: buildDietMatchers(derivePatientBans(patient, new Date(), { dislikes: false })) };
  };
  return { deps, caller, committed, pantry: () => pantry, prefs: () => prefs };
}

const goodIds = (p: IngredientsPayload) => p.groups.flatMap((g) => g.items.map((i) => i.id));
const isBadWrite = (s: Stmt) =>
  (s.op === "pref.upsert" && s.args.create.liked === false) || (s.op === "pref.deleteMany" && s.args.where.liked === false);

test("GET: a profile rule is in rules, a dislike is in yours and not in Good", async () => {
  const w = world({ prefs: [{ ingredientId: "mushrooms", liked: false }] });
  const p = await getIngredients(w.caller(), w.deps);
  assert.deepEqual(p.bad.rules, [{ kind: "allergy", label: "Peanuts", entries: ["anything with peanut", "Peanuts", "peanut butter"] }]);
  assert.deepEqual(p.bad.yours, [{ id: "mushrooms", name: "Mushrooms", groupKey: "veg" }]);
  assert.ok(!goodIds(p).includes("mushrooms"));
  assert.deepEqual(goodIds(p), ["spinach", "salmon"]);
});

test("PUT with bad writes the liked:false upsert, a ban wins over at home, and the answer is read fresh", async () => {
  const w = world({ pantry: ["spinach"] });
  const r = await putIngredients(w.caller(), { atHome: ["spinach"], favorites: ["spinach"], bad: ["spinach"] }, w.deps);
  assert.equal(r.status, 200);
  const upserts = w.committed.filter((s) => s.op === "pref.upsert");
  assert.deepEqual(upserts.map((s) => s.args), [{
    where: { patientId_ingredientId: { patientId: "pat_1", ingredientId: "spinach" } },
    create: { patientId: "pat_1", ingredientId: "spinach", liked: false },
    update: { liked: false },
  }]);
  assert.deepEqual([...w.pantry()], []);
  const p = r.body as IngredientsPayload;
  assert.deepEqual(p.bad.yours, [{ id: "spinach", name: "Spinach", groupKey: "veg" }]);
  assert.ok(!goodIds(p).includes("spinach"));
});

test("PUT with bad lifts a ban that is left out, even for a food outside the catalog", async () => {
  const w = world({ prefs: [{ ingredientId: "kale", liked: false }, { ingredientId: "mushrooms", liked: false }] });
  const r = await putIngredients(w.caller(), { atHome: [], favorites: [], bad: ["mushrooms"] }, w.deps);
  assert.equal(r.status, 200);
  const deletes = w.committed.filter((s) => s.op === "pref.deleteMany");
  assert.deepEqual(deletes.map((s) => s.args.where), [{ patientId: "pat_1", ingredientId: { in: ["kale"] }, liked: false }]);
  assert.deepEqual((r.body as IngredientsPayload).bad.yours.map((b) => b.id), ["mushrooms"]);
});

test("PUT without bad writes no ban statement and leaves every ban in place", async () => {
  const w = world({ prefs: [{ ingredientId: "kale", liked: false }, { ingredientId: "mushrooms", liked: false }] });
  const r = await putIngredients(w.caller(), { atHome: ["salmon"], favorites: [] }, w.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(w.committed.filter(isBadWrite), []);
  assert.deepEqual(w.committed.map((s) => s.op), ["pantry.createMany"]);
  assert.deepEqual(w.prefs().filter((p) => !p.liked).map((p) => p.ingredientId).sort(), ["kale", "mushrooms"]);
  assert.deepEqual((r.body as IngredientsPayload).bad.yours.map((b) => b.id), ["kale", "mushrooms"]);
});

test("PUT without bad keeps a ban when a stale list hearts and ticks that food", async () => {
  const w = world({ prefs: [{ ingredientId: "mushrooms", liked: false }] });
  const r = await putIngredients(w.caller(), { atHome: ["mushrooms", "salmon"], favorites: ["mushrooms"] }, w.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(w.committed.filter((s) => s.op === "pref.upsert"), []);
  assert.deepEqual([...w.pantry()], ["salmon"]);
  assert.deepEqual(w.prefs(), [{ ingredientId: "mushrooms", liked: false }]);
  assert.deepEqual((r.body as IngredientsPayload).bad.yours.map((b) => b.id), ["mushrooms"]);
});

test("PUT with more than 300 bad ids is refused with 422 and writes nothing", async () => {
  const w = world();
  const bad = Array.from({ length: 301 }, (_, i) => `id-${i}`);
  const r = await putIngredients(w.caller(), { atHome: [], favorites: [], bad }, w.deps);
  assert.equal(r.status, 422);
  assert.deepEqual(r.body, { error: "At most 300 ingredients per list." });
  assert.deepEqual(w.committed, []);
});

test("PUT with a malformed bad is a 400", async () => {
  const w = world();
  const r = await putIngredients(w.caller(), { atHome: [], favorites: [], bad: "mushrooms" }, w.deps);
  assert.equal(r.status, 400);
  assert.deepEqual(w.committed, []);
});
