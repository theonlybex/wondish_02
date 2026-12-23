import test from "node:test";
import assert from "node:assert/strict";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import type { CatalogRow } from "../kept-foods";
import { resetClaraSignalThrottle, setClaraSignalReporter } from "../signal";
import type { ClaraContext } from "../types";
import { KITCHEN_DEFAULTS, KITCHEN_TOOL, MAX_KITCHEN_NAMES, kitchenSkill, makeKitchenHandlers, matchKitchen, onlyFoodFor, type KitchenDeps } from "./kitchen";

const CTX = { patientId: "p1", accountId: "a1", firstName: "Sam", isPremium: false, today: "2026-12-23", surface: "ios", disabledSkills: [] } as unknown as ClaraContext;
const row = (name: string, atHome = false): CatalogRow => ({ id: name, name, groupKey: "g", groupTitle: "G", atHome, favorite: false });
const ROWS = [row("Ground chicken"), row("Spinach"), row("Large eggs"), row("Coconut milk"), row("Whole milk"), row("Yellow onions"), row("Red onions")];

const CATALOG = INGREDIENT_CATALOG.flatMap((c) => c.items).map((name) => row(name));

const kitchen = (rows: CatalogRow[] = ROWS, bad: string[] = []) => {
  const writes: { patientId: string; add: string[]; remove: string[] }[] = [];
  const deps: KitchenDeps = {
    load: async () => ({ rows, banned: (name) => bad.includes(name) }),
    write: async (patientId, change) => void writes.push({ patientId, ...change }),
  };
  return { writes, run: async (input: Record<string, unknown>): Promise<any> => makeKitchenHandlers(deps).update(CTX, input) };
};

