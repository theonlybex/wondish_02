// With cooking from home on, a dish may only need what the person marked at home
// plus a small open group. This says which of a dish's ingredients break that.
// It is stricter than foodMatches on purpose: a food wrongly counted as at home
// sends someone to cook with something they do not have, so doubt means no.
// Pure: no database, no model client.
import { singularize } from "@/lib/diet-match";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import type { DishRules } from "./dish-rules";
import type { KeptFoods } from "./kept-foods";

export const OPEN_CATEGORY_KEYS = ["aromatics", "oils", "sauces", "spices"] as const;

export const OPEN_EXTRA: readonly string[] = [
  "salt", "pepper", "black pepper", "water", "lemon", "lemon juice", "lime", "lime juice",
  "stock", "broth", "bouillon", "flour", "sugar", "cornstarch",
];

// The rest of what the prompt lets the model use (./skills/dish/prompt.ts): herbs, spices, sauces,
// condiments, oils and vinegar. No vegetable, fruit, grain, dairy food, nut or protein belongs here.
export const OPEN_SEASONINGS: readonly string[] = [
  // Herbs
  "herbs", "mixed herbs", "basil", "Thai basil", "chives", "cilantro", "dill", "lemongrass", "marjoram", "mint", "oregano",
  "parsley", "rosemary", "sage", "tarragon", "thyme",
  // Spices
  "allspice", "bay leaf", "caraway seeds", "cardamom", "cardamom pods", "cayenne", "celery salt", "celery seeds", "cinnamon",
  "cloves", "coriander", "cumin", "fennel seeds", "fenugreek", "Chinese five spice", "Chinese five spice powder", "garam masala", "garlic salt",
  "ginger", "gochugaru", "mustard powder", "mustard seeds", "nutmeg", "paprika", "saffron", "star anise", "sumac", "turmeric",
  "white pepper", "za'atar", "zaatar", "Cajun seasoning", "Italian seasoning", "Old Bay seasoning", "taco seasoning",
  // Sauces and condiments
  "tomato sauce", "marinara", "marinara sauce", "passata", "tomato passata", "capers", "barbecue sauce", "BBQ sauce", "buffalo sauce", "chili garlic sauce", "chili sauce", "coconut aminos", "dark soy sauce",
  "fish sauce", "garlic paste", "ginger paste", "gochujang", "harissa", "harissa paste", "hoisin", "hoisin sauce", "horseradish",
  "hot sauce", "light soy sauce", "mayo", "mirin", "miso", "miso paste", "mustard", "honey mustard", "oyster sauce", "ponzu",
  "salsa", "sambal", "sambal oelek", "steak sauce", "sweet chili sauce", "Tabasco", "tahini", "tamari", "teriyaki",
  "teriyaki sauce", "wasabi", "Worcestershire", "Worcestershire sauce",
  // Oils and vinegar ("vinegar" is any vinegar, see ANY_KIND)
  "oil", "cooking spray", "chili oil", "coconut oil", "corn oil", "grapeseed oil", "neutral oil", "peanut oil", "sesame oil",
  "sunflower oil", "vegetable oil", "vinegar",
  // Citrus, for its juice, zest or a wedge
  "lemon zest", "lemon peel", "lemon wedges", "lime zest", "lime peel", "lime wedges",
  // Baking and sweetening
  "baking powder", "baking soda", "honey", "molasses", "powdered sugar", "vanilla",
];

export function openFoods(basics: readonly string[]): string[] {
  const keys: readonly string[] = OPEN_CATEGORY_KEYS;
  const catalog = INGREDIENT_CATALOG.filter((c) => keys.includes(c.key)).flatMap((c) => c.items);
  return [...catalog, ...OPEN_EXTRA, ...OPEN_SEASONINGS, ...basics];
}

