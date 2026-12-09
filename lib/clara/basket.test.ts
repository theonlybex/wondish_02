import test from "node:test";
import assert from "node:assert/strict";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import type { FullLevelKey } from "@/lib/level-catalogue";
import { buildBasket, parseSettings, pickDishes, weekStartOf, DEFAULT_SETTINGS, NO_EDITS, type Basket, type BasketDishIn, type BasketEdits, type BasketSettings } from "./basket";
import { estimatePrice, PRICES } from "./basket-prices";
import { NO_FOOD_NOTE } from "./grocery";
import type { CatalogRow } from "./kept-foods";
import type { SteerRow } from "./level-steer";

const id = (name: string) => `id:${name}`;
/** The real catalog, with marks. */
const catalog = (atHome: string[] = [], favorites: string[] = [], banned: (name: string) => boolean = () => false): CatalogRow[] =>
  INGREDIENT_CATALOG.flatMap((g) => g.items.map((name) => ({ id: id(name), name, groupKey: g.key, groupTitle: g.title, atHome: atHome.includes(name), favorite: favorites.includes(name) })))
    .filter((r) => !banned(r.name));
const wk = (key: string, word: SteerRow["word"]): SteerRow => ({ key: key as FullLevelKey, name: key, direction: "enough", target: 28, amount: 10, word });
/** A kitchen with two kinds in every family and no strong fibre or vitamin D source. */
const KITCHEN = ["Ground beef", "Large eggs", "Bell peppers", "Carrots", "Jasmine rice", "Spaghetti"];
const tacoRice: BasketDishIn = {
  id: "r1", name: "Beef taco rice", minutes: 25, calories: 610,
  needs: [
    { id: id("Ground beef"), name: "Ground beef", base: 454, baseUnit: "g" },
    { id: id("Black beans"), name: "Black beans", base: 425, baseUnit: "g" },
    { id: id("Bell peppers"), name: "Bell peppers", base: 2, baseUnit: "count" },
    { id: id("Roma tomatoes"), name: "Roma tomatoes", base: 3, baseUnit: "count" },
    { id: id("Ground cumin"), name: "Ground cumin", base: 4, baseUnit: "g" },
    { id: "x:water", name: "Water", base: 240, baseUnit: "mL" },
    { id: "x:taco-shells", name: "Taco shells", base: 8, baseUnit: "count" },
  ],
};
const build = (o: { atHome?: string[]; favorites?: string[]; week?: SteerRow[]; dishes?: BasketDishIn[]; settings?: Partial<BasketSettings>; edits?: Partial<BasketEdits>; rows?: CatalogRow[] } = {}): Basket => {
  const rows = o.rows ?? catalog(o.atHome ?? KITCHEN, o.favorites);
  return buildBasket({
    rows,
    atHomeIds: new Set(rows.filter((r) => r.atHome).map((r) => r.id)),
    week: o.week ?? [],
    picture: null,
    dishes: o.dishes ?? [],
    settings: { ...DEFAULT_SETTINGS, ...o.settings },
    edits: { ...NO_EDITS, ...o.edits },
    weekStart: "2026-12-07",
  });
};
const items = (b: Basket) => b.aisles.flatMap((s) => s.items);
const item = (b: Basket, name: string) => items(b).find((i) => i.name === name);
const names = (b: Basket) => items(b).map((i) => i.name);

test("weekStartOf: the Monday of the week, across a month and for a Sunday", () => {
  assert.equal(weekStartOf("2026-12-09"), "2026-12-07");
  assert.equal(weekStartOf("2026-12-07"), "2026-12-07");
  assert.equal(weekStartOf("2026-12-13"), "2026-12-07");
  assert.equal(weekStartOf("2026-12-01"), "2026-11-30");
});

