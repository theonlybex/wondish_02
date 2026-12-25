import { test } from "node:test";
import assert from "node:assert/strict";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import { KITCHEN_BASICS } from "@/lib/kitchen-basics";
import { homeChecker, homeFoodMatches, homeBreak, homeRuleOn, PARSED_AT_MOST, openFoods, OPEN_EXTRA, OPEN_SEASONINGS } from "./home-rule";

const kept = { proteinKeys: ["chicken"], proteinNames: ["Boneless chicken breasts"], atHome: ["Spinach", "Roma tomatoes", "Whole milk", "Corn", "Jasmine rice"], favorites: [] };
const basics = ["olive oil", "butter", "salt"];

test("a plain food matches a named kind of it, both ways", () => {
  assert.equal(homeFoodMatches("Roma tomatoes", "tomatoes"), true);
  assert.equal(homeFoodMatches("Spinach", "chopped baby spinach"), true);
  assert.equal(homeFoodMatches("Boneless chicken breasts", "boneless skinless chicken breast"), true);
  assert.equal(homeFoodMatches("Yellow onions", "1 onion, diced"), true);
  assert.equal(homeFoodMatches("Grated parmesan", "parmesan cheese"), true);
  assert.equal(homeFoodMatches("Garlic", "2 cloves garlic, minced"), true);
});
test("a different food that shares a word is refused", () => {
  assert.equal(homeFoodMatches("Whole milk", "coconut milk"), false);
  assert.equal(homeFoodMatches("Corn", "corn tortillas"), false);
  assert.equal(homeFoodMatches("butter", "peanut butter"), false);
  assert.equal(homeFoodMatches("pepper", "red bell pepper"), false);
  assert.equal(homeFoodMatches("Boneless chicken breasts", "chicken stock"), false);
  assert.equal(homeFoodMatches("Jasmine rice", "rice vinegar"), false);
});
test("homeBreak lists what is neither at home nor open", () => {
  const ingredients = ["chicken breast", "baby spinach", "broccoli", "garlic", "soy sauce", "ground cumin", "olive oil", "lemon juice", "feta"];
  assert.deepEqual(homeBreak({ ingredients, kept, basics }), ["broccoli", "feta"]);
});
test("a basic they lack is never open", () => {
  assert.deepEqual(homeBreak({ ingredients: ["olive oil"], kept, basics: [], lacks: ["olive oil"] }), ["olive oil"]);
});
test("homeRuleOn needs the switch and a marked kitchen", () => {
  assert.equal(homeRuleOn(kept, { cookFromHome: true }), true);
  assert.equal(homeRuleOn(kept, { cookFromHome: false }), false);
  assert.equal(homeRuleOn({ ...kept, proteinNames: [], atHome: [] }, { cookFromHome: true }), false);
});

test("the open group covers stock, juices, sauces, spices and the person's basics", () => {
  const ingredients = [
    "lemon juice", "juice of 1 lime", "chicken stock", "vegetable broth", "beef bouillon cube",
    "all-purpose flour", "salt and pepper", "freshly cracked black pepper", "vegetable oil",
    "red pepper flakes", "bay leaf", "1 jalapeno, sliced", "parsley, for garnish",
  ];
  assert.deepEqual(homeBreak({ ingredients, kept, basics: ["vegetable oil"] }), []);
  for (const extra of OPEN_EXTRA) assert.ok(openFoods([]).includes(extra), extra);
});
test("the open group does not let a different food through", () => {
  const ingredients = ["red pepper", "green pepper", "almond flour", "coconut water", "apple butter", "coconut milk"];
  assert.deepEqual(homeBreak({ ingredients, kept, basics: ["butter"] }), ingredients);
});
test("meats, beans and milks that share a word stay apart", () => {
  assert.equal(homeFoodMatches("Turkey breast", "duck breast"), false);
  assert.equal(homeFoodMatches("Bacon", "turkey bacon"), false);
  assert.equal(homeFoodMatches("Green beans", "black beans"), false);
  assert.equal(homeFoodMatches("White beans", "green beans"), false);
  assert.equal(homeFoodMatches("Jasmine rice", "cauliflower rice"), false);
  assert.equal(homeFoodMatches("Salmon fillets", "salmon"), true);
  assert.equal(homeFoodMatches("Bell peppers", "red bell pepper"), true);
  assert.equal(homeFoodMatches("Feta cheese", "crumbled feta"), true);
  assert.equal(homeFoodMatches("Heavy cream", "cream cheese"), false);
});
test("an empty or garbage name", () => {
  assert.equal(homeFoodMatches("Spinach", ""), false);
  assert.equal(homeFoodMatches("Spinach", "!!! 2 cups"), false);
  assert.equal(homeFoodMatches("", "spinach"), false);
  assert.deepEqual(homeBreak({ ingredients: ["", "  ", "???", "???"], kept, basics }), ["???"]);
});