// Two names for one food: written the second way before anything is compared.
const SYNONYMS: readonly [RegExp, string][] = [
  [/\bdry\b/g, "dried"],
  [/\bcourgettes?\b/g, "zucchini"],
  [/\b(?:king |tiger )?prawns?\b/g, "shrimp"],
  [/\b(beef|pork|lamb|veal|turkey|chicken) mince\b/g, "ground $1"],
  [/\bsweet ?corn\b/g, "corn"],
  [/\baubergines?\b/g, "eggplant"],
  [/\b(?:coriander lea(?:f|ves)|fresh coriander(?! seed))\b/g, "cilantro"],
  [/\bchick ?peas?\b/g, "garbanzo beans"],
  [/\brocket\b/g, "arugula"],
  [/\b(?:red )?chill?[ie] flakes\b/g, "red pepper flakes"],
  [/\b(cumin|coriander) seeds?\b/g, "$1"],
  [/\bcinnamon sticks?\b/g, "cinnamon"],
  [/\b(?:scallions?|(?:spring|salad) onions?)\b/g, "green onion"],
  [/\bitalian herbs?\b/g, "italian seasoning"],
  [/\brapeseed oil\b/g, "canola oil"],
];

// Words that say nothing new about this one food, though they do about others.
const LOW_FAT = ["skim", "skimmed", "semi", "fat", "nonfat", "full", "reduced", "free"];
const SAME_FOOD: Record<string, readonly string[]> = {
  almond: ["slivered"],
  cheddar: ["sharp", "mild", "mature"],
  cucumber: ["english", "persian"],
  milk: [...LOW_FAT, "light"],
  mushroom: ["button"],
  oat: ["old", "fashioned"],
  yogurt: LOW_FAT,
  flake: ["crushed", "hot"],
  garlic: ["crushed", "pressed", "granulated"],
  paprika: ["sweet", "hot", "hungarian"],
  salt: ["flaky", "coarse", "fine", "himalayan", "pink"],
};

// Words that say how much, or how it is prepared or served, not which food it is.
const DROPPED = new Set([
  "cup", "tbsp", "tablespoon", "tsp", "teaspoon", "g", "gram", "kg", "ml", "l", "liter", "oz", "ounce",
  "lb", "pound", "pinch", "dash", "handful", "can", "bunch", "slice", "piece", "sprig", "stalk", "head", "cube",
  "fresh", "freshly", "dried", "chopped", "diced", "minced", "sliced", "grated", "shredded", "crumbled",
  "cracked", "ground", "peeled", "finely", "thinly", "roughly", "whole", "grain", "large", "small", "medium",
  "baby", "boneless", "skinless", "in", "on", "raw", "cooked", "frozen", "canned", "tinned",
  "ripe", "extra", "virgin", "unsalted", "low", "sodium", "organic", "roma", "cherry", "yellow", "red",
  "white", "green", "jasmine", "basmati", "yukon", "gold", "russet", "clove", "leaf", "floret",
  "for", "garnish", "serving", "to", "taste", "optional", "of", "and", "the", "a",
  // Done to the food in the kitchen. Not "smoked", "roasted", "baked", "fried" or "pickled": those name other foods.
  "beaten", "whisked", "cubed", "halved", "quartered", "trimmed", "drained", "rinsed", "washed", "deveined", "seeded",
  "deseeded", "cored", "pitted", "stemmed", "torn", "julienned", "thawed", "defrosted", "coarsely", "lightly",
  "steamed", "grilled", "boiled", "poached", "sauteed", "mashed",
]);

// Only after a comma are these what the cook does: "tofu, pressed".
const DONE_AFTER_COMMA = /\b(?:crushed|pressed|flaked|packed|separated|divided|softened|warmed|cooled|chilled|squeezed|patted dry)\b/g;

// Extra words an ingredient may carry and still be the food at home. Any other
// extra word ("powdered", "preserved", "wild") is taken to make it another food.
const HARMLESS = new Set([
  "all", "purpose", "kosher", "table", "plain", "lean", "salted", "melted", "softened", "toasted",
  "cooking", "tap", "boiling", "warm", "cold", "firm",
]);

