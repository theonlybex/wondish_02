// A basket dinner as the dish Clara's cooking mode opens (lib/clara/basket-dinner.ts holds the rules).
// No model call: the recipe is the library's, exactly the one the basket listed the shopping for.
import crypto from "node:crypto";
import { dinnerPool } from "./basket-db";
import { basketDishId } from "./basket-dinner";
import { rankLibrary } from "./dish-library";
import { ruleFoodMatches } from "./dish-rules";
import { libraryDishCard, stepStatesAmount } from "./skills/dish";
import type { BuiltDish } from "./skills/dish/card";
import { personFor } from "./skills/dish/person";
import type { ClaraContext } from "./types";

const NO_RECENT = { recipeIds: new Set<string>(), names: new Set<string>() };

/**
 * The public dinner `recipeId` for `people`, as a dish card with steps. null when there is no such
 * public dinner, or it is no longer allowed for this person: the same rule filter the basket chose
 * it through (rankLibrary's diet and allergen checks, then their own "no such food" rules), run
 * again now, because the id comes from the phone and their rules may have changed since Monday.
 */
export async function basketDinnerFor(ctx: ClaraContext, recipeId: string, people: number): Promise<BuiltDish | null> {
  const [person, pool] = await Promise.all([personFor(ctx), dinnerPool()]);
  if (!person) return null;
  const recipe = pool.find((r) => r.id === recipeId);
  if (!recipe) return null;
  if (recipe.ingredients.some((ri) => person.brain.ruleFoods.some((f) => ruleFoodMatches(f, ri.ingredient.name)))) return null;
  const allowed = rankLibrary(
    [recipe],
    { mealType: "dinner", servings: people, little: [], aLot: [] },
    { patient: person.patient, matchers: person.matchers, seed: "basket-dinner", proteinRule: false },
    NO_RECENT,
    stepStatesAmount,
  );
  if (allowed.length === 0) return null;
  return libraryDishCard(ctx, recipe, people, basketDishId(recipe.id, crypto.randomUUID()), person.matchers);
}