test("what they say they have is marked at home, and what the catalog lacks is said back", async () => {
  const k = kitchen();
  const r = await k.run({ add: ["ground chicken", "eggs", "spinach", "capers"] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, {
    added: ["Ground chicken", "Large eggs", "Spinach"],
    alreadyThere: [],
    removed: [],
    unclear: [],
    notFound: ["capers"],
    notAllowed: [],
    note: "Tell them in one short sentence what was added or removed, naming each food as saved. If unclear has foods, ask which one they mean, offering its options, in one short question. If notFound or notAllowed has foods, name them and say they could not be added. Do not list the whole kitchen.",
  });
  assert.deepEqual(k.writes, [{ patientId: "p1", add: ["Ground chicken", "Large eggs", "Spinach"], remove: [] }]);
});

test("a food on the Bad list or out of their diet is not written", async () => {
  // Their diet or Bad list already keeps these off the rows.
  const k = kitchen([row("Yellow onions"), row("Spinach")], ["capers"]);
  // "Red onions" is a catalog food of its own: it must not be answered by the yellow ones.
  const r = await k.run({ add: ["capers", "Red onions", "red onion", "spinach"] });
  assert.deepEqual(r.data.notAllowed, ["capers", "Red onions"]);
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

test("a generic word is never saved as an arbitrary food", () => {
  const one = (said: string, rows = CATALOG) => {
    const m = matchKitchen([said], rows);
    return m.matched[0]?.row.name ?? m.unclear[0]?.options ?? m.notFound[0];
  };
  assert.deepEqual(one("chicken"), ["Boneless chicken breasts", "Chicken thighs", "Ground chicken", "Chicken broth"]);
  assert.deepEqual(one("beef"), ["Ground beef", "Beef broth"]);
  assert.deepEqual(one("cheese"), ["Feta cheese"]);
  assert.deepEqual(one("beans"), ["Green beans", "Black beans", "Garbanzo beans", "White beans"]);
  assert.equal(one("oil").length, 4);
  assert.ok([one("pepper")].flat().every((n) => /pepper/i.test(n)));
  assert.equal(one("chicken breast"), "Boneless chicken breasts");
  assert.equal(one("spinach"), "Spinach");
  assert.equal(one("capers"), "capers");
  for (const [said, name] of [["rice", "Jasmine rice"], ["onion", "Yellow onions"], ["tomatoes", "Roma tomatoes"], ["potatoes", "Russet potatoes"], ["eggs", "Large eggs"], ["butter", "Unsalted butter"], ["pasta", "Spaghetti"], ["milk", "Whole milk"]]) {
    assert.equal(one(said), name, said);
  }
  for (const name of Object.values(KITCHEN_DEFAULTS)) assert.ok(CATALOG.some((r) => r.name === name), name);
  // A dairy-free diet leaves the whole milk off the rows: they are asked which of the others.
  assert.deepEqual(one("milk", CATALOG.filter((r) => r.name !== "Whole milk")), ["Almond milk", "Oat milk", "Coconut milk"]);
});

test("an unclear food is not written, and its choices are sent back", async () => {
  const k = kitchen(CATALOG);
  const r = await k.run({ add: ["beef", "eggs"] });
  assert.deepEqual(r.data.unclear, [{ said: "beef", options: ["Ground beef", "Beef broth"] }]);
  assert.deepEqual([r.data.added, r.data.notFound, r.data.notAllowed], [["Large eggs"], [], []]);
  assert.deepEqual(k.writes, [{ patientId: "p1", add: ["Large eggs"], remove: [] }]);
});

test("an empty, malformed or oversize input is refused", async () => {
  const k = kitchen();
  const many = Array.from({ length: MAX_KITCHEN_NAMES }, (_, i) => `food ${i}`);
  for (const input of [{}, { add: [] }, { add: ["  "], remove: [] }, { add: "eggs" }, { add: [5] }, { add: many, remove: ["eggs"] }]) {
    assert.equal((await k.run(input)).reason, "INVALID_INPUT", JSON.stringify(input).slice(0, 60));
  }
  assert.equal((await k.run({ add: many })).ok, true);
  assert.deepEqual(k.writes, []);
});

test("a failed write is said, and logged", async () => {
  const broken = makeKitchenHandlers({ load: async () => ({ rows: ROWS, banned: () => false }), write: async () => { throw new Error("down"); } });
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (m: unknown) => void logged.push(String(m));
  const before = setClaraSignalReporter(() => {});
  resetClaraSignalThrottle();
  try {
    assert.deepEqual(await broken.update(CTX, { add: ["eggs"] }), { ok: false, reason: "FAILED", message: "I couldn't save that just now." });
  } finally {
    console.warn = warn;
    setClaraSignalReporter(before);
  }
  assert.deepEqual(logged, ["[clara-signal] kitchen-failed: down"]);
});

test("their kitchen is loaded once, however many foods are not in it", async () => {
  let loads = 0;
  const h = makeKitchenHandlers({
    load: async () => { loads += 1; return { rows: ROWS, banned: () => false }; },
    write: async () => {},
  });
  const r: any = await h.update(CTX, { add: ["capers", "tahini", "miso", "gochujang", "saffron"] });
  assert.equal(r.data.notFound.length, 5);
  assert.equal(loads, 1);
});

test("the tool runs without answer boxes, and Clara's registry carries it", async () => {
  assert.deepEqual(kitchenSkill.tools.map((t) => [t.def.name, "isWrite" in t.def]), [[KITCHEN_TOOL, false]]);
  assert.equal(KITCHEN_TOOL, "kitchen_update");
  const { ALL_SKILLS } = await import("../registry");
  assert.ok(ALL_SKILLS.includes(kitchenSkill));
});

test("onlyFoodFor: the one catalog food that is it, and none when several or none are", () => {
  const one = (said: string) => onlyFoodFor(said, CATALOG)?.name ?? null;
  assert.equal(one("spinach"), "Spinach");
  assert.equal(one("chopped baby spinach"), "Spinach");
  assert.equal(one("Red lentils"), "Red lentils");
  assert.equal(one("chicken breast"), "Boneless chicken breasts");
  // Green or red lentils, five kinds of rice; no capers.
  for (const said of ["lentils", "rice", "tomatoes", "capers", ""]) assert.equal(one(said), null, said);
});
