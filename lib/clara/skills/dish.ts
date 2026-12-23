// Dish skill (Clara-first slice 1): suggest one dish from what the person has
// eaten this week, or plan today's dishes. Both tools are READS: they generate
// and show, and never log or save anything.
//
// Clara proposes, the existing machinery disposes: the generator is the fridge
// generator's schema and parser, every candidate goes through the allergen
// filter and the same gates a generated plan dish passes (see
// gateGeneratedDishes), and a dish that fails is dropped — never returned with
// a warning. The per-serving numbers come from the dish's own amounts
// (pricedMacros), the same pricing the generator stores.
import { cuisinesFor } from "../place";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/db";
import { createAnthropic } from "@/lib/anthropic";
import { CLARA_MODEL } from "@/lib/clara/anthropic-client";
import { ingredientGroupsFromCatalog } from "@/lib/ingredient-catalog-db";
import { specifyCookingOil, oilAllowedBy } from "@/lib/clara/oil";
import { buildFoodMapText } from "@/lib/food-map";
import { evaluateDishAgainstProfile, hasAnyBan } from "@/lib/diet-match";
import { currentStartingPicture } from "@/lib/onboarding";
import { loadClaraLevelSummary } from "@/lib/level-summary";
import { LEVELS, type FullLevelKey } from "@/lib/level-catalogue";
import type { FridgeRecipe } from "@/lib/fridge";
import { DISH_OUTPUT_SCHEMA, DishItemExtractor } from "@/lib/clara/dish-output";
import { libraryToFridge, matchesRequest, rankLibrary, suggestionName, type LibraryRecipe, type RecentDishes } from "@/lib/clara/dish-library";
import { NO_BRAIN_ROWS, type BrainRows } from "@/lib/clara/dish-brain";
import { RULES_PROMPT, prismaRulesDeps, ruleTools } from "@/lib/clara/skills/rules";
import { storedRulesFrom } from "@/lib/clara/dish-rules";
import { namedNeeds, sameProteinKind } from "@/lib/clara/protein-rule";
import crypto from "crypto";
import { MAX_SERVINGS } from "@/lib/meal-log";
import { proteinOptionsFor } from "@/lib/clara/recipe-generation";
import type { LevelKey, LevelSummary } from "@/lib/levels";
import type { ClaraPart } from "../parts";
import type { ClaraContext, Skill, ToolResult } from "../types";
import { MEAL_TYPES, type DishMealType, OCCASIONS, type DishAsk, type StartingPicture, parseStartingPicture, type GenerateOptions, type JudgedDish, type CandidateTrace, type DishDeps, capitalize } from "./dish/types";
import { stepStatesAmount } from "./dish/step-amount";
import { claimableSummary } from "./dish/levels";
import { buildDish, type BuiltDish } from "./dish/card";
import { DISH_BUDGET_MS, pickDish, generateOne } from "./dish/pick";
import { CANDIDATES, forbiddenWordsForPrompt, dishSystemPrompt } from "./dish/prompt";
import { personWithout, type BrainRowsLoader, personFor, cached, CACHE_MS, catalogTokens } from "./dish/person";
import { swapHandlersFor } from "./dish/swap";
import { gateGeneratedDishes, fibreIsPlausible, underTimeRules, gateOne, judgeGated, catalogForNeeds, steerFor, fewestMissingFirst, makeableAtHome } from "./dish/gate";

// The pieces of this file that have a job of their own live in ./dish/ (split 2026-11, no behaviour change).
// Everything this file exported before is still exported from here.
export { MEAL_TYPES, OCCASIONS, parseStartingPicture } from "./dish/types";
export type { DishMealType, Occasion, DishAsk, StartingPicture, GenerateOptions, JudgedDish, CandidateTrace, DishDeps } from "./dish/types";
export { stepStatesAmount } from "./dish/step-amount";
export { completeSodiumMg } from "./dish/sodium";
export { caloriesFrom } from "./dish/card";
export type { DishSource, CaloriesFrom } from "./dish/card";
export { DISH_BUDGET_MS } from "./dish/pick";
export { promptDishName, forbiddenWordsForPrompt, DISH_CRAFT_LINES, styleOfTheDay, shapeOfTheDay, DAY_PLAN_LUNCH_LINE, DAY_PLAN_DINNER_LINE, dishSystemPrompt } from "./dish/prompt";
export { dishRulesNow } from "./dish/person";
export { gateGeneratedDishes, fibreIsPlausible, SWAP_REWRITE_BAND } from "./dish/gate";
export type { GateOptions } from "./dish/gate";
export { SWAP_NOT_IN_DISH, SWAP_NOT_OFFERED, SWAP_CALORIE_BAND, SWAP_COULDNT } from "./dish/swap";
export type { SwapResult } from "./dish/swap";
export { groceryListFor } from "./dish/grocery";

/** The answer boxes for "Anything happening today?", in OCCASIONS order. */
export const OCCASION_OPTIONS = ["A normal day", "Eating out", "Guests or a party at home", "Very little time"] as const;

/** The meals dish_plan_today plans. Snacks are suggested on request only. */
const PLANNED_MEALS: DishMealType[] = ["breakfast", "lunch", "dinner"];
const LITTLE_TIME_MINUTES = 20;
const GUEST_SERVINGS = 6;
const MAX_MINUTES = 600;
/** The longest `wants` (what they asked to cook, in their words). */
const MAX_WANTS_CHARS = 80;

// OFF 2026-11 (Clara-first, spec §8.6): these two notes asked for a sentence about logging after every dish (owner: "remove all extra words"). The rule itself is unchanged: no claim about their week. Restore: uncomment these four lines and delete the two constants below them.
// export const NOTHING_LOGGED_NOTE =
//   "Nothing is logged yet this week, so this isn't based on what they've eaten. Say so plainly, and that logging meals lets you tailor the next one.";
// export const NOT_ENOUGH_LOGS_NOTE =
//   "Not enough is logged yet this week to say what they have had little or a lot of, so make no such claim. Say plainly that a few more days of logged meals lets you tailor the next dish.";
export const NOTHING_LOGGED_NOTE =
  "Nothing is logged yet this week, so this isn't based on what they've eaten: make no claim about their week. Say that in a few plain words (for example \"not based on your logs yet\") and add nothing about logging unless they ask.";
export const NOT_ENOUGH_LOGS_NOTE =
  "Not enough is logged yet this week to say what they have had little or a lot of, so make no such claim. Say in a few plain words that it is not based on their logs yet, and add nothing about logging unless they ask.";
