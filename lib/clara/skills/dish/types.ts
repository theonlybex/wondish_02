/**
 * The dish ask and its types: what a dish is asked for, and the effects the handlers are given.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { LEVELS, type FullLevelKey } from "@/lib/level-catalogue";
import type { FridgeRecipe } from "@/lib/fridge";
import type { DishVerdict } from "@/lib/clara/dish-judge";
import type { FromHome } from "@/lib/clara/protein-rule";
import type { LevelSummary } from "@/lib/levels";
import type { ClaraContext } from "../../types";

export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
export type DishMealType = (typeof MEAL_TYPES)[number];
export const OCCASIONS = ["normal", "eating_out", "guests", "little_time"] as const;
export type Occasion = (typeof OCCASIONS)[number];

/** What the generator is asked for. `summary` lets it lean into this week's levels. */
export interface DishAsk {
  mealType: DishMealType;
  maxMinutes?: number;
  servings?: number;
  summary: LevelSummary;
  /** Set only while there are not enough logs: levels from the onboarding answers. */
  picture?: StartingPicture;
  /**
   * What they asked to cook, in their words ("eggs", "a chicken stir-fry"):
   * the dish's main idea. Absent for "what should I eat". Travels the same
   * path as maxMinutes: into the generator prompt, the library ranking and
   * the pick; every gate runs on the result exactly as without it.
   */
  wants?: string;
  /**
   * Dishes this chat already showed them ("something else"): the generator is
   * told not to repeat them, and a dish with one of these names is never served.
   */
  avoid?: string[];
  /**
   * Set by dish_plan_today only. Lunch and dinner are made at the same time on the
   * same chosen protein, so each is told its part of the day: a lighter lunch, a
   * fuller dinner. Prompt only; no gate reads it.
   */
  dayPlan?: boolean;
  /**
   * The ingredients check before cooking (piece B): they were about to cook `dish` and do not
   * have `from`. Set together with `wants` (what takes its place) and `without`.
   */
  swap?: { dish: string; from: string; ingredients: string[]; steps: string[]; calories: number; others: string[] };
  /** Foods they said they do not have: told to the generator, and a dish that uses one is dropped by the judge. */
  without?: string[];
}

/** The onboarding "starting picture": levels they probably get little of / a lot of. */
export interface StartingPicture {
  little: FullLevelKey[];
  aLot: FullLevelKey[];
}

/** Absent, malformed or empty stored JSON is "no picture". Only known level keys are kept. */
export function parseStartingPicture(raw: unknown): StartingPicture | null {
  if (!raw || typeof raw !== "object") return null;
  const known = new Set<string>(LEVELS.map((l) => l.key));
  const keys = (v: unknown): FullLevelKey[] =>
    Array.isArray(v) ? [...new Set(v.filter((k): k is FullLevelKey => typeof k === "string" && known.has(k)))] : [];
  const o = raw as Record<string, unknown>;
  const pic = { little: keys(o.little), aLot: keys(o.aLot) };
  return pic.little.length === 0 && pic.aLot.length === 0 ? null : pic;
}

/** What generateOne hands the generator: the deadline, and the test that lets it stop early. */
export interface GenerateOptions {
  /** Aborted when the time budget runs out: return what passed the gates so far. */
  signal?: AbortSignal;
  /**
   * The card's own test (pickDish). The generator may stop reading the model
   * as soon as one gated candidate passes it — the dish is served while the
   * model would still be writing the others.
   */
  accept?: (r: FridgeRecipe) => boolean;
  /** Simulation/diagnostics only: where each candidate ended up. */
  trace?: (e: CandidateTrace) => void;
  /**
   * Every candidate the judge did not fail, "pass" or "relaxed", before
   * `accept` is asked. A "relaxed" one is reported here only, never returned:
   * it is ladder step 2 (generateOne).
   */
  judged?: (j: JudgedDish) => void;
}

/** A dish that passed the gates, with the judge's verdict and its "from your kitchen" line (null when nothing is marked). */
export interface JudgedDish {
  recipe: FridgeRecipe; verdict: DishVerdict; fromHome: FromHome | null;
  /** Its ingredients that are neither at home nor open; [] when cooking from home is off. */
  needs: string[];
  /** The catalog id of each of `needs` that is one catalog food, by its name in `needs`. */
  needIds?: ReadonlyMap<string, string>;
  /** How many of `needs` count against the dish: not the protein it is built on when the protein rule allowed it. */
  homeMisses: number;
  /** Set by the generator: built on the protein chosen for today. Absent from the library and when no protein is chosen. */
  onTodaysProtein?: boolean;
}

export type CandidateTrace = {
  /** ms since the generator started. */
  ms: number;
  name: string;
  /**
   * "kept": the judge failed it on the at-home protein rule. "judge": the judge
   * failed it on honesty or a level limit. "relaxed": only the size or the
   * protein share failed; kept aside for ladder step 2.
   */
  stage: "parse" | "safety" | "gates" | "kept" | "judge" | "relaxed" | "card" | "accepted";
  /** The judge's reasons, when the judge dropped it. */
  reasons?: string[];
};

/** Effects, injected so every handler path is unit-tested without a DB or a model. */
export interface DishDeps {
  loadSummary(patientId: string, today: string): Promise<LevelSummary>;
  /** Candidates that have ALREADY passed every server-side gate; [] when none did. */
  generate(ctx: ClaraContext, ask: DishAsk, opts?: GenerateOptions): Promise<FridgeRecipe[]>;
  /**
   * The safety net: library recipes that ALREADY passed the planner's rule
   * filter and every gate a generated dish passes, best first; [] when none.
   * Started alongside the model call, read only when no generated dish is served.
   * `judged` hears the verdict of each recipe returned.
   */
  library?(ctx: ClaraContext, ask: DishAsk, signal?: AbortSignal, judged?: (j: JudgedDish) => void): Promise<FridgeRecipe[]>;
  /** The model's time budget per dish, ms (DISH_BUDGET_MS when absent). */
  budgetMs?: number;
  loggedMealTypes(patientId: string, today: string): Promise<string[]>;
  /** Optional so older callers keep working; used only while logs are not enough. */
  loadStartingPicture?(patientId: string): Promise<StartingPicture | null>;
  /**
   * Why what they asked to cook breaks one of THEIR rules ("allergy: egg"),
   * [] when it does not. Asked before any dish is looked for, only when
   * `wants` is set. A pre-check, not the safety gate: the gates still judge
   * every dish that is served.
   */
  requestConflicts?(ctx: ClaraContext, wants: string): Promise<string[]>;
  /**
   * What decides whether to ask what is at home before a dish: how many foods are marked (counted
   * whatever the switch says), the cookFromHome switch, and the day they last skipped the question.
   */
  kitchen?(ctx: ClaraContext): Promise<{ marked: number; cookFromHome: boolean; skippedOn: string | null }>;
  /** Stores ctx.today as the day they skipped the question. */
  skipKitchenAsk?(ctx: ClaraContext): Promise<void>;
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
