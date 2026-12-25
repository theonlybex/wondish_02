/**
 * The person a dish is made for: their diet, their kitchen and their dish brain, loaded once per tool call.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { prisma } from "@/lib/db";
import { PATIENT_FOOD_MAP_INCLUDE } from "@/lib/food-map";
import { derivePatientBans, buildDietMatchers, type DerivedBans, type DietMatchers } from "@/lib/diet-match";
import { dailySodiumLimitMg } from "@/lib/sodium-limit";
import { foodMatches, NO_KEPT_FOODS, type KeptFoods } from "@/lib/clara/kept-foods";
import { catalogIds, keptFoodsFrom, loadKeptMarks } from "@/lib/clara/kept-foods-db";
import { NO_BRAIN_ROWS, type BrainRows, type DishBrain } from "@/lib/clara/dish-brain";
import { proteinKind } from "@/lib/clara/dish-protein";
import { loadBrainRows } from "@/lib/clara/dish-brain-db";
import { DEFAULT_DISH_RULES, DISH_RULE_KEYS, ruleFood, ruleFoodMatches, storedRulesFrom, type DishRules } from "@/lib/clara/dish-rules";
import { catalogFoodVocabulary } from "@/lib/dish-plausibility";
import { claraSignal } from "../../signal";
import type { ClaraContext } from "../../types";
import { safeBrainFrom } from "./safe-brain";

/** Everything about this person the generator and the library need, loaded once per request. */
export interface Person {
  patient: NonNullable<Awaited<ReturnType<typeof loadPatient>>>;
  bans: DerivedBans;
  matchers: DietMatchers;
  sodiumLimitMg: number;
  /** What they keep at home and love, through the same matchers (a banned or disliked food is never here). */
  kept: KeptFoods;
  /** The marks could not be read in time, so `kept` is empty without that meaning nothing is marked. */
  keptUnread?: boolean;
  /** Everything the dish brain knows about them (lib/clara/dish-brain.ts), under the live switches. */
  brain: DishBrain;
}

/**
 * The person as they are for THIS dish: a food they just said they do not have is not at home
 * (live swap run, 2026-11-22: "Build this Dinner on Ground beef" was said to someone who had just
 * tapped "I don't have this" on the beef, and the variety line asked for the rice they lacked).
 * The marks themselves are not changed.
 */
export function personWithout(person: Person, without: readonly string[] | undefined): Person {
  if (!without || without.length === 0) return person;
  const gone = (name: string) => without.some((w) => foodMatches(w, name));
  const goneKeys = new Set(without.map((w) => proteinKind(w)?.key).filter((k): k is string => !!k));
  const kept: KeptFoods = {
    proteinKeys: person.kept.proteinKeys.filter((k) => !goneKeys.has(k)),
    proteinNames: person.kept.proteinNames.filter((n) => !gone(n)),
    atHome: person.kept.atHome.filter((n) => !gone(n)),
    favorites: person.kept.favorites,
  };
  const brain: DishBrain = {
    ...person.brain,
    kept: { ...person.brain.kept, proteinKeys: person.brain.kept.proteinKeys.filter((k) => !goneKeys.has(k)), proteinNames: person.brain.kept.proteinNames.filter((n) => !gone(n)), atHome: person.brain.kept.atHome.filter((n) => !gone(n)) },
    home: person.brain.home.filter((p) => !goneKeys.has(p.key) && !gone(p.name)),
    basics: person.brain.basics.filter((n) => !gone(n)),
  };
  return { ...person, kept, brain };
}

/** The live switches. A mutable object only so the simulation (and piece D) can flip one; all on. */
export const dishRulesNow: { rules: DishRules } = { rules: { ...DEFAULT_DISH_RULES } };

/**
 * This person's rules: their switches from "How Clara cooks" (a switch is on only when both theirs
 * and the live one are; the live ones are all on outside the simulation) and their own rules that
 * are switched on. A missing or malformed stored value is every switch on and no rules.
 */
function rulesFor(patient: { claraRules?: unknown }): { rules: DishRules; userRules: string[] } {
  const stored = storedRulesFrom(patient.claraRules ?? null);
  const rules = { ...stored.switches };
  for (const k of DISH_RULE_KEYS) rules[k] = stored.switches[k] && dishRulesNow.rules[k];
  return { rules, userRules: stored.mine.filter((r) => r.on).map((r) => r.text) };
}

/**
 * A food their own rule rules out is not something to cook from, whatever is marked: "Never put
 * spinach in my dishes" beside "At home: Spinach" in one prompt (live rules run, 2026-11-22).
 */
function keptWithoutRuleFoods(kept: KeptFoods, userRules: readonly string[]): KeptFoods {
  const foods = userRules.map(ruleFood).filter((f): f is string => f !== null);
  if (foods.length === 0) return kept;
  const ok = (name: string) => !foods.some((f) => ruleFoodMatches(f, name));
  const proteinNames = kept.proteinNames.filter(ok);
  return {
    proteinNames,
    proteinKeys: kept.proteinKeys.filter((k) => proteinNames.some((n) => proteinKind(n)?.key === k)),
    atHome: kept.atHome.filter(ok),
    favorites: kept.favorites.filter(ok),
  };
}

