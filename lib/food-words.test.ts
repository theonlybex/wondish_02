import { test } from "node:test";
import assert from "node:assert/strict";
import { FISH_WORDS, PASTA_WORDS, PULSE_WORDS, SAVOURY_MAIN_WORDS, WHOLE_GRAIN_WORDS, wordsRe } from "./food-words";
import { starchFamily, undercookedPulse } from "./clara/dish-judge";
import { familyOf } from "./clara/exchange";
import { exampleAllergenGroups } from "./clara/level-steer";
import { categoryWithNoMember } from "./dish-plausibility";

// The shared lists are read by several checks at once. A word added or removed here changes all of
// them, so the lists are pinned: change this test only together with a look at every user.
test("the shared food word lists are the words the checks agreed on when they were merged", () => {
  assert.equal(FISH_WORDS, "fish|salmon|tuna|cod|tilapia|halibut|haddock|catfish|trout|sardines?|mackerel");
  assert.equal(SAVOURY_MAIN_WORDS, "ground beef|beef|steaks?|sirloin|lamb|veal|pork|salmon|tuna|cod|tilapia|halibut|shrimps?|prawns?|chickens?|turkeys?|mince");
  assert.equal(PASTA_WORDS, "pasta|spaghetti|penne|noodles?|macaroni|orzo");
  assert.equal(WHOLE_GRAIN_WORDS, "quinoa|barley|bulgur|farro");
  assert.equal(PULSE_WORDS, "lentils?|chickpeas?|garbanzos?");
});

test("wordsRe is a whole-word test over every alternation it is given", () => {
  const re = wordsRe("i", PULSE_WORDS, "split peas|beans?");
  assert.equal(re.source, String.raw`\b(lentils?|chickpeas?|garbanzos?|split peas|beans?)\b`);
  assert.equal(re.flags, "i");
  for (const yes of ["Red lentils", "CHICKPEAS", "garbanzo", "split peas", "black beans"]) assert.ok(re.test(yes), yes);
  for (const no of ["lentilsoup", "beanie", "peas"]) assert.ok(!re.test(no), no);
  assert.ok(!wordsRe("", FISH_WORDS).test("Salmon"), "no flag: case matters");
});

// Where the checks differ they still differ: each of these was true before the lists were shared.
test("each check keeps the words that are its own", () => {
  // Couscous: a grain for the dish judge and the exchanges.
  assert.equal(starchFamily("couscous"), "grain");
  assert.equal(familyOf("couscous")?.key, "grains");
  // Rice: its own starch for the judge, a grain for the exchanges.
  assert.equal(starchFamily("jasmine rice"), "rice");
  assert.equal(familyOf("jasmine rice")?.key, "grains");
  // Lasagne is a pasta only for the judge; linguine only for the exchanges; millet is no starch for the judge.
  assert.equal(starchFamily("lasagne"), "pasta");
  assert.equal(familyOf("lasagne"), null);
  assert.equal(familyOf("linguine")?.key, "pasta");
  assert.equal(starchFamily("linguine"), null);
  assert.equal(starchFamily("millet"), null);
  assert.equal(familyOf("millet")?.key, "grains");
  // Pollock and sole are fish for a dish name, not for the example allergen groups.
  assert.equal(categoryWithNoMember("fish stew", ["Pollock fillets"]), null);
  assert.deepEqual(exampleAllergenGroups("pollock"), []);
  assert.deepEqual(exampleAllergenGroups("anchovies"), ["BIG9-FISH"]);
  assert.deepEqual(exampleAllergenGroups("salmon"), ["BIG9-FISH"]);
  // Split peas are a dry pulse for the judge.
  assert.equal(undercookedPulse(["split peas"], 10), "split peas");
  assert.equal(undercookedPulse(["garbanzos"], 10), "garbanzos");
});