test("parseSettings: every number is held in its range, and nonsense falls back to the defaults", () => {
  assert.deepEqual(parseSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings({ people: 40, dinners: -3, maxMinutes: 5, variety: "wild", budget: 0 }), { people: 8, dinners: 0, maxMinutes: 10, variety: "mixed", budget: null });
  assert.deepEqual(parseSettings({ people: 3.4, dinners: 5, maxMinutes: 30, variety: "new", budget: 80 }), { people: 3, dinners: 5, maxMinutes: 30, variety: "new", budget: 80 });
});

test("a dinner brings what is not at home, with amounts and its name as the reason", () => {
  const b = build({ dishes: [tacoRice] });
  assert.deepEqual(names(b), ["Roma tomatoes", "Black beans", "Taco shells"]);
  assert.equal(item(b, "Black beans")!.amount, "1 lb");
  assert.equal(item(b, "Roma tomatoes")!.amount, "3");
  assert.deepEqual(item(b, "Roma tomatoes")!.reasons, ["For Beef taco rice"]);
  assert.equal(b.dishes[0].toBuy, 3);
  // By aisle, in the catalog's order; a food outside the catalog goes last.
  assert.deepEqual(b.aisles.map((s) => s.key), ["produce", "canned", "other"]);
});

test("salt, oil and dried spices go to the cupboard check, never the priced list; water is nowhere", () => {
  const b = build({ dishes: [tacoRice] });
  assert.deepEqual(b.cupboard, [{ id: id("Ground cumin"), name: "Ground cumin", reasons: ["For Beef taco rice"] }]);
  assert.ok(!JSON.stringify(b).includes("Water"));
});

test("two dinners that use one food: one line, the amounts added, both dinners named", () => {
  const chili: BasketDishIn = { id: "r2", name: "Bean chili", minutes: 40, calories: 480, needs: [{ id: id("Black beans"), name: "Black beans", base: 425, baseUnit: "g" }] };
  const b = build({ dishes: [tacoRice, chili] });
  const beans = item(b, "Black beans")!;
  assert.equal(beans.amount, "2 lb");
  assert.deepEqual(beans.reasons, ["For Beef taco rice", "For Bean chili"]);
  // Measured two ways: no single amount is shown.
  const cups: BasketDishIn = { id: "r3", name: "Bean soup", minutes: 30, calories: 300, needs: [{ id: id("Black beans"), name: "Black beans", base: 2, baseUnit: "count" }] };
  assert.equal(item(build({ dishes: [tacoRice, cups] }), "Black beans")!.amount, undefined);
});

test("a low nutrient with no strong source at home gets one, a favourite first", () => {
  const b = build({ week: [wk("fibre", "little")] });
  assert.deepEqual(item(b, "Green lentils")!.reasons, ["For fibre"]);
  assert.equal(item(b, "Green lentils")!.kind, "level");
  assert.equal(names(build({ week: [wk("fibre", "little")], favorites: ["Rolled oats"] })).includes("Rolled oats"), true);
  // A strong source at home: nothing is added, and the meter says where it is.
  const home = build({ week: [wk("fibre", "little")], atHome: [...KITCHEN, "Chia seeds"] });
  assert.deepEqual(names(home), []);
  assert.deepEqual(home.meter, [{ key: "fibre", name: "Fibre", state: "home", by: ["Chia seeds"], fixes: [] }]);
});

test("a dinner's food that is a strong source covers the nutrient and says so; no second food is added", () => {
  const b = build({ dishes: [tacoRice], week: [wk("fibre", "little"), wk("iron", "little")] });
  assert.deepEqual(item(b, "Black beans")!.reasons, ["For Beef taco rice", "For fibre", "For iron"]);
  assert.ok(!names(b).includes("Green lentils"));
  // Iron's strong source (the beef) is at home; fibre's is in the basket.
  assert.deepEqual(b.meter.map((m) => `${m.key}:${m.state}`), ["fibre:basket", "iron:home"]);
  assert.equal(b.summary, "Your kitchen and this basket have a strong source for all 2 nutrients you're low on.");
});

