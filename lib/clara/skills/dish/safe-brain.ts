/**
 * The dish brain and the steer for one ask, built so that a bug in either never fails a dish.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import type { DietMatchers } from "@/lib/diet-match";
import { NO_KEPT_FOODS } from "@/lib/clara/kept-foods";
import { brainFrom, steerForAsk, NO_BRAIN_ROWS, type AskSteer, type DishBrain } from "@/lib/clara/dish-brain";
import { levelCeilings } from "@/lib/clara/level-steer";
import { DEFAULT_DISH_RULES } from "@/lib/clara/dish-rules";
import { claraSignal } from "../../signal";
import type { DishAsk } from "./types";

/**
 * steerForAsk, and never a throw: a bug or a malformed value in it rejected the generator and the
 * library alike, so every request for that person ended "couldn't make one" (final review,
 * 2026-11-21). The fallback steers nothing (no protein rule, no choice, no size, no levels) but
 * keeps every limit: the sodium ceiling is their daily sodium limit and the other upper limits stand.
 */
export function safeSteerForAsk(brain: DishBrain, ask: DishAsk, who: { patientId: string; today: string }): AskSteer {
  try {
    return steerForAsk(brain, ask, who);
  } catch (err) {
    claraSignal("steer-failed", `serving without it: ${(err as Error)?.message ?? String(err)}`);
    let ceilings: AskSteer["ceilings"];
    try {
      ceilings = levelCeilings({ mealType: ask.mealType, sodiumLimitMg: brain.sodiumLimitMg, week: [] });
    } catch (inner) {
      claraSignal("level-ceilings-failed", `${(inner as Error)?.message ?? String(inner)}`);
      ceilings = { sodium: brain.sodiumLimitMg };
    }
    return {
      ruleOn: false,
      choice: null,
      need: "free",
      target: { calories: null, dayCalories: null, band: null, split: null, leanings: [] },
      levels: [],
      ceilings,
    };
  }
}

/**
 * brainFrom, and never a throw (see safeSteerForAsk): with the reads first, then without them,
 * then the smallest brain that still carries their diet and their sodium limit.
 */
export function safeBrainFrom(a: Parameters<typeof brainFrom>[0] & { matchers: DietMatchers; sodiumLimitMg: number }): DishBrain {
  try {
    return brainFrom(a);
  } catch (err) {
    claraSignal("brain-failed", `serving without its reads: ${(err as Error)?.message ?? String(err)}`);
  }
  try {
    return brainFrom({ ...a, rows: NO_BRAIN_ROWS });
  } catch (err) {
    claraSignal("brain-minimal", `only their diet and sodium limit are kept: ${(err as Error)?.message ?? String(err)}`);
    return {
      rules: a.rules ?? { ...DEFAULT_DISH_RULES },
      userRules: [],
      ruleFoods: [],
      kept: NO_KEPT_FOODS,
      usedRecently: [],
      home: [],
      favourites: [],
      basics: [],
      dayCalories: null,
      conditionNames: [],
      motivationNames: [],
      sodiumLimitMg: a.sodiumLimitMg,
      week: [],
      picture: null,
      today: null,
      usedToday: [],
      matchers: a.matchers,
    };
  }
}
