import test from "node:test";
import assert from "node:assert/strict";
import { buildUnlocks, MAX_UNLOCKS } from "./unlocks";
import { NO_KEPT_FOODS, type CatalogRow, type KeptFoods } from "./kept-foods";

const row = (name: string, atHome = false): CatalogRow => ({ id: `id:${name}`, name, groupKey: "produce", groupTitle: "Produce", atHome, favorite: false });
const home: KeptFoods = { ...NO_KEPT_FOODS, atHome: ["Jasmine rice"] };
const recipe = (name: string, ...ingredientNames: string[]) => ({ name, ingredientNames });
const run = (recipes: ReturnType<typeof recipe>[], rows: CatalogRow[], o: { listed?: string[]; kept?: KeptFoods; basics?: string[]; lacks?: string[] } = {}) =>
  buildUnlocks({ recipes, rows, kept: o.kept ?? home, basics: o.basics ?? [], lacks: o.lacks, listed: new Set(o.listed) });

/** Three foods that each open one dinner, so the list does not widen. */
const three = [recipe("Kale rice", "rice", "kale"), recipe("Leek rice", "rice", "leeks"), recipe("Pea rice", "rice", "peas")];
const threeRows = [row("Kale"), row("Leeks"), row("Peas")];

test("a food counts the dinners it alone is missing from", () => {
  const out = run([...three, recipe("Kale bowl", "kale", "salt"), recipe("Kale leek rice", "kale", "leeks"), recipe("Plain rice", "rice")], threeRows);
  assert.deepEqual(out, [
    { id: "id:Kale", name: "Kale", opens: 2, dishes: ["Kale rice", "Kale bowl"], within: 1 },
    { id: "id:Leeks", name: "Leeks", opens: 1, dishes: ["Leek rice"], within: 1 },
    { id: "id:Peas", name: "Peas", opens: 1, dishes: ["Pea rice"], within: 1 },
  ]);
});

test("the most used food comes first, then the one that opens more, then catalog order", () => {
  const recipes = [
    // Leeks: used by 5, opens 1.
    recipe("Leek rice", "leeks"),
    ...[1, 2, 3, 4].map((i) => recipe(`Leek mix ${i}`, "leeks", "okra", "yam")),
    // Kale and Peas: used by 2, opening 2 and 1.
    recipe("Pea rice", "peas"), recipe("Pea mix", "peas", "okra", "yam"),
    recipe("Kale rice", "kale"), recipe("Kale bowl", "kale"),
    // Chard: same as Peas, later in the catalog.
    recipe("Chard rice", "chard"), recipe("Chard mix", "chard", "okra", "yam"),
  ];
  const out = run(recipes, [row("Peas"), row("Chard"), row("Kale"), row("Leeks")]);
  assert.deepEqual(out.map((u) => [u.name, u.opens]), [["Leeks", 1], ["Kale", 2], ["Peas", 1], ["Chard", 1]]);
});

test("a food at home, on the basket or open is never offered", () => {
  const recipes = [...three, recipe("Okra rice", "okra"), recipe("Yam rice", "yam"), recipe("Salt rice", "cumin"), recipe("Basil rice", "basil")];
  const rows = [...threeRows, row("Okra", true), row("Yam"), row("Cumin"), row("Basil")];
  const out = run(recipes, rows, { listed: ["id:Yam"], basics: ["basil"] });
  assert.deepEqual(out.map((u) => u.name), ["Kale", "Leeks", "Peas"]);
});

test("a food that opens nothing is left out", () => {
  const out = run([...three, recipe("Mix", "okra", "yam", "rice")], [...threeRows, row("Okra")]);
  assert.deepEqual(out.map((u) => u.name), ["Kale", "Leeks", "Peas"]);
});

test("a basic they unticked is missing from a dinner, as it is in chat", () => {
  const recipes = [...three, recipe("Kale oil rice", "kale", "olive oil")];
  const kale = (lacks?: string[]) => run(recipes, threeRows, { basics: [], lacks }).find((u) => u.name === "Kale")!.opens;
  assert.equal(kale(), 2);
  assert.equal(kale(["olive oil"]), 1);
});

test("fewer than three rows: dinners two foods short count too, and every row says so", () => {
  const recipes = [recipe("Kale rice", "kale"), recipe("Leek okra rice", "leeks", "okra"), recipe("Far", "leeks", "okra", "yam")];
  const out = run(recipes, [row("Kale"), row("Leeks"), row("Yam")]);
  assert.deepEqual(out, [
    { id: "id:Leeks", name: "Leeks", opens: 1, dishes: ["Leek okra rice"], within: 2 },
    { id: "id:Kale", name: "Kale", opens: 1, dishes: ["Kale rice"], within: 2 },
  ]);
});

test("at most eight rows, and at most three dish names each", () => {
  const foods = ["Kale", "Leeks", "Peas", "Okra", "Yam", "Chard", "Beets", "Figs", "Plums", "Dates"];
  const recipes = [...foods.map((f) => recipe(`${f} rice`, f)), ...[1, 2, 3, 4].map((i) => recipe(`Kale ${i}`, "kale"))];
  const out = run(recipes, foods.map((f) => row(f)));
  assert.equal(out.length, MAX_UNLOCKS);
  assert.equal(out[0].opens, 5);
  assert.deepEqual(out[0].dishes, ["Kale rice", "Kale 1", "Kale 2"]);
});
