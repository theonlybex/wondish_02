import test from "node:test";
import assert from "node:assert/strict";
import { needsPremium, premiumGatesOn, PREMIUM_REQUIRED } from "./premium-gate";

test("the gates are off unless the flag is exactly 1", () => {
  assert.equal(premiumGatesOn(undefined), false);
  assert.equal(premiumGatesOn(""), false);
  assert.equal(premiumGatesOn("true"), false);
  assert.equal(premiumGatesOn("1"), true);
});

test("only a member without Premium is refused, and only with the gates on", () => {
  assert.equal(needsPremium(false, undefined), false);
  assert.equal(needsPremium(false, "1"), true);
  assert.equal(needsPremium(true, "1"), false);
  assert.equal(needsPremium(true, undefined), false);
});

test("the refusal carries the words the app reads", () => {
  assert.equal(PREMIUM_REQUIRED.error, "Premium required");
  assert.equal(PREMIUM_REQUIRED.code, "PREMIUM_REQUIRED");
});

import { makeMemorySkill, type MemoryDeps } from "./skills/memory";
import type { ClaraContext } from "./types";

test("with the gates on, a member without Premium cannot save a memory but can still forget one", async () => {
  const calls: string[] = [];
  const deps = new Proxy({}, { get: (_t, name: string) => async () => { calls.push(name); return name === "list" ? [] : { id: "m1", text: "x" }; } }) as unknown as MemoryDeps;
  const skill = makeMemorySkill(deps);
  const tool = (name: string) => skill.tools.find((t) => t.def.name === name)!;
  const ctx = (isPremium: boolean) => ({ patientId: "p", accountId: "a", firstName: "Ana", isPremium, today: "2026-12-10", surface: "ios", disabledSkills: [] }) as ClaraContext;
  const before = process.env.CLARA_PREMIUM_GATES;
  process.env.CLARA_PREMIUM_GATES = "1";
  try {
    const refused = await tool("memory_save").handler(ctx(false), { text: "likes lentils" });
    assert.ok(!refused.ok && refused.reason === "NEEDS_PREMIUM");
    assert.deepEqual(calls, []);
    const forgot = await tool("memory_forget").handler(ctx(false), { id: "m1" });
    assert.ok(!(!forgot.ok && forgot.reason === "NEEDS_PREMIUM"));
    const saved = await tool("memory_save").handler(ctx(true), { text: "likes lentils" });
    assert.ok(!(!saved.ok && saved.reason === "NEEDS_PREMIUM"));
  } finally {
    if (before === undefined) delete process.env.CLARA_PREMIUM_GATES;
    else process.env.CLARA_PREMIUM_GATES = before;
  }
});
