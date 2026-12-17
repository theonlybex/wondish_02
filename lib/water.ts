// Clara water: glasses of water a day, counted on the phone and kept here.
// PURE (no Prisma) so the route's rules are tested without a database.
// GET and PUT /api/numbers/water use it; the numbers match the app's WaterLog.
import { addDays } from "@/lib/local-date";

export const WATER_DEFAULT_GOAL = 8;
export const WATER_GOAL_MIN = 4;
export const WATER_GOAL_MAX = 16;
// A day never counts more than this (a stuck finger, not a person).
export const WATER_MAX_GLASSES = 30;
// Days sent back by GET, today included: what the phone keeps.
export const WATER_DAYS_KEPT = 14;

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type WaterValidation =
  | { ok: true; date: string; glasses: number | null; goal: number | null }
  | { ok: false; status: 422; error: string; field: "body" | "date" | "glasses" | "goal" };

// A real calendar date: "2026-02-30" rolls into March and does not round-trip.
function isRealLocalDate(s: string): boolean {
  if (!LOCAL_DATE_RE.test(s)) return false;
  return addDays(s, 0) === s;
}

// { date: "YYYY-MM-DD", glasses?: 0..30, goal?: 4..16 }. `today` is the phone's
// local date; a day after tomorrow is refused (a time zone ahead is not).
// `glasses` may be left out when a goal is sent: a change of goal alone must
// not write a count, or a phone that has not yet read today's glasses would
// replace them with its own (found 2026-12-17).
export function validateWaterBody(body: unknown, today: string): WaterValidation {
  const fail = (field: "body" | "date" | "glasses" | "goal", error: string): WaterValidation => ({ ok: false, status: 422, error, field });
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("body", "body must be an object");
  const b = body as Record<string, unknown>;

  if (typeof b.date !== "string" || !isRealLocalDate(b.date)) return fail("date", "date must be a real YYYY-MM-DD date");
  if (b.date > addDays(today, 1)) return fail("date", "date cannot be in the future");

  const goalSent = b.goal !== undefined && b.goal !== null;
  let glasses: number | null = null;
  const g = b.glasses;
  if (g === undefined || g === null) {
    if (!goalSent) return fail("glasses", "glasses is required unless a goal is sent");
  } else if (typeof g !== "number" || !Number.isInteger(g) || g < 0 || g > WATER_MAX_GLASSES) {
    return fail("glasses", `glasses must be a whole number from 0 to ${WATER_MAX_GLASSES}`);
  } else {
    glasses = g;
  }

  let goal: number | null = null;
  if (b.goal !== undefined && b.goal !== null) {
    if (typeof b.goal !== "number" || !Number.isInteger(b.goal) || b.goal < WATER_GOAL_MIN || b.goal > WATER_GOAL_MAX) {
      return fail("goal", `goal must be a whole number from ${WATER_GOAL_MIN} to ${WATER_GOAL_MAX}`);
    }
    goal = b.goal;
  }
  return { ok: true, date: b.date, glasses, goal };
}

// The goal the person sees: their own when it is in range, else the default.
export function waterGoal(stored: number | null | undefined): number {
  if (typeof stored !== "number" || !Number.isInteger(stored)) return WATER_DEFAULT_GOAL;
  return Math.min(Math.max(stored, WATER_GOAL_MIN), WATER_GOAL_MAX);
}

// The first local date GET sends back for a `today`.
export function waterWindowStart(today: string): string {
  return addDays(today, -(WATER_DAYS_KEPT - 1));
}
