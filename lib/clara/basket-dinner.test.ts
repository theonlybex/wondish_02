import test from "node:test";
import assert from "node:assert/strict";
import { basketContext, basketDinnerByName, basketDinnerNamedIn, basketDishId, basketRecipeIdOf, parseChatBasket, BASKET_TOOL, MAX_BASKET_DINNERS } from "./basket-dinner";
import { parseClaraRequestOptions } from "./request";
import { makeBasketHandler, BASKET_NOT_ALLOWED } from "./skills/basket";
import type { BuiltDish } from "./skills/dish/card";
import type { ClaraContext } from "./types";

const basket = {
  people: 2,
  dinners: [
    { id: "r1", name: "Beef taco rice", cooked: false },
    { id: "r2", name: "Lemon chicken with rice", cooked: true },
    { id: "r3", name: "Chicken", cooked: false },
  ],
};

test("a basket dish id carries the recipe id, and only a basket dish id does", () => {
  const id = basketDishId("clx123abc", "0b1f-22");
  assert.equal(id, "bsk_clx123abc_0b1f-22");
  assert.equal(basketRecipeIdOf(id), "clx123abc");
  assert.equal(basketRecipeIdOf("frg_0b1f"), null);
  assert.equal(basketRecipeIdOf("bsk_"), null);
});

test("the phone's basket is read leniently: bad dinners are dropped, a bad basket is no basket", () => {
  assert.equal(parseChatBasket(undefined), undefined);
  assert.equal(parseChatBasket({ people: 2 }), undefined);
  assert.equal(parseChatBasket({ people: 2, dinners: [] }), undefined);
  const parsed = parseChatBasket({
    people: 99,
    dinners: [
      { id: "r1", name: "  Beef\n taco   rice ", cooked: true },
      { id: "r1", name: "Twice" },
      { id: "bad id!", name: "Bad id" },
      { id: "r2", name: "" },
      { id: "r3", name: "Lentil soup", cooked: "yes" },
      "nonsense",
    ],
  });
  assert.deepEqual(parsed, { people: 2, dinners: [{ id: "r1", name: "Beef taco rice", cooked: true }, { id: "r3", name: "Lentil soup", cooked: false }] });
  const many = parseChatBasket({ people: 3, dinners: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `Dinner ${i}` })) });
  assert.equal(many?.dinners.length, MAX_BASKET_DINNERS);
  assert.equal(many?.people, 3);
});

test("the chat options carry a basket only when one was sent", () => {
  assert.equal("basket" in parseClaraRequestOptions({ surface: "ios" }), false);
  assert.equal("basket" in parseClaraRequestOptions({ surface: "ios", basket: "x" }), false);
  assert.deepEqual(parseClaraRequestOptions({ surface: "ios", basket }).basket, basket);
});

test("a dinner is found by its name, whatever the case and punctuation", () => {
  assert.equal(basketDinnerByName(basket, "beef taco rice")?.id, "r1");
  assert.equal(basketDinnerByName(basket, "Lemon Chicken, with rice.")?.id, "r2");
  // "taco rice" is part of one dinner only; "rice" is part of two.
  assert.equal(basketDinnerByName(basket, "taco rice")?.id, "r1");
  assert.equal(basketDinnerByName(basket, "rice"), undefined);
  // An exact name wins over being part of another.
  assert.equal(basketDinnerByName(basket, "chicken")?.id, "r3");
  assert.equal(basketDinnerByName(basket, "pancakes"), undefined);
  assert.equal(basketDinnerByName(basket, ""), undefined);
});

test("a message names a dinner only by its full name; the longest name wins", () => {
  assert.equal(basketDinnerNamedIn(basket, "Cook the beef taco rice tonight")?.id, "r1");
  assert.equal(basketDinnerNamedIn(basket, "help me make lemon chicken with rice")?.id, "r2");
  assert.equal(basketDinnerNamedIn(basket, "cook chicken")?.id, "r3");
  assert.equal(basketDinnerNamedIn(basket, "cook something with beef"), undefined);
});

test("the context lists the dinners in order, marks the cooked ones and names the tool", () => {
  const text = basketContext("Ana", basket);
  assert.match(text, /for 2 people/);
  assert.match(text, /1\. Beef taco rice\n2\. Lemon chicken with rice \(already cooked this week\)\n3\. Chicken/);
  assert.ok(text.includes(BASKET_TOOL));
  assert.match(text, /Never use dish_suggest for a dinner on this list/);
  const done = basketContext("Ana", { people: 1, dinners: [{ id: "r1", name: "Beef taco rice", cooked: true }] });
  assert.match(done, /for 1 person/);
  assert.match(done, /Every one of them is cooked/);
  assert.ok(!done.includes("Never use dish_suggest"));
});

const ctx = (b?: typeof basket) => ({ patientId: "p1", accountId: "a1", firstName: "Ana", isPremium: true, today: "2026-12-10", surface: "ios", disabledSkills: [], ...(b ? { basket: b } : {}) }) as ClaraContext;
const built = (recipeId: string, people: number): BuiltDish => {
  const recipe = { name: "Beef taco rice", servings: people, minutes: 25, ingredients: [], steps: ["Cook."], perServing: { calories: 500, protein: 30, carbs: 50, fat: 15, fibre: 6, sodium: 400 } };
  return {
    source: "library",
    caloriesFrom: "declared",
    recipe,
    dish: { kind: "dish", dishId: basketDishId(recipeId, "u"), name: recipe.name, minutes: 25, calories: 500, reasons: [], recipe },
    steps: { kind: "steps", dishId: basketDishId(recipeId, "u"), steps: [{ n: 1, text: "Cook.", timerMinutes: null }] },
  };
};

test("basket_dinner shows the named dinner for the basket's people, with its card and steps", async () => {
  const asked: [string, number][] = [];
  const handler = makeBasketHandler(async (_c, id, people) => {
    asked.push([id, people]);
    return built(id, people);
  });
  const result = await handler(ctx(basket), { name: "Beef Taco Rice" });
  assert.deepEqual(asked, [["r1", 2]]);
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(result.parts?.map((p) => p.kind), ["dish", "steps"]);
  const dish = (result.data as { dish: Record<string, unknown> }).dish;
  assert.equal(dish.source, "basket");
  assert.equal(dish.servings, 2);
  assert.equal("alreadyCookedThisWeek" in dish, false);
  const cooked = await handler(ctx(basket), { name: "Lemon chicken with rice" });
  assert.ok(cooked.ok && (cooked.data as { dish: Record<string, unknown> }).dish.alreadyCookedThisWeek === true);
});

test("basket_dinner refuses a name that is not on the basket, a dinner that no longer fits, and a chat with no basket", async () => {
  let calls = 0;
  const handler = makeBasketHandler(async () => {
    calls++;
    return null;
  });
  const unknown = await handler(ctx(basket), { name: "Pancakes" });
  assert.ok(!unknown.ok && unknown.reason === "NOT_FOUND" && unknown.message.includes("Beef taco rice"));
  assert.equal(calls, 0);
  const gone = await handler(ctx(basket), { name: "Beef taco rice" });
  assert.ok(!gone.ok && gone.message === BASKET_NOT_ALLOWED);
  const none = await handler(ctx(), { name: "Beef taco rice" });
  assert.ok(!none.ok && none.reason === "NOT_FOUND");
});
