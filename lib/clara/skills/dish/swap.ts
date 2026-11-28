/**
 * The ingredients check before cooking: exchange an ingredient they do not have.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { evaluateDishAgainstProfile, hasAnyBan } from "@/lib/diet-match";
import { proteinKind } from "@/lib/clara/dish-protein";
import { plainSwap, swapInRecipe, swapOptions } from "@/lib/clara/exchange";
import { exampleAllergenGroups } from "@/lib/clara/level-steer";
import { ruleFoodMatches } from "@/lib/clara/dish-rules";
import type { ClaraRecipe } from "../../parts";
import type { ClaraContext } from "../../types";
import type { DishMealType, DishAsk, DishDeps } from "./types";
import { claimableSummary } from "./levels";
import { type BuiltDish, buildDish } from "./card";
import { generateOne } from "./pick";
import { personWithout, personFor, catalogTokens } from "./person";
import { gateOne, steerFor } from "./gate";

// ─── The ingredients check before cooking (piece B) ──────────────────────────

export type SwapResult =
  | { ok: true; how: "exchanged" | "rewritten" | "new"; dish: BuiltDish["dish"]; steps: BuiltDish["steps"] }
  | { ok: false; status: 404 | 422; message: string };

export const SWAP_NOT_IN_DISH = "That ingredient is not in this dish.";
export const SWAP_NOT_OFFERED = "That is not one of the exchanges for this ingredient.";
/** A code-made exchange is served only when the dish's calories stay within this share of what they were. */
export const SWAP_CALORIE_BAND = 0.15;
export const SWAP_COULDNT = "I couldn't make that change fit you. Try another one, or a different dish.";

/** The dish as the generator would have written it, so it goes through the very same gates. */
function itemFromRecipe(recipe: ClaraRecipe): Record<string, unknown> {
  const prep = Math.max(1, Math.round(recipe.minutes / 3));
  return {
    name: recipe.name,
    description: recipe.name,
    ingredients: recipe.ingredients.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit })),
    steps: recipe.steps,
    prepMinutes: Math.min(prep, recipe.minutes),
    cookMinutes: Math.max(0, recipe.minutes - prep),
    perServing: {
      calories: recipe.perServing.calories, protein: recipe.perServing.protein, carbs: recipe.perServing.carbs,
      fat: recipe.perServing.fat, fiber: recipe.perServing.fibre ?? 0,
    },
  };
}

/**
 * What the person can do about an ingredient they do not have, and doing it:
 *  - `options`: the exchanges on offer, chosen in code (lib/clara/exchange.ts), diet-checked;
 *  - `apply`: a like-for-like exchange is made in code (the line, the steps, the name), re-priced
 *    and put through every gate and the judge; any other exchange (a protein, or one the gates
 *    turn down) is rewritten by the generator as a request for the replacement;
 *  - `without`: "nothing similar": a different dish that does not use the food.
 * A replacement the server did not offer is refused, so no free text from the app reaches the generator.
 */
