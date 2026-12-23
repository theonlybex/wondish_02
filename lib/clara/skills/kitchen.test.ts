import test from "node:test";
import assert from "node:assert/strict";
import type { CatalogRow } from "../kept-foods";
import type { ClaraContext } from "../types";
import { KITCHEN_TOOL, MAX_KITCHEN_NAMES, kitchenSkill, makeKitchenHandlers, matchKitchen, type KitchenDeps } from "./kitchen";

const CTX = { patientId: "p1", accountId: "a1", firstName: "Sam", isPremium: false, today: "2026-12-23", surface: "ios", disabledSkills: [] } as unknown as ClaraContext;
const row = (name: string, atHome = false): CatalogRow => ({ id: name, name, groupKey: "g", groupTitle: "G", atHome, favorite: false });
const ROWS = [row("Ground chicken"), row("Spinach"), row("Large eggs"), row("Coconut milk"), row("Whole milk"), row("Yellow onions"), row("Red onions")];

const kitchen = (rows: CatalogRow[] = ROWS, bad: string[] = []) => {
  const writes: { patientId: string; add: string[]; remove: string[] }[] = [];
  const deps: KitchenDeps = {
    rows: async () => rows,
    banned: async (_ctx, name) => bad.includes(name),
    write: async (patientId, change) => void writes.push({ patientId, ...change }),
  };
  return { writes, run: async (input: Record<string, unknown>): Promise<any> => makeKitchenHandlers(deps).update(CTX, input) };
};

test("what they say they have is marked at home, and what the catalog lacks is said back", async () => {
  const k = kitchen();
  const r = await k.run({ add: ["chicken", "eggs", "spinach", "capers"] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, {
    added: ["Ground chicken", "Large eggs", "Spinach"],
    alreadyThere: [],
    removed: [],
    notFound: ["capers"],
    notAllowed: [],
    note: "Tell them in one short sentence what was added or removed. If notFound or notAllowed has foods, name them and say they could not be added. Do not list the whole kitchen.",
  });
  assert.deepEqual(k.writes, [{ patientId: "p1", add: ["Ground chicken", "Large eggs", "Spinach"], remove: [] }]);
});

test("a food on the Bad list or out of their diet is not written", async () => {
  // Their diet or Bad list already keeps these off the rows.
  const k = kitchen([row("Yellow onions"), row("Spinach")], ["capers"]);
  // "Red onions" is a catalog food of its own: it must not be answered by the yellow ones.
  const r = await k.run({ add: ["capers", "Red onions", "red onion", "spinach"] });
  assert.deepEqual(r.data.notAllowed, ["capers", "Red onions", "red onion"]);
  assert.deepEqual(r.data.added, ["Spinach"]);
  assert.deepEqual(k.writes, [{ patientId: "p1", add: ["Spinach"], remove: [] }]);
});

test("a food already at home is not written again", async () => {
  const k = kitchen([row("Spinach", true)]);
  const r = await k.run({ add: ["spinach", "Spinach"] });
  assert.deepEqual([r.data.added, r.data.alreadyThere], [[], ["Spinach"]]);
  assert.deepEqual(k.writes, []);
});

test("remove takes off only foods at home", async () => {
  const k = kitchen([row("Large eggs", true), row("Spinach"), row("Yellow onions", true)]);
  const r = await k.run({ remove: ["eggs", "spinach", "red onions"] });
  assert.deepEqual([r.data.removed, r.data.notFound], [["Large eggs"], ["spinach", "red onions"]]);
  assert.deepEqual(k.writes, [{ patientId: "p1", add: [], remove: ["Large eggs"] }]);
});

test("matchKitchen: the same name wins, then the first food that is it, and each food once", () => {
  assert.deepEqual(matchKitchen(["milk"], ROWS).matched.map((m) => m.row.name), ["Whole milk"]);
  assert.deepEqual(matchKitchen(["red onion"], ROWS).matched.map((m) => m.row.name), ["Red onions"]);
  const twice = matchKitchen(["eggs", "large eggs", "capers"], ROWS);
  assert.deepEqual(twice.matched.map((m) => [m.said, m.row.name]), [["eggs", "Large eggs"]]);
  assert.deepEqual(twice.notFound, ["capers"]);
});

test("an empty, malformed or oversize input is refused, and a failed write is said", async () => {
  const k = kitchen();
  const many = Array.from({ length: MAX_KITCHEN_NAMES }, (_, i) => `food ${i}`);
  for (const input of [{}, { add: [] }, { add: ["  "], remove: [] }, { add: "eggs" }, { add: [5] }, { add: many, remove: ["eggs"] }]) {
    assert.equal((await k.run(input)).reason, "INVALID_INPUT", JSON.stringify(input).slice(0, 60));
  }
  assert.equal((await k.run({ add: many })).ok, true);
  assert.deepEqual(k.writes, []);
  const broken = makeKitchenHandlers({ rows: async () => ROWS, banned: async () => false, write: async () => { throw new Error("down"); } });
  assert.deepEqual(await broken.update(CTX, { add: ["eggs"] }), { ok: false, reason: "FAILED", message: "I couldn't save that just now." });
});

test("the tool is one write, and Clara's registry carries it", async () => {
  assert.deepEqual(kitchenSkill.tools.map((t) => [t.def.name, t.def.isWrite]), [[KITCHEN_TOOL, true]]);
  assert.equal(KITCHEN_TOOL, "kitchen_update");
  const { ALL_SKILLS } = await import("../registry");
  assert.ok(ALL_SKILLS.includes(kitchenSkill));
});
