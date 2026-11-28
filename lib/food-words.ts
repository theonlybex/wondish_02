// Food words that more than one check reads, written once.
//
// Several checks each used to carry their own copy of "which words are a fish", "which words are
// a pasta" and so on, and the copies drifted apart (the calorie bugs of 2026-11 came from exactly
// that). Each list here is the part those copies AGREED on. A check that needs more words adds
// them where it is used, next to a note saying so: `wordsRe("i", FISH_WORDS, "pollock|sole")`.
//
// Adding a word here adds it to every check that uses the list, so look at the users first.
// Each list is a regex alternation ("a|b|c"), not an array, because the entries carry their own
// plurals ("sardines?").
//
// Pure: no imports.

/**
 * Fish by name. Shellfish are not here: the checks disagree on them.
 * Used by: the "fish" word in a dish name (lib/dish-plausibility.ts), the seafood protein type
 * of the planner (lib/meal-plan.ts), the fish allergen group of an example food
 * (lib/clara/level-steer.ts).
 */
export const FISH_WORDS = "fish|salmon|tuna|cod|tilapia|halibut|haddock|catfish|trout|sardines?|mackerel";

/**
 * Meat, poultry and fish that make a dish a savoury main: not something to build a breakfast on.
 * Used by: the two breakfast checks in lib/dish-plausibility.ts.
 */
export const SAVOURY_MAIN_WORDS =
  "ground beef|beef|steaks?|sirloin|lamb|veal|pork|salmon|tuna|cod|tilapia|halibut|shrimps?|prawns?|chickens?|turkeys?|mince";

/**
 * Pasta by name and by the common shapes.
 * Used by: the starch family of a dish (lib/clara/dish-judge.ts), the planner's carb base
 * (lib/meal-plan.ts), the exchange families (lib/clara/exchange.ts), the "pasta" word in a dish
 * name (lib/dish-plausibility.ts).
 */
export const PASTA_WORDS = "pasta|spaghetti|penne|noodles?|macaroni|orzo";

/**
 * The whole grains every check counts as a grain. Rice, oats, couscous, polenta and millet are
 * not here: the checks disagree on them.
 * Used by: the same four as PASTA_WORDS.
 */
export const WHOLE_GRAIN_WORDS = "quinoa|barley|bulgur|farro";

/**
 * Lentils and chickpeas. "beans" is not here: every check that reads it has its own list of
 * beans that are not a pulse (green beans, coffee beans).
 * Used by: the dry pulse with no time to cook (lib/clara/dish-judge.ts), the planner's legume
 * protein type (lib/meal-plan.ts), the "legume" word in a dish name (lib/dish-plausibility.ts).
 */
export const PULSE_WORDS = "lentils?|chickpeas?|garbanzos?";

/** A whole-word test over the given alternations: `\b(a|b|c)\b`. Use it only for yes/no tests: the order of the words is not kept stable. */
export function wordsRe(flags: string, ...alternations: string[]): RegExp {
  return new RegExp(`\\b(${alternations.join("|")})\\b`, flags);
}