test("a removed food stays out, is not replaced, and the meter says the nutrient is short with what would fix it", () => {
  const b = build({ week: [wk("fibre", "little")], edits: { removed: [id("Green lentils")] } });
  assert.deepEqual(names(b), []);
  const fibre = b.meter[0];
  assert.equal(fibre.state, "short");
  assert.deepEqual(fibre.fixes.map((f) => f.name), ["Green lentils", "Black beans", "Rolled oats"]);
  assert.equal(b.summary, "Your kitchen and this basket have a strong source for 0 of the 1 nutrients you're low on.");
  // Adding one back covers it again.
  const again = build({ week: [wk("fibre", "little")], edits: { removed: [id("Green lentils")], added: [id("Rolled oats")] } });
  assert.equal(again.meter[0].state, "basket");
  assert.deepEqual(item(again, "Rolled oats")!.reasons, ["You added it", "For fibre"]);
});

test("a small source only: the meter says 'little', never covered", () => {
  // Broccoli is a small fibre source (after the strong eleven).
  const b = build({ week: [wk("fibre", "little")], atHome: [...KITCHEN, "Broccoli"], edits: { removed: [id("Green lentils")] } });
  assert.equal(b.meter[0].state, "little");
  assert.deepEqual(b.meter[0].by, ["Broccoli"]);
});

test("a swap buys the other food in its place, carries a weight and drops a count", () => {
  const b = build({ dishes: [tacoRice], edits: { swaps: [{ from: id("Black beans"), to: id("Garbanzo beans") }, { from: id("Roma tomatoes"), to: id("Cherry tomatoes") }] } });
  assert.ok(!names(b).includes("Black beans"));
  const chick = item(b, "Garbanzo beans")!;
  assert.equal(chick.swappedFrom, "Black beans");
  assert.equal(chick.amount, "1 lb");
  assert.equal(item(b, "Cherry tomatoes")!.amount, undefined);
  // A swap to a food at home or outside what they may eat is ignored.
  const ignored = build({ dishes: [tacoRice], edits: { swaps: [{ from: id("Black beans"), to: id("Jasmine rice") }] } });
  assert.ok(names(ignored).includes("Black beans"));
});

test("swaps offered for a nutrient's food are other strong sources of it; never one at home or already listed", () => {
  const b = build({ week: [wk("fibre", "little")] });
  const swaps = item(b, "Green lentils")!.swaps;
  assert.deepEqual(swaps.map((s) => s.name), ["Black beans", "Rolled oats", "Chia seeds", "Garbanzo beans"]);
  assert.ok(swaps.every((s) => s.note === "For fibre"));
  // For a plain dinner food: the same family, a different kind.
  const plain = item(build({ dishes: [tacoRice], atHome: KITCHEN.filter((n) => n !== "Ground beef").concat("Salmon fillets") }), "Ground beef")!;
  assert.ok(plain.swaps.length > 0);
  assert.ok(plain.swaps.every((s) => !/beef/i.test(s.name) && s.name !== "Salmon fillets"));
});

test("a thin family gets one food, unless the basket already brings a second kind", () => {
  const b = build({ atHome: ["Ground beef", "Bell peppers", "Carrots", "Jasmine rice", "Spaghetti"] });
  assert.deepEqual(items(b).map((i) => `${i.name}|${i.reasons[0]}`), ["Boneless chicken breasts|A second protein, for variety"]);
  // The dinner's black beans are a second protein: no variety food on top.
  const withDish = build({ atHome: ["Ground beef", "Bell peppers", "Carrots", "Jasmine rice", "Spaghetti"], dishes: [tacoRice] });
  assert.ok(!names(withDish).includes("Boneless chicken breasts"));
  assert.equal(item(build({ atHome: ["Bell peppers", "Carrots", "Jasmine rice", "Spaghetti"] }), "Boneless chicken breasts")!.reasons[0], "You have no protein at home");
});

