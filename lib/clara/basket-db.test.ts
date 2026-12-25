// The basket's "Buy these, cook more" against a small in-memory Prisma: the diet
// filter, the rules and the library ranking are the real ones.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { NO_EDITS, DEFAULT_SETTINGS } from "./basket";

const PEANUT = "BIG9-PEANUT";
const FOODS = ["Jasmine rice", "Kale", "Carrots", "Celery", "Zucchini", "Spinach", "Asparagus"];

const dinner = (id: string, name: string, ...foods: string[]) => ({
  id, name, steps: ["Cook everything together until tender.", "Serve warm."], calories: 400, protein: 12, carbs: 60, fat: 7, fiber: 6, sodium: null,
  prepTime: 10, cookTime: 20, servings: 2,
  ingredients: ["jasmine rice", ...foods].map((f) => ({ quantity: 100, unit: "g", ingredient: { id: f, name: f, unit: "g", allergenGroups: f === "peanut butter" ? [PEANUT] : [] } })),
});
const LIBRARY = [
  dinner("kale", "Kale Rice", "kale"),
  dinner("carrot", "Carrot Rice", "carrots"),
  dinner("celery", "Celery Rice", "celery"),
  // Not for this person: an allergen they have, and a food their own rule rules out.
  dinner("peanut", "Zucchini Peanut Rice", "zucchini", "peanut butter"),
  dinner("spinach", "Spinach Rice", "spinach"),
  // Two foods short, one of them ruled out: the asparagus must not be offered for it.
  dinner("both", "Spinach Asparagus Rice", "spinach", "asparagus"),
];

let claraRules: unknown = null;
let atHome: string[] = ["Jasmine rice"];
let poolReads = 0;
const none = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null };
const fakePrisma = {
  patient: {
    ...none,
    findFirst: async () => ({
      id: "p1", mealType: null,
      foodAllergies: [{ food: { name: "Peanuts", bannedIngredients: [{ name: "peanut butter" }] } }],
      foodToAvoid: [], healthConditions: [], foodPreferences: [], motivations: [], triggerTrials: [],
      ingredientPreferences: [], dishPreferences: [], journalEntries: [],
      claraRules, missingStaples: [],
    }),
  },
  ingredient: {
    findMany: async (args: any) => {
      const names: string[] | undefined = args?.where?.name?.in;
      return FOODS.filter((f) => !names || names.some((n) => n.toLowerCase() === f.toLowerCase())).map((f) => ({ id: f, name: f, allergenGroups: [] }));
    },
    createMany: async () => ({ count: 0 }),
  },
  patientPantryItem: { findMany: async () => atHome.map((ingredientId) => ({ ingredientId })) },
  patientIngredientPreference: none,
  ingredientUnitConversion: none,
  mealType: { findFirst: async () => ({ id: "mt-dinner" }) },
  recipe: { findMany: async () => { poolReads++; return LIBRARY; } },
  mealLog: none,
  supplement: none,
};

let db: typeof import("./basket-db");
before(async () => {
  (globalThis as any).prisma = fakePrisma; // before lib/db loads
  console.warn = () => {}; // the brain reads this stand-in does not answer
  db = await import("./basket-db");
});

const rules = (cookFromHome: boolean) => ({ switches: { cookFromHome }, mine: [{ id: "1", text: "No spinach", on: true }] });
const basket = async (dinners: number, ask: { removed?: string[]; skippedDishes?: string[] } = {}) =>
  (await db.basketFor("p1", "2026-12-23", { settings: { ...DEFAULT_SETTINGS, dinners }, edits: { ...NO_EDITS, removed: ask.removed ?? [] }, keptDishes: [], skippedDishes: ask.skippedDishes ?? [] }))!.basket;

// First: the pool is kept in memory once read.
test("cooking from home off, no dinners: no unlocks key and the library is not read", async () => {
  claraRules = rules(false);
  assert.ok(!("unlocks" in (await basket(0))));
  assert.equal(poolReads, 0);
});

test("cooking from home on: the basket says which foods open more dinners, even with no dinners asked", async () => {
  claraRules = rules(true);
  const out = await basket(0);
  // Carrots are already on the basket (a variety food), so they are not offered twice. Zucchini,
  // spinach and asparagus open only dinners their diet or their rule rules out.
  assert.deepEqual(out.aisles.flatMap((s) => s.items.map((i) => i.name)), ["Carrots"]);
  assert.deepEqual(out.unlocks, [
    { id: "Celery", name: "Celery", opens: 1, dishes: ["Celery Rice"], within: 2 },
    { id: "Kale", name: "Kale", opens: 1, dishes: ["Kale Rice"], within: 2 },
  ]);
  assert.equal(poolReads, 1);
});

test("with the rule off the basket is exactly the one without unlocks", async () => {
  for (const dinners of [0, 2]) {
    claraRules = rules(true);
    const { unlocks, ...rest } = await basket(dinners);
    assert.ok(unlocks);
    claraRules = rules(false);
    assert.equal(JSON.stringify(await basket(dinners)), JSON.stringify(rest));
  }
});

test("nothing marked at home: no unlocks key", async () => {
  claraRules = rules(true);
  atHome = [];
  assert.ok(!("unlocks" in (await basket(2))));
  atHome = ["Jasmine rice"];
});

test("a dinner they swapped out this week is not a reason to buy anything", async () => {
  claraRules = rules(true);
  assert.deepEqual((await basket(0, { skippedDishes: ["kale"] })).unlocks!.map((u) => u.name), ["Celery"]);
});

test("a food they took off the basket this week does not come back as an unlock", async () => {
  claraRules = rules(true);
  assert.deepEqual((await basket(0, { removed: ["Celery"] })).unlocks!.map((u) => u.name), ["Kale"]);
});
