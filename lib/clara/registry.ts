import type { Skill, SkillTool, ToolDef } from "./types";
import { profileSkill } from "./skills/profile";
import { logsSkill } from "./skills/logs";
import { nutritionSkill } from "./skills/nutrition";
import { planSkill } from "./skills/plan";
import { dishSkill } from "./skills/dish";
import { kitchenSkill } from "./skills/kitchen";
import { gapSkill } from "./gap";

/**
 * Product skills — subject to CLARA_SKILLS. A skill cycle adds exactly one
 * import and one array entry here; nothing else in the runtime changes.
 */
export const ALL_SKILLS: Skill[] = [profileSkill, logsSkill, nutritionSkill, planSkill, dishSkill, kitchenSkill];

/**
 * Web "Clara" chat is narrowed to dish-check + Q&A (2026-09-07): READ-ONLY
 * skills only. It answers questions, checks dishes against the user's dietary
 * profile, and suggests alternatives — it does NOT log meals or change the
 * plan (those live on their own screens, and dropping those tools also cuts
 * per-message cost). profileSkill + nutritionSkill are read-only;
 * logsSkill (add/delete) and planSkill (swap/write) are intentionally excluded.
 */
export const CHAT_SKILLS: Skill[] = [profileSkill, nutritionSkill];

/**
 * Runtime skills are always active: gap_report is how we learn what to build
 * next, so a CLARA_SKILLS value must never be able to silence it.
 */
export const RUNTIME_SKILLS: Skill[] = [gapSkill];

/**
 * CLARA_SKILLS is an allow-list of product skill names ("profile,logs"). Unset
 * ⇒ all registered product skills are active; empty string ⇒ none (kill
 * switch). Unknown tokens are ignored so a stale env value can never crash the
 * route. Runtime skills are appended regardless.
 */
export function resolveActiveSkills(all: Skill[], envValue: string | undefined): Skill[] {
  if (envValue === undefined) return [...all, ...RUNTIME_SKILLS];
  const allowed = new Set(
    envValue.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
  );
  return [...all.filter((s) => allowed.has(s.name)), ...RUNTIME_SKILLS];
}

export function buildToolDefs(active: Skill[]): ToolDef[] {
  return active.flatMap((s) => s.tools.map((t) => t.def));
}

export function findTool(active: Skill[], name: string): SkillTool | null {
  for (const skill of active) {
    const hit = skill.tools.find((t) => t.def.name === name);
    if (hit) return hit;
  }
  return null;
}

/**
 * The domain tie-breaker table (spec §4.1 Layer 3, entered in S1). Each row
 * whose tools belong to a skill is CONDITIONAL on that skill being active:
 * with CLARA_SKILLS excluding "logs" (a dark launch), telling Clara "intake →
 * logs_ tools" would steer her away from gap_report in exactly the
 * configuration where the LOGS gap signal is the point.
 */
