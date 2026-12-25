// The weekly basket's reads (lib/clara/basket.ts holds the rules). No model call.
//
// The week's dinners come from the public recipe library through the same rule
// filter as every library dish (rankLibrary: disliked recipes, the diet's bans
// over names and allergen groups, complete data, not one of the last week's
// dishes), then the person's own "no such food" rules. The order is fixed for
// the week by a hash of the person and the week's Monday, so the basket does
// not reshuffle every time the tab opens.
import { prisma } from "@/lib/db";
import { aggregateNeeds, toBase, type ConversionRow } from "@/lib/grocery-quantities";
import { buildBasket, pickDishes, weekStartOf, type Basket, type BasketDishIn, type BasketEdits, type BasketSettings } from "./basket";
import { rankLibrary, type LibraryRecipe } from "./dish-library";
import { ruleFoodMatches } from "./dish-rules";
import { homeRuleOn } from "./home-rule";
import { lowLevels } from "./grocery";
import { loadCatalogRows, loadKeptMarks } from "./kept-foods-db";
import { recentDishes, stepStatesAmount } from "./skills/dish";
import { lackedBasics } from "./skills/dish/gate";
import { cached, CACHE_MS, personFor } from "./skills/dish/person";
import type { ClaraContext } from "./types";
import { buildUnlocks } from "./unlocks";

export type PoolRecipe = Omit<LibraryRecipe, "ingredients"> & { ingredients: { quantity: number | null; unit: string | null; ingredient: { id: string; name: string; unit: string | null; allergenGroups?: string[] | null } }[] };

const POOL_SELECT = {
  id: true, name: true, steps: true, calories: true, protein: true, carbs: true, fat: true, fiber: true, sodium: true,
  prepTime: true, cookTime: true, servings: true,
  ingredients: { select: { quantity: true, unit: true, ingredient: { select: { id: true, name: true, unit: true, allergenGroups: true } } } },
} as const;

/** The public dinners, with ingredient ids. Changes only when the library does. */
export const dinnerPool = cached(CACHE_MS, async (): Promise<PoolRecipe[]> => {
  const meal = await prisma.mealType.findFirst({ where: { name: { equals: "dinner", mode: "insensitive" } }, select: { id: true } });
  if (!meal) return [];
  return (await prisma.recipe.findMany({ where: { isPublic: true, mealTypeId: meal.id }, select: POOL_SELECT })) as unknown as PoolRecipe[];
});

const minutesOf = (r: PoolRecipe): number | null => {
  const m = (r.prepTime ?? 0) + (r.cookTime ?? 0);
  return m > 0 ? m : null;
};

/** The recent dishes without the dinners already on this basket (by id and by name). */
function stillOffered(recent: { recipeIds: ReadonlySet<string>; names: ReadonlySet<string> }, pool: readonly PoolRecipe[], kept: readonly string[]) {
  if (kept.length === 0) return recent;
  const keep = new Set(kept);
  const names = new Set(pool.filter((r) => keep.has(r.id)).map((r) => r.name.trim().toLowerCase()));
  return {
    recipeIds: new Set([...recent.recipeIds].filter((id) => !keep.has(id))),
    names: new Set([...recent.names].filter((n) => !names.has(n))),
  };
}

export interface BasketAsk {
  settings: BasketSettings;
  edits: BasketEdits;
  /** The dinners on the basket now, in order: they stay while they are still allowed. */
  keptDishes: readonly string[];
  /** Dinners they swapped out this week: never offered again. */
  skippedDishes: readonly string[];
  /** Dinners they cooked this week: they stay on the basket, and what they needed is no longer bought. */
  cookedDishes?: readonly string[];
}

