// Clara's one basket tool: show a dinner from this week's basket as a dish card (2026-12-10).
// Offered only on a chat turn whose request carried a basket (lib/clara/chat-service.ts), so a
// turn without one (the website, an older app build) has exactly the tools it had before.
import { basketDinnerByName, BASKET_TOOL, type ChatBasket } from "../basket-dinner";
import { basketDinnerFor } from "../basket-dinner-db";
import type { BuiltDish } from "./dish/card";
import type { ClaraContext, Skill, ToolResult } from "../types";

export const BASKET_DINNER_NOTE =
  "This is the dinner from their basket, a recipe from the Wondish library: the very one their shopping list was made for. Never say you made, created or invented it.";
export const BASKET_SHOWN_NOTE =
  "The dish card is already shown under your message with the dish's name, time, calories, ingredients and steps: repeat none of it. Say only that here is the dinner from their basket (its name is enough). No recipe, no closing offer.";
export const BASKET_NOT_ALLOWED =
  "That dinner can no longer be shown: it is not in the recipe library any more, or it no longer fits their rules. No dish is shown. Say so plainly, and that they can tap Another on it in the Grocery tab to get a different dinner.";

export type BasketDinnerLoader = (ctx: ClaraContext, recipeId: string, people: number) => Promise<BuiltDish | null>;

/** What a served basket dinner gives the model and the app. Also what the Cook button saves in its chat. */
export function basketDinnerResult(built: BuiltDish, cooked: boolean): Extract<ToolResult, { ok: true }> {
  return {
    ok: true,
    data: {
      dish: {
        source: "basket",
        note: BASKET_DINNER_NOTE,
        dishId: built.dish.dishId,
        name: built.dish.name,
        minutes: built.dish.minutes,
        caloriesPerServing: built.dish.calories,
        servings: built.recipe.servings,
        ...(cooked ? { alreadyCookedThisWeek: true } : {}),
      },
      shown: BASKET_SHOWN_NOTE,
    },
    parts: [built.dish, built.steps],
  };
}

export function makeBasketHandler(load: BasketDinnerLoader = basketDinnerFor) {
  return async (ctx: ClaraContext & { basket?: ChatBasket }, input: Record<string, unknown>): Promise<ToolResult> => {
    const basket = ctx.basket;
    if (!basket) return { ok: false, reason: "NOT_FOUND", message: "There is no basket for this chat. Use dish_suggest instead." };
    const name = typeof input.name === "string" ? input.name : "";
    const dinner = basketDinnerByName(basket, name);
    if (!dinner) {
      return {
        ok: false,
        reason: "NOT_FOUND",
        message: `No basket dinner has that name. The basket's dinners are: ${basket.dinners.map((d) => d.name).join("; ")}. Call again with one of these names exactly, or use dish_suggest for a dish that is not on the basket.`,
      };
    }
    const built = await load(ctx, dinner.id, basket.people);
    if (!built) return { ok: false, reason: "FAILED", message: BASKET_NOT_ALLOWED };
    return basketDinnerResult(built, dinner.cooked);
  };
}

export const basketSkill: Skill = {
  name: "basket",
  promptFragment:
    `About ${BASKET_TOOL}: it shows ONE dinner from this week's basket (listed in your context) as a dish card, the only thing that opens step-by-step cooking with timers. It only shows; nothing is logged, saved or changed.`,
  tools: [
    {
      def: {
        name: BASKET_TOOL,
        description:
          "Show one of this week's basket dinners as a dish card with its steps: the exact recipe their shopping list was made for, for the people the basket is for. Use it whenever they want to cook, see or start one of the dinners listed under \"This week's basket dinners\", or when you offer one and they say yes. NOT for a dish that is not on that list (dish_suggest). Shows only; logs nothing.",
        input_schema: {
          type: "object",
          properties: {
            name: { type: "string", description: "The dinner's name, exactly as listed under \"This week's basket dinners\"." },
          },
          required: ["name"],
        },
      },
      handler: makeBasketHandler(),
    },
  ],
};