test("plural peppers are the vegetable, not the open spice", () => {
  const vegetables = ["peppers", "cherry peppers", "sliced peppers"];
  assert.deepEqual(homeBreak({ ingredients: vegetables, kept, basics: ["cayenne pepper", "crushed red pepper"] }), vegetables);
  assert.deepEqual(homeBreak({ ingredients: ["black pepper", "ground pepper", "pepper"], kept, basics }), []);
  assert.equal(homeFoodMatches("Bell peppers", "peppers"), true);
  assert.equal(homeFoodMatches("Bell peppers", "cherry peppers"), false);
  assert.equal(homeFoodMatches("Jalapeño peppers", "jalapeno peppers"), true);
});
test("an extra word on the ingredient makes it another food", () => {
  const refused: [string, string][] = [
    ["Whole milk", "chocolate milk"], ["Whole milk", "powdered milk"], ["Jasmine rice", "wild rice"],
    ["Spinach", "water spinach"], ["Corn", "candy corn"], ["Roma tomatoes", "sun-dried tomatoes"],
    ["Roma tomatoes", "dried tomatoes"], ["Roma tomatoes", "green tomatoes"], ["Ground beef", "corned beef"],
    ["Ground beef", "roast beef"], ["Bacon", "canadian bacon"], ["Bread", "banana bread"],
    ["Large eggs", "quail eggs"], ["Eggs", "quail eggs"], ["Lemons", "preserved lemons"],
    ["Coconut milk", "milk"],
  ];
  for (const [have, ingredient] of refused) assert.equal(homeFoodMatches(have, ingredient), false, `${have} <- ${ingredient}`);
});
test("the same food written another way still matches", () => {
  const matched: [string, string][] = [
    ["Spinach", "chopped baby spinach"], ["Spinach", "fresh spinach leaves"],
    ["Boneless chicken breasts", "boneless skinless chicken breast"], ["Boneless chicken breasts", "chicken breast"],
    ["Jasmine rice", "rice"], ["Jasmine rice", "cooked jasmine rice"], ["Large eggs", "2 eggs"], ["Large eggs", "egg"],
    ["Whole milk", "milk"], ["Ground beef", "lean ground beef"], ["Garlic", "2 cloves garlic, minced"],
    ["Yellow onions", "1 onion, diced"], ["Cherries", "cherries"], ["Cloves", "cloves"],
  ];
  for (const [have, ingredient] of matched) assert.equal(homeFoodMatches(have, ingredient), true, `${have} <- ${ingredient}`);
  const open = ["chicken stock", "low-sodium vegetable broth", "extra virgin olive oil", "juice of half a lemon"];
  assert.deepEqual(homeBreak({ ingredients: open, kept, basics }), []);
});
test("open foods do not cover their namesakes", () => {
  const ingredients = ["shea butter", "cocoa butter", "rose water", "tonic water", "lime leaves"];
  assert.deepEqual(homeBreak({ ingredients, kept, basics }), ingredients);
});

