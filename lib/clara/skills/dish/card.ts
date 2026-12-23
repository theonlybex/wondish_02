/**
 * The dish as the app shows and cooks it: its numbers, minutes, card and steps.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import type { FridgeRecipe } from "@/lib/fridge";
import { pricedMacros, reconcileCalories, toPlausibleDish } from "@/lib/clara/recipe-generation";
import { longestStepMinutes, statedOrImpliedMinutes } from "@/lib/dish-plausibility";
import { dishReasons } from "@/lib/dish-reasons";
import { needsLine } from "@/lib/clara/protein-rule";
import { claraMetric } from "../../metric";
import type { ClaraPart, ClaraRecipe } from "../../parts";
import { type DishMealType, type DishAsk, type JudgedDish, capitalize } from "./types";
import { completeSodiumMg } from "./sodium";

/** Where the served dish came from: made now by the model, or the public recipe library. */
export type DishSource = "generated" | "library";

/**
 * Where a card's calories came from. Three sources feed the same number, and nothing used to say which:
 *   - "amounts": priced from the dish's own ingredient amounts (the food table knows them all);
 *   - "macros": the model's protein, carbs and fat re-added, because its calorie figure disagreed with them;
 *   - "declared": the model's own figure, as it gave it.
 */
export type CaloriesFrom = "amounts" | "macros" | "declared";

export function caloriesFrom(r: FridgeRecipe): CaloriesFrom {
  if (pricedMacros(r)) return "amounts";
  return reconcileCalories(r) !== null ? "macros" : "declared";
}

export interface BuiltDish {
  source: DishSource;
  caloriesFrom: CaloriesFrom;
  /** Set when the dish needs foods that count against it: the model is told so (kitchenShortNote, requestNeedsNote, dishNeedsNote). */
  kitchenShort?: true;
  recipe: ClaraRecipe;
  dish: Extract<ClaraPart, { kind: "dish" }>;
  steps: Extract<ClaraPart, { kind: "steps" }>;
}

/** Stated (or step-implied) minutes; 0 when the dish names no time at all. May be fractional. */
export function rawMinutesOf(r: FridgeRecipe, mealType: DishMealType): number {
  return statedOrImpliedMinutes(toPlausibleDish(r, capitalize(mealType)));
}

/**
 * The minutes the app shows: always a whole number of at least 1. The app
 * decodes `minutes` as an integer, so "Simmer 2.5 minutes" sent as 2.5 would
 * drop the whole dish card. Only call it for a dish that names a time.
 */
export function minutesOf(r: FridgeRecipe, mealType: DishMealType): number {
  return Math.max(1, Math.round(rawMinutesOf(r, mealType)));
}

/** The per-serving numbers the card shows (and the judge judges), priced from the dish's own amounts. */
export function cardNumbers(r: FridgeRecipe): ClaraRecipe["perServing"] {
  const priced = pricedMacros(r);
  return {
    calories: Math.round(priced?.calories ?? reconcileCalories(r) ?? r.perServing.calories),
    protein: priced?.protein ?? r.perServing.protein,
    carbs: priced?.carbs ?? r.perServing.carbs,
    fat: priced?.fat ?? r.perServing.fat,
    // Pricing has no fibre column; this is the dish's own declared figure. It
    // is stored for the log only — no reason is ever built on it.
    fibre: r.perServing.fiber,
    sodium: completeSodiumMg(r),
  };
}

/**
 * The dish as the app shows and cooks it. Numbers per serving, priced from its
 * own amounts. `judged.fromHome`, when there is one, rides on the dish part;
 * otherwise the part has no fromHome key at all. The same goes for `needs`,
 * which also names a protein their rules allow though it is not at home.
 */
export function buildDish(r: FridgeRecipe, ask: DishAsk, source: DishSource, judged?: JudgedDish): BuiltDish {
  const perServing = cardNumbers(r);
  const minutes = minutesOf(r, ask.mealType);
  const recipe: ClaraRecipe = {
    name: r.name,
    servings: ask.servings ?? 1,
    minutes,
    ingredients: toPlausibleDish(r, ask.mealType).ingredients.map((i) => ({
      name: i.name,
      quantity: i.quantity ?? null,
      unit: i.unit ?? "",
    })),
    steps: r.steps,
    perServing,
  };
  const from = caloriesFrom(r);
  const needs = needsLine(judged?.needs ?? [], judged?.needIds);
  // A dish they asked for is served whatever it needs, so any need is worth saying. One picked for
  // them is short only when a need counts against it: a protein their rules allow does not.
  const kitchenShort = ask.wants !== undefined ? needs !== null : (judged?.homeMisses ?? 0) > 0;
  // No user content: the meal, where the dish came from and where its calories came from.
  claraMetric("dish_served", { meal: ask.mealType, source, calories_from: from, ...(judged ? { judge: judged.verdict.level } : {}) });
  return {
    source,
    caloriesFrom: from,
    ...(kitchenShort ? { kitchenShort } : {}),
    recipe,
    dish: {
      kind: "dish",
      dishId: r.id,
      name: r.name,
      minutes,
      calories: perServing.calories,
      reasons: ask.picture
        ? dishReasons(
            { ingredients: r.usesIngredients, sodium: perServing.sodium },
            // Only the levels the dish code can price: fibre and sodium.
            {
              little: ask.picture.little.includes("fibre") ? ["fibre"] : [],
              aLot: ask.picture.aLot.includes("sodium") ? ["sodium"] : [],
            },
            "answers",
          )
        : dishReasons({ ingredients: r.usesIngredients, sodium: perServing.sodium }, ask.summary),
      recipe,
      ...(judged?.fromHome ? { fromHome: judged.fromHome } : {}),
      ...(needs ? { needs } : {}),
    },
    steps: {
      kind: "steps",
      dishId: r.id,
      steps: r.steps.map((text, i) => {
        const stated = longestStepMinutes([text]);
        return { n: i + 1, text, timerMinutes: stated > 0 ? Math.round(stated) : null };
      }),
    },
  };
}