// "pepper" is the spice only when nothing but these words surrounds it. A cut, a size, a colour or a
// bare count means the vegetable.
const MEASURES = new Set(["tsp", "teaspoon", "tbsp", "tablespoon", "pinch", "dash", "g", "gram"]);
const SPICE_WORDS = new Set([
  ...MEASURES, "black", "white", "ground", "cracked", "freshly", "coarse", "coarsely", "fine", "finely",
  "salt", "kosher", "and", "to", "taste", "for", "seasoning", "serving", "optional",
]);

/** `words` are the name's words without the numbers; `counted` says it had one. */
function writtenAsSpice(words: string[], counted: boolean): boolean {
  const measured = words.some((w) => MEASURES.has(singularize(w)));
  if (counted && !measured) return false;
  // "cayenne pepper" and "crushed red pepper" are jars too.
  const jar = words.includes("cayenne") || words.includes("crushed");
  return words.every(
    (w) =>
      w === "pepper" ||
      SPICE_WORDS.has(singularize(w)) ||
      (measured && (w === "a" || w === "of")) ||
      (jar && (w === "cayenne" || w === "crushed" || w === "red")),
  );
}

// Kept off the more specific side too: "coconut milk" at home is not "milk".
const CHANGES_THE_FOOD = new Set([
  "coconut", "almond", "oat", "soy", "peanut", "cashew", "apple", "goat", "condensed", "evaporated", "ice",
  "bell", "sweet", "black", "rice", "cauliflower", "corn", "tomato", "chicken", "beef", "pork", "turkey",
  "vegetable", "fish", "cream", "sour", "wild",
]);

// Words dropped everywhere else that do tell one bean, pepper or tomato from another.
const TELLS_APART: Record<string, readonly string[]> = {
  bean: ["red", "white", "green", "yellow"],
  pepper: ["red", "white", "green", "yellow", "cherry"],
  tomato: ["red", "white", "green", "yellow", "dried"],
  onion: ["green"],
  lentil: ["red", "green"],
  cabbage: ["red", "green"],
  corn: ["baby"],
  yogurt: ["frozen"],
};

// Dried, these are the same food; any other dried food is not the fresh one.
const SAME_WHEN_DRIED = new Set([
  "basil", "bay", "chive", "cilantro", "dill", "herb", "marjoram", "mint", "oregano", "parsley", "rosemary", "sage",
  "tarragon", "thyme", "garlic", "ginger", "onion", "shallot", "turmeric", "mustard", "flake", "seed", "peel", "zest",
  "bean", "lentil", "spaghetti", "penne", "pasta", "rice", "quinoa", "couscous", "barley", "oat",
]);

// Out of a can and off the fish counter are two foods.
const SEAFOOD = new Set(["salmon", "tuna", "sardine", "mackerel", "trout", "anchovy", "crab", "clam", "oyster", "mussel", "shrimp"]);
const CANNED = ["can", "canned", "tinned"];
const FROM_THE_COUNTER = ["fresh", "raw", "frozen", "fillet", "skinless", "grilled", "poached", "steamed", "boiled", "sauteed", "seared"];

// Ground meat answers "beef", and never beef that is cut, whole or cooked in one piece.
const MEATS = new Set(["beef", "pork", "lamb", "veal", "turkey", "chicken"]);
const GROUND = ["ground", "minced"];
const IN_PIECES = [
  "cubed", "cube", "diced", "sliced", "slice", "shredded", "halved", "quartered", "trimmed", "piece", "whole", "boneless",
  "skinless", "fillet", "grilled", "poached", "boiled", "steamed", "sauteed", ...CANNED,
];

const PASTAS = new Set(["penne", "spaghetti"]);

// Some foods are named by a word that only describes others.
const ALSO_A_FOOD = new Set(["cherry", "clove"]);

// Here the leaf is not the plant's usual food: lime leaves are not limes.
const LEAF_IS_THE_FOOD = new Set(["lime", "lemon", "curry", "fig", "grape", "banana"]);