/** The brain reads, injectable so tests can stand in for the database (createLiveDishDeps). */
export type BrainRowsLoader = (patientId: string, today: string) => Promise<BrainRows>;

function loadPatient(id: string) {
  return prisma.patient.findFirst({ where: { id }, include: PATIENT_FOOD_MAP_INCLUDE });
}

/** The longest the at-home and favourite marks may hold up a dish, ms. */
const KEPT_FOODS_BUDGET_MS = 1_500;

/** `work`, or `fallback` once `ms` pass. The timer is always cleared and never keeps the process alive. */
export async function withinMs<T>(ms: number, work: Promise<T>, fallback: T, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      onTimeout?.();
      resolve(fallback);
    }, ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// One load per tool call: dish_plan_today asks for up to three dishes with the
// same ctx, and the generator and the library both need the person.
const personMemo = new WeakMap<ClaraContext, Promise<Person | null>>();
/** After a write that changes who they are: the next load of this ctx reads again. */
export function forgetPerson(ctx: ClaraContext): void {
  personMemo.delete(ctx);
}
export function personFor(ctx: ClaraContext, loadRows: BrainRowsLoader = loadBrainRows): Promise<Person | null> {
  let p = personMemo.get(ctx);
  if (!p) {
    p = (async () => {
      // The marks and the brain reads need only the id: read them alongside the patient, not after.
      const marks = loadKeptMarks(ctx.patientId);
      marks.catch(() => {}); // handled below; never an unhandled rejection if the patient is missing
      const rows = Promise.resolve().then(() => loadRows(ctx.patientId, ctx.today));
      rows.catch(() => {}); // as above
      const patient = await loadPatient(ctx.patientId);
      if (!patient) return null;
      // The person's own today decides which trigger trials are enforced.
      const bans = derivePatientBans(patient, new Date(`${ctx.today}T12:00:00`));
      const matchers = buildDietMatchers(bans);
      // Never fails or stalls the dish: without the marks, dishes are as they were before them.
      // The marks and the brain reads wait together, so the two caps overlap: 1.5 s at worst, not 3.
      let keptUnread = false;
      const [kept, brainRows] = await Promise.all([
        withinMs(
          KEPT_FOODS_BUDGET_MS,
          marks.then((m) => keptFoodsFrom(m, matchers)),
          NO_KEPT_FOODS,
          () => {
            keptUnread = true;
            claraSignal("kept-foods-slow", `over ${KEPT_FOODS_BUDGET_MS} ms; serving without them`);
          },
        ).catch((err) => {
          keptUnread = true;
          claraSignal("kept-foods-failed", `${(err as Error)?.message ?? String(err)}`);
          return NO_KEPT_FOODS;
        }),
        // Each read already fails soft (loadBrainRows); this catch is for an injected loader that rejects.
        withinMs(
          KEPT_FOODS_BUDGET_MS,
          rows,
          NO_BRAIN_ROWS,
          () => claraSignal("brain-reads-slow", `over ${KEPT_FOODS_BUDGET_MS} ms; serving without them`),
        ).catch((err) => {
          claraSignal("brain-reads-failed", `${(err as Error)?.message ?? String(err)}`);
          return NO_BRAIN_ROWS;
        }),
      ]);
      const sodiumLimitMg = dailySodiumLimitMg(patient.healthConditions.map((h) => h.condition.name));
      return {
        patient,
        bans,
        matchers,
        sodiumLimitMg,
        kept,
        ...(keptUnread ? { keptUnread } : {}),
        brain: safeBrainFrom({ kept: keptWithoutRuleFoods(kept, rulesFor(patient).userRules), ...rulesFor(patient), rows: brainRows, today: ctx.today, patient, matchers, sodiumLimitMg }),
      };
    })();
    personMemo.set(ctx, p);
    p.catch(() => personMemo.delete(ctx));
  }
  return p;
}

/** A small in-process cache: the catalog and the library change rarely, and every dish reads them. */
export function cached<T>(ttlMs: number, load: () => Promise<T>): () => Promise<T> {
  let at = 0;
  let value: Promise<T> | null = null;
  return () => {
    if (!value || Date.now() - at > ttlMs) {
      at = Date.now();
      value = load();
      value.catch(() => {
        value = null;
      });
    }
    return value;
  };
}

export const CACHE_MS = 10 * 60_000;
export const catalogTokens = cached(CACHE_MS, async () =>
  catalogFoodVocabulary((await prisma.ingredient.findMany({ select: { name: true } })).map((i) => i.name)),
);

export interface CatalogFood { id: string; name: string }
/** The catalog's foods with their ids, for anyone. The ten-minute cache the at-home marks are read through. */
export const catalogFoods = async (): Promise<CatalogFood[]> => [...(await catalogIds())].map(([name, id]) => ({ id, name }));
