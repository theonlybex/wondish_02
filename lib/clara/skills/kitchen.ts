// The person's at-home list, changed from chat ("I bought eggs", "we're out of
// rice"). It writes the same pantry rows the ingredients screen does.
import { prisma } from "@/lib/db";
import { singularize } from "@/lib/diet-match";
import { catalogItemNames } from "@/lib/ingredient-catalog";
import { NO_BRAIN_ROWS } from "../dish-brain";
import { homeFoodMatches } from "../home-rule";
import { pantryWrites } from "../ingredients-handlers";
import type { CatalogRow } from "../kept-foods";
import { loadCatalogRows } from "../kept-foods-db";
import { claraSignal } from "../signal";
import type { ClaraContext, Skill, ToolResult } from "../types";
import { forgetPerson, personFor } from "./dish/person";

export const KITCHEN_TOOL = "kitchen_update";
export const MAX_KITCHEN_NAMES = 60;

/** What one tool call needs to know about them. */
export interface Kitchen {
  /** The catalog their diet and Bad list allow, with what is at home marked. */
  rows: CatalogRow[];
  /** Asked only about a food none of those rows is: is it one their diet or Bad list rules out? */
  banned(name: string): boolean;
}

/** Effects, injected so every path is unit-tested without a database. */
export interface KitchenDeps {
  load(ctx: ClaraContext): Promise<Kitchen>;
  write(patientId: string, change: { add: string[]; remove: string[] }): Promise<void>;
}

/** One food's name however it is typed: any case, one or many. */
const nameOf = (name: string) => name.toLowerCase().trim().split(/\s+/).map((w) => singularize(w)).join(" ");

const inCatalog = (said: string) => catalogItemNames().some((n) => nameOf(n) === nameOf(said));

export const prismaKitchenDeps: KitchenDeps = {
  load: async (ctx) => {
    // A copy of ctx: the person is memoized per ctx, and the dish skill must not
    // get this one, which was loaded without the brain's reads.
    const person = await personFor({ ...ctx }, async () => NO_BRAIN_ROWS);
    if (!person) throw new Error("no profile");
    const bad = person.patient.ingredientPreferences.map((p) => p.ingredient.name);
    return {
      rows: await loadCatalogRows(ctx.patientId, person.matchers),
      // A catalog food that no allowed row is was ruled out by their diet or Bad list.
      banned: (name) => [...bad, ...catalogItemNames()].some((food) => homeFoodMatches(food, name)),
    };
  },
  write: async (patientId, { add, remove }) => {
    await prisma.$transaction(pantryWrites(prisma, patientId, add, remove));
  },
};

/** The food meant by a generic word that several catalog foods answer to. */
export const KITCHEN_DEFAULTS: Readonly<Record<string, string>> = {
  rice: "Jasmine rice",
  onion: "Yellow onions",
  tomato: "Roma tomatoes",
  potato: "Russet potatoes",
  egg: "Large eggs",
  butter: "Unsalted butter",
  pasta: "Spaghetti",
  milk: "Whole milk",
};

const MAX_OPTIONS = 6;

export interface KitchenMatch {
  matched: { said: string; row: CatalogRow }[];
  /** Words that could be more than one food: nothing is saved until they say which. */
  unclear: { said: string; options: string[] }[];
  notFound: string[];
}

/** The row with the very name they said. */
const sameNamed = <R extends { name: string }>(said: string, rows: readonly R[]) => rows.find((r) => nameOf(r.name) === nameOf(said));

/** The one food among `rows` that a name means: the same name, or the only one that is it. null when none or several are. */
export function onlyFoodFor<R extends { name: string }>(said: string, rows: readonly R[]): R | null {
  const same = sameNamed(said, rows);
  if (same) return same;
  const is = rows.filter((r) => homeFoodMatches(r.name, said));
  return is.length === 1 ? is[0] : null;
}