// Stock, broth and vinegar are open whatever they are made from.
const ANY_KIND = new Set(["stock", "broth", "bouillon", "vinegar"]);

const CHEESES = new Set(["parmesan", "cheddar", "mozzarella", "feta"]);

interface Food {
  head: string;
  modifiers: Set<string>;
  spice: boolean;
  /** Something kept in or served with the head ("herring in vinegar"). */
  within: boolean;
  /** Seafood out of a can, or fresh; a ground meat, or one in pieces. Unsaid when the name does not tell. */
  form: "canned" | "counter" | "ground" | "pieces" | null;
}

function formOf(head: string, all: readonly string[]): Food["form"] {
  const says = (words: readonly string[]) => words.some((w) => all.includes(w));
  if (SEAFOOD.has(head)) return says(CANNED) ? "canned" : says(FROM_THE_COUNTER) ? "counter" : null;
  if (MEATS.has(head)) return says(GROUND) ? "ground" : says(IN_PIECES) ? "pieces" : null;
  return null;
}

/** Can a food at home in the form `have` be the one asked for as `asked`? */
function sameForm(have: Food["form"], asked: Food["form"]): boolean {
  if (have === "canned") return asked !== "counter";
  if (have === "ground") return asked !== "pieces";
  return asked !== "canned";
}

/** The most names remembered at once. */
export const PARSED_AT_MOST = 5_000;
const parsed = new Map<string, Food | null>();

/** foodNamed, remembered: the same few hundred names are compared thousands of times. Never change what it returns. */
function parse(name: string): Food | null {
  const known = parsed.get(name);
  if (known !== undefined) return known;
  const food = foodNamed(name);
  if (parsed.size >= PARSED_AT_MOST) parsed.clear();
  parsed.set(name, food);
  return food;
}

/** The food a name means: its last word (the head) and the words before it. */
function foodNamed(name: string): Food | null {
  let plain = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/,[\s\S]*$/, (tail) => (/\bpepper/.test(name.toLowerCase()) ? tail : tail.replace(DONE_AFTER_COMMA, " ")))
    .replace(/\bcut (?:in|into) [^,]*/g, "cubed ")
    .replace(/\btuna (?:packed )?in (?:spring )?(?:water|brine|(?:olive |sunflower )?oil)\b/g, "canned tuna")
    .replace(/\b(?:hard|soft)[- ]boiled\b/g, "boiled")
    .replace(/\b(?:bone[- ]in|skin[- ]on)\b/g, " ")
    .replace(/\b(?:sea salt|hot water)\b/g, (m) => m.split(" ")[1])
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\bjuice (?:and zest )?of (?:(?:a|an|one|half|\d+) )*(\p{L}+)/u, "$1 juice");
  for (const [said, food] of SYNONYMS) plain = plain.replace(said, food);
  const split = plain.split(" ").filter(Boolean);
  const raw = split.filter((w) => !/^\p{N}/u.test(w));
  // "mustard greens" are a food of their own, not green mustard.
  const all = raw.map((w) => (w === "leaves" ? "leaf" : w === "greens" ? w : singularize(w)));
  const isLeafFood = (i: number) => all[i] === "leaf" && LEAF_IS_THE_FOOD.has(all[i - 1]);
  // "cherry" is a size of tomato and nothing else: cherry juice is not juice.
  const isCherry = (t: string) => t === "cherry" && !all.includes("tomato");
  let words = all.filter((t, i) => !DROPPED.has(t) || isLeafFood(i) || isCherry(t));
  if (words.length === 0) words = all.filter((t) => ALSO_A_FOOD.has(t)).slice(-1);
  // "parmesan cheese", "salmon fillet" and "jalapeno pepper" mean the word before.
  const last = words[words.length - 1];
  const before = words[words.length - 2];
  if (
    words.length > 1 &&
    (last === "fillet" ||
      (last === "kernel" && before === "corn") ||
      (last === "pasta" && PASTAS.has(before)) ||
      (last === "cheese" && CHEESES.has(before)) ||
      (last === "pepper" && before === "jalapeno"))
  ) {
    words.pop();
  }
  const head = words.pop();
  if (head === undefined) return null;
  const modifiers = new Set(words);
  for (const t of SAME_FOOD[head] ?? []) modifiers.delete(t);
  // A bell pepper is one food in every colour.
  if (!(head === "pepper" && modifiers.has("bell"))) {
    for (const t of all) if (t !== head && TELLS_APART[head]?.includes(t)) modifiers.add(t);
  }
  if (all.includes("dried") && !SAME_WHEN_DRIED.has(head)) modifiers.add("dried");
  if (head === "pepper") modifiers.delete("salt"); // "salt and pepper"
  const within = raw.slice(1).some((w) => w === "in" || w === "with");
  return { head, modifiers, spice: writtenAsSpice(raw, raw.length < split.length), within, form: formOf(head, all) };
}

