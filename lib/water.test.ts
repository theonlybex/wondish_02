import { test } from "node:test";
import assert from "node:assert/strict";
import { validateWaterBody, waterGoal, waterWindowStart, WATER_DEFAULT_GOAL } from "./water";

const today = "2026-12-15";
const check = (body: unknown) => validateWaterBody(body, today);

test("validation: body must be an object", () => {
  for (const b of [null, "x", 5, [], undefined]) {
    const r = check(b);
    assert.ok(!r.ok && r.field === "body" && r.status === 422);
  }
});

test("validation: date is a real day, not after tomorrow", () => {
  for (const d of [undefined, "2026-12-1", "12/15/2026", "2026-02-30", "2026-13-01", 20261215, "2026-12-17"]) {
    const r = check({ date: d, glasses: 1 });
    assert.ok(!r.ok && r.field === "date", String(d));
  }
  assert.ok(check({ date: "2026-12-16", glasses: 1 }).ok); // a time zone ahead
  assert.ok(check({ date: "2026-12-15", glasses: 1 }).ok);
  assert.ok(check({ date: "2026-12-01", glasses: 1 }).ok);
  // A real leap day, but years back: refused as too long ago (changed 2026-12-17).
  assert.ok(!check({ date: "2024-02-29", glasses: 1 }).ok);
});

test("validation: glasses is a whole number from 0 to 30", () => {
  for (const g of [undefined, null, "3", NaN, Infinity, 1.5, -1, 31]) {
    // (undefined and null: refused because no goal is sent with them)
    const r = check({ date: today, glasses: g });
    assert.ok(!r.ok && r.field === "glasses", String(g));
  }
  for (const g of [0, 1, 30]) {
    const r = check({ date: today, glasses: g });
    assert.ok(r.ok && r.glasses === g && r.goal === null);
  }
});

test("validation: goal is optional, 4 to 16 when sent", () => {
  for (const goal of ["8", 3, 17, 8.5, NaN]) {
    const r = check({ date: today, glasses: 1, goal });
    assert.ok(!r.ok && r.field === "goal", String(goal));
  }
  const none = check({ date: today, glasses: 1, goal: null });
  assert.ok(none.ok && none.goal === null);
  const ten = check({ date: today, glasses: 1, goal: 10 });
  assert.ok(ten.ok && ten.goal === 10 && ten.date === today);
});

test("the goal defaults to 8 and stays in range", () => {
  assert.equal(waterGoal(null), WATER_DEFAULT_GOAL);
  assert.equal(waterGoal(undefined), 8);
  assert.equal(waterGoal(10), 10);
  assert.equal(waterGoal(2), 4);
  assert.equal(waterGoal(99), 16);
});

test("the window is 14 days ending today", () => {
  assert.equal(waterWindowStart("2026-12-15"), "2026-12-02");
  assert.equal(waterWindowStart("2027-01-05"), "2026-12-23");
});

test("validation: a goal may be sent alone, with no glasses, and then no count is written", () => {
  const r = check({ date: today, goal: 10 });
  assert.ok(r.ok && r.glasses === null && r.goal === 10);
  const both = check({ date: today, glasses: 3, goal: 10 });
  assert.ok(both.ok && both.glasses === 3 && both.goal === 10);
  const neither = check({ date: today });
  assert.ok(!neither.ok && neither.field === "glasses");
});

import { plausibleToday } from "./water";

test("today must be a real date within two days of the server's", () => {
  const now = new Date(Date.UTC(2026, 11, 17, 12));
  for (const ok of ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]) assert.ok(plausibleToday(ok, now), ok);
  for (const bad of ["2099-01-01", "2026-12-14", "2026-12-20", "2026-02-30", "1990-01-01", "nope"]) assert.ok(!plausibleToday(bad, now), bad);
});

test("a date older than the days the phone keeps is refused", () => {
  const old = validateWaterBody({ date: "2026-11-01", glasses: 1 }, today);
  assert.ok(!old.ok && old.field === "date");
  assert.ok(validateWaterBody({ date: "2026-12-02", glasses: 1 }, today).ok);
});
