import { test } from "node:test";
import assert from "node:assert/strict";
import { planSave, parseSaveBody } from "./ingredients-save";

const visible = new Set(["salmon", "beef", "chicken", "spinach"]);
const current = () => ({
  pantry: new Set(["chicken", "offCatalog", "bannedOwned"]),
  liked: new Map([["chicken", true], ["spinach", false], ["offCatalog", true], ["kale", false]]),
});

test("planSave lists only real changes and leaves unseen ids alone", () => {
  const plan = planSave(visible, current(), { atHome: ["salmon", "beef", "ghost"], favorites: ["salmon", "spinach"] });
  assert.deepEqual(plan.pantryAdd.sort(), ["beef", "salmon"]);
  assert.deepEqual(plan.pantryRemove, ["chicken"]);
  assert.deepEqual(plan.likeUpsert, ["salmon"]); // spinach is banned, so its heart is ignored
  assert.deepEqual(plan.likeDelete, ["chicken"]);
});

test("saving the current state again changes nothing", () => {
  const plan = planSave(visible, current(), { atHome: ["chicken"], favorites: ["chicken"] });
  assert.deepEqual(plan, { pantryAdd: [], pantryRemove: [], likeUpsert: [], likeDelete: [], badUpsert: [], badDelete: [] });
});

test("duplicated ids count once", () => {
  const plan = planSave(visible, current(), { atHome: ["salmon", "salmon", "chicken"], favorites: ["chicken", "beef", "beef"] });
  assert.deepEqual(plan.pantryAdd, ["salmon"]);
  assert.deepEqual(plan.likeUpsert, ["beef"]);
});

test("bad adds and removes only real changes", () => {
  const plan = planSave(new Set([...visible, "kale"]), current(), { atHome: [], favorites: [], bad: ["beef", "spinach"] });
  assert.deepEqual(plan.badUpsert, ["beef"]);
  assert.deepEqual(plan.badDelete, ["kale"]);
});

test("bad wins over favourite and at home", () => {
  const plan = planSave(visible, current(), { atHome: ["beef", "chicken"], favorites: ["beef", "chicken"], bad: ["beef", "chicken"] });
  assert.deepEqual([...plan.badUpsert].sort(), ["beef", "chicken"]);
  assert.deepEqual(plan.pantryRemove, ["chicken"]);
  assert.deepEqual(plan.pantryAdd, []);
  assert.deepEqual(plan.likeUpsert, []);
  assert.deepEqual(plan.likeDelete, []);
});

test("absent bad leaves dislikes alone", () => {
  const plan = planSave(new Set([...visible, "kale"]), current(), { atHome: [], favorites: [] });
  assert.deepEqual(plan.badUpsert, []);
  assert.deepEqual(plan.badDelete, []);
});

test("absent bad never hearts or ticks a banned food", () => {
  const plan = planSave(visible, current(), { atHome: ["spinach"], favorites: ["spinach"] });
  assert.deepEqual(plan.pantryAdd, []);
  assert.deepEqual(plan.likeUpsert, []);
  assert.deepEqual(plan.badDelete, []);
});

test("a profile-banned id in bad is ignored", () => {
  const plan = planSave(visible, current(), { atHome: [], favorites: [], bad: ["peanuts"] });
  assert.deepEqual(plan.badUpsert, []);
});

test("parseSaveBody accepts the shape and rejects the rest", () => {
  assert.deepEqual(parseSaveBody({ atHome: ["a"], favorites: [] }), { atHome: ["a"], favorites: [] });
  assert.equal(parseSaveBody({ atHome: ["a"] }), null);
  assert.equal(parseSaveBody({ atHome: "a", favorites: [] }), null);
  assert.equal(parseSaveBody({ atHome: [1], favorites: [] }), null);
  assert.equal(parseSaveBody(null), null);
  assert.deepEqual(parseSaveBody({ atHome: [], favorites: [], bad: ["a"] }), { atHome: [], favorites: [], bad: ["a"] });
  assert.equal(parseSaveBody({ atHome: [], favorites: [], bad: "a" }), null);
  assert.equal("bad" in parseSaveBody({ atHome: [], favorites: [] })!, false);
});