/** Is `ingredient` the food `have`? `have` may be more specific, `ingredient` may not. */
export function homeFoodMatches(have: string, ingredient: string): boolean {
  const a = parse(have);
  const b = parse(ingredient);
  return a !== null && b !== null && sameFood(a, b);
}

function sameFood(a: Food, b: Food): boolean {
  if (a.head !== b.head) return false;
  if (!sameForm(a.form, b.form)) return false;
  if (a.modifiers.size === 0 && ANY_KIND.has(a.head)) return !b.within;
  // A pepper vegetable is never answered by a spice; unnamed, it means a bell pepper.
  if (b.head === "pepper" && !b.spice) {
    if (a.spice) return false;
    if (b.modifiers.size === 0) return a.modifiers.has("bell");
  }
  if ([...a.modifiers].some((t) => CHANGES_THE_FOOD.has(t) && !b.modifiers.has(t))) return false;
  return [...b.modifiers].every((t) => a.modifiers.has(t) || HARMLESS.has(t));
}

export function homeRuleOn(kept: KeptFoods, rules: Pick<DishRules, "cookFromHome">): boolean {
  return rules.cookFromHome && (kept.proteinNames.length > 0 || kept.atHome.length > 0);
}

const DRY = /\b(dried|dry|ground)\b/i;
const FRESH = /\bfresh\b/i;

// Much stricter than homeFoodMatches: unticking one basic must not take away its neighbours
// ("cayenne pepper" is not "pepper", "ground ginger" is not ginger, fresh basil is not the jar).
function isLacked(lack: string, name: string): boolean {
  if (DRY.test(lack) && !DRY.test(name)) return false;
  if (FRESH.test(lack) ? DRY.test(name) : FRESH.test(name)) return false;
  return homeFoodMatches(lack, name) && homeFoodMatches(name, lack);
}

interface Home { kept: KeptFoods; basics: readonly string[]; lacks?: readonly string[] }

/**
 * Asks which names are neither at home nor open, in the order given. The foods are read once,
 * here, so build one checker for a loop over many dishes or names.
 */
export function homeChecker(home: Home): (ingredients: readonly string[]) => string[] {
  const read = (names: readonly string[]) => names.map(parse).filter((f): f is Food => f !== null);
  const atHome = read([...home.kept.proteinNames, ...home.kept.atHome]);
  const open = read(openFoods(home.basics));
  const isMissing = (name: string): boolean => {
    if (!name.trim()) return false;
    const food = parse(name);
    if (!food) return true;
    if (atHome.some((have) => sameFood(have, food))) return false;
    if (home.lacks?.some((lack) => isLacked(lack, name))) return true;
    return !open.some((have) => sameFood(have, food));
  };
  return (ingredients) => [...new Set(ingredients.filter(isMissing))];
}

/** One list of ingredients against one kitchen (homeChecker). */
export function homeBreak(a: Home & { ingredients: readonly string[] }): string[] {
  return homeChecker(a)(a.ingredients);
}
