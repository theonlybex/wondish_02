/**
 * One candidate dish through every server-side gate and the judge.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { ingredientGroupsFromCatalog } from "@/lib/ingredient-catalog-db";
import { specifyCookingOil, oilAllowedBy } from "@/lib/clara/oil";
import type { DietMatchers } from "@/lib/diet-match";
import { applyAllergenFilter, parseFridgeRecipes, type FridgeRecipe } from "@/lib/fridge";
import { toFridgeItem } from "@/lib/clara/dish-output";
import type { AskSteer } from "@/lib/clara/dish-brain";
import { builtOn } from "@/lib/clara/dish-protein";
import { judgeDish, keepWayOfCooking, undercookedPulse } from "@/lib/clara/dish-judge";
import { fromHomeLine, proteinRuleApplies } from "@/lib/clara/protein-rule";
import { homeChecker, homeFoodMatches, homeRuleOn } from "@/lib/clara/home-rule";
import { KITCHEN_BASICS } from "@/lib/kitchen-basics";
import { ruleMinutesFor } from "@/lib/clara/dish-rules";
import { passesSanity, pricedMacros, repairProse, cooksWithUnlistedFat, toPlausibleDish, unitIsUsable } from "@/lib/clara/recipe-generation";
import { dishProblem, stepRinsesRawProtein, withoutRawProteinRinse, nameFromCookedForm, clampAddedSalt, clampCookingFat, repairAmount, readableProse, readableDescription } from "@/lib/dish-plausibility";
import { sizeToTarget } from "../../dish-size";
import { claraMetric } from "../../metric";
import type { ClaraContext } from "../../types";
import { type DishAsk, type JudgedDish, type CandidateTrace, capitalize } from "./types";
import { rawMinutesOf, minutesOf, cardNumbers } from "./card";
import { safeSteerForAsk } from "./safe-brain";
import { matchKitchen } from "../kitchen";
import { catalogFoods, withinMs, type CatalogFood, type Person } from "./person";

// Read by the judge below (judgeGated), so it lives here and not in ./swap.ts, which imports this file.
/** A rewritten exchange stays between these shares of the original's calories (a non-protein option is lighter, so the floor is lower than the ceiling is high). */
export const SWAP_REWRITE_BAND = { min: 0.8, max: 1.25 } as const;

// ─── gates ──────────────────────────────────────────────────────────────────

export interface GateOptions {
  /** "Dinner" etc. — the slot the gates judge timing and breakfast-ness against. */
  mealTypeName: string;
  matchers: DietMatchers;
  groupsOf: (ingredientName: string) => readonly string[];
  catalogFoodTokens: Set<string>;
  sodiumLimitMg: number;
}

/**
 * The server-side filter every suggested dish passes, in the order
 * generateAndPersistRecipes (lib/clara/recipe-generation.ts) applies it to a
 * generated plan dish: allergen and diet filter, numeric sanity, meal type,
 * prose repaired from the ingredient list, raw-rinse removed, salt and cooking
 * fat clamped, then dishProblem on the priced dish, the generation-only checks
 * (unlisted frying fat, every amount with a unit) and a distinct name. What
 * fails is dropped. Basket and catalog-dedupe gates are not applied: these
 * dishes are shown, not added to the catalog or a pantry plan.
 *
 * Oil naming (specifyCookingOil) is the caller's, before this runs, so the
 * allergen groups it loads cover the named oil.
 */
