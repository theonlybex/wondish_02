// The week's basket dinners in Clara's chat (2026-12-10). Pure: no database, no model.
//
// The Grocery tab's basket is kept on the phone (lib/clara/basket.ts keeps nothing on the
// server), so the phone sends the week's dinners with each chat message: Clara then knows
// what the person bought for, and shows the exact library recipe instead of making her own
// version with other ingredients. The same dish is what the tab's Cook button opens.

/** A basket dinner's dish id starts with this, then the library recipe's id: the app reads it back to tick the dinner off. */
export const BASKET_DISH_PREFIX = "bsk_";

export const basketDishId = (recipeId: string, unique: string): string => `${BASKET_DISH_PREFIX}${recipeId}_${unique}`;

/** The library recipe a dish id was made from; null for any other dish. */
export function basketRecipeIdOf(dishId: string): string | null {
  if (!dishId.startsWith(BASKET_DISH_PREFIX)) return null;
  const rest = dishId.slice(BASKET_DISH_PREFIX.length);
  const cut = rest.indexOf("_");
  const id = cut === -1 ? rest : rest.slice(0, cut);
  return id.length > 0 ? id : null;
}

export interface ChatBasketDinner {
  id: string;
  name: string;
  cooked: boolean;
}

/** What the phone sends with a chat message: who the basket cooks for, and its dinners in order. */
export interface ChatBasket {
  people: number;
  dinners: ChatBasketDinner[];
}

export const MAX_BASKET_DINNERS = 7;
const MAX_NAME = 120;
const MAX_ID = 64;

/**
 * Lenient, like every optional chat field: anything malformed is dropped (undefined), never a 400,
 * so an old or buggy build keeps chatting. A dinner without a usable id or name is left out.
 */
export function parseChatBasket(raw: unknown): ChatBasket | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.dinners)) return undefined;
  const people = typeof o.people === "number" && Number.isInteger(o.people) && o.people >= 1 && o.people <= 12 ? o.people : 2;
  const seen = new Set<string>();
  const dinners: ChatBasketDinner[] = [];
  for (const d of o.dinners) {
    if (!d || typeof d !== "object") continue;
    const { id, name, cooked } = d as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID || !/^[A-Za-z0-9-]+$/.test(id) || seen.has(id)) continue;
    if (typeof name !== "string") continue;
    // One line, no control characters: the name goes into the prompt.
    const clean = name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
    if (clean.length === 0) continue;
    seen.add(id);
    dinners.push({ id, name: clean, cooked: cooked === true });
    if (dinners.length >= MAX_BASKET_DINNERS) break;
  }
  return dinners.length > 0 ? { people, dinners } : undefined;
}

const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The basket dinner with this name (as Clara or the person wrote it), or undefined. Exact first, then the only one that contains it. */
export function basketDinnerByName(basket: ChatBasket, name: string): ChatBasketDinner | undefined {
  const want = fold(name);
  if (want.length === 0) return undefined;
  const exact = basket.dinners.find((d) => fold(d.name) === want);
  if (exact) return exact;
  const partial = basket.dinners.filter((d) => ` ${fold(d.name)} `.includes(` ${want} `));
  return partial.length === 1 ? partial[0] : undefined;
}

/** The basket dinner a message names in full ("cook the beef taco rice tonight"); the longest name wins. */
export function basketDinnerNamedIn(basket: ChatBasket, message: string): ChatBasketDinner | undefined {
  const text = ` ${fold(message)} `;
  return [...basket.dinners]
    .sort((a, b) => b.name.length - a.name.length)
    .find((d) => fold(d.name).length > 0 && text.includes(` ${fold(d.name)} `));
}

export const BASKET_TOOL = "basket_dinner";

/** The block added to Clara's context when the phone sent a basket. */
export function basketContext(firstName: string, basket: ChatBasket): string {
  const lines = basket.dinners.map((d, i) => `${i + 1}. ${d.name}${d.cooked ? " (already cooked this week)" : ""}`);
  const left = basket.dinners.filter((d) => !d.cooked).length;
  return [
    `This week's basket dinners (${firstName} chose these on the Grocery tab and is buying the ingredients for them, for ${basket.people} ${basket.people === 1 ? "person" : "people"}):`,
    ...lines,
    left === 0
      ? `Every one of them is cooked. For another dinner use dish_suggest as usual.`
      : `When ${firstName} asks what is for dinner, what to cook tonight, or about "my dinners", "my basket" or "this week", answer from this list, the ones not cooked yet first. To show or cook one of them call ${BASKET_TOOL} with its name exactly as listed: it shows the very recipe they bought for. Never use dish_suggest for a dinner on this list, and never write its recipe yourself.`,
    `You cannot change the basket from here. To swap a dinner for another, or change how many people or dinners, they do it on the Grocery tab ("Another" on a dinner, or "Change" at the top): say so in a few words when they ask.`,
  ].join("\n");
}