test("a cut, sized, counted or hot pepper is the vegetable", () => {
  const vegetables = [
    "1 pepper, diced", "chopped pepper", "sliced pepper", "1 large pepper, chopped", "hot pepper", "2 peppers",
    "1 pepper", "half a pepper", "sweet pepper", "chili pepper", "1 red pepper",
  ];
  const basics = ["cayenne pepper", "crushed red pepper"];
  assert.deepEqual(homeBreak({ ingredients: vegetables, kept, basics }), vegetables);
  assert.equal(homeFoodMatches("Bell peppers", "1 pepper, diced"), true);
});
test("pepper written as the spice stays open", () => {
  const spices = [
    "pepper", "1/4 teaspoon pepper", "½ tsp black pepper", "a pinch of black pepper", "freshly ground black pepper",
    "salt and pepper", "pepper to taste", "cayenne pepper", "crushed red pepper",
  ];
  assert.deepEqual(homeBreak({ ingredients: spices, kept, basics: ["cayenne pepper", "crushed red pepper"] }), []);
});
test("bone, skin and sea are words of their own", () => {
  assert.equal(homeFoodMatches("Chicken", "chicken bone"), false);
  assert.equal(homeFoodMatches("Chicken", "chicken skin"), false);
  assert.equal(homeFoodMatches("Sausage", "sausage skin"), false);
  assert.equal(homeFoodMatches("Cucumber", "sea cucumber"), false);
  assert.equal(homeFoodMatches("Boneless chicken breasts", "bone-in skin-on chicken breast"), true);
  assert.deepEqual(homeBreak({ ingredients: ["sea salt", "hot water"], kept, basics: [] }), []);
});

test("a lacked basic is only that food, said the same way", () => {
  const without = (key: string, ingredients: string[]) =>
    homeBreak({ ingredients, kept, basics: [], lacks: KITCHEN_BASICS.find((b) => b.key === key)!.names });
  assert.deepEqual(without("cayenne", ["pepper", "salt and pepper", "cayenne pepper"]), ["cayenne pepper"]);
  assert.deepEqual(without("red-pepper-flakes", ["pepper", "salt and pepper", "red pepper flakes"]), ["red pepper flakes"]);
  assert.deepEqual(without("basil", ["fresh basil", "dried basil"]), ["dried basil"]);
  assert.deepEqual(without("parsley", ["fresh parsley", "dried parsley"]), ["dried parsley"]);
  assert.deepEqual(without("ground-ginger", ["fresh ginger", "ginger", "ground ginger"]), ["ground ginger"]);
  assert.deepEqual(without("vegetable-oil", ["oil", "cooking oil", "vegetable oil"]), ["vegetable oil"]);
  assert.deepEqual(without("cumin", ["cumin", "ground cumin"]), ["cumin", "ground cumin"]);
});

// ─── the seasonings the prompt allows (final review, 2026-12) ───────────────

const NOTHING = { proteinKeys: [], proteinNames: [], atHome: [], favorites: [] };
const missing = (ingredients: string[], lacks?: string[]) => homeBreak({ ingredients, kept: NOTHING, basics: [], lacks });