/** The basket for one person, and the foods they may mark as bought. null when there is no such patient. */
export async function basketFor(patientId: string, today: string, ask: BasketAsk): Promise<{ basket: Basket; visibleIds: Set<string> } | null> {
  const ctx = { patientId, today } as ClaraContext;
  const person = await personFor(ctx);
  if (!person) return null;
  const weekStart = weekStartOf(today);
  const { settings } = ask;
  const fromHome = homeRuleOn(person.brain.kept, person.brain.rules);
  // The library is read for this week's dinners, and for the foods that would open more of them.
  const needsLibrary = settings.dinners > 0 || fromHome;
  const [all, marks, pool, recent] = await Promise.all([
    loadCatalogRows(patientId, person.matchers),
    loadKeptMarks(patientId),
    needsLibrary ? dinnerPool() : Promise.resolve([] as PoolRecipe[]),
    needsLibrary ? recentDishes(patientId, today) : Promise.resolve({ recipeIds: new Set<string>(), names: new Set<string>() }),
  ]);
  // Never a food their own rule rules out, on the list or in a dinner.
  const ruledOut = (name: string) => person.brain.ruleFoods.some((f) => ruleFoodMatches(f, name));
  const rows = all.filter((r) => !ruledOut(r.name));

  let chosen: PoolRecipe[] = [];
  /** The dinners this person may be shown, best first. */
  let usable: PoolRecipe[] = [];
  if (pool.length > 0) {
    const little = lowLevels(person.brain.week, person.brain.picture).map((l) => l.key as string);
    const aLot = [...new Set([...person.brain.week.filter((r) => r.word === "a lot" || r.word === "more than needed").map((r) => r.key as string), ...(person.brain.picture?.aLot ?? [])])];
    // "familiar" leans on what they keep and love; "new" drops that lean and draws another order.
    const kept = settings.variety === "new" ? { ...person.kept, atHome: [], favorites: [] } : person.kept;
    const ranked = rankLibrary(
      pool,
      { mealType: "dinner", servings: settings.people, little, aLot, ...(settings.maxMinutes ? { maxMinutes: settings.maxMinutes } : {}) },
      // The at-home protein rule is for cooking tonight. A shopping list is how a new protein gets home.
      { patient: person.patient, matchers: person.matchers, seed: `${patientId}|${weekStart}|basket|${settings.variety}`, kept, proteinRule: false },
      // A dinner already on the basket stays when it is logged: "not one of the last week's dishes" is for new picks.
      stillOffered(recent, pool, ask.keptDishes),
      stepStatesAmount,
    ) as PoolRecipe[];
    usable = ranked.filter((r) => !r.ingredients.some((ri) => ruledOut(ri.ingredient.name)));
    // The time they set is a limit, not a hint; with too few quick dinners the slower ones fill in after them.
    const quick = settings.maxMinutes ? usable.filter((r) => (minutesOf(r) ?? 0) <= settings.maxMinutes!) : usable;
    const ordered = [...quick, ...usable.filter((r) => !quick.includes(r))];
    chosen = pickDishes(ordered.map((r) => ({ id: r.id, names: r.ingredients.map((ri) => ri.ingredient.name), r })), settings.dinners, ask.keptDishes, new Set(ask.skippedDishes)).map((x) => x.r);
  }

  const ids = [...new Set(chosen.flatMap((r) => r.ingredients.map((ri) => ri.ingredient.id)))];
  const conversions: ConversionRow[] = ids.length > 0
    ? await prisma.ingredientUnitConversion.findMany({ where: { ingredientId: { in: ids } }, select: { ingredientId: true, unit: true, baseQuantity: true, baseUnit: true, confidence: true } })
    : [];
  const cooked = new Set(ask.cookedDishes ?? []);
  const dishes: BasketDishIn[] = chosen.map((r) => {
    // Cooked: nothing more to buy for it.
    if (cooked.has(r.id)) {
      const per = r.servings && r.servings > 0 ? r.servings : 1;
      return { id: r.id, name: r.name.trim(), minutes: minutesOf(r), calories: r.calories !== null ? Math.round(r.calories / per) : null, needs: [] };
    }
    const per = r.servings && r.servings > 0 ? r.servings : 1;
    const scale = settings.people / per;
    const base = new Map(
      toBase(aggregateNeeds(r.ingredients.map((ri) => ({ ingredientId: ri.ingredient.id, quantity: ri.quantity === null ? null : ri.quantity * scale, unit: ri.unit ?? ri.ingredient.unit }))), conversions).map((b) => [b.ingredientId, b]),
    );
    const seen = new Set<string>();
    return {
      id: r.id,
      name: r.name.trim(),
      minutes: minutesOf(r),
      calories: r.calories !== null ? Math.round(r.calories / per) : null,
      needs: r.ingredients.filter((ri) => !seen.has(ri.ingredient.id) && seen.add(ri.ingredient.id)).map((ri) => {
        const b = base.get(ri.ingredient.id);
        return { id: ri.ingredient.id, name: ri.ingredient.name, ...(b ? { base: b.base, baseUnit: b.baseUnit, approx: b.approx || b.unconverted.length > 0 } : {}) };
      }),
    };
  });

  const basket = buildBasket({ rows, atHomeIds: marks.atHomeIds, week: person.brain.week, picture: person.brain.picture, dishes, settings, edits: ask.edits, weekStart });
  if (fromHome) {
    const swappedOut = new Set(ask.skippedDishes);
    basket.unlocks = buildUnlocks({
      recipes: usable.filter((r) => !swappedOut.has(r.id)).map((r) => ({ name: r.name, ingredientNames: r.ingredients.map((ri) => ri.ingredient.name) })),
      rows,
      kept: person.brain.kept,
      basics: person.brain.basics,
      lacks: lackedBasics(person),
      // A food they took off this week is not offered straight back.
      listed: new Set([...basket.aisles.flatMap((s) => s.items.map((i) => i.id)), ...ask.edits.removed]),
    });
  }
  // What they may mark as bought: the catalog foods shown to them, and what this basket lists.
  const visibleIds = new Set([...rows.map((r) => r.id), ...basket.aisles.flatMap((s) => s.items.map((i) => i.id)), ...basket.cupboard.map((c) => c.id)]);
  return { basket, visibleIds };
}