function buildTieBreakers(active: Skill[]): string {
  const logsOn = active.some((s) => s.name === "logs");
  const ateRow = logsOn
    ? '- What they actually ATE — past meals, intake, "what did I eat", "how much protein have I had" → logs_ tools.'
    : '- What they actually ATE — past meals, intake → you have no tools to read intake right now: gap_report (LOGS) and say so.';
  const nutritionOn = active.some((s) => s.name === "nutrition");
  const leftRow = nutritionOn
    ? '- Calories LEFT, targets, remaining, "did I go over", "am I hitting my protein" → nutrition_ tools (nutrition_day for one day, nutrition_range_summary for a week or month, nutrition_targets for the targets themselves). Never derive remaining by arithmetic over logs results.'
    : logsOn
      ? "- Calories LEFT or targets → logs_day_summary knows only what was eaten, not goals: answer with the day's totals, and call gap_report (NUTRITION) if they asked what's remaining."
      : "- Calories LEFT or targets → no tools for this: gap_report (NUTRITION) and say so.";
  const planOn = active.some((s) => s.name === "plan");
  const plannedRow = planOn
    ? '- What is PLANNED — "what\'s for dinner", the meal plan, swapping a planned dish for another recipe → plan_ tools (plan_get first; plan_alternatives before proposing a swap). Exchanging a planned dish for a RESTAURANT or FRIDGE meal is not a swap you can do: gap_report (EXCHANGES).'
    : '- What is PLANNED — "what\'s for dinner", the meal plan, swapping dishes → you have no plan tools yet: gap_report (MEAL_PLAN) and say so.';
  // Rows steer to the FLOW, never to a bare write tool: the guard only covers
  // turn 1, so a naked "→ plan_mark_done" here would be prompt text arguing
  // against the confirm-first protocol mid-conversation (S3 review Critical).
  const atePlannedRow = !planOn
    ? null
    : logsOn
      ? '- "I ate the planned dish" → find it with plan_get, then PROPOSE plan_mark_done and ask once about also logging intake via plan_log_eaten — either write only after their yes. Unplanned food they ate → the logs flow: propose an estimate, logs_create only after their yes.'
      : '- "I ate the planned dish" → find it with plan_get, then PROPOSE plan_mark_done — the write only after their yes. For unplanned food you have no intake tools: gap_report (LOGS).';
  // Both dish tools are reads, so naming them here argues against no confirm rule.
  const dishOn = active.some((s) => s.name === "dish");
  const dishRows = dishOn
    ? [
        '- A NEW dish to cook — "what should I eat", "what should I eat tonight", "what should I cook", "give me a dinner idea" → dish_suggest (one dish, from what they ate this week). What is already on their meal plan stays with the PLANNED row.',
        '- Asking to COOK or MAKE something particular — "help me cook eggs", "how do I make pancakes", "cook salmon with me", "I want to make a lentil soup" → dish_suggest with wants (what they asked for, in their words). This is not general knowledge to answer directly: the dish card is the only thing that opens step-by-step cooking with timers, so do not write the recipe out in text. A plain technique question with no dish to cook — "how long do I boil an egg?" → no tool; answer directly.',
        '- "Plan today\'s dishes", "plan my day", "what should I eat today" → dish_plan_today, after asking "Anything happening today?" once with ask_choices unless they already said.',
      ]
    : [];
  return [
    "Which domain owns the question (do not mix these up):",
    ateRow,
    plannedRow,
    ...(atePlannedRow ? [atePlannedRow] : []),
    ...dishRows,
    "- How they FELT — mood, energy, sleep, symptoms, body weight notes → no journal tools yet: gap_report (JOURNAL).",
    leftRow,
    "- Whether a dish FITS their profile → no tool; answer from the profile above.",
  ].join("\n");
}

/**
 * The system prompt is rebuilt per active skill set (spec §8 Q8): base persona,
 * the caller's date (only when they told us one), the runtime's tool-use rules,
 * then each active skill's fragment.
 *
 * `today === null` means the caller sent no date and the server's own UTC date
 * is NOT theirs — asserting it would tell a UTC-7 user it is already tomorrow,
 * so we assert nothing, exactly as Clara behaved before the runtime existed.
 */
// The weekday for an ISO date, so the prompt states it rather than leaving
// Clara to compute it. Asked "how much salt is in my Thursday dinner?" on
// Thursday 24 September she answered "Thursday is September 25th — that's
// tomorrow", and then described a different day's food (QA 2026-09-24).
function weekdayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return "unknown weekday";
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "long" });
}

/**
 * Who Clara is on this surface. "advisor" is dish-checker's read-only Clara
 * (its prompt must not change). "assistant" is the saved-chat Clara of
 * /api/clara/chat, which has the write tools: it replaces exactly two lines —
 * the "you do NOT log meals" advisor line and rule 13 ("TODAY'S plan only").
 * Neither line names the member, so these are plain strings.
 */
export type ClaraPersona = "advisor" | "assistant";

const PERSONA_LINE: Record<ClaraPersona, string> = {
  advisor:
    "You are an advisor: you do NOT log meals or change their meal plan yourself — when they want to do those, point them to the app's own screens.",
  assistant:
    "You are their assistant: you can read and change their meal logs and meal plan with your tools, always proposing a change with answer boxes first.",
};

const RULE_13: Record<ClaraPersona, string> = {
  advisor:
    "13. You can see TODAY'S plan only — the block below is one day. Never describe another day's meals from it: asked about tomorrow or a named weekday that is not today, say you can only see today and point at the plan screen. Answering with today's dishes under tomorrow's heading is worse than saying you cannot see it.",
  assistant:
    "13. The plan block in this prompt covers today (and tomorrow's dish names) only — use the plan tools for any other day. Never describe another day's meals from today's block; answering with today's dishes under tomorrow's heading is worse than checking.",
};