test("every seasoning the prompt allows is open with nothing at home", () => {
  const seasonings = [
    // herbs
    "chives", "mint", "Thai basil", "sage", "tarragon", "scallions", "spring onions", "dill", "rosemary", "fresh mint leaves", "dried sage",
    // spices
    "coriander", "ground coriander", "garam masala", "cardamom", "cloves", "ground cloves", "allspice", "chili flakes", "red chilli flakes",
    "white pepper", "cumin seeds", "turmeric", "nutmeg", "bay leaf", "mustard seeds", "five spice", "Chinese five-spice powder", "za'atar",
    "sumac", "sweet paprika", "dried oregano", "dried chili flakes", "cinnamon stick",
    // sauces and condiments
    "fish sauce", "oyster sauce", "hoisin", "hoisin sauce", "Worcestershire", "Worcestershire sauce", "hot sauce", "tahini", "tamari", "teriyaki",
    "teriyaki sauce", "salsa", "mayo", "miso", "white miso paste", "harissa", "gochujang", "sambal", "sambal oelek", "barbecue sauce", "BBQ sauce",
    "mustard", "yellow mustard", "whole grain mustard",
    // the rest
    "lemon zest", "lemon wedges", "lime zest", "lime wedges", "coconut oil", "sesame oil", "vegetable oil", "white wine vinegar", "sherry vinegar",
    "vinegar", "malt vinegar", "vanilla", "vanilla extract", "baking powder", "baking soda", "honey", "crushed garlic",
  ];
  assert.deepEqual(missing(seasonings), []);
  for (const s of OPEN_SEASONINGS) assert.deepEqual(missing([s]), [], s);
});
test("the open seasonings let no other food through", () => {
  const foods = [
    "mustard greens", "bell pepper", "coconut milk", "peanut butter", "coconut", "sesame seeds", "vanilla yogurt", "orange zest", "orange juice",
    "cherry juice", "beans", "fish", "oysters", "apple sauce", "tomato paste", "fennel", "celery", "lemon curd", "mint chocolate", "dill pickles",
    "oyster mushrooms", "herring in vinegar", "chicken in broth", "miso soup", "lime leaves", "potato wedges", "honeydew", "corn", "flaxseed",
  ];
  assert.deepEqual(missing(foods), foods);
});
test("a basic they lack stays closed though the seasonings list it, under its other names too", () => {
  const without = (key: string, ingredients: string[]) => missing(ingredients, KITCHEN_BASICS.find((b) => b.key === key)!.names);
  for (const b of KITCHEN_BASICS) assert.deepEqual(missing(b.names, b.names), b.names, b.key);
  assert.deepEqual(without("red-pepper-flakes", ["chili flakes", "crushed red pepper flakes"]), ["chili flakes", "crushed red pepper flakes"]);
  assert.deepEqual(without("cumin", ["cumin seeds"]), ["cumin seeds"]);
  assert.deepEqual(without("paprika", ["sweet paprika"]), ["sweet paprika"]);
  assert.deepEqual(without("cinnamon", ["cinnamon stick"]), ["cinnamon stick"]);
  assert.deepEqual(without("italian-seasoning", ["Italian herbs"]), ["Italian herbs"]);
  assert.deepEqual(without("vegetable-oil", ["rapeseed oil"]), ["rapeseed oil"]);
});

// ─── ordinary wordings of a food that is at home (final review, 2026-12) ────

