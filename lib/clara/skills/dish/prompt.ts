/**
 * The generator's system prompt, and the kind of dish chosen for the day.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { placeDishLine, type ChatPlace } from "../../place";
import { bannedNamesForPrompt, evaluateDishAgainstProfile, hasAnyBan, type DerivedBans, type DietMatchers } from "@/lib/diet-match";
import { DISH_UNITS } from "@/lib/clara/dish-output";
import { NO_KEPT_FOODS, type KeptFoods } from "@/lib/clara/kept-foods";
import { brainFrom, type DishBrain } from "@/lib/clara/dish-brain";
import { eggsOnlyKitchen, proteinKind } from "@/lib/clara/dish-protein";
import { dishShape, starchFamily, type DishShape } from "@/lib/clara/dish-judge";
import { chooseProtein, fnv1a, requestedProtein, sameProteinKind } from "@/lib/clara/protein-rule";
import { targetLines } from "@/lib/clara/meal-target";
import { exampleAllergenGroups, steerLines } from "@/lib/clara/level-steer";
import { INGREDIENT_CATALOG } from "@/lib/ingredient-catalog";
import { ruleFoodMatches } from "@/lib/clara/dish-rules";
import { homeRuleOn } from "@/lib/clara/home-rule";
import { saltRuleLine } from "@/lib/clara/recipe-generation";
import { BREAKFAST_MAX_MINUTES, SNACK_MAX_MINUTES } from "@/lib/dish-plausibility";
import { type DishAsk, capitalize } from "./types";
import { safeSteerForAsk } from "./safe-brain";

export const CANDIDATES = 3;

/** The most at-home (non-protein) foods named in the generator prompt. */
const MAX_AT_HOME_IN_PROMPT = 120;
/** Today's dish names in the "already open today" sentence: the latest 6, each at most 60 characters. */
const MAX_USED_TODAY_IN_PROMPT = 6;
const MAX_USED_TODAY_NAME = 60;
/** A dish name for the prompt: no quotes, breaks or semicolons, cut at a word, never ending on "and" or "with". */
export function promptDishName(name: string): string {
  const clean = name.replace(/["\n\r;]+/g, "").replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_USED_TODAY_NAME) return clean;
  const cut = clean.slice(0, MAX_USED_TODAY_NAME + 1);
  return cut.slice(0, cut.lastIndexOf(" ")).replace(/(\s+(and|with|on|over|in|of|the|a))+$/i, "").trim();
}
/** At-home proteins a breakfast can be built on. */
const BREAKFAST_PROTEIN_KEYS: ReadonlySet<string> = new Set(["egg", "greek yogurt", "cottage cheese", "tofu", "bean"]);

/**
 * The words no part of a generated dish may contain: the SAME ban data the
 * safety gate judges with (bannedNamesForPrompt, plus every allergy matcher's
 * term). Prompt-only: it saves candidates the gate would refuse ("coconut
 * milk" for a dairy allergy), and the gate still has the final say.
 */
export function forbiddenWordsForPrompt(bans: DerivedBans, matchers: DietMatchers): string[] {
  const seen = new Set<string>();
  return [...bannedNamesForPrompt(bans), ...matchers.allergyMatchers.map((m) => m.term)].filter((w) => {
    const k = w.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Craft lines every dish prompt carries, placed after the naming line. */
export const DISH_CRAFT_LINES: readonly string[] = [
  `- One person's portion of dry rice is 45–80 g.`,
  `- Never name a dish "X-free" or "no X": name it by what is in it.`,
  `- A dish named after a preparation must contain what that preparation needs: a bolognese has tomato, a curry has spices, a scramble has egg, a pesto has basil.`,
  `- Ingredient names are plain food names, with no comma and no state or cut after it: "jasmine rice", "carrots" — never "jasmine rice, dry" or "carrots, peeled and sliced".`,
] as const;

// Catalog name (lowercased) → its group title, for grouping the at-home list.
const CATALOG_GROUP_OF = new Map<string, string>();
for (const g of INGREDIENT_CATALOG) for (const item of g.items) if (!CATALOG_GROUP_OF.has(item.toLowerCase())) CATALOG_GROUP_OF.set(item.toLowerCase(), g.title);

/** "Group: a, b; Other: c" — groups in catalog order, names in the given order, names outside the catalog last under Other. Names are not yet cleaned. */
function groupedAtHome(names: readonly string[]): { title: string; names: string[] }[] {
  const byTitle = new Map<string, string[]>();
  for (const n of names) {
    const title = CATALOG_GROUP_OF.get(n.trim().toLowerCase()) ?? "Other";
    byTitle.set(title, [...(byTitle.get(title) ?? []), n]);
  }
  const order = [...INGREDIENT_CATALOG.map((g) => g.title), "Other"];
  return order.filter((t) => byTitle.has(t)).map((t) => ({ title: t, names: byTitle.get(t)! }));
}

/** What a main may be built on, besides their eggs, in an eggs-only kitchen. */
const MEAT_FREE_PROTEINS = ["beans", "lentils", "chickpeas", "tofu", "Greek yogurt", "cottage cheese"] as const;
const orWords = (w: readonly string[]) => (w.length > 1 ? `${w.slice(0, -1).join(", ")} or ${w[w.length - 1]}` : w.join(""));

const MAX_RECENT_IN_PROMPT = 8;
const LUNCH_STYLES = ["a bowl", "a warm salad", "a wrap or a sandwich", "a quick skillet", "a soup"] as const;
const DINNER_STYLES = ["a tray bake or a roast", "a pan dish with a sauce", "a stir-fry", "a stew or a curry", "stuffed or baked vegetables", "a skillet with a cooked side"] as const;
const SLOW_STYLE = /bake|roast|stew|stuffed/;
/** The kind of dish today's lunch or dinner leans to: fixed for a person and day, different day to day. */
export function styleOfTheDay(patientId: string, today: string, mealType: "lunch" | "dinner", maxMinutes?: number): string {
  return shapeOfTheDay({ patientId, today, mealType, maxMinutes, protein: null, homeStarches: [], used: [] }).style;
}

/**
 * Today's dish, chosen in code: a kind of dish and, when they have a starch at home, which one.
 * It starts where the day's rotation points and moves on past anything that would repeat a dish they
 * had today or in the last days (the same protein, starch and way of cooking) or that needs bread
 * they do not have. Live run 6, 2026-11-22: a fixed "make it a bowl" on a salmon day, after a salmon
 * rice skillet, asked for the very repeat the judge then turned down.
 */
export function shapeOfTheDay(a: {
  patientId: string; today: string; mealType: "lunch" | "dinner"; maxMinutes?: number;
  /** Today's protein key, or null when none is chosen. */
  protein: string | null;
  /** The starches they have at home, one name per family. */
  homeStarches: readonly { family: string; name: string }[];
  /** Dish names they had today or in the last days, or were just shown. */
  used: readonly string[];
  /** Shapes already taken that have no name yet (a day plan's lunch, when choosing its dinner). */
  usedShapes?: readonly DishShape[];
}): { style: string; starch: string | null } {
  const all: readonly string[] = a.mealType === "lunch" ? LUNCH_STYLES : DINNER_STYLES;
  const hasBread = a.homeStarches.some((x) => x.family === "bread");
  const styles = all
    .filter((x) => !(a.maxMinutes !== undefined && a.maxMinutes <= 30 && SLOW_STYLE.test(x)))
    // A wrap needs the bread; with a marked kitchen that has none, it is not asked for.
    .filter((x) => !(a.homeStarches.length > 0 && !hasBread && /wrap|sandwich/.test(x)));
  const [y, m, d] = a.today.split("-").map(Number);
  const dayNumber = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  const start = fnv1a(`${a.patientId}|${a.mealType}`) + dayNumber;
  // In a wrap the bread is the starch.
  const starchesFor = (style: string) =>
    /wrap|sandwich/.test(style) ? a.homeStarches.filter((x) => x.family === "bread") : a.homeStarches.filter((x) => x.family !== "bread" || a.homeStarches.length === 1);
  const protein = a.protein && a.protein.startsWith("ground ") ? a.protein.slice(7) : a.protein;
  const usedShapes = [...a.used.map(dishShape), ...(a.usedShapes ?? [])];
  const repeats = (style: string, family: string | null) => {
    const way = dishShape(style).way;
    return usedShapes.some((u) => u.way === way && (protein === null || u.protein === protein) && (family === null || u.starch === family));
  };
  let fallback: { style: string; starch: string | null } | null = null;
  for (let i = 0; i < styles.length; i++) {
    const style = styles[(start + i) % styles.length];
    const starches = starchesFor(style);
    const options: (typeof starches[number] | null)[] = starches.length > 0 ? starches.map((_, k) => starches[(start + i + k) % starches.length]) : [null];
    for (const opt of options) {
      const pick = { style, starch: opt?.name ?? null };
      fallback ??= pick;
      if (!repeats(style, opt?.family ?? null)) return pick;
    }
  }
  return fallback ?? { style: styles[0] ?? all[0], starch: null };
}

/** The day plan's lunch and dinner lines (see DishAsk.dayPlan). */
// No "lighter" or "fuller": the size lines say how big each is (the lunch is the bigger of the two).
export const DAY_PLAN_LUNCH_LINE = `- This is the day's lunch: make it the quicker of the day's two main dishes.`;
export const DAY_PLAN_DINNER_LINE = `- This is the day's dinner: make it the more cooked of the day's two main dishes, and a different kind of dish from the lunch.`;

export function dishSystemPrompt(a: {
  ask: DishAsk;
  foodMapText: string;
  /** forbiddenWordsForPrompt: every banned name and allergy word. */
  bannedNames: string[];
  proteinOptions: string[];
  sodiumLimitMg: number;
  /** What they keep at home and love; used only when `brain` is absent (the brain carries its own). */
  kept?: KeptFoods;
  /** Everything the dish brain knows about them. Absent: a brain built from `kept` alone (no reads). */
  brain?: DishBrain;
  /** Who and which day, for today's protein and the rotation. */
  who?: { patientId: string; today: string };
  /** Where they are, when their phone said (lib/clara/place.ts): the dish leans local. Absent: no such line. */
  place?: ChatPlace;
}): string {
  const { ask } = a;
  const brain = a.brain ?? brainFrom({ kept: a.kept ?? NO_KEPT_FOODS });
  const steer = safeSteerForAsk(brain, ask, a.who ?? { patientId: "", today: "1970-01-01" });
  const kept = brain.kept;
  // Catalog names, but cleaned like the avoid names all the same: no quotes, no line breaks.
  const cleanOne = (n: string) => n.replace(/["\n\r]+/g, "");
  const clean = (names: readonly string[]) => names.map(cleanOne).join(", ");
  const meal = capitalize(ask.mealType);
  // Cooking from home, the model is only told which foods it may use; code checks the dish (home-rule.ts).
  // An exchange keeps the dish's own foods, so it keeps the wording about leaning on the list.
  const onlyHome = !ask.swap && homeRuleOn(kept, brain.rules);
  const homeKeys = new Set(brain.home.map((p) => p.key));
  const homeMeats = brain.home.filter((p) => p.cls === "meat").map((p) => p.name);
  // Anything marked at home (under the switches): the wording turns to what they have.
  const homeNames = [...kept.proteinNames, ...kept.atHome];
  const marked = homeNames.length > 0;
  // Level examples, for everyone with a ban: never a food their diet bans ("walnuts" for a tree-nut
  // allergy, "beef" for a vegetarian), through the same check as liked foods. A line whose every
  // example is banned is stated without examples.
  const dietMatchers = brain.matchers && hasAnyBan(brain.matchers) ? brain.matchers : null;
  // Nor a food their own rule rules out ("spinach" as the iron example beside "Never put spinach").
  const notRuled = (food: string) => !brain.ruleFoods.some((f) => ruleFoodMatches(f, food));
  const dietKeeps = dietMatchers
    ? (food: string) => notRuled(food) && evaluateDishAgainstProfile([food], dietMatchers, [exampleAllergenGroups(food)]).passed
    : brain.ruleFoods.length > 0 ? notRuled : undefined;
  /** The foods this prompt names in passing ("an onion, garlic, a lemon"), without the ones their rules rule out. */
  const named = (foods: readonly string[]) => foods.filter(notRuled);
  // Lunch and dinner in an eggs-only kitchen: any meat-free protein will do (see eggsOnlyKitchen).
  const isMainMeal = ask.mealType === "lunch" || ask.mealType === "dinner";
  const freeMain = steer.ruleOn && isMainMeal && eggsOnlyKitchen(brain.home);
  // The at-home protein rule replaces today's protein line, banned names or not.
  let proteinLine = "";
  if (steer.need === "skip") {
    // One lunch in two, with protein on track: a dish with no meat, fish or eggs at its centre.
    proteinLine = `- Make this ${meal} without meat, fish or eggs: a salad, a vegetable plate, a soup, or a potato or grain dish. They are getting enough protein this week, so this one does not need it.`;
  } else if (steer.ruleOn && steer.choice) {
    // Lunch and dinner with no request of their own: built on ONE at-home protein, chosen in code.
    const choiceName = cleanOne(steer.choice.name);
    // Protein is a need of the day (see proteinNeed): asked for when they need it, optional when
    // the week is on track, kept modest when a condition calls for that.
    proteinLine = steer.need === "push"
      // One protein to a dish: with a small kitchen the model put an egg on four beef dishes in six (live run 4).
      ? `- Build this ${meal} on ${choiceName}, which they have at home.`
      : steer.need === "hold"
        ? `- Their condition calls for modest protein: keep the protein portion of this ${meal} small. If it has a protein food, make it ${choiceName}, which they have at home.`
        : brain.rules.mainsOnProtein
          ? `- This ${meal} does not have to be built on a protein: they are getting enough this week, so a salad, a vegetable plate or a potato dish is fine too. If it has a protein at its centre, make it ${choiceName}, which they have at home.`
          // Their own switch, not their week: nothing is claimed about how much protein they get.
          : `- This ${meal} does not have to be built on a protein: a salad, a vegetable plate or a potato dish is fine too. If it has a protein at its centre, make it ${choiceName}, which they have at home.`;
    if (steer.choice.why === "today" && brain.usedToday.length > 0) {
      const used = brain.usedToday.slice(-MAX_USED_TODAY_IN_PROMPT).map(promptDishName);
      proteinLine += ` It is already open today, so make a different dish from: ${used.join("; ")}. Different means another starch or another way of cooking; the same dish with its name reworded, or with one food added, does not count.`;
    }
    proteinLine += homeMeats.length > 0
      ? ` Any other meat, fish or seafood in it must be one of these, which they have at home: ${clean(homeMeats)}; use no other meat, fish or seafood: not in an ingredient, the dish name, the description or a step.`
      : ` Use no meat, fish or seafood: not in an ingredient, the dish name, the description or a step.`;
    if (steer.need === "push") {
      proteinLine += ` This protein is the heart of the dish. Where a line above says to build the dish on or around another food, add a portion of that food to this dish instead; do not replace ${choiceName}. Use that one protein only: no egg on top and no second meat or fish.`;
    }
  } else if (freeMain) {
    const eggs = clean(brain.home.filter((p) => p.cls === "egg").map((p) => p.name));
    const others = MEAT_FREE_PROTEINS.filter((f) => dietKeeps?.(f) ?? true);
    const orOthers = others.length > 0 ? `, or ${ask.wants === undefined ? "" : "another meat-free one: "}${orWords(others)}` : ``;
    proteinLine = (ask.wants === undefined && steer.need === "push"
      ? `- Build this ${meal} on a meat-free protein: ${eggs}, which they have at home${orOthers}.`
      : `- If this dish has a protein food, make it ${eggs}, which they have at home${orOthers}.`)
      + ` Use no meat, fish or seafood: not in an ingredient, the dish name, the description or a step.`;
  } else if (steer.ruleOn) {
    // Breakfast, a snack and a request: any protein food must be at home, none is required.
    proteinLine = `- If this dish has a protein food (meat, fish, seafood, eggs, tofu, tempeh, seitan, or beans, lentils, chickpeas, Greek yogurt or cottage cheese as its main protein), it must be one they have at home: ${clean(brain.home.map((p) => p.name))}. No other meat, fish or seafood may appear in any dish: not in an ingredient, the dish name, the description or a step.`;
    // A lunch or dinner request that names no protein ("a stir-fry") still leans on the protein a
    // plain main would be built on today, so eggs do not stand in for the salmon they have.
    // Same inputs as steerForAsk's choice, without the request; no read.
    const isMain = ask.mealType === "lunch" || ask.mealType === "dinner";
    const wants = ask.wants?.trim();
    const lean = isMain && wants && requestedProtein(wants) === null
      ? chooseProtein({
          mealType: ask.mealType,
          home: brain.home,
          usedToday: [...brain.usedToday, ...(ask.avoid ?? [])],
          ...(a.who ?? { patientId: "", today: "1970-01-01" }),
          rules: brain.rules,
        })
      : null;
    if (lean) {
      proteinLine += ` If this dish has a protein at its centre, make it ${cleanOne(lean.name)}, which they have at home; a dish that needs no protein (pancakes, a salad, a soup) stays as asked.`;
    }
  } else if (a.proteinOptions.length > 0 && a.bannedNames.length > 0) {
    // Not for an exchange: the dish is given, and "build every main around lean beef" was said to someone exchanging their beef for mushrooms.
    proteinLine = ask.swap ? "" : `- Protein sources that fit this person — build every main around one of them: ${a.proteinOptions.join(", ")}.`;
  }
  // A day plan makes lunch and dinner at once on the same chosen protein, with nothing else keeping
  // them apart (final review, 2026-11-21): the same protein in different dishes.
  const dayPlanLine = ask.dayPlan && (steer.choice || freeMain)
    ? ask.mealType === "lunch"
      ? DAY_PLAN_LUNCH_LINE
      : ask.mealType === "dinner"
        ? DAY_PLAN_DINNER_LINE
        : ``
    : ``;
  // The week stays varied two ways (live run, 2026-11-22: one rice bowl four times in a week):
  // what their log says they had in the last days is not repeated, and each day leans to a
  // different kind of dish, by person and day like the protein rotation. Neither is checked by the judge.
  const plainMain = isMainMeal && ask.wants === undefined;
  const recent = [...new Set(brain.usedRecently.map(promptDishName).filter(Boolean))].slice(-MAX_RECENT_IN_PROMPT);
  const recentLine = plainMain && recent.length > 0
    ? `- They had these in the last few days; make a clearly different dish, not one of these and not a small variation of one (the same protein, starch and way of cooking under another name): ${recent.join("; ")}.`
    : ``;
  const whoIs = a.who ?? { patientId: "", today: "1970-01-01" };
  const homeStarches: { family: string; name: string }[] = [];
  for (const n of homeNames) {
    const family = starchFamily(n);
    if (family && !homeStarches.some((x) => x.family === family)) homeStarches.push({ family, name: cleanOne(n) });
  }
  const shapeFor = (mealType: "lunch" | "dinner", usedShapes: readonly DishShape[] = []) =>
    shapeOfTheDay({
      patientId: whoIs.patientId, today: whoIs.today, mealType, maxMinutes: ask.maxMinutes,
      protein: steer.need === "skip" ? null : steer.choice?.key ?? null, homeStarches,
      used: [...brain.usedToday, ...brain.usedRecently, ...(ask.avoid ?? [])],
      usedShapes,
    });
  // A day plan writes lunch and dinner at the same moment, so neither can see the other (live runs
  // 3-5: the same beef-and-rice dish as a bowl and as a skillet). Code decides both kinds up front:
  // the dinner's kind is chosen with the lunch's already taken.
  const lunchTaken = (): DishShape[] => {
    const lunch = shapeFor("lunch");
    const key = steer.choice?.key ?? null;
    return [{ protein: key && key.startsWith("ground ") ? key.slice(7) : key, starch: lunch.starch ? starchFamily(lunch.starch) : null, way: dishShape(lunch.style).way }];
  };
  const shape = plainMain
    ? shapeFor(ask.mealType as "lunch" | "dinner", ask.dayPlan && ask.mealType === "dinner" ? lunchTaken() : [])
    : null;
  const styleLine = shape && brain.rules.keepWeekVaried
    ? `- To keep their week varied, make today's ${meal} ${shape.style}${shape.starch ? `, with ${shape.starch} as its starch,` : ""} if that suits what they have; otherwise the nearest thing to it.`
    : ``;
  const atHome = kept.atHome.slice(0, MAX_AT_HOME_IN_PROMPT);
  const atHomeLine = onlyHome
    ? `- ${ask.wants === undefined ? "Use" : "Apart from what they asked for, use"} only these foods: ${clean([...kept.proteinNames, ...atHome])}. You may also use spices, dried and fresh herbs, sauces, condiments, oil, vinegar, onion, garlic, lemon, stock, flour and sugar.`
    : atHome.length > 0
    ? `- Build every dish mainly from what they have at home and their kitchen basics; where a classic ingredient is missing, use the closest at-home food. You may add a few common fresh ingredients (${named(["an onion", "garlic", "a lemon", "a herb"]).join(", ")}) when the dish needs them. At home: ${groupedAtHome(atHome).map((g) => `${g.title}: ${clean(g.names)}`).join("; ")}.`
    : ``;
  const basicsLine = brain.basics.length > 0
    ? `- Kitchen basics they always have: ${clean(brain.basics)}. Common fresh seasonings (${named(["lemon", "garlic", "fresh herbs", "pepper"]).join(", ")}) may be used too; list each one you use in ingredients with its amount. Cook with one of these fats${atHome.length > 0 && !onlyHome ? " or with an oil from the at-home list" : ""}.`
    : ``;
  // A favourite protein they do not have at home would contradict the rule.
  const favorites = steer.ruleOn
    ? brain.favourites.filter((f) => {
        const k = proteinKind(f);
        return !k || homeKeys.has(k.key) || (freeMain && k.cls !== "meat");
      })
    : brain.favourites;
  // Breakfast and snack: with the rule on, name only the proteins they have.
  const orList = (names: readonly string[]) => names.map(cleanOne).join(" or ");
  const morning = brain.home.filter((p) => BREAKFAST_PROTEIN_KEYS.has(p.key)).map((p) => p.name);
  // The line that breaks the tie with the level lines, which sit below the breakfast and snack lines.
  const ADD_DONT_REPLACE = ` Add what the lines below ask for to this; do not replace it.`;
  // A time limit shorter than the meal's own wins, so one prompt never gives two.
  const breakfastMinutes = Math.min(BREAKFAST_MAX_MINUTES, ask.maxMinutes ?? BREAKFAST_MAX_MINUTES);
  const snackMinutes = Math.min(SNACK_MAX_MINUTES, ask.maxMinutes ?? SNACK_MAX_MINUTES);
  let breakfastLine = `- This is BREAKFAST: morning food, under ${breakfastMinutes} minutes in total, built on a breakfast protein (${named(["eggs", "yoghurt", "cottage cheese", "cheese", "nut butter", "nuts", "beans", "tofu"]).join(", ")}). Not a braise, a roast or a rice bowl.`;
  let snackLine = `- This is a SNACK: small and quick, under ${snackMinutes} minutes in total, with no added salt. ${named(["Fruit", "yoghurt", "nuts", "toast", "a boiled egg"]).join(", ")}, raw vegetables and a dip.`;
  if (steer.ruleOn) {
    breakfastLine = (morning.length > 0
      ? `- This is BREAKFAST: morning food, under ${breakfastMinutes} minutes in total, built on ${orList(morning)}${morning.length > 1 ? "," : ""} or on ${orWords(named(["cheese", "nut butter", "nuts"]))}. Not a braise, a roast or a rice bowl.`
      : `- This is BREAKFAST: morning food, under ${breakfastMinutes} minutes in total, built on ${orWords(named(["cheese", "nut butter", "nuts"]))}, or on ${orList(brain.home.map((p) => p.name))} if one suits a breakfast. Not a braise, a roast or a rice bowl.`) + ADD_DONT_REPLACE;
    const eggs = brain.home.some((p) => p.key === "egg");
    const yoghurt = homeNames.some((n) => /\byogh?urt\b/i.test(n));
    snackLine = `- This is a SNACK: small and quick, under ${snackMinutes} minutes in total, with no added salt. ${named(["Fruit", ...(yoghurt ? ["yoghurt"] : []), "nuts", "toast", ...(eggs ? ["a boiled egg"] : [])]).join(", ")}, raw vegetables and a dip.${ADD_DONT_REPLACE}`;
  }
  // Level examples, with the rule on: only proteins the dish may use. A main keeps the chosen meat
  // and any other protein at home; a breakfast or snack keeps no meat or fish; a request keeps what is at home.
  const choiceKey = steer.ruleOn && steer.choice ? steer.choice.key : null;
  const ruleKeeps = steer.ruleOn
    ? (food: string) => {
        const k = proteinKind(food);
        if (!k) return true;
        if (k.cls !== "meat") return freeMain || homeKeys.has(k.key);
        if (choiceKey !== null) return sameProteinKind(choiceKey, k.key);
        if (ask.mealType === "snack" || ask.mealType === "breakfast") return false;
        return brain.home.some((p) => p.cls === "meat" && sameProteinKind(p.key, k.key));
      }
    : undefined;
  const keepExample = ruleKeeps && dietKeeps
    ? (food: string) => ruleKeeps(food) && dietKeeps(food)
    : ruleKeeps ?? dietKeeps;
  const sodiumMax = steer.ceilings.sodium !== undefined && steer.ceilings.sodium < a.sodiumLimitMg
    ? Math.floor(steer.ceilings.sodium / 10) * 10
    : null;
  // The protein line already builds the dish on the chosen protein; a second "behind on protein:
  // build on eggs" line beside it put eggs on top of every beef and salmon dish (live run, 2026-11-22).
  const steered = steer.ruleOn && steer.choice && steer.need === "push"
    ? steer.levels.filter((l) => !(l.key === "protein" && l.direction === "more"))
    : steer.levels;
  const levelLines = steerLines(steered, {
    ...(sodiumMax !== null ? { sodiumMaxMg: sodiumMax } : {}),
    ...(marked ? { atHome: homeNames } : {}),
    ...(onlyHome ? { unsaidPreference: true } : {}),
    ...(keepExample ? { keepExample } : {}),
    // The protein (a main's chosen one, or the breakfast or snack base) is the dish; fibre is added to it.
    ...(steer.ruleOn ? { fibreAdded: true } : {}),
  });
  const opening = steer.ruleOn || marked
    ? `The app shows the first one that passes its checks, so put first the dish that follows every rule below most closely, then the next.`
    : `The app shows the first one that passes its checks, so put the simplest, surest fit first.`;
  const servings = ask.servings ?? 1;
  const units = DISH_UNITS.filter((u) => u !== "").join(", ");
  return [
    ask.swap
      // An exchange is one dish written again, not a new dish to think up (live swap run 2, 2026-11-22:
      // "what they asked for is the dish's main idea ... the simplest first" turned a potato skillet into a seared fillet on rice).
      ? `You are Clara, Wondish's nutrition assistant. This person is about to cook a ${meal} and is missing one ingredient. Write the SAME dish again with the exchange below, ${CANDIDATES} times, the version closest to the original first. The app shows the first one that passes its checks.`
      : `You are Clara, Wondish's nutrition assistant. Suggest ${CANDIDATES} different, realistic, home-cookable ${meal} dishes for this person to cook today. ${opening}`,
    `Rules:`,
    `- Every dish is a ${meal}. servings is ${servings}; every amount and every perServing number is for ONE serving.`,
    servings > 1
      ? `- The app scales the amounts to ${servings} people, so write the steps WITHOUT amounts: "add the lentils", never "add 1 cup lentils" or "stir in 2 tablespoons of oil".`
      : ``,
    ask.maxMinutes !== undefined
      ? `- Each dish must take at most ${ask.maxMinutes} minutes in total (prepMinutes + cookMinutes), and no step may take longer than that.`
      : `- prepMinutes and cookMinutes: realistic whole minutes for a home cook. No single step may take longer than prepMinutes + cookMinutes.`,
    ask.mealType === "breakfast"
      ? breakfastLine
      : ask.mealType === "snack"
        ? snackLine
        : steer.need === "push"
          ? `- Each dish is a complete meal (protein + carb + vegetables where sensible).`
          : `- Each dish is a complete meal: a carb and vegetables, with a protein only where it suits.`,
    ...levelLines,
    ask.swap && ask.wants !== undefined
      ? `- THE EXCHANGE: use ${cleanOne(ask.wants)} in place of ${cleanOne(ask.swap.from)}, and name the dish with it. Every other rule here still applies in full.`
      : ask.wants !== undefined
      ? `- THE REQUEST: they asked to cook "${ask.wants.replace(/["\n\r]+/g, "").replace(/\s+/g, " ").trim()}". Every one of the ${CANDIDATES} dishes must be that: what they asked for is the dish's main idea and is named in the dish name. Make ${CANDIDATES} versions of it, the simplest first, not ${CANDIDATES} unrelated dishes. Where a line above says to build the dish around another ingredient, add that ingredient to this dish instead. Every other rule here still applies in full. If a rule forbids part of what they asked for, the rule wins: use a food that fits in its place and name the dish by what is really in it.`
      : ``,
    ask.swap
      ? `- They were about to cook "${promptDishName(ask.swap.dish)}" but do not have ${cleanOne(ask.swap.from)}: write that same dish with what they asked for in its place. Keep every other ingredient and its amount, and the way it is cooked; change only what the exchange needs (how long the new food cooks, the step that prepares it, the name). Make it the same size, about ${Math.round(ask.swap.calories)} kcal a serving: if the new food has fewer calories, use more of it and more of the dish's starch, or add a filling food that fits the rules here (canned or already cooked beans or lentils, cheese, nuts), so it is still a meal. The dish as it was — ingredients: ${ask.swap.ingredients.map((x) => cleanOne(x).replace(/;/g, "")).join("; ")}. Steps: ${ask.swap.steps.map((x, i) => `${i + 1}) ${cleanOne(x)}`).join(" ")}`
      : ``,
    ask.without && ask.without.length > 0
      ? `- They do not have these, so no dish may use them, not in an ingredient, the name or a step: ${ask.without.map(cleanOne).join(", ")}.`
      : ``,
    ask.avoid && ask.avoid.length > 0
      ? `- They were already shown these and asked for something else: suggest a clearly different dish, not one of these and not a small variation of one: ${ask.avoid.map((n) => n.replace(/["\n\r]+/g, "")).join("; ")}.`
      : ``,
    `- Everyday dishes with common, individually named ingredients — no compound items, no brand names.`,
    `- ingredients: EVERY ingredient, each with its per-serving quantity and unit (${units}; "" only for eggs). Grains, pasta and dry pulses in GRAMS of DRY weight. A dry pulse needs a step that simmers it at least 40 minutes (15 for the small quick-cooking kinds): when the dish has no such time, use the canned form, named "Canned …", with grams as drained. Use the same ingredient name in the steps.`,
    `- Name the oil you cook with (e.g. "olive oil") in the ingredients and the steps — never "cooking oil", "oil" or "cooking spray". If a step sears, fries, sautés or browns anything, that fat MUST be in ingredients with its amount.`,
    `- steps: 4–6 short, clear instructions a home cook can follow. EVERY meat, poultry and fish must be cooked by a step that names it.`,
    `- perServing macros must be realistic: protein*4 + carbs*4 + fat*9 within 5% of the calories. Include fiber.`,
    `- Name each dish by what is IN it and the method you actually use. description is one short sentence and may only mention food in ingredients. Every dish needs a distinct name.`,
    ...DISH_CRAFT_LINES,
    // ONE sodium figure in the whole prompt: the ceiling the judge holds the dish to, and the salt
    // that leaves room for (a quarter teaspoon of salt is about 580 mg). Live run, 2026-11-22: three
    // figures that disagreed cost a salty-week person every generated dish.
    sodiumMax !== null
      ? `- Sodium and salt: each serving must stay at or under ${sodiumMax} mg of sodium in total, counting what is already in the food (stock, sauces, cheese, bread). That leaves room for at most ${sodiumMax >= 1000 ? "a quarter teaspoon" : sodiumMax >= 600 ? "an eighth of a teaspoon" : "a pinch"} of salt per serving.${a.sodiumLimitMg < 2300 ? " Avoid salty additions (soy sauce, stock cubes, bouillon, cured meats, salted cheese, pickles)." : ""}`
      : saltRuleLine(a.sodiumLimitMg),
    `- Cooking fat: one teaspoon per serving is normal and one tablespoon is the maximum; write the same amount in the steps as in ingredients.`,
    // A macro split asks for ~30% protein: not said to someone who needs no push (or a modest portion).
    ...(ask.swap
      // The floor said to the model is higher than the one the judge holds it to: told "between 372 and 663", it wrote 372 (live swap run 3).
      ? [`- Size: keep each serving at about ${Math.round(ask.swap.calories)} kcal, as the dish was, and no less than ${Math.ceil(ask.swap.calories * 0.9)} kcal. If the new food has fewer calories, use more of it, more of the dish's starch (up to a full portion) and up to a tablespoon of the cooking fat. Do not put "extra" or the amounts in the name.`]
      : targetLines(steer.need === "push" ? steer.target : { ...steer.target, split: null }, ask.mealType, brain.rules.mainsOnProtein)),
    proteinLine,
    dayPlanLine,
    recentLine,
    styleLine,
    // Local dishes. Not for an exchange, which keeps the dish it was.
    a.place && !ask.swap ? placeDishLine(a.place, meal) : ``,
    atHomeLine,
    // The judge turns down a second starch, and a long list of foods invites one.
    onlyHome ? `- Not every food has to be used, and each dish has one starch at most.` : ``,
    basicsLine,
    favorites.length > 0
      ? `- These are their favourite foods; at least one of the dishes should feature one when it suits the meal: ${clean(favorites)}.`
      : ``,
    // Their own rules, in their words. Below every rule of the app and above the diet's words, which they never override.
    brain.userRules.length > 0
      ? `- Their own rules for their dishes; follow each one, except where a rule about their diet, allergies or safety here says otherwise: ${brain.userRules.map((r) => cleanOne(r).replace(/;/g, ",")).join("; ")}.`
      : ``,
    a.bannedNames.length > 0
      ? `- FORBIDDEN WORDS (this person's allergies and rules): no ingredient name, dish name, description or step may contain any of these words — not even inside a longer name or a plant-based, "-free" or "no …" phrase. If "milk" is forbidden, "coconut milk", "almond milk" and "milk-free" are out too; if "butter" is, "peanut butter" is out. Choose ingredients whose names contain none of them: ${a.bannedNames.join(", ")}.`
      : ``,
    `\nTheir dietary profile (respect every line, especially condition guidance):\n${a.foodMapText}`,
  ]
    .filter((l) => l.length > 0)
    .join("\n");
}
