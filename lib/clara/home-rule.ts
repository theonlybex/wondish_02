// With cooking from home on, a dish may only need what the person marked at home
// plus a small open group. This says which of a dish's ingredients break that.
// It is stricter than foodMatches on purpose: a food wrongly counted as at home
// sends someone to cook with something they do not have, so doubt means no.
// Pure: no database, no model client.
import { ingredientTokens } from "@/lib/basket-match";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import type { DishRules } from "./dish-rules";
import type { KeptFoods } from "./kept-foods";

export const OPEN_CATEGORY_KEYS = ["aromatics", "oils", "sauces", "spices"] as const;

export const OPEN_EXTRA: readonly string[] = [
  "salt", "pepper", "black pepper", "water", "lemon", "lemon juice", "lime", "lime juice",
  "stock", "broth", "bouillon", "flour", "sugar", "cornstarch",
];

export function openFoods(basics: readonly string[]): string[] {
  const keys: readonly string[] = OPEN_CATEGORY_KEYS;
  const catalog = INGREDIENT_CATALOG.filter((c) => keys.includes(c.key)).flatMap((c) => c.items);
  return [...catalog, ...OPEN_EXTRA, ...basics];
}

// Words that say how much, or how it is prepared or served, not which food it is.
const DROPPED = new Set([
  "cup", "tbsp", "tablespoon", "tsp", "teaspoon", "g", "gram", "kg", "ml", "l", "liter", "oz", "ounce",
  "lb", "pound", "pinch", "dash", "handful", "can", "bunch", "slice", "piece", "sprig", "stalk", "head", "cube",
  "fresh", "freshly", "dried", "chopped", "diced", "minced", "sliced", "grated", "shredded", "crumbled",
  "cracked", "ground", "peeled", "finely", "thinly", "roughly", "whole", "large", "small", "medium", "baby",
  "boneless", "skinless", "raw", "cooked", "frozen", "canned", "extra", "virgin", "unsalted", "low", "sodium",
  "organic", "roma", "cherry", "yellow", "red", "white", "green", "jasmine", "basmati", "yukon", "gold", "russet",
  "clove", "for", "garnish", "serving", "to", "taste", "optional",
]);

// A modifier from this list makes it another food: coconut milk is not milk.
const CHANGES_THE_FOOD = new Set([
  "coconut", "almond", "oat", "soy", "peanut", "cashew", "apple", "goat", "condensed", "evaporated", "ice",
  "bell", "sweet", "black", "rice", "cauliflower", "corn", "tomato", "chicken", "beef", "pork", "turkey",
  "vegetable", "fish", "cream", "sour",
]);

// Colours are dropped everywhere else, but they tell beans and peppers apart.
const COLOURS = new Set(["red", "white", "green", "yellow"]);

// Stock and broth are open whatever they are made from.
const ANY_KIND = new Set(["stock", "broth", "bouillon"]);

const CHEESES = new Set(["parmesan", "cheddar", "mozzarella", "feta"]);

/** The food a name means: its last word (the head) and the words before it. */
function parse(name: string): { head: string; modifiers: Set<string> } | null {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "");
  const all = [...ingredientTokens(plain)].filter((t) => !/^\d/.test(t));
  const words = all.filter((t) => !DROPPED.has(t));
  const last = () => words[words.length - 1];
  const before = () => words[words.length - 2];
  // "parmesan cheese", "salmon fillet" and "jalapeno pepper" mean the word before.
  if (
    words.length > 1 &&
    (last() === "fillet" ||
      (last() === "cheese" && CHEESES.has(before())) ||
      (last() === "pepper" && before() === "jalapeno"))
  ) {
    words.pop();
  }
  const head = words.pop();
  if (head === undefined) return null;
  const modifiers = new Set(words);
  if (head === "bean" || (head === "pepper" && !modifiers.has("bell"))) {
    // The colours are gone from the words by now, so read them from the name.
    for (const w of plain.toLowerCase().split(/[^a-z]+/)) if (COLOURS.has(w)) modifiers.add(w);
  }
  if (head === "pepper") modifiers.delete("salt"); // "salt and pepper"
  return { head, modifiers };
}

const within = (a: Set<string>, b: Set<string>) => [...a].every((t) => b.has(t));

/** Is `ingredient` the food `have`, allowing one side to be more specific? */
export function homeFoodMatches(have: string, ingredient: string): boolean {
  const a = parse(have);
  const b = parse(ingredient);
  if (!a || !b || a.head !== b.head) return false;
  if (a.modifiers.size === 0 && ANY_KIND.has(a.head)) return true;
  const changes = (from: Set<string>, other: Set<string>) =>
    [...from].some((t) => CHANGES_THE_FOOD.has(t) && !other.has(t));
  if (changes(a.modifiers, b.modifiers) || changes(b.modifiers, a.modifiers)) return false;
  // A plain "pepper" is the spice, never a "red pepper".
  if (a.head === "bean" || a.head === "pepper") {
    return within(a.modifiers, b.modifiers) && within(b.modifiers, a.modifiers);
  }
  return within(a.modifiers, b.modifiers) || within(b.modifiers, a.modifiers);
}

export function homeRuleOn(kept: KeptFoods, rules: Pick<DishRules, "cookFromHome">): boolean {
  return rules.cookFromHome && (kept.proteinNames.length > 0 || kept.atHome.length > 0);
}

/** Ingredient names that are neither at home nor open, in the dish's order. */
export function homeBreak(a: {
  ingredients: readonly string[];
  kept: KeptFoods;
  basics: readonly string[];
  lacks?: readonly string[];
}): string[] {
  const home = [...a.kept.proteinNames, ...a.kept.atHome];
  const open = openFoods(a.basics);
  const breaks = a.ingredients.filter((name) => {
    if (!name.trim()) return false;
    if (home.some((have) => homeFoodMatches(have, name))) return false;
    if (a.lacks?.some((lack) => homeFoodMatches(lack, name))) return true;
    return !open.some((have) => homeFoodMatches(have, name));
  });
  return [...new Set(breaks)];
}