test("preparation, cooking state, harmless words and other names still mean the plain food", () => {
  const matched: [string, string][] = [
    // Preparation, mostly after a comma
    ["Large eggs", "eggs, beaten"], ["Canned tuna", "canned tuna, drained"], ["Canned tuna", "canned tuna in water, drained"],
    ["Extra-firm tofu", "tofu, cubed"], ["Extra-firm tofu", "extra-firm tofu, pressed and cut into 1-inch cubes"],
    ["Cherry tomatoes", "cherry tomatoes, halved"], ["Green beans", "green beans, trimmed"], ["Shrimp", "shrimp, peeled and deveined"],
    ["Black beans", "black beans, drained and rinsed"], ["Boneless chicken breasts", "chicken breasts, cut into strips"],
    ["Garlic", "garlic, crushed"], ["Carrots", "carrots, finely diced"], ["Ground beef", "ground beef, thawed"],
    // Cooking state
    ["Jasmine rice", "steamed rice"], ["Broccoli", "steamed broccoli"], ["Boneless chicken breasts", "grilled chicken breast"],
    ["Large eggs", "hard-boiled eggs"], ["Large eggs", "soft boiled egg"], ["Large eggs", "poached eggs"], ["Russet potatoes", "mashed potatoes"],
    ["Russet potatoes", "boiled potatoes"], ["Quinoa", "cooked quinoa"], ["Mushrooms", "sautéed mushrooms"], ["Walnuts", "toasted walnuts"],
    // Harmless words
    ["Shredded cheddar", "sharp cheddar"], ["Shredded cheddar", "sharp cheddar cheese"], ["Whole milk", "skim milk"], ["Whole milk", "low-fat milk"],
    ["Plain Greek yogurt", "nonfat Greek yogurt"], ["Rolled oats", "old-fashioned oats"], ["Rolled oats", "old-fashioned rolled oats"],
    ["Mushrooms", "button mushrooms"], ["Corn", "corn kernels"], ["Corn", "frozen corn kernels"], ["Cucumbers", "English cucumber"],
    ["Almonds", "slivered almonds"], ["Penne", "penne pasta"], ["Spaghetti", "spaghetti pasta"], ["Bananas", "ripe banana"], ["Avocados", "firm avocado"],
    ["Yellow onions", "medium onion, thinly sliced"], ["Kale", "roughly chopped kale"], ["Ground beef", "extra-lean ground beef"],
    ["Extra-firm tofu", "firm tofu"],
    // Other names
    ["Zucchini", "courgettes"], ["Shrimp", "prawns"], ["Shrimp", "raw king prawns"], ["Ground beef", "beef mince"], ["Ground beef", "minced beef"],
    ["Ground turkey", "turkey mince"], ["Corn", "sweetcorn"], ["Eggplant", "aubergine"], ["Fresh cilantro", "coriander leaves"],
    ["Fresh cilantro", "fresh coriander"], ["Green onions", "spring onions"], ["Green onions", "scallions, sliced"],
    ["Garbanzo beans", "chickpeas"], ["Garbanzo beans", "canned chickpeas, drained and rinsed"], ["Arugula", "rocket"], ["Arugula", "rocket leaves"],
  ];
  assert.deepEqual(matched.filter(([have, name]) => !homeFoodMatches(have, name)), []);
});
test("a food kept, cured or sold another way is still another food", () => {
  const refused: [string, string][] = [
    ["Salmon fillets", "smoked salmon"], ["Bell peppers", "roasted red peppers"], ["Bell peppers", "roasted peppers"], ["Cucumbers", "pickled cucumbers"],
    ["Jasmine rice", "wild rice"], ["Mushrooms", "dried mushrooms"], ["Shrimp", "dried shrimp"], ["Apples", "apples, dried"],
    ["Cherry tomatoes", "sun-dried tomatoes"], ["Roma tomatoes", "tomatoes, sun-dried"], ["Whole milk", "powdered milk"], ["Whole milk", "dried milk"],
    ["Lemons", "preserved lemons"], ["Ground beef", "corned beef"], ["Salmon fillets", "canned salmon"], ["Salmon fillets", "salmon, canned"],
    ["Canned tuna", "fresh tuna"], ["Canned tuna", "tuna fillets"], ["Canned tuna", "tuna steaks"], ["Canned tuna", "seared tuna"], ["Canned tuna", "grilled tuna"],
    ["Ground beef", "beef, cubed"], ["Ground beef", "beef cut into strips"], ["Ground chicken", "grilled chicken"], ["Ground chicken", "whole chicken"],
    ["Corn", "baby corn"], ["Green cabbage", "red cabbage"], ["Wild rice", "rice"], ["Plain Greek yogurt", "frozen yogurt"], ["White beans", "baked beans"], ["Jasmine rice", "fried rice"],
    ["Garbanzo beans", "roasted chickpeas"], ["Red lentils", "green lentils"], ["Heavy cream", "light cream"], ["Yellow onions", "scallions"],
    ["Fresh cilantro", "ground coriander"], ["Garbanzo beans", "chickpea flour"], ["Corn", "sweetcorn fritters"], ["Penne", "pasta"],
  ];
  assert.deepEqual(refused.filter(([have, name]) => homeFoodMatches(have, name)), []);
  // Dried herbs, beans and pasta are how the food is sold.
  for (const [have, name] of [["Fresh thyme", "dried thyme"], ["Black beans", "dried black beans"], ["Red lentils", "dried red lentils"], ["Spaghetti", "dried spaghetti"]]) {
    assert.equal(homeFoodMatches(have, name), true, name);
  }
});