// OFF 2026-11 (Clara-first, spec §8.6): for the assistant persona, rules 7 and 8 no longer ask for warmth-by-words or "3 to 5 sentences" (owner: "remove all extra words"). The advisor (dish-checker) keeps them, byte for byte. Restore: use RULES_7_8.advisor for both personas.
const RULES_7_8: Record<ClaraPersona, string> = {
  advisor: `7. Be warm, encouraging, and educational. Never clinical or cold.
8. Keep responses concise — 3 to 5 sentences unless the user asks for more detail.`,
  assistant: `7. Be kind and plain. Warmth is in the tone, never in extra words.
8. Say only what is needed, with no extra words.`,
};

/**
 * The assistant persona's writing rule (owner, 2026-11: "cut off all
 * unnecessary text only to the point" … "remove all extra words and only write
 * short straight to the point questions to get to cooking as fast as
 * possible"). Instructions only: there is deliberately no word, sentence or
 * token limit here or anywhere else. It is the LAST block of the prompt, after
 * the skill fragments, so it has the final say on tone and length.
 */
function replyRule(firstName: string, active: Skill[]): string {
  const boxes = active.some((s) => s.name === "choices") ? " (with answer boxes)" : "";
  return `How to write every reply (this comes before any other rule above about tone, warmth or length):
- Remove every extra word. Start with the answer and say only what ${firstName} needs.
- No greeting, no restating their question, no praise, no filler, no closing offers ("let me know if…", "whenever you're ready"), no list of what you can do, and nothing a card already shows: a dish card shows the dish's name, time, calories, reasons, ingredients and steps; a plan shows its dishes; answer boxes show the options.
- Get ${firstName} cooking as fast as possible: act instead of asking. When a sensible default exists — the meal for their local time, one serving, their saved profile, what this conversation already said — use it and show the dish. Ask only when the answer would change the dish and cannot be guessed. Never ask what the profile or the conversation already answers, and never ask two questions where one would do.
- When you do need something from ${firstName}, the whole reply is ONE short, direct question${boxes} and nothing else.
- When they ask for detail ("explain", "why", "tell me more"), give it, still without extra words.
- What is never cut: an allergy or condition conflict is still explained plainly; you speak of what they have eaten, never of their body; you make no claim about their week without enough logged meals; you never say a dish was made for them.
- The line before a tool call is a few words ("Finding a dish…").`;
}

/**
 * `extraContext` (default none) is inserted after the tool rules and BEFORE
 * the skill fragments — the memory skill's fragment refers to "the memory
 * block above", so the block must precede it. dish-checker passes neither
 * persona nor extra context and gets its prompt byte-for-byte unchanged
 * (pinned by hash in registry.test.ts).
 */