export function gateGeneratedDishes(recipes: FridgeRecipe[], opts: GateOptions): FridgeRecipe[] {
  const out: FridgeRecipe[] = [];
  const seen = new Set<string>();
  const slot = opts.mealTypeName.toLowerCase();
  for (const raw of applyAllergenFilter(recipes, opts.matchers, opts.groupsOf)) {
    if (!passesSanity(raw)) continue;
    if ((raw.mealType ?? "").toLowerCase() !== slot) continue;

    const prosed0 = repairProse(raw, opts.catalogFoodTokens, seen);
    if (!prosed0) continue;
    const derinsed = prosed0.steps?.some(stepRinsesRawProtein)
      ? { ...prosed0, steps: prosed0.steps.map((s) => withoutRawProteinRinse(s) ?? s) }
      : prosed0;
    const cooked = nameFromCookedForm(derinsed.name, derinsed.steps);
    const prosed1 = cooked && !seen.has(cooked.trim().toLowerCase()) ? { ...derinsed, name: cooked } : derinsed;
    // A name rebuilt from the ingredients keeps how the dish is cooked (see keepWayOfCooking).
    const withWay = keepWayOfCooking(raw.name, prosed1.name, [...prosed1.usesIngredients, ...prosed1.missingIngredients]);
    const prosed = withWay !== prosed1.name && !seen.has(withWay.trim().toLowerCase()) ? { ...prosed1, name: withWay } : prosed1;

    const salted = clampAddedSalt(prosed.amounts ?? [], prosed.perServing?.calories, opts.sodiumLimitMg);
    const fatted = clampCookingFat(salted.ingredients, prosed.steps, prosed.perServing?.calories);
    const r = salted.changed || fatted.changed ? { ...prosed, amounts: fatted.ingredients } : prosed;

    const candidate = toPlausibleDish(r, opts.mealTypeName);
    const priced = pricedMacros(r);
    if (priced) {
      candidate.macros = { protein: priced.protein, carbs: priced.carbs, fat: priced.fat };
      candidate.calories = priced.calories;
    }
    if (dishProblem(candidate, opts.catalogFoodTokens)) continue;
    if (cooksWithUnlistedFat(r)) continue;
    const plausible = toPlausibleDish(r, opts.mealTypeName);
    if (plausible.ingredients.some((i) => i.quantity == null)) continue;
    if (plausible.ingredients.some((i) => !unitIsUsable(i.name, i.unit))) continue;
    const nameKey = r.name.trim().toLowerCase();
    if (!nameKey || seen.has(nameKey)) continue;
    seen.add(nameKey);
    out.push(r);
  }
  return out;
}

/** More fibre than this in one serving is not a real dish. */
const MAX_FIBRE_G = 40;

/**
 * The card logs the dish's declared fibre (pricing has no fibre column). A
 * figure above the carbs — the declared carbs or the priced carbs the card
 * shows — is a typo ("fiber": 180 seen live), not a dish, and there is no
 * deterministic repair, so the dish is not used.
 */
export function fibreIsPlausible(r: FridgeRecipe): boolean {
  const fibre = r.perServing.fiber;
  if (!(fibre >= 0 && fibre <= MAX_FIBRE_G && fibre <= r.perServing.carbs)) return false;
  const priced = pricedMacros(r);
  return !priced || fibre <= priced.carbs;
}

/**
 * One candidate through the oil repair and every gate, alone. null when it
 * fails; `trace` (diagnostics only) says where.
 */
/** The ask under their own time rules ("Dinners under 25 minutes"): the stricter of the rule and what was asked. */
export function underTimeRules(ask: DishAsk, person: Person, today: string): DishAsk {
  const limit = ruleMinutesFor(person.brain.userRules, ask.mealType, today);
  if (limit === null) return ask;
  return { ...ask, maxMinutes: Math.min(ask.maxMinutes ?? limit, limit) };
}

export async function gateOne(
  item: unknown,
  ask: DishAsk,
  person: Person,
  catalogFoodTokens: Set<string>,
  seen: Set<string>,
  note: (name: string, stage: CandidateTrace["stage"], reasons?: string[]) => void,
  steer: AskSteer,
): Promise<JudgedDish | null> {
  const meal = capitalize(ask.mealType);
  const raw = toFridgeItem(item, meal, ask.servings ?? 1);
  const label = typeof (item as { name?: unknown })?.name === "string" ? String((item as { name: string }).name) : "?";
  const parsed = raw ? parseFridgeRecipes([raw], 1, meal) ?? [] : [];
  if (parsed.length === 0) {
    note(label, "parse");
    return null;
  }
  // Name the oil BEFORE the filter judges the dish, with an oil this person may have.
  const named = specifyCookingOil(parsed[0], oilAllowedBy(person.matchers));
  const groupsOf = await ingredientGroupsFromCatalog();
  const gated = gateGeneratedDishes([named], {
    mealTypeName: meal,
    matchers: person.matchers,
    groupsOf,
    catalogFoodTokens,
    sodiumLimitMg: person.sodiumLimitMg,
  });
  let r = gated[0];
  if (r && !fibreIsPlausible(r)) {
    note(label, "gates");
    return null;
  }
  if (!r || seen.has(r.name.trim().toLowerCase())) {
    note(label, applyAllergenFilter([named], person.matchers, groupsOf).length === 0 ? "safety" : "gates");
    return null;
  }
  // A lunch or dinner priced off its target has its portions scaled to it, in code (lib/clara/dish-size.ts).
  // Not an exchange: that one is sized against the dish it came from.
  if (steer.target.band && !ask.swap) {
    const sized = sizeToTarget(r, steer.target.calories);
    if (sized !== r) claraMetric("dish_resized", { meal: ask.mealType });
    r = sized;
  }
  // A dry bean the dish has no time to cook, and a dish over the time asked for or set by their own rule.
  const took = rawMinutesOf(r, ask.mealType);
  const rawPulse = undercookedPulse([...r.usesIngredients, ...r.missingIngredients], took);
  if (rawPulse) {
    note(label, "gates", [`pulse:${rawPulse}`]);
    return null;
  }
  if (ask.maxMinutes !== undefined && took > 0 && minutesOf(r, ask.mealType) > ask.maxMinutes) {
    note(label, "gates", ["time"]);
    return null;
  }
  // The judge runs after the gates: the protein rule, honesty, size, protein share and the level ceilings.
  const judged = judgeGated(r, ask, person, steer, await catalogForNeeds(person));
  if (judged.verdict.level === "fail") {
    note(label, judged.verdict.reasons.some((x) => x.startsWith("protein:")) ? "kept" : "judge", judged.verdict.reasons);
    return null;
  }
  seen.add(r.name.trim().toLowerCase());
  return judged;
}