/** Which catalog food each said name means. A food said twice is matched once. */
export function matchKitchen(names: readonly string[], rows: readonly CatalogRow[]): KitchenMatch {
  const out: KitchenMatch = { matched: [], unclear: [], notFound: [] };
  const seen = new Set<string>();
  const used = new Set<string>();
  const take = (said: string, row: CatalogRow) => {
    if (used.has(row.id)) return;
    used.add(row.id);
    out.matched.push({ said, row });
  };
  for (const said of names) {
    const key = nameOf(said);
    if (seen.has(key)) continue;
    seen.add(key);
    const same = sameNamed(said, rows);
    if (same) {
      take(said, same);
      continue;
    }
    // A catalog food said by its own name means that food only: with it ruled
    // out or not at home, a look-alike ("Yellow onions" for "red onions") is not it.
    if (inCatalog(said)) {
      out.notFound.push(said);
      continue;
    }
    const words = key.split(" ");
    const is = new Set(rows.filter((r) => homeFoodMatches(r.name, said)));
    // A name that only holds the word ("Chicken thighs" for "chicken") is a choice too.
    const options = rows.filter((r) => is.has(r) || words.every((w) => nameOf(r.name).split(" ").includes(w)));
    const fallback = Object.hasOwn(KITCHEN_DEFAULTS, key) ? rows.find((r) => r.name === KITCHEN_DEFAULTS[key]) : undefined;
    if (options.length === 1 && is.size === 1) take(said, options[0]);
    else if (fallback) take(said, fallback);
    else if (options.length > 0) out.unclear.push({ said, options: options.slice(0, MAX_OPTIONS).map((r) => r.name) });
    else out.notFound.push(said);
  }
  return out;
}

const NOTE = "Tell them in one short sentence what was added or removed, naming each food as saved. If unclear has foods, ask which one they mean, offering its options, in one short question. If notFound or notAllowed has foods, name them and say they could not be added. Do not list the whole kitchen.";

/** The names in one list of the input; null when it is not a list of names. */
function namesIn(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return null;
  return value.map((v: string) => v.trim()).filter(Boolean);
}

export function makeKitchenHandlers(deps: KitchenDeps = prismaKitchenDeps) {
  const update = async (ctx: ClaraContext, input: Record<string, unknown>): Promise<ToolResult> => {
    const add = namesIn(input.add);
    const remove = namesIn(input.remove);
    if (!add || !remove || add.length + remove.length === 0 || add.length + remove.length > MAX_KITCHEN_NAMES) {
      return { ok: false, reason: "INVALID_INPUT", message: `add and remove are lists of food names: at least one name, at most ${MAX_KITCHEN_NAMES} in all` };
    }
    try {
      const { rows, banned } = await deps.load(ctx);
      const bought = matchKitchen(add, rows);
      const gone = matchKitchen(remove, rows.filter((r) => r.atHome));
      const notFound = [...gone.notFound];
      const notAllowed: string[] = [];
      for (const said of bought.notFound) {
        // A catalog food by its own name that is not among the allowed rows is ruled out.
        ((inCatalog(said) || banned(said)) ? notAllowed : notFound).push(said);
      }
      const added = bought.matched.filter((m) => !m.row.atHome).map((m) => m.row);
      const removed = gone.matched.map((m) => m.row);
      if (added.length + removed.length > 0) {
        await deps.write(ctx.patientId, { add: added.map((r) => r.id), remove: removed.map((r) => r.id) });
        // A dish asked for later in this turn must see the new kitchen.
        forgetPerson(ctx);
      }
      return {
        ok: true,
        data: {
          added: added.map((r) => r.name),
          alreadyThere: bought.matched.filter((m) => m.row.atHome).map((m) => m.row.name),
          removed: removed.map((r) => r.name),
          unclear: [...bought.unclear, ...gone.unclear],
          notFound,
          notAllowed,
          note: NOTE,
        },
      };
    } catch (err) {
      claraSignal("kitchen-failed", (err as Error)?.message ?? String(err));
      return { ok: false, reason: "FAILED", message: "I couldn't save that just now." };
    }
  };

  return { update };
}

export const kitchenSkill: Skill = {
  name: "kitchen",
  promptFragment: "",
  tools: [
    // Not isWrite: that lets a tool run only right after answer boxes, which would block "I bought eggs", and marking a food at home is easily undone.
    {
      def: {
        name: KITCHEN_TOOL,
        description:
          "Save what they have at home. Use it when the person says what they have at home, bought, or ran out of. Pass each food as they said it, one food per entry; never guess foods they did not name.",
        input_schema: {
          type: "object",
          properties: {
            add: { type: "array", items: { type: "string" }, description: "Foods they have at home or bought." },
            remove: { type: "array", items: { type: "string" }, description: "Foods they ran out of or no longer have." },
          },
        },
      },
      handler: makeKitchenHandlers().update,
    },
  ],
};