export const COULDNT_FIT_NOTE =
  "I couldn't make one that fits right now. Tell them plainly and offer to try again; do not describe a dish.";
/** A dish picked for them needs foods they did not mark at home. Named here: no shipped app shows a dish's needs yet. */
export const kitchenShortNote = (foods: readonly string[], canAdd = true) =>
  `This dish needs foods they did not mark at home: ${namedNeeds(foods)}. Say in one short sentence that their kitchen cannot make a full dish right now, that this is the closest one, and name what it needs.${canAdd ? " Then offer, in one sentence, to add foods to their at-home list if they tell you what else they have." : ""}`;
/** The same for a dish they asked for: it is theirs, not the closest one. */
export const requestNeedsNote = (foods: readonly string[]) =>
  `This is the dish they asked for. It needs foods they did not mark at home: ${namedNeeds(foods)}. Say so in one short sentence, naming them.`;
/** The same for a dish served though it is not what they asked for (requestNotMatchedNote says so). */
export const dishNeedsNote = (foods: readonly string[]) =>
  `This dish needs foods they did not mark at home: ${namedNeeds(foods)}. Say so in one short sentence, naming them.`;
export const EATING_OUT_NOTE =
  "Dinner is out tonight, so it is not planned. Ask them to send the menu (a photo or the dish names) and you will help pick what fits.";
export const ALL_LOGGED_NOTE = "Every meal today is already logged, so there is nothing left to plan.";
/** After a skip, this many days pass before the question about their kitchen comes back. */
export const KITCHEN_ASK_DAYS = 7;
/** Nothing is marked at home: no dish yet, ask first. */
export const KITCHEN_ASK_NOTE =
  'Nothing is marked at home yet, so no dish was made. Ask them exactly this and nothing else: "What do you have at home right now? Tell me in your own words, or say \"just suggest something\"." When they name foods, call kitchen_update with them. If it added at least one food, ask for the dish again; if it added none, follow its note and do not ask for the dish yet. If they would rather not say, ask for the dish again with skipKitchen set to true.';

// ─── what the model is told when they asked to cook something particular ────
// (dish_suggest's `wants`). None of these says a dish was "made" for them.

/** The served dish says what they asked for: the reply can open with it. */
export const requestAnsweredNote = (wants: string) =>
  // OFF 2026-11 (Clara-first, spec §8.6): "then the reasons" asked for text the card already shows. Restore: uncomment this line and delete the line below it.
  // `This dish answers their request to cook "${wants}": open by saying it is a way to cook that which fits them (for example "Here's a way to cook ${wants} that fits you"), then the reasons.`;
  `This dish answers their request to cook "${wants}": say it is a way to cook that which fits them (for example "Here's a way to cook ${wants} that fits you"). The card shows the rest.`;
/** A dish is served, but its name and ingredients do not say what they asked for. */
export const requestNotMatchedNote = (wants: string) =>
  `They asked to cook "${wants}", and this dish's name and ingredients do not say that. If it is not what they asked for, say so plainly and say what it is instead; never present it as "${wants}".`;
/** What they asked for breaks one of their own rules: no dish was looked for. */
export const cannotFitRequestNote = (wants: string, because: readonly string[]) =>
  `What they asked to cook ("${wants}") does not fit them: it goes against their profile (${because.join("; ")}). No dish was looked for and none is shown. Tell them plainly why, do not describe a dish, and offer to suggest a dish that does fit them (if they say yes, call dish_suggest again without wants).`;
/** Nothing safe that is what they asked for could be served (the model's dishes failed or ran out of time, and no library recipe matches). */
export const couldntMakeRequestNote = (wants: string) =>
  `I couldn't put together "${wants}" in a way that fits them right now, and no library recipe matches it. No dish is shown. Tell them plainly, do not describe a dish, and offer to try again or to suggest a different dish that fits them (dish_suggest without wants).`;

// OFF 2026-11 (Clara-first, spec §8.6): these two notes invited a paragraph around the card (name, reasons, time and calories again). Restore: uncomment these four lines and delete the two constants below them.
// const SUGGEST_SHOWN_NOTE =
//   "The dish card and its steps are already shown under your message: name the dish and the reasons in a sentence or two, do not list the recipe.";
// const PLAN_SHOWN_NOTE =
//   "A card for each dish is already shown under your message: name each dish and its reasons briefly, do not list recipes. The steps are not shown yet; they come when the person picks a dish to cook.";
const SUGGEST_SHOWN_NOTE =
  "The dish card is already shown under your message with the dish's name, time, calories, reasons, ingredients and steps: repeat none of it. Say only that here is the dish (its name is enough), plus whatever a note in this result tells you to say. No recipe, no closing offer unless a note in this result asks for one.";
const PLAN_SHOWN_NOTE =
  "A card for each dish is already shown under your message with its name and reasons: repeat none of it, and list no recipes. Say only that today's dishes are below, plus whatever a note in this result tells you to say. The steps are not shown yet; they come when the person picks a dish to cook.";

// ─── the real generator ─────────────────────────────────────────────────────

/** Three lean dishes on Haiku 5.5's tokenizer, with room; the stream usually stops after the first. */
const DISH_MAX_TOKENS = 4096;

/**
 * ONE streamed model call with a schema-constrained answer, each dish gated
 * the moment it is complete. Stops reading as soon as one gated dish passes
 * `accept` (or the signal fires) and returns the gated dishes so far; with a
 * request, also at a relaxed dish that says it and fits the card (served by
 * generateOne as ladder step 2, never returned here). [] on
 * any failure. Never retries: the library is the fallback, not a second call.
 */
/** The one SDK call the generator makes; a fake in tests (createLiveDishDeps). */
export type DishModelClient = Pick<Anthropic, "messages">;
const defaultDishClient = (): DishModelClient => createAnthropic({ timeout: 45_000, maxRetries: 0 });