/**
 * The judge (lib/clara/dish-judge.ts) on a dish that already passed every gate,
 * with the numbers the card will show: the readable recipe, priced as buildDish
 * prices it, sodium only when it is fully known. The level ceilings come from
 * the steer and hold with every switch off. `catalog` (catalogForNeeds) gives
 * the foods it needs their ids; without it they have none.
 */
export function judgeGated(gated: FridgeRecipe, ask: DishAsk, person: Person, steer: AskSteer, catalog: readonly CatalogFood[] = []): JudgedDish {
  const r = readableAmounts(gated);
  const ingredients = toPlausibleDish(r, capitalize(ask.mealType)).ingredients.map((i) => ({
    name: i.name,
    quantity: i.quantity ?? null,
    unit: i.unit ?? "",
  }));
  const card = cardNumbers(r);
  const verdict = judgeDish({
    mealType: ask.mealType,
    ...(ask.wants !== undefined ? { wants: ask.wants } : {}),
    name: r.name,
    ingredients,
    steps: r.steps,
    calories: card.calories,
    proteinG: card.protein,
    known: card.sodium !== null ? { sodium: card.sodium } : {},
    home: person.brain.home,
    rules: person.brain.rules,
    // An exchange is sized against the dish it came from, not the meal.
    targetCalories: ask.swap ? null : steer.target.calories,
    ...(ask.swap ? { mustKeep: { names: ask.swap.others, calories: ask.swap.calories, band: SWAP_REWRITE_BAND } } : {}),
    ceilings: steer.ceilings,
    notLike: [...person.brain.usedToday, ...person.brain.usedRecently, ...(ask.avoid ?? [])],
    ...(steer.need === "skip" ? { skipProtein: true } : {}),
    ...(ask.without && ask.without.length > 0 ? { without: ask.without } : {}),
    // The foods their own rules rule out.
    ...(person.brain.ruleFoods.length > 0 ? { ruleFoods: person.brain.ruleFoods } : {}),
  });
  const names = ingredients.map((i) => i.name);
  const built = builtOn(ingredients, r.steps);
  const fromHome = fromHomeLine(names, person.brain.kept, built);
  // An exchanged dish says what is still missing too; it is served whatever it needs (its ask has `wants`).
  const needs = homeRuleOn(person.brain.kept, person.brain.rules) ? homeCheckerFor(person)(names) : [];
  // The protein switches allow some proteins that are not at home: named as needed, not held against
  // the dish. Where the rule had nothing to say (no protein at home) nothing allowed it, so it counts.
  const proteinAllowed = !person.brain.rules.onlyHomeProteins ||
    (proteinRuleApplies(person.brain.home, ask.wants) && !verdict.reasons.some((x) => x.startsWith("protein:")));
  const allowedProtein = built !== null && needs.includes(built.name) && proteinAllowed;
  const needIds = idsForNeeds(needs, catalog);
  return { recipe: r, verdict, fromHome, needs, ...(needIds.size > 0 ? { needIds } : {}), homeMisses: needs.length - (allowedProtein ? 1 : 0) };
}

