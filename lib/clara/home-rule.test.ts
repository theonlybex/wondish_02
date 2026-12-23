import { test } from "node:test";
import assert from "node:assert/strict";
import { homeFoodMatches, homeBreak, homeRuleOn, openFoods, OPEN_EXTRA } from "./home-rule";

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