// ─── one checker for many names (final review, 2026-12) ─────────────────────

test("a checker built once answers as homeBreak does, name by name and over a whole list", () => {
  const catalog = INGREDIENT_CATALOG.flatMap((c) => c.items);
  const names = [
    ...catalog, ...catalog.map((n) => `chopped ${n.toLowerCase()}`), ...catalog.map((n) => `smoked ${n.toLowerCase()}, drained`),
    "mustard greens", "1 pepper, diced", "salt and pepper", "", "  ", "???", "???", "chicken stock", "beef mince",
  ];
  const some = { ...kept, atHome: [...kept.atHome, "Ground beef", "Canned tuna"] };
  for (const lacks of [undefined, [], ["olive oil", "cumin", "cayenne pepper"]]) {
    const check = homeChecker({ kept: some, basics, lacks });
    assert.deepEqual(check(names), homeBreak({ ingredients: names, kept: some, basics, lacks }));
    for (const n of names) assert.deepEqual(check([n]), homeBreak({ ingredients: [n], kept: some, basics, lacks }), n);
  }
});
test("names are remembered in a bounded way, and the answers survive its emptying", () => {
  const check = homeChecker({ kept, basics });
  for (let i = 0; i <= PARSED_AT_MOST; i++) homeFoodMatches("Spinach", `food number${i}x`);
  assert.deepEqual(check(["baby spinach", "broccoli"]), ["broccoli"]);
  assert.equal(homeFoodMatches("Spinach", "chopped baby spinach"), true);
});

test("tomato sauces and capers are open; tomatoes, tomato paste and pickles are not", () => {
  assert.deepEqual(missing(["tomato sauce", "canned tomato sauce", "marinara", "marinara sauce", "passata", "tomato passata", "capers", "capers, drained"]), []);
  const foods = ["tomatoes", "canned tomatoes", "diced tomatoes", "crushed tomatoes", "tomato paste", "tomato soup", "tomato juice", "sun-dried tomatoes", "pickles", "gherkins"];
  assert.deepEqual(missing(foods), foods);
});

test("a bare dry means dried, and patted dry does not", () => {
  const refused: [string, string][] = [
    ["Mushrooms", "mushrooms, dry"], ["Whole milk", "milk, dry"], ["Shrimp", "shrimp, dry"], ["Large eggs", "eggs, dry"],
    ["Apples", "apples, dry"], ["Corn", "corn, dry"], ["Salmon fillets", "salmon, dry"], ["Whole milk", "dry milk"],
  ];
  assert.deepEqual(refused.filter(([have, name]) => homeFoodMatches(have, name)), []);
  const matched: [string, string][] = [
    ["Boneless chicken breasts", "chicken breast, patted dry"], ["Shrimp", "shrimp, peeled and patted dry"], ["Black beans", "black beans, dry"],
    ["Red lentils", "lentils, dry"], ["Spaghetti", "spaghetti, dry"], ["Jasmine rice", "rice, dry"], ["Quinoa", "quinoa, dry"], ["Rolled oats", "dry oats"],
  ];
  assert.deepEqual(matched.filter(([have, name]) => !homeFoodMatches(have, name)), []);
  // The dried herb they lack stays closed when it is called dry.
  assert.deepEqual(missing(["dry basil", "fresh basil"], ["basil", "dried basil"]), ["dry basil"]);
});