test("someone with a lot of sodium is not sent to buy the salty sources, but may add one themselves", () => {
  const week = [wk("sodium", "a lot"), wk("calcium", "little")];
  const b = build({ week });
  assert.ok(!items(b).some((i) => i.name === "Shredded cheddar"));
  assert.ok(items(b).every((i) => i.swaps.every((s) => s.name !== "Shredded cheddar")));
  assert.ok(names(build({ week, edits: { added: [id("Shredded cheddar")] } })).includes("Shredded cheddar"));
});

test("a diet that leaves no strong source: the meter says so plainly", () => {
  const vegan = catalog(KITCHEN.filter((n) => n !== "Ground beef" && n !== "Large eggs"), [], (n) => /salmon|beef|tuna|steak|milk|yogurt|eggs|shrimp|tilapia/i.test(n));
  const b = build({ rows: vegan, week: [wk("vitaminB12", "little")] });
  const b12 = b.meter.find((m) => m.key === "vitaminB12")!;
  assert.equal(b12.state, "short");
  assert.equal(b12.note, NO_FOOD_NOTE);
});

test("the estimate adds the priced foods, and over budget it names cheaper swaps that still do the job", () => {
  const b = build({ dishes: [tacoRice], week: [wk("vitaminD", "little")], settings: { budget: 10 } });
  const priced = items(b).reduce((s, i) => s + (i.price ?? 0), 0);
  assert.equal(b.estimate.total, Math.round(priced * 100) / 100);
  assert.equal(b.estimate.unpriced, 1); // the taco shells
  assert.ok(b.estimate.over > 0);
  // Salmon is there for vitamin D: the cheaper swap is another strong source of it.
  const saving = b.savings.find((s) => s.from.name === "Salmon fillets")!;
  assert.equal(saving.to.name, "Whole milk");
  assert.equal(saving.save, 7);
  // A dinner's own food is never offered as a saving.
  assert.ok(b.savings.every((s) => s.from.name !== "Black beans" && s.from.name !== "Roma tomatoes"));
  assert.deepEqual(build({ dishes: [tacoRice], settings: { budget: 500 } }).savings, []);
  assert.equal(build({ dishes: [tacoRice] }).estimate.over, 0);
});

test("estimatePrice: whole packs, quarter packs for food sold by weight, one pack without an amount", () => {
  assert.equal(estimatePrice("Black beans", 850, "g"), 2.4);
  assert.equal(estimatePrice("Ground beef", 454, "g"), 5.5);
  assert.equal(estimatePrice("Ground beef", 600, "g"), 8.25);
  assert.equal(estimatePrice("Ground beef", 100, "g"), 2.75);
  assert.equal(estimatePrice("Garlic", 4, "count"), 0.7);
  assert.equal(estimatePrice("Bell peppers", 3, "count"), 3.9);
  assert.equal(estimatePrice("Whole milk", 200, "g"), 4);
  assert.equal(estimatePrice("Dragon fruit"), null);
});

test("the price table names only catalog foods, and every catalog food has a price", () => {
  const all = new Set(INGREDIENT_CATALOG.flatMap((g) => g.items));
  for (const name of Object.keys(PRICES)) assert.ok(all.has(name), name);
  for (const name of all) assert.ok(PRICES[name], name);
});

test("pickDishes: the chosen dinners stay in order, a skipped one never returns, proteins differ while they can", () => {
  const r = (i: string, ...ns: string[]) => ({ id: i, names: ns });
  const ranked = [r("a", "Ground beef"), r("b", "Ground beef", "Rice"), r("c", "Salmon fillets"), r("d", "Black beans"), r("e", "Chicken thighs")];
  assert.deepEqual(pickDishes(ranked, 3, [], new Set()).map((x) => x.id), ["a", "c", "d"]);
  assert.deepEqual(pickDishes(ranked, 3, ["b", "zzz", "a"], new Set(["a"])).map((x) => x.id), ["b", "c", "d"]);
  assert.deepEqual(pickDishes(ranked, 5, ["e"], new Set(["c"])).map((x) => x.id), ["e", "a", "d", "b"]);
  assert.deepEqual(pickDishes(ranked, 0, ["a"], new Set()), []);
});
