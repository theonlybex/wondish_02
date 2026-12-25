/**
 * The pick ladder: one dish for one ask, within the time budget.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import type { FridgeRecipe } from "@/lib/fridge";
import { matchesRequest } from "@/lib/clara/dish-library";
import { claraSignal } from "../../signal";
import type { ClaraContext } from "../../types";
import type { DishAsk, JudgedDish, DishDeps } from "./types";
import { stepStatesAmount } from "./step-amount";
import { type BuiltDish, rawMinutesOf, minutesOf, buildDish } from "./card";

/**
 * The model's time budget per dish. Measured in docs/qa/clara-fast-dishes.md:
 * past it, the model call is aborted and the library dish (already chosen in
 * parallel) is served instead, so the person always has an answer by then.
 */
export const DISH_BUDGET_MS = 8_000;
/** After the budget, how long the generator may take to hand back what it already gated. */
const ABORT_GRACE_MS = 300;

/**
 * The first gated candidate that also keeps to the asked time. A dish with no
 * time at all is skipped too: the card has to say how long it takes.
 */
export function pickDish(recipes: FridgeRecipe[], ask: DishAsk): FridgeRecipe | null {
  const multi = (ask.servings ?? 1) > 1;
  const shown = new Set((ask.avoid ?? []).map((n) => n.trim().toLowerCase()));
  for (const r of recipes) {
    if (shown.has(r.name.trim().toLowerCase())) continue; // the dish they were just shown
    if (rawMinutesOf(r, ask.mealType) <= 0) continue; // names no time at all
    const minutes = minutesOf(r, ask.mealType);
    if (ask.maxMinutes !== undefined && minutes > ask.maxMinutes) continue;
    // Amounts are per serving and the app scales them; a step that names an
    // amount would tell a cook for six to use one person's portion.
    if (multi && r.steps.some(stepStatesAmount)) continue;
    return r;
  }
  return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One dish for one ask, within the time budget, with no second model call:
 *   - the library pick starts at once, alongside the model call;
 *   - the model call stops at the first gated dish that fits the card, or at
 *     the budget (then whatever it already gated still counts);
 *   - no generated dish → the library dish, through the same card;
 *   - neither → null, and the person hears "couldn't make one that fits".
 * With `ask.wants` the order is: a generated dish that says the request
 * (matchesRequest) → a library recipe that says it → a fitting generated dish
 * that does not (served, and flagged to the model as not what they asked) →
 * null. An unrelated library recipe is never served for a request.
 *
 * The ladder (dish brain, "Always answers"): a generated dish the judge fully
 * passed → a generated dish it passed with only the size or protein share
 * relaxed (reported through `judged`, never returned) → a library recipe →
 * the honest message. With `wants`, each step first looks for a dish that says
 * the request, and only after the library do the generated dishes that do not
 * (a full pass, then a relaxed one). A dep that never calls `judged` behaves
 * exactly as before.
 *
 * Cooking from home (2026-12): without `wants`, every step above serves only a
 * clean dish, one that needs nothing they lack. When no step has one, the dish
 * of any step with the fewest needs is served last, with those needs on its
 * card. With `wants` they get the dish they asked for, whatever it needs.
 */
export async function generateOne(deps: DishDeps, ctx: ClaraContext, ask: DishAsk): Promise<BuiltDish | null> {
  const budget = deps.budgetMs ?? DISH_BUDGET_MS;
  const started = Date.now();
  // What the judge said about each dish the deps hand back, and the relaxed generated dishes in arrival order.
  const judgedBy = new Map<FridgeRecipe, JudgedDish>();
  const relaxedDishes: FridgeRecipe[] = [];
  // Full passes as they were reported: if the deadline wins the race (`late`), a dish already in hand is not lost.
  const passedDishes: JudgedDish[] = [];
  const onGenerated = (j: JudgedDish) => {
    judgedBy.set(j.recipe, j);
    if (j.verdict.level === "relaxed") relaxedDishes.push(j.recipe);
    if (j.verdict.level === "pass") passedDishes.push(j);
  };
  // Fired once a generated dish is served: the library stops making queries.
  const libraryStop = new AbortController();
  const library: Promise<FridgeRecipe[]> = deps.library
    ? deps.library(ctx, ask, libraryStop.signal, (j) => judgedBy.set(j.recipe, j)).catch((err) => {
        claraSignal("library-failed", `${(err as Error)?.message ?? String(err)}`);
        return [];
      })
    : Promise.resolve([]);

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), budget);
  let recipes: FridgeRecipe[] = [];
  // They asked to cook something particular: a dish that says so (the gates can
  // rename a dish from its ingredients and lose the word) is the one to stop at.
  const wants = ask.wants;
  const saysRequest = (r: FridgeRecipe) => wants === undefined || matchesRequest(wants, r.name, r.usesIngredients);
  // Cooking from home: a dish with needs waits for the last step, unless they asked for it. The judge's
  // word arrives before `accept` is asked; a dish it said nothing about is clean.
  const missesOf = (r: FridgeRecipe) => judgedBy.get(r)?.homeMisses ?? 0;
  const servedInTurn = (r: FridgeRecipe) => wants !== undefined || missesOf(r) === 0;
  try {
    // OFF 2026-11 (Clara-first, spec §8.6): with `wants`, the early stop also needs the dish to say the request; without it the test is the same. Restore: uncomment these two lines and delete the two below them.
    // const generated = deps
    //   .generate(ctx, ask, { signal: deadline.signal, accept: (r) => pickDish([r], ask) !== null })
    const generated = deps
      .generate(ctx, ask, { signal: deadline.signal, accept: (r) => pickDish([r], ask) !== null && saysRequest(r) && servedInTurn(r), judged: onGenerated })
      .catch((err) => {
        claraSignal("generate-threw", `${(err as Error)?.message ?? String(err)}`);
        return [] as FridgeRecipe[];
      });
    // A generator that ignores the signal still cannot hold the person past the budget.
    const late = new Promise<FridgeRecipe[]>((resolve) => {
      deadline.signal.addEventListener("abort", () => void sleep(ABORT_GRACE_MS).then(() => resolve([])), { once: true });
    });
    recipes = await Promise.race([generated, late]);
  } finally {
    clearTimeout(timer);
  }
  // A relaxed dish is never a full pass, even from a dep that also returned it.
  recipes = recipes.filter((r) => judgedBy.get(r)?.verdict.level !== "relaxed");
  // The deadline won (or the generator returned nothing) after it had reported full passes: serve from those,
  // today's protein first, then arrival order. Only "pass" verdicts are here; pickDish still judges each below.
  if (recipes.length === 0 && passedDishes.length > 0) {
    recipes = passedDishes
      .map((j, i) => ({ j, i }))
      .sort((a, b) => Number(!!b.j.onTodaysProtein) - Number(!!a.j.onTodaysProtein) || a.i - b.i)
      .map((x) => x.j.recipe);
  }
  // OFF 2026-11 (Clara-first, spec §8.6): with `wants`, a generated dish that says the request is picked first, and one that does not waits behind a matching library recipe. Restore: uncomment this line and delete the `picked` line and the `unmatched` line below it.
  // const picked = pickDish(recipes, ask);
  const picked = pickDish(recipes.filter(saysRequest).filter(servedInTurn), ask);
  if (picked) {
    libraryStop.abort();
    return buildDish(picked, ask, "generated", judgedBy.get(picked));
  }
  // Ladder step 2: a generated dish with only the size or protein share relaxed, before any stored recipe.
  // Read here, where the library is read: the generator has returned or the budget has passed, so no extra wait.
  // Of the relaxed ones, a dish that is not a repeat of what they just had comes first.
  // Then a repeat; a dish with a second protein (an egg on the beef) last of all.
  const rank = (r: FridgeRecipe) => { const why = judgedBy.get(r)?.verdict.reasons ?? []; return why.includes("proteins") ? 2 : why.includes("repeat") ? 1 : 0; };
  const relaxedInOrder = [0, 1, 2].flatMap((n) => relaxedDishes.filter((r) => rank(r) === n));
  const relaxedPick = pickDish(relaxedInOrder.filter(saysRequest).filter(servedInTurn), ask);
  if (relaxedPick) {
    libraryStop.abort();
    return buildDish(relaxedPick, ask, "generated", judgedBy.get(relaxedPick));
  }
  // Only with `wants`: a fitting generated dish that does not say the request. Served last, and flagged to the model.
  const unmatched = wants !== undefined ? pickDish(recipes, ask) : null;

  // The library had the whole budget to load; it gets a little more, never unbounded.
  const waitMs = Math.max(0, started + budget + LIBRARY_GRACE_MS - Date.now());
  // OFF 2026-11 (Clara-first, spec §8.6): with `wants`, a library recipe is served only when it says the request, and a generated dish that does not say it is the last resort. Restore: uncomment these two lines and delete the lines below them.
  // const fromLibrary = pickDish(await Promise.race([library, sleep(waitMs).then(() => [] as FridgeRecipe[])]), ask);
  // return fromLibrary ? buildDish(fromLibrary, ask, "library") : null;
  const offered = await Promise.race([library, sleep(waitMs).then(() => [] as FridgeRecipe[])]);
  // They asked to cook something particular: an unrelated library dish is never the answer
  // (the live library already ranks only matches; this holds for any library dep).
  const fromLibrary = pickDish(offered.filter(saysRequest).filter(servedInTurn), ask);
  if (fromLibrary) return buildDish(fromLibrary, ask, "library", judgedBy.get(fromLibrary));
  if (unmatched) return buildDish(unmatched, ask, "generated", judgedBy.get(unmatched));
  // Only with `wants`: a relaxed generated dish that does not say the request, the very last resort.
  const relaxedUnmatched = wants !== undefined ? pickDish(relaxedDishes, ask) : null;
  if (relaxedUnmatched) return buildDish(relaxedUnmatched, ask, "generated", judgedBy.get(relaxedUnmatched));
  if (wants !== undefined) return null;
  // Only without `wants`: nothing they can make from their kitchen, so the closest dish. Fewest needs first;
  // a tie keeps the order of the ladder (a stable sort).
  const closest = pickDish([...recipes, ...relaxedInOrder, ...offered].sort((a, b) => missesOf(a) - missesOf(b)), ask);
  return closest ? buildDish(closest, ask, offered.includes(closest) ? "library" : "generated", judgedBy.get(closest)) : null;
}

/** After the budget, how long a slow library load may still be waited for. */
const LIBRARY_GRACE_MS = 1_500;
