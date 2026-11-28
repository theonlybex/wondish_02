/**
 * A dish's sodium per serving, only when every source of it is known.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import type { FridgeRecipe } from "@/lib/fridge";
import { toPlausibleDish } from "@/lib/clara/recipe-generation";
import { saltRowTsp } from "@/lib/dish-plausibility";
import { priceDish, gramsOf } from "@/lib/staple-density";

/**
 * Sodium per serving, only when every source of it is known: the dish prices
 * in full (no unweighable row behind the coverage minimum, which priceDish
 * counts as 0 mg) and every salty seasoning row has a weight priceDish can
 * turn into mg. Otherwise null — "only 120 mg" must never be an undercount.
 */
const SALT_ROW = /\bsalt\b/i;
// Seasonings priceDish skips from the calories but prices for sodium, each by
// a DENSITY row with a sodium figure (lib/staple-density.ts).
const SODIUM_PRICED_SEASONING = /\b(broths?|stocks?|bouillon|soy sauce|tamari|fish sauce|worcestershire|mustard|hot sauce|sriracha|olives?|capers?)\b/i;
// Salty names with no sodium figure anywhere: never priceable.
const SODIUM_UNPRICED_SEASONING = /\b(seasonings?|baking soda|baking powder|bicarbonate|miso|gochujang|bouillon cubes?|stock cubes?|oyster sauce|hoisin|teriyaki|cajun|adobo|furikake|msg)\b/i;

export function completeSodiumMg(r: FridgeRecipe): number | null {
  const ingredients = toPlausibleDish(r, "").ingredients;
  const priced = priceDish(ingredients, r.steps ?? null);
  if (!priced || priced.coverage < 1) return null;
  for (const i of ingredients) {
    if (SALT_ROW.test(i.name)) {
      const pinch = i.quantity != null && i.quantity > 0 && /\b(pinch(es)?|dash(es)?)\b/i.test(i.unit ?? "");
      if (saltRowTsp(i.quantity, i.unit) === null && !pinch) return null;
      continue;
    }
    if (SODIUM_UNPRICED_SEASONING.test(i.name)) return null;
    if (SODIUM_PRICED_SEASONING.test(i.name) && gramsOf(i.name, i.quantity, i.unit) === null) return null;
  }
  return priced.sodiumMg;
}