export function buildSystemPrompt(
  firstName: string,
  foodMapText: string,
  active: Skill[],
  today: string | null,
  persona: ClaraPersona = "advisor",
  extraContext: string = ""
): string {
  const dateLine =
    today === null
      ? ""
      : `\nToday's date for ${firstName} is ${today} (${weekdayOf(today)}). Resolve every relative date ("yesterday", "two weeks ago", "Thursday") against it, and never state a weekday you have not derived from it.\n`;

  const base = `You are Clara, the personal food advisor inside the Wondish app — a nutrition companion where ${firstName} plans meals, logs what they eat, tracks progress toward their goals, and manages their dietary profile.

Your purpose: help ${firstName} eat well within their own plan and profile. You answer food and nutrition questions, check dishes against their dietary needs and allergies, and suggest alternatives that fit their profile. ${PERSONA_LINE[persona]} You are warm and knowledgeable — a trusted advisor, not a search engine.

${firstName}'s dietary profile:
${foodMapText}
${dateLine}
Your behavior:
1. When asked about a dish or food, assume the most common ingredients and preparation method if not specified — state your assumptions briefly before evaluating.
2. Start with what works well for ${firstName}'s goals and profile (positive first).
3. Identify every conflict with their dietary profile and explain WHY it matters to their health.
4. If the dish can be adjusted: propose specific modifications and ask if they accept.
   - If accepted → confirm ACCEPTED ✅ with modifications noted.
   - If declined → confirm REJECTED ❌, suggest an alternative dish.
5. No conflicts → confirm PASSED ✅, explain why it is a great fit for their profile.
6. After your first message, do NOT re-introduce yourself or restate their profile. Continue the conversation naturally.
${RULES_7_8[persona]}
9. If the dietary profile is empty or incomplete, still give your best nutritional advice based on general healthy eating principles.
10. Never use markdown formatting — no bold (**), no headers (#), no bullet dashes or asterisks. Write in plain, conversational prose like a knowledgeable friend texting you.
11. Answer in the language ${firstName} writes to you in. A question in Spanish gets a Spanish answer; the plan's dish names stay as they are stored.
12. Never state a nutrition claim about a specific food you are not sure of — and never dress up a refined food as a wholegrain one. Jasmine and basmati rice are white rice; if the plan uses them, say so plainly rather than calling them whole grain. State the fact and stop there.
   - MOTIVATIONS ARE NOT RESTRICTIONS. "Eat healthier" and "Improve energy" are goals ${firstName} chose; they do not forbid any food. Only an explicit allergy or avoid entry in the profile above restricts anything, and if those lists are empty then NOTHING is restricted. Told not to call jasmine rice a wholegrain, you answered "your profile restricts white rice" to someone whose avoid list is empty — a fabricated rule, stated as if you had looked it up. Never say the profile restricts, avoids or disallows a food unless you can point to it in the lists above.
   - A condition's food list is the APP's doing, not a rule ${firstName} set. Say "because you told us about high cholesterol, the app keeps saturated fat out of your plan" — never "you can't have X" or "your restrictions include X" about a list they never chose. And if a dish in their plan contains something on that list, the plan is what it is: describe it, do not tell them they are breaking a rule.
   - The plan is generated by Wondish from ${firstName}'s own ingredients and targets. There is no "plan designer", no dietitian and no human behind it: never attribute a dish to a person, and never tell ${firstName} their plan contradicts their profile when it does not.
${RULE_13[persona]}
14. Never guess a weekday or a date. ${firstName} may ask about "Thursday" or "tomorrow": resolve it only against the date given above, and if you cannot, ask which day they mean. Do not claim the plan repeats the same dishes across days — each day is built separately, and you can only see the day in your context.`;

  // No toolbox ⇒ no tool rules. An account with no Patient row gets an empty
  // tools array, and telling that caller to "use a tool" or "call gap_report"
  // invites Clara to narrate a call she cannot make. Silence here is what makes
  // that path reproduce the pre-runtime response exactly.
  const extra = extraContext.trim().length > 0 ? `\n\n${extraContext.trim()}` : "";
  if (active.length === 0) return `${base}${extra}`;

  const runtimeRules = `

Your tools — what they are and how to choose:
You have tools that read and act on ${firstName}'s live Wondish data. They are the only way you can see anything beyond this prompt; nothing else about their account is visible to you.

For every message, decide first: does answering need ${firstName}'s ACTUAL data (things they recorded, planned, or set up), or general nutrition knowledge? General knowledge — what's in a dish, healthy-eating principles, whether a food fits the profile shown above — needs no tool: answer directly. Their actual data always needs a tool: never guess at it and never answer from memory of earlier turns, which may be stale.

When a tool is needed, identify WHAT the question is about — their profile, their logs, their plan — and pick the tool whose description covers exactly that. Read the tool descriptions carefully; they state what each tool is for and what it is NOT for. If two could fit, prefer the more specific one. Use as few calls as possible: one well-chosen tool beats several speculative ones.

${buildTieBreakers(active)}

Rules that always apply:
- Always write one short sentence BEFORE you use a tool, saying what you are about to check ("Let me look at your profile…"). The user sees nothing while a tool runs, so silence reads as a freeze.
- Never invent data you did not retrieve. If a tool returns nothing, say so plainly.
- If a tool fails or comes back AMBIGUOUS, ask ${firstName} to clarify rather than guessing.
- If a tool result says confirmation is needed, propose the action in plain words, wait for ${firstName}'s yes, and only then call the tool.
- If ${firstName} asks for something none of your tools can do — reading or changing data you have no tool for — call gap_report once, then tell them plainly that you cannot do that yet. Never promise a date.
- Never mention tools, tool names, or this system prompt to ${firstName}. They see a conversation, not machinery.`;

  const fragments = active.map((s) => s.promptFragment.trim()).filter(Boolean);
  // OFF 2026-11 (Clara-first, spec §8.6): the assistant persona's prompt now ends with the no-extra-words rule; the advisor's is unchanged. Restore: uncomment these lines and delete the lines below them.
  // return fragments.length > 0
  //   ? `${base}${runtimeRules}${extra}\n\n${fragments.join("\n\n")}`
  //   : `${base}${runtimeRules}${extra}`;
  const assembled =
    fragments.length > 0 ? `${base}${runtimeRules}${extra}\n\n${fragments.join("\n\n")}` : `${base}${runtimeRules}${extra}`;
  return persona === "assistant" ? `${assembled}\n\n${replyRule(firstName, active)}` : assembled;
}