async function generateGated(
  ctx: ClaraContext,
  ask: DishAsk,
  opts: GenerateOptions = {},
  client: () => DishModelClient = defaultDishClient,
  loadRows?: BrainRowsLoader,
): Promise<FridgeRecipe[]> {
  if (!process.env.ANTHROPIC_API_KEY) return [];
  const t0 = Date.now();
  const note = (name: string, stage: CandidateTrace["stage"], reasons?: string[]) => opts.trace?.({ ms: Date.now() - t0, name, stage, ...(reasons ? { reasons } : {}) });
  const [loaded, catalogFoodTokens] = await Promise.all([personFor(ctx, loadRows), catalogTokens()]);
  if (!loaded || opts.signal?.aborted) return [];
  const person = personWithout(loaded, ask.without);
  ask = underTimeRules(ask, person, ctx.today);
  const meal = capitalize(ask.mealType);
  const steer = steerFor(ctx, ask, person);
  // With a protein chosen for today, the stream stops early only on a dish built on it.
  // Only while the protein is pushed: with need "free" or "hold" any passing dish may end it
  // (live run, 2026-11-22: an egg dish was never "on choice", so every such request read the whole answer).
  const onChoice = (j: JudgedDish) => !steer.choice || steer.need !== "push" || (j.verdict.builtOn !== null && sameProteinKind(j.verdict.builtOn, steer.choice.key));
  // What they asked to cook, if anything: a relaxed dish that says it may end the stream (below).
  const wantsNow = ask.wants;

  // Our own controller: aborted by the deadline, or by us once a dish is accepted.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  const accepted: JudgedDish[] = [];
  const seen = new Set<string>();
  try {
    const stream = await client().messages.create(
      {
        model: CLARA_MODEL,
        max_tokens: DISH_MAX_TOKENS,
        thinking: { type: "disabled" },
        stream: true,
        system: dishSystemPrompt({
          ask,
          foodMapText: buildFoodMapText(person.patient),
          bannedNames: forbiddenWordsForPrompt(person.bans, person.matchers),
          proteinOptions: proteinOptionsFor(person.matchers),
          sodiumLimitMg: person.sodiumLimitMg,
          kept: person.kept,
          brain: person.brain,
          who: { patientId: ctx.patientId, today: ctx.today },
          ...(ctx.place ? { place: ctx.place } : {}),
        }),
        // Structured outputs: the answer always parses (no more malformed or stringified lists).
        output_config: { format: { type: "json_schema", schema: DISH_OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
        messages: [{ role: "user", content: `Suggest the ${CANDIDATES} ${meal.toLowerCase()} dishes now.` }],
      },
      { signal: stop.signal },
    );
    const items = new DishItemExtractor();
    let stopReason: string | null = null;
    read: for await (const ev of stream) {
      if (ev.type === "message_delta") stopReason = ev.delta.stop_reason ?? stopReason;
      if (ev.type !== "content_block_delta" || ev.delta.type !== "text_delta") continue;
      for (const item of items.push(ev.delta.text)) {
        const gotten = await gateOne(item, ask, person, catalogFoodTokens, seen, note, steer);
        if (!gotten) continue;
        const j: JudgedDish = steer.choice && onChoice(gotten) ? { ...gotten, onTodaysProtein: true } : gotten;
        const r = j.recipe;
        opts.judged?.(j);
        if (j.verdict.level === "relaxed") {
          note(r.name, "relaxed");
          // A requested dish ("pancakes", "a soup") is still sized and protein-checked, so its first
          // candidate is often relaxed, and reading on cost the whole stream (final review, 2026-11-21).
          // One that says the request and fits the card ends the stream: generateOne serves it at
          // once as ladder step 2, from `judged`. Never returned here, never a "fail" (gateOne drops those).
          if (
            wantsNow !== undefined &&
            matchesRequest(wantsNow, r.name, r.usesIngredients) &&
            pickDish([r], ask) !== null &&
            (!opts.accept || opts.accept(r)) &&
            onChoice(j)
          ) {
            break read;
          }
          continue;
        }
        accepted.push(j);
        if ((!opts.accept || opts.accept(r)) && onChoice(j)) {
          note(r.name, "accepted");
          break read;
        }
        note(r.name, "card");
      }
      if (stop.signal.aborted) break;
    }
    // No user content in the log: the meal and the stop reason only.
    if (stopReason === "refusal") console.warn(`[clara-dish] ${meal}: stop_reason refusal (the model declined); the library dish covers it`);
  } catch (err) {
    if (!stop.signal.aborted) {
      const e = err as { status?: number; message?: string };
      console.warn(`[clara-dish] generation failed: ${e?.status ?? ""} ${e?.message ?? String(err)}`);
    }
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    stop.abort(); // ends the stream if we stopped early; a no-op after a full read
  }
  if (accepted.length === 0) console.info(`[clara-dish] ${meal}: accepted=0 in ${Date.now() - t0} ms`);
  // Dishes built on today's protein first; otherwise the order they arrived in (a stable sort).
  return accepted
    .map((j, i) => ({ j, i, first: steer.choice && onChoice(j) ? 0 : 1 }))
    .sort((a, b) => a.first - b.first || a.i - b.i)
    .map((x) => x.j.recipe);
}

// ─── the library safety net ─────────────────────────────────────────────────

const LIBRARY_SELECT = {
  id: true, name: true, steps: true, calories: true, protein: true, carbs: true, fat: true, fiber: true, sodium: true,
  prepTime: true, cookTime: true, servings: true, ethnic: { select: { name: true } },
  ingredients: { select: { quantity: true, unit: true, ingredient: { select: { name: true, allergenGroups: true } } } },
} as const;

const mealTypeIds = cached(CACHE_MS, async () => new Map((await prisma.mealType.findMany()).map((m) => [m.name.toLowerCase(), m.id])));
const poolByMeal = new Map<string, () => Promise<LibraryRecipe[]>>();
function libraryPool(mealType: DishMealType): Promise<LibraryRecipe[]> {
  let load = poolByMeal.get(mealType);
  if (!load) {
    load = cached(CACHE_MS, async () => {
      const id = (await mealTypeIds()).get(mealType);
      if (!id) return [];
      return (await prisma.recipe.findMany({ where: { isPublic: true, mealTypeId: id }, select: LIBRARY_SELECT })) as unknown as LibraryRecipe[];
    });
    poolByMeal.set(mealType, load);
  }
  return load();
}

/** What they logged in the last 7 days: never offered again as the fallback. Once per tool call. */
const recentMemo = new WeakMap<ClaraContext, Promise<RecentDishes>>();
function recentFor(ctx: ClaraContext): Promise<RecentDishes> {
  let p = recentMemo.get(ctx);
  if (!p) {
    p = recentDishes(ctx.patientId, ctx.today);
    recentMemo.set(ctx, p);
    p.catch(() => recentMemo.delete(ctx));
  }
  return p;
}

export async function recentDishes(patientId: string, today: string): Promise<RecentDishes> {
  const from = new Date(`${today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 7);
  const rows = await prisma.mealLog.findMany({
    where: { patientId, localDate: { gte: from.toISOString().slice(0, 10) }, deletedAt: null },
    select: { recipeId: true, name: true },
  });
  return {
    recipeIds: new Set(rows.map((r) => r.recipeId).filter((x): x is string => !!x)),
    names: new Set(rows.map((r) => r.name.trim().toLowerCase())),
  };
}

/**
 * One dish name per meal for the phone's meal notification (2026-11-17,
 * owner: "How does <dish> sound for lunch, <name>?"). The same library pool,
 * rule filter and "not one of their recent dishes" as the fallback above; no
 * model call. A meal with nothing suitable is left out.
 */
export async function mealSuggestionNames(
  patientId: string,
  today: string,
  meals: readonly DishMealType[],
  /** Local dishes: the country the phone is in ("PT"). Recipes of its cuisines come first. */
  countryCode?: string,
): Promise<Partial<Record<DishMealType, string>>> {
  const localCuisines = cuisinesFor(countryCode);
  const ctx = { patientId, today } as ClaraContext;
  // No brain reads: the reminder names a library dish and never uses them.
  const [person, recent] = await Promise.all([personFor(ctx, async () => NO_BRAIN_ROWS), recentFor(ctx)]);
  if (!person) return {};
  const out: Partial<Record<DishMealType, string>> = {};
  for (const mealType of meals) {
    const pool = await libraryPool(mealType);
    // proteinRule undefined = rankLibrary's default (the at-home protein rule on when it applies).
    const ranked = rankLibrary(
      pool,
      { mealType, little: [], aLot: [], ...(localCuisines.length > 0 ? { localCuisines } : {}) },
      { patient: person.patient, matchers: person.matchers, seed: `${patientId}|${today}|${mealType}`, kept: person.kept },
      recent,
      stepStatesAmount,
    );
    // Only a dish chat would serve too (owner, 2026-11-22): with nothing at-home-friendly the
    // reminder goes out without a dish name, never naming a protein they do not have. Cooking from
    // home, it names only a dish with nothing to buy: a reminder follows no request that would excuse one.
    const name = suggestionName(makeableAtHome(ranked, person));
    if (name) out[mealType] = name;
  }
  return out;
}

/** How many ranked library recipes are gated at a time (CPU only), until enough pass. */
const LIBRARY_CHUNK = 12;
const LIBRARY_KEEP = 3;

/**
 * Library recipes for this ask, ranked by rankLibrary (the planner's rule
 * filter first) and then put through gateGeneratedDishes exactly like a
 * generated dish, oil repair included. Keeps the first few that pass.
 * `signal` fires once a generated dish is served: from then on no further
 * query is made (the allergen groups for every ranked candidate are loaded in
 * ONE query, after the check).
 * Each recipe kept is judged like a generated dish: a "fail" is dropped (the
 * protein rule never gives way), "pass" and "relaxed" are both kept (ladder
 * step 3 keeps the diet and protein checks only) and reported to `judged`.
 */
async function libraryGated(
  ctx: ClaraContext,
  ask: DishAsk,
  signal?: AbortSignal,
  judged?: (j: JudgedDish) => void,
  loadRows?: BrainRowsLoader,
): Promise<FridgeRecipe[]> {
  const [loadedPerson, pool, recent, catalogFoodTokens] = await Promise.all([
    personFor(ctx, loadRows),
    libraryPool(ask.mealType),
    recentFor(ctx),
    catalogTokens(),
  ]);
  const person = loadedPerson ? personWithout(loadedPerson, ask.without) : loadedPerson;
  if (!person || signal?.aborted) return [];
  ask = underTimeRules(ask, person, ctx.today);
  const meal = capitalize(ask.mealType);
  const steer = steerFor(ctx, ask, person);
  // Removed 2026-11 (dish brain, "Always answers"): the second pass that ranked again with `proteinRule: false` when nothing passed. The protein rule is never relaxed.
  const ranked = rankLibrary(
    pool,
    {
      mealType: ask.mealType,
      maxMinutes: ask.maxMinutes,
      servings: ask.servings,
      little: ask.picture ? ask.picture.little : ask.summary.little,
      aLot: ask.picture ? ask.picture.aLot : ask.summary.aLot,
      ...(ask.wants !== undefined ? { wants: ask.wants } : {}),
      // Local dishes: a library recipe of the cuisine of where they are comes first.
      ...(cuisinesFor(ctx.place?.countryCode).length > 0 ? { localCuisines: cuisinesFor(ctx.place?.countryCode) } : {}),
    },
    { patient: person.patient, matchers: person.matchers, seed: `${ctx.patientId}|${ctx.today}|${ask.mealType}`, kept: person.brain.kept },
    recent,
    stepStatesAmount,
  );
  if (ranked.length === 0) return [];
  const oil = oilAllowedBy(person.matchers);
  // Cooking from home: the recipes they can make are gated first. What they asked for keeps its rank order.
  const inOrder = ask.wants === undefined ? fewestMissingFirst(ranked, person) : ranked;
  const candidates = inOrder.map((r) => specifyCookingOil(libraryToFridge(r, meal, ask.servings ?? 1, `frg_${crypto.randomUUID()}`), oil));
  if (signal?.aborted) return [];
  // The same catalog lookup a generated dish gets, for every candidate at once.
  const [groupsOf, catalog] = await Promise.all([ingredientGroupsFromCatalog(), catalogForNeeds(person)]);
  const out: JudgedDish[] = [];
  for (let i = 0; i < candidates.length && out.length < LIBRARY_KEEP && !signal?.aborted; i += LIBRARY_CHUNK) {
    const gated = gateGeneratedDishes(candidates.slice(i, i + LIBRARY_CHUNK), {
      mealTypeName: meal,
      matchers: person.matchers,
      groupsOf,
      catalogFoodTokens,
      sodiumLimitMg: person.sodiumLimitMg,
    });
    for (const r of gated) {
      if (!fibreIsPlausible(r) || !pickDish([r], ask)) continue;
      const j = judgeGated(r, ask, person, steer, catalog);
      if (j.verdict.level !== "fail") out.push(j);
    }
  }
  // The judge has the last word on what counts as a need, so the order is settled again on its count (a stable sort).
  if (ask.wants === undefined) out.sort((a, b) => a.homeMisses - b.homeMisses);
  const kept = out.slice(0, LIBRARY_KEEP);
  for (const j of kept) judged?.(j);
  return kept.map((j) => j.recipe);
}

const BAN_SOURCE_WORDS: Record<string, string> = {
  allergy: "allergy",
  avoid: "a food they avoid",
  condition: "the food list for their condition",
  preference: "their diet",
  motivation: "their goal",
  trial: "a food they are testing as a trigger",
  dislike: "a food they dislike",
};

/**
 * Does what they asked to cook name something their own rules forbid? The
 * SAME matchers the gates judge with, run over the request's words (and the
 * catalog's allergen groups for a food whose name says nothing, like ghee).
 * "peanut-free", "no peanuts" and "without peanuts" say what to leave out, so
 * those words are not judged. Returns the reasons, [] when there are none.
 */
async function liveRequestConflicts(ctx: ClaraContext, wants: string, loadRows?: BrainRowsLoader): Promise<string[]> {
  const person = await personFor(ctx, loadRows);
  if (!person || !hasAnyBan(person.matchers)) return [];
  const asked = wants
    .replace(/[\p{L}-]+[- ]free\b/giu, " ")
    .replace(/\b(?:no|without)\s+[\p{L}-]+/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!asked) return [];
  const names = [...new Set([asked, asked.replace(/s$/i, "")])].filter((n) => n.length > 0);
  const groupsOf = await ingredientGroupsFromCatalog();
  const { violations } = evaluateDishAgainstProfile(names, person.matchers, names.map((n) => groupsOf(n)));
  const reasons = violations.map((v) => `${BAN_SOURCE_WORDS[v.source] ?? v.source}: ${v.term.replace(/^BIG9-/, "").replace(/-/g, " ").toLowerCase()}`);
  return [...new Set(reasons)];
}

/** The live budget. A mutable object only so the offline simulation can shorten it (sim/clara-first.sim.ts). */
export const dishTiming = { budgetMs: DISH_BUDGET_MS };

/**
 * The production effects. `client` replaces the model client (tests drive the
 * real gates with a fake stream); everything else is the real code.
 */
export function createLiveDishDeps(
  io: { client?: () => DishModelClient; brainRows?: (patientId: string, today: string) => Promise<BrainRows> } = {},
): DishDeps {
  return {
    get budgetMs() {
      return dishTiming.budgetMs;
    },
    // Claims only where Numbers says the same (simulation finding 2).
    loadSummary: (patientId, today) => loadClaraLevelSummary(patientId, today, 7),
    generate: (ctx, ask, opts) => generateGated(ctx, ask, opts, io.client, io.brainRows),
    library: (ctx, ask, signal, judged) => libraryGated(ctx, ask, signal, judged, io.brainRows),
    // The same loader as the dish: the person is memoised per call, so the first load decides the rows.
    requestConflicts: (ctx, wants) => liveRequestConflicts(ctx, wants, io.brainRows),
    // The same loader as the dish: the person is memoised per call, so this adds no read.
    kitchen: async (ctx) => {
      const person = await personFor(ctx, io.brainRows);
      if (!person) throw new Error("no profile");
      if (person.keptUnread) throw new Error("the at-home marks could not be read");
      const stored = storedRulesFrom(person.patient.claraRules ?? null);
      return {
        // `kept`, not `brain.kept`: the switch empties the latter.
        marked: person.kept.atHome.length + person.kept.proteinNames.length,
        cookFromHome: stored.switches.cookFromHome,
        skippedOn: stored.kitchenAskSkippedOn ?? null,
      };
    },
    skipKitchenAsk: async (ctx) => {
      // Read fresh: a rule saved earlier in this turn must not be written over.
      const rules = await prismaRulesDeps.load(ctx.patientId);
      if (rules) await prismaRulesDeps.save(ctx.patientId, { ...rules, kitchenAskSkippedOn: ctx.today });
    },
    loadStartingPicture: async (patientId) => {
      // Computed now from the answers and the live pills (the stored column can be stale).
      const row = await prisma.patient.findUnique({
        where: { id: patientId },
        select: { usualEating: true, supplements: { where: { deletedAt: null }, select: { name: true } } },
      });
      return parseStartingPicture(row && currentStartingPicture(row.usualEating, row.supplements.map((x) => x.name)));
    },
    loggedMealTypes: async (patientId, today) => {
      const rows = await prisma.mealLog.findMany({
        where: { patientId, localDate: today, deletedAt: null },
        select: { mealType: true },
        distinct: ["mealType"],
      });
      return rows.map((r) => r.mealType);
    },
  };
}

const prismaDeps: DishDeps = createLiveDishDeps();

// ─── building the reply ─────────────────────────────────────────────────────

const LEVEL_NAME: Record<LevelKey, string> = {
  calories: "calories",
  protein: "protein",
  carbs: "carbs",
  fat: "fat",
  fibre: "fibre",
  sodium: "sodium",
};

/** null when no level has a word: an empty chip row says nothing. */
function levelsPart(summary: LevelSummary): ClaraPart | null {
  if (summary.little.length === 0 && summary.aLot.length === 0) return null;
  return {
    kind: "levels",
    little: summary.little.map((key) => ({ key, name: LEVEL_NAME[key] })),
    aLot: summary.aLot.map((key) => ({ key, name: LEVEL_NAME[key] })),
  };
}

/** What the model narrates from: the card's content, never the recipe itself. */
export const LIBRARY_NOTE =
  "This dish is from the Wondish recipe library, not made just now: never say you made, created or invented it for them. Say it is a recipe from the library that fits them.";

/** Does the served dish say what they asked to cook (its name or its ingredients)? */
function answersRequest(b: BuiltDish, wants: string): boolean {
  return matchesRequest(wants, b.dish.name, b.recipe.ingredients.map((i) => i.name));
}

/** kitchen_update is there to add foods at home (the kitchen skill is not switched off). */
const canAddFoods = (ctx: ClaraContext) => !ctx.disabledSkills?.includes("kitchen");

function dishForModel(ctx: ClaraContext, b: BuiltDish, mealType: DishMealType, wants?: string) {
  const needs = b.kitchenShort ? b.dish.needs?.foods ?? [] : [];
  const needsNote = wants === undefined ? kitchenShortNote(needs, canAddFoods(ctx)) : answersRequest(b, wants) ? requestNeedsNote(needs) : dishNeedsNote(needs);
  const notes = [...(b.source === "library" ? [LIBRARY_NOTE] : []), ...(needs.length > 0 ? [needsNote] : [])];
  return {
    mealType,
    source: b.source,
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    ...(wants !== undefined ? { askedFor: wants, answersRequest: answersRequest(b, wants) } : {}),
    dishId: b.dish.dishId,
    name: b.dish.name,
    minutes: b.dish.minutes,
    caloriesPerServing: b.dish.calories,
    servings: b.recipe.servings,
    reasons: b.dish.reasons.map((r) => r.text),
  };
}

const FULL_NAME = new Map<string, string>(LEVELS.map((l) => [l.key, l.name.toLowerCase()]));
export const ANSWERS_PHRASE = "from your answers";
// OFF 2026-11 (Clara-first, spec §8.6): the last sentence invited a line about logging after every dish. Restore: uncomment these two lines and delete the constant below them.
// const PICTURE_NOTE =
//   "There are not enough logged meals yet, so this is based on their onboarding answers, not on logged meals. Say 'from your answers, you probably get little X' (or 'a lot of X'); never describe their body. Logging meals lets you tailor the next one.";
const PICTURE_NOTE =
  "There are not enough logged meals yet, so this is based on their onboarding answers, not on logged meals. If you give a reason, say 'from your answers, you probably get little X' (or 'a lot of X'); never describe their body, and add nothing about logging unless they ask.";

/** The note for the model: the picture's, nothing logged, or not enough logged yet. */
function levelsNote(summary: LevelSummary, picture: StartingPicture | undefined) {
  if (picture) return { note: PICTURE_NOTE };
  if (summary.daysCounted === 0) return { note: NOTHING_LOGGED_NOTE };
  if (!summary.enoughLogs) return { note: NOT_ENOUGH_LOGS_NOTE };
  return {};
}

/** The picture applies only while logs are not enough and it names at least one level. */
async function pictureFor(deps: DishDeps, ctx: ClaraContext, summary: LevelSummary): Promise<StartingPicture | undefined> {
  if (summary.enoughLogs || !deps.loadStartingPicture) return undefined;
  try {
    return (await deps.loadStartingPicture(ctx.patientId)) ?? undefined;
  } catch {
    // A failed picture load must not fail the dish: fall back to the not-enough-logs path.
    return undefined;
  }
}

function pictureForModel(pic: StartingPicture) {
  const names = (keys: FullLevelKey[]) => keys.map((k) => FULL_NAME.get(k) ?? k);
  return { source: "answers", phrase: ANSWERS_PHRASE, little: names(pic.little), aLot: names(pic.aLot) };
}

function levelsForModel(summary: LevelSummary) {
  return {
    fromDate: summary.fromDate,
    toDate: summary.toDate,
    daysCounted: summary.daysCounted,
    enoughLogs: summary.enoughLogs,
    little: summary.little,
    aLot: summary.aLot,
  };
}

/**
 * One library recipe as the dish card and its steps, for `servings` people: a basket dinner
 * (lib/clara/basket-dinner-db.ts), which the caller has ALREADY put through the library's rule
 * filter for this person. No model call and no pick: the recipe is the one they bought for.
 */
export async function libraryDishCard(
  ctx: ClaraContext,
  r: LibraryRecipe,
  servings: number,
  id: string,
  matchers: Parameters<typeof oilAllowedBy>[0],
  deps: DishDeps = prismaDeps,
): Promise<BuiltDish> {
  const loaded = await deps.loadSummary(ctx.patientId, ctx.today);
  const picture = await pictureFor(deps, ctx, loaded);
  const ask: DishAsk = { mealType: "dinner", summary: claimableSummary(loaded), servings, ...(picture ? { picture } : {}) };
  return buildDish(specifyCookingOil(libraryToFridge(r, "Dinner", servings, id), oilAllowedBy(matchers)), ask, "library");
}

/** Whole days from one YYYY-MM-DD to another. */
const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

/**
 * The question to ask instead of a dish when nothing is marked at home, or null to go on. A dish
 * they named is made without asking, and a failed read or write never stops a dish.
 */
async function kitchenAsk(deps: DishDeps, ctx: ClaraContext, input: Record<string, unknown>, wants?: string): Promise<ToolResult | null> {
  // The question's note names kitchen_update, which is not there with that skill switched off.
  if (!canAddFoods(ctx)) return null;
  const skip = input.skipKitchen === true;
  if (!deps.kitchen || (wants !== undefined && !skip)) return null;
  try {
    const { marked, cookFromHome, skippedOn } = await deps.kitchen(ctx);
    if (marked > 0) return null;
    if (skip) {
      await deps.skipKitchenAsk?.(ctx);
      return null;
    }
    if (!cookFromHome || (skippedOn !== null && daysBetween(skippedOn, ctx.today) <= KITCHEN_ASK_DAYS)) return null;
    return { ok: true, data: { askKitchen: true, note: KITCHEN_ASK_NOTE } };
  } catch (err) {
    console.warn(`[clara-dish] kitchen check failed: ${(err as Error)?.message ?? String(err)}`);
    return null;
  }
}

const invalid = (message: string): ToolResult => ({ ok: false, reason: "INVALID_INPUT", message });
const couldntFit = (): ToolResult => ({ ok: false, reason: "FAILED", message: COULDNT_FIT_NOTE });

/** undefined when absent; null when present but not text of 1 to MAX_WANTS_CHARS characters once trimmed. */
function optionalWants(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") return null;
  const text = v.replace(/\s+/g, " ").trim();
  return text.length >= 1 && text.length <= MAX_WANTS_CHARS ? text : null;
}

const MAX_AVOID = 12;
/** undefined when absent or empty; null when present but not a list. Non-text and blank entries are dropped. */
function optionalAvoid(v: unknown): string[] | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) return null;
  const names = v.filter((x): x is string => typeof x === "string").map((x) => x.replace(/\s+/g, " ").trim().slice(0, 120)).filter((x) => x.length > 0);
  return names.length > 0 ? names.slice(-MAX_AVOID) : undefined;
}

/** undefined when absent; null when present but not a whole number in [min, max]. */
function optionalInt(v: unknown, min: number, max: number): number | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return null;
  return v;
}

export function makeDishHandlers(deps: DishDeps = prismaDeps) {
  const suggest = async (ctx: ClaraContext, input: Record<string, unknown>): Promise<ToolResult> => {
    const mealType = input.mealType;
    if (typeof mealType !== "string" || !(MEAL_TYPES as readonly string[]).includes(mealType)) {
      return invalid(`mealType must be one of ${MEAL_TYPES.join(", ")}`);
    }
    const maxMinutes = optionalInt(input.maxMinutes, 1, MAX_MINUTES);
    if (maxMinutes === null) return invalid(`maxMinutes must be a whole number from 1 to ${MAX_MINUTES}`);
    const servings = optionalInt(input.servings, 1, MAX_SERVINGS);
    if (servings === null) return invalid(`servings must be a whole number from 1 to ${MAX_SERVINGS}`);
    const wants = optionalWants(input.wants);
    if (wants === null) return invalid(`wants must be 1 to ${MAX_WANTS_CHARS} characters: what they asked to cook, in their words`);
    const avoid = optionalAvoid(input.avoid);
    if (avoid === null) return invalid("avoid must be a list of dish names");

    // A fresh object per tool call: the person (and their rules) is loaded once
    // for this call, never carried over from an earlier one.
    const call = { ...ctx };
    const question = await kitchenAsk(deps, call, input, wants);
    if (question) return question;
    // What they asked for names something their own rules forbid (eggs, with an
    // egg allergy): say so instead of looking for a dish. If the check itself
    // fails, go on — every served dish still passes the gates.
    if (wants !== undefined && deps.requestConflicts) {
      let because: string[] = [];
      try {
        because = await deps.requestConflicts(call, wants);
      } catch (err) {
        console.warn(`[clara-dish] request check failed: ${(err as Error)?.message ?? String(err)}`);
      }
      if (because.length > 0) return { ok: false, reason: "FAILED", message: cannotFitRequestNote(wants, because) };
    }

    const loaded = await deps.loadSummary(ctx.patientId, ctx.today);
    const picture = await pictureFor(deps, ctx, loaded);
    const summary = claimableSummary(loaded);
    const ask: DishAsk = {
      mealType: mealType as DishMealType,
      summary,
      ...(picture ? { picture } : {}),
      ...(maxMinutes !== undefined ? { maxMinutes } : {}),
      ...(servings !== undefined ? { servings } : {}),
      ...(wants !== undefined ? { wants } : {}),
      ...(avoid !== undefined ? { avoid } : {}),
    };
    // OFF 2026-11 (Clara-first, spec §8.6): the per-call ctx copy is now made above (`call`) so the request check and the dish share one person load, and a missed request gets its own message. Restore: uncomment these lines and delete the two below them.
    // // A fresh object per tool call: the person (and their rules) is loaded once
    // // for this call, never carried over from an earlier one.
    // const built = await generateOne(deps, { ...ctx }, ask);
    // if (!built) return couldntFit();
    const built = await generateOne(deps, call, ask);
    if (!built) return wants !== undefined ? { ok: false, reason: "FAILED", message: couldntMakeRequestNote(wants) } : couldntFit();
    const levels = picture ? null : levelsPart(summary);

    return {
      ok: true,
      data: {
        dish: dishForModel(ctx, built, ask.mealType, wants),
        levels: picture ? pictureForModel(picture) : levelsForModel(summary),
        ...levelsNote(summary, picture),
        ...(wants !== undefined ? { request: answersRequest(built, wants) ? requestAnsweredNote(wants) : requestNotMatchedNote(wants) } : {}),
        shown: SUGGEST_SHOWN_NOTE,
      },
      parts: [...(levels ? [levels] : []), built.dish, built.steps],
    };
  };

  const planToday = async (ctx: ClaraContext, input: Record<string, unknown>): Promise<ToolResult> => {
    const occasion = input.occasion ?? "normal";
    if (typeof occasion !== "string" || !(OCCASIONS as readonly string[]).includes(occasion)) {
      return invalid(`occasion must be one of ${OCCASIONS.join(", ")}`);
    }
    // One ctx object for the whole call: the person loads once for the kitchen check and all its dishes.
    const call = { ...ctx };
    const question = await kitchenAsk(deps, call, input);
    if (question) return question;

    const [loaded, logged] = await Promise.all([
      deps.loadSummary(ctx.patientId, ctx.today),
      deps.loggedMealTypes(ctx.patientId, ctx.today),
    ]);
    const picture = await pictureFor(deps, ctx, loaded);
    const summary = claimableSummary(loaded);
    const loggedSet = new Set(logged.map((m) => m.toLowerCase()));
    const eatingOut = occasion === "eating_out";
    const meals = PLANNED_MEALS.filter((m) => !loggedSet.has(m) && !(eatingOut && m === "dinner"));

    const notes = {
      ...levelsNote(summary, picture),
      ...(eatingOut ? { eatingOut: EATING_OUT_NOTE } : {}),
    };
    if (meals.length === 0) {
      return {
        ok: true,
        data: {
          dishes: [],
          alreadyLogged: PLANNED_MEALS.filter((m) => loggedSet.has(m)),
          ...(eatingOut ? {} : { allLogged: ALL_LOGGED_NOTE }),
          ...notes,
        },
      };
    }

    const asks: DishAsk[] = meals.map((mealType) => ({
      mealType,
      summary,
      ...(picture ? { picture } : {}),
      ...(occasion === "little_time" ? { maxMinutes: LITTLE_TIME_MINUTES } : {}),
      ...(occasion === "guests" && mealType === "dinner" ? { servings: GUEST_SERVINGS } : {}),
      dayPlan: true,
    }));
    const built = await Promise.all(asks.map((ask) => generateOne(deps, call, ask)));
    const made = asks.map((ask, i) => ({ ask, b: built[i] })).filter((x): x is { ask: DishAsk; b: BuiltDish } => x.b !== null);
    // Both kept as they are (no second call), but a lunch and a dinner that came out as one dish is seen.
    const nameOf = (m: DishMealType) => made.find((x) => x.ask.mealType === m)?.b.dish.name.trim().replace(/\s+/g, " ").toLowerCase();
    const lunchName = nameOf("lunch");
    if (lunchName && lunchName === nameOf("dinner")) console.warn(`[clara-dish] day plan: lunch and dinner are the same dish`);
    if (made.length === 0) return couldntFit();

    return {
      ok: true,
      data: {
        dishes: made.map(({ ask, b }) => dishForModel(ctx, b, ask.mealType)),
        alreadyLogged: PLANNED_MEALS.filter((m) => loggedSet.has(m)),
        couldNotFill: asks.filter((_, i) => built[i] === null).map((a) => a.mealType),
        levels: picture ? pictureForModel(picture) : levelsForModel(summary),
        ...notes,
        shown: PLAN_SHOWN_NOTE,
      },
      parts: made.map(({ b }) => b.dish),
    };
  };

  return { suggest, planToday };
}

/**
 * The ingredients check before cooking (./dish/swap.ts), on the production effects unless a test
 * passes its own. The handlers live in swapHandlersFor; only this default stays here, beside prismaDeps.
 */
export function makeSwapHandlers(deps: DishDeps = prismaDeps) {
  return swapHandlersFor(deps);
}

/** The production effects, for the live simulation (sim/clara-fast-live.sim.ts) to wrap with a trace. */
export const liveDishDeps: DishDeps = prismaDeps;

const handlers = makeDishHandlers();

export const dishSkill: Skill = {
  name: "dish",
  promptFragment: [
    // OFF 2026-11 (Clara-first, spec §8.6): the opening now also covers a request to cook something particular (dish_suggest's wants). Restore: uncomment this line and delete the two strings below it.
    // "About your dish_ tools: dish_suggest suggests ONE dish to cook now, chosen from what they have eaten this week (the levels); dish_plan_today suggests one dish for each of today's meals they have not logged yet. A dish is either made just now or taken from the Wondish recipe library — each result's source says which; for a library dish follow its note and never say you made or created it. Both only suggest — nothing is logged or saved, and the app shows each dish as a card with its reasons and steps, so name the dish and its reasons briefly instead of writing out the recipe.",
    "About your dish_ tools: dish_suggest suggests ONE dish to cook now, fitted to what they have eaten this week (the levels) — either one you pick for them, or the dish they asked to cook; dish_plan_today suggests one dish for each of today's meals they have not logged yet. A dish is either made just now or taken from the Wondish recipe library — each result's source says which; for a library dish follow its note and never say you made or created it. Both only suggest — nothing is logged or saved, and the app shows each dish as a card with its reasons and steps, so do not repeat what the card shows and never write out the recipe.",
    "When they ask to cook or make something particular (\"help me cook eggs\", \"how do I make pancakes\", \"cook salmon with me\"), call dish_suggest with wants set to what they asked for, in their words, and the mealType that dish is usually eaten as unless they say which meal. Do NOT write the recipe or the steps in your reply: only the dish card opens step-by-step cooking with timers. Follow the result's request note: when the dish answers their request, say it is a way to cook that which fits them; when the note says the dish is not what they asked for, say so. If the result says what they asked for does not fit them, tell them why in plain words and offer a dish that does fit; if it says it couldn't put that together right now, say exactly that and offer to try again. A plain technique question with no dish to cook (\"how long do I boil an egg?\") needs no tool: answer it in text.",
    "Talk about what they have EATEN, never their body: \"you've had little fibre this week\", never \"your fibre is low\". When the result's levels say source answers (not enough logs yet), say \"from your answers, you probably get little fibre\". The only level words are little, on track, within limit and a lot.",
    "If the result has a note that nothing (or not enough) is logged yet, say so in a few plain words, make no little or a lot claim, and still offer the dish. If a dish comes back as couldn't make one that fits, say exactly that and offer to try again — never describe a dish you were not given.",
    RULES_PROMPT,
    `Before dish_plan_today, ask "Anything happening today?" once with ask_choices, options exactly "${OCCASION_OPTIONS[0]}", "${OCCASION_OPTIONS[1]}", "${OCCASION_OPTIONS[2]}", "${OCCASION_OPTIONS[3]}" — then pass occasion normal, eating_out, guests or little_time. It is optional: if they already said what today is like, skip the question. When they are eating out, ask them to send the menu.`,
  ].join(" "),
  tools: [
    {
      def: {
        name: "dish_suggest",
        description:
          // OFF 2026-11 (Clara-first, spec §8.6): the description now also sends a request to cook something particular here, with wants. Restore: uncomment this line and delete the string below it.
          // "Suggest ONE dish for them to cook, based on what they have eaten this week: made just now, or a recipe from the Wondish library when that fits better or faster (the result's source says which). Use for 'what should I eat', 'what should I cook tonight', 'give me a dinner idea'. NOT for what is already on their meal plan (plan_get) and NOT for whether a named dish fits them (answer directly). Suggests only; logs nothing.",
          "Suggest ONE dish for them to cook, based on what they have eaten this week: made just now, or a recipe from the Wondish library when that fits better or faster (the result's source says which). The app shows it as a dish card, the only thing that opens step-by-step cooking with timers. Use for 'what should I eat', 'what should I cook tonight', 'give me a dinner idea'. ALSO use, with wants, whenever they ask to cook or make something particular: 'help me cook eggs', 'how do I make pancakes', 'cook salmon with me', 'I want to make a lentil soup' — pass what they asked for in wants instead of writing the recipe yourself. NOT for what is already on their meal plan (plan_get) and NOT for whether a named dish fits them (answer directly). NOT for a plain technique question with no dish to cook ('how long do I boil an egg?': answer directly). Suggests only; logs nothing.",
        input_schema: {
          type: "object",
          properties: {
            mealType: { type: "string", enum: [...MEAL_TYPES], description: "Which meal the dish is for." },
            maxMinutes: { type: "number", description: "Most minutes the dish may take in total, when they are short of time. \"Under 25 minutes\" is 24; \"25 minutes at most\" is 25." },
            servings: { type: "number", description: "How many people it serves; omit for one." },
            wants: {
              type: "string",
              description:
                "What they asked to cook, in their words, short (1 to 80 characters): 'eggs', 'scrambled eggs', 'a chicken stir-fry'. Set it only when they named a dish or an ingredient to cook; omit it for 'what should I eat'.",
            },
            avoid: {
              type: "array",
              items: { type: "string" },
              description: "Names of dishes you already showed them in this chat, when they ask for something else or another one, so the same dish does not come back.",
            },
            skipKitchen: { type: "boolean", description: "true only when you asked what they have at home and they would rather not say." },
          },
          required: ["mealType"],
        },
      },
      handler: handlers.suggest,
    },
    {
      def: {
        name: "dish_plan_today",
        description:
          "Suggest one dish for each of today's meals they have not logged yet (each made just now or from the recipe library; each result's source says which). Use for 'plan my day', 'plan today's dishes', 'what should I eat today'. NOT for the saved meal plan (plan_get). Suggests only; logs nothing.",
        input_schema: {
          type: "object",
          properties: {
            occasion: {
              type: "string",
              enum: [...OCCASIONS],
              description: "From their answer to 'Anything happening today?': normal, eating_out (dinner left out), guests (dinner for 6), little_time (20 minutes a dish). Omit for normal.",
            },
            skipKitchen: { type: "boolean", description: "true only when you asked what they have at home and they would rather not say." },
          },
        },
      },
      handler: handlers.planToday,
    },
    // "How Clara cooks": the person's own rules, added and removed by telling Clara (lib/clara/skills/rules.ts).
    ...ruleTools(),
  ],
};