export function swapHandlersFor(deps: DishDeps) {
  const inDish = (recipe: ClaraRecipe, ingredient: string) =>
    recipe.ingredients.some((i) => i.name.trim().toLowerCase() === ingredient.trim().toLowerCase());

  const optionsFor = async (ctx: ClaraContext, recipe: ClaraRecipe, ingredient: string) => {
    const person = await personFor(ctx);
    if (!person) return null;
    const banned = hasAnyBan(person.matchers);
    return swapOptions({
      ingredient,
      inDish: recipe.ingredients.map((i) => i.name),
      // Kitchen basics are in the house too (oil, butter, dried herbs).
      atHome: [...person.kept.proteinNames, ...person.kept.atHome, ...person.brain.basics],
      home: person.brain.home,
      // The diet, and their own "no such food" rules: an exchange the judge would turn down is not offered.
      allowed: (food) =>
        !person.brain.ruleFoods.some((f) => ruleFoodMatches(f, food))
        && (!banned || evaluateDishAgainstProfile([food], person.matchers, [exampleAllergenGroups(food)]).passed),
    });
  };

  const options = async (ctx: ClaraContext, a: { recipe: ClaraRecipe; ingredient: string }) => {
    if (!inDish(a.recipe, a.ingredient)) return { ok: false as const, status: 422 as const, message: SWAP_NOT_IN_DISH };
    const found = await optionsFor({ ...ctx }, a.recipe, a.ingredient);
    if (!found) return { ok: false as const, status: 404 as const, message: "Profile not found" };
    return { ok: true as const, ...found };
  };

  const serve = (how: "exchanged" | "rewritten" | "new", built: BuiltDish | null): SwapResult =>
    built ? { ok: true, how, dish: built.dish, steps: built.steps } : { ok: false, status: 422, message: SWAP_COULDNT };

  const apply = async (
    ctx: ClaraContext,
    a: { mealType: DishMealType; recipe: ClaraRecipe; ingredient: string; replacement: string },
  ): Promise<SwapResult> => {
    if (!inDish(a.recipe, a.ingredient)) return { ok: false, status: 422, message: SWAP_NOT_IN_DISH };
    const call = { ...ctx };
    const offered = await optionsFor(call, a.recipe, a.ingredient);
    if (!offered) return { ok: false, status: 404, message: "Profile not found" };
    const to = offered.options.find((o) => o.name.trim().toLowerCase() === a.replacement.trim().toLowerCase());
    if (!to) return { ok: false, status: 422, message: SWAP_NOT_OFFERED };
    const summary = claimableSummary(await deps.loadSummary(call.patientId, call.today));
    const ask: DishAsk = {
      mealType: a.mealType,
      summary,
      ...(a.recipe.servings > 1 ? { servings: a.recipe.servings } : {}),
      wants: to.name,
      swap: {
        dish: a.recipe.name, from: a.ingredient,
        ingredients: a.recipe.ingredients.map((i) => `${i.quantity ?? ""} ${i.unit} ${i.name}`.replace(/\s+/g, " ").trim()),
        steps: a.recipe.steps,
        calories: a.recipe.perServing.calories,
        // What a rewrite must keep: every food of the dish but the one exchanged and the pinches.
        others: a.recipe.ingredients.map((i) => i.name).filter((n) => n.trim().toLowerCase() !== a.ingredient.trim().toLowerCase() && !/^(salt|water|pepper|black pepper)$/i.test(n.trim())),
      },
      without: [a.ingredient],
    };
    if (plainSwap(a.ingredient, to.name)) {
      const swapped = swapInRecipe(a.recipe, a.ingredient, to.name);
      const whole = swapped ? await personFor(call) : null;
      const person = whole ? personWithout(whole, ask.without) : null;
      if (swapped && person) {
        const judged = await gateOne(itemFromRecipe(swapped), ask, person, await catalogTokens(), new Set(), () => {}, steerFor(call, ask, person));
        const built = judged ? buildDish(judged.recipe, ask, "generated", judged) : null;
        // Like for like keeps the dish the size it was: within 15% of its calories. Past that the
        // amounts no longer fit the new food (a cup of cooked rice read as dry), so the generator rewrites it.
        const was = a.recipe.perServing.calories;
        if (built && was > 0 && Math.abs(built.dish.calories - was) <= SWAP_CALORIE_BAND * was) return serve("exchanged", built);
      }
    }
    const rewritten = await generateOne(deps, call, ask);
    if (rewritten) return serve("rewritten", rewritten);
    // The same dish cannot be made with it (mushrooms in place of the beef came out a third lighter
    // and were refused, live run 2026-11-22): a dish of its own with the food they chose, not a refusal.
    const { swap: _swap, ...fresh } = ask;
    const other = await generateOne(deps, call, { ...fresh, avoid: [a.recipe.name] });
    // Only a dish that really uses the food they chose.
    // By the food's own word ("salmon" for "Salmon fillets", "chicken" for "Boneless chicken breasts").
    const kind = proteinKind(to.name)?.key;
    const uses = other?.dish.recipe?.ingredients.some((i) => ruleFoodMatches(to.name, i.name) || (kind !== undefined && proteinKind(i.name)?.key === kind)) ?? false;
    return serve("new", uses ? other : null);
  };

  const without = async (
    ctx: ClaraContext,
    a: { mealType: DishMealType; recipe: ClaraRecipe; ingredient: string },
  ): Promise<SwapResult> => {
    if (!inDish(a.recipe, a.ingredient)) return { ok: false, status: 422, message: SWAP_NOT_IN_DISH };
    const call = { ...ctx };
    const summary = claimableSummary(await deps.loadSummary(call.patientId, call.today));
    const ask: DishAsk = {
      mealType: a.mealType,
      summary,
      ...(a.recipe.servings > 1 ? { servings: a.recipe.servings } : {}),
      avoid: [a.recipe.name],
      without: [a.ingredient],
    };
    return serve("new", await generateOne(deps, call, ask));
  };

  return { options, apply, without };
}