/**
 * The catalog id of each need that is one catalog food, decided as when they say the word in chat
 * (matchKitchen): "chicken" could be several foods, so it has none. Each is asked about alone,
 * for a list matches a food only once. And only a food that would meet the need once at home:
 * chat takes "pasta" for spaghetti, the home rule does not.
 */
export function idsForNeeds(needs: readonly string[], catalog: readonly CatalogFood[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const name of needs) {
    const [match] = matchKitchen([name], catalog).matched;
    if (match && homeFoodMatches(match.row.name, name)) ids.set(name, match.row.id);
  }
  return ids;
}

/** The longest the catalog may hold up a dish, ms. It is in memory already but for a moment every ten minutes. */
const CATALOG_BUDGET_MS = 300;

/**
 * The catalog the needs of a dish are looked up in; [] when the home rule is off, or when it
 * cannot be read in time: the dish is served all the same, its needs without ids.
 */
export async function catalogForNeeds(person: Person, load: () => Promise<CatalogFood[]> = catalogFoods): Promise<CatalogFood[]> {
  if (!homeRuleOn(person.brain.kept, person.brain.rules)) return [];
  return withinMs(CATALOG_BUDGET_MS, load(), []).catch(() => []);
}

/** Asks which names are neither at this person's home nor open to them. */
function homeCheckerFor(person: Person): (names: readonly string[]) => string[] {
  return homeChecker({ kept: person.brain.kept, basics: person.brain.basics, lacks: lackedBasics(person) });
}

/**
 * Stored recipes with the fewest foods missing at home first, rank order otherwise; unchanged when the
 * home rule is off. Runs before the gates, so a recipe they can make is looked at however low it ranked.
 */
export function fewestMissingFirst<R extends StoredFoods>(ranked: R[], person: Person): R[] {
  if (!homeRuleOn(person.brain.kept, person.brain.rules)) return ranked;
  const misses = missingCounter(person);
  return ranked
    .map((r) => ({ r, misses: misses(r) }))
    .sort((a, b) => a.misses - b.misses)
    .map((x) => x.r);
}

/** Only the stored recipes with no food missing at home, rank order kept; unchanged when the home rule is off. */
export function makeableAtHome<R extends StoredFoods>(ranked: R[], person: Person): R[] {
  if (!homeRuleOn(person.brain.kept, person.brain.rules)) return ranked;
  const misses = missingCounter(person);
  return ranked.filter((r) => misses(r) === 0);
}

type StoredFoods = { ingredients: readonly { ingredient: { name: string } }[] };

/** How many of a stored recipe's foods are missing at home. */
function missingCounter(person: Person): (r: StoredFoods) => number {
  // The pool shares most of its foods, so each food is asked about once.
  const check = homeCheckerFor(person);
  const missing = new Map<string, boolean>();
  const isMissing = (name: string): boolean => {
    const known = missing.get(name);
    if (known !== undefined) return known;
    const answer = check([name]).length > 0;
    missing.set(name, answer);
    return answer;
  };
  return (r) => new Set(r.ingredients.map((i) => i.ingredient.name).filter(isMissing)).size;
}

/** The kitchen basics they unticked, by every name: not open to them even though the catalog lists them. */
export function lackedBasics(person: Person): string[] {
  const missing = new Set(person.patient.missingStaples ?? []);
  return KITCHEN_BASICS.filter((b) => missing.has(b.key)).flatMap((b) => b.names);
}

/** The steer for one ask: the protein to build on, the size and the level ceilings. Once per generator or library call. */
export function steerFor(ctx: ClaraContext, ask: DishAsk, person: Person): AskSteer {
  return safeSteerForAsk(person.brain, ask, { patientId: ctx.patientId, today: ctx.today });
}

/**
 * Amounts and prose as a cook reads them ("⅛ teaspoon", not "0.1 teaspoon").
 * repairForStorage's amount and prose steps without its oil step: that one
 * names an oil with no diet check, after the filter has already run.
 */
function readableAmounts(r: FridgeRecipe): FridgeRecipe {
  const amounts = r.amounts?.map((a) => {
    const fixed = repairAmount(a.quantity, a.unit, a.name);
    return fixed ? { ...a, quantity: fixed.quantity, unit: fixed.unit ?? "" } : a;
  });
  const steps = r.steps.map(readableProse);
  return {
    ...r,
    steps,
    description: readableDescription(r.description, steps),
    ...(amounts ? { amounts } : {}),
  };
}
