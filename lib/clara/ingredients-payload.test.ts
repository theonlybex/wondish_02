import { test } from "node:test";
import assert from "node:assert/strict";
import { ingredientsPayload } from "./ingredients-payload";
import type { CatalogRow } from "./kept-foods";

const row = (id: string, name: string, groupKey: string, groupTitle: string): CatalogRow => ({
  id, name, groupKey, groupTitle, atHome: false, favorite: false,
});
const rows = [
  row("mushrooms", "Mushrooms", "veg", "Vegetables"),
  row("spinach", "Spinach", "veg", "Vegetables"),
  row("salmon", "Salmon", "fish", "Fish"),
];

test("dislikes leave Good and appear in yours with their group", () => {
  const p = ingredientsPayload(rows, [{ id: "mushrooms", name: "Mushrooms" }], []);
  const ids = p.groups.flatMap((g) => g.items.map((i) => i.id));
  assert.ok(!ids.includes("mushrooms"));
  assert.deepEqual(p.bad.yours, [{ id: "mushrooms", name: "Mushrooms", groupKey: "veg" }]);
});

test("a dislike outside the catalog has a null group", () => {
  const p = ingredientsPayload(rows, [{ id: "kale", name: "Kale" }], []);
  assert.deepEqual(p.bad.yours, [{ id: "kale", name: "Kale", groupKey: null }]);
});

test("yours is sorted by name", () => {
  const p = ingredientsPayload(rows, [{ id: "spinach", name: "Spinach" }, { id: "kale", name: "Kale" }], []);
  assert.deepEqual(p.bad.yours.map((b) => b.name), ["Kale", "Spinach"]);
});

test("rules drop the dislike kind and use ruleEntries", () => {
  const p = ingredientsPayload(rows, [], [
    { kind: "condition", label: "Celiac disease", terms: ["bread"], groups: ["BIG9-WHEAT"] },
    { kind: "dislike", label: "Not for me", terms: ["kale"], groups: [] },
  ]);
  assert.deepEqual(p.bad.rules, [
    { kind: "condition", label: "Celiac disease", entries: ["anything made with wheat", "bread"] },
  ]);
});

test("a group emptied by dislikes is dropped", () => {
  const p = ingredientsPayload(rows, [{ id: "salmon", name: "Salmon" }], []);
  assert.deepEqual(p.groups.map((g) => g.key), ["veg"]);
});
