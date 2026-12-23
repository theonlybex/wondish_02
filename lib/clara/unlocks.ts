// "Buy these, cook more": the foods worth buying because they open dinners the
// kitchen cannot make yet (lib/clara/home-rule.ts says what it can). Counted
// from stored recipes, never by the model. Pure: no database, no model client.
import { homeBreak, homeFoodMatches, openFoods } from "./home-rule";
import type { CatalogRow, KeptFoods } from "./kept-foods";

export interface BasketUnlock { id: string; name: string; opens: number; dishes: string[]; within: 1 | 2 }
export const MAX_UNLOCKS = 8;
/** With fewer rows than this, dinners two foods short are counted too. */
export const MIN_UNLOCKS_BEFORE_WIDENING = 3;
const MAX_DISHES = 3;

export function buildUnlocks(a: {
  recipes: readonly { name: string; ingredientNames: readonly string[] }[];
  /** The catalog their diet and their rules allow, with marks. */
  rows: readonly CatalogRow[];
  kept: KeptFoods;
  basics: readonly string[];
  /** Kitchen basics they unticked (homeBreak). */
  lacks?: readonly string[];
  /** Catalog ids already on the basket. */
  listed: ReadonlySet<string>;
}): BasketUnlock[] {
  const open = openFoods(a.basics);
  const candidates = a.rows.filter((r) => !r.atHome && !a.listed.has(r.id) && !open.some((have) => homeFoodMatches(have, r.name)));

  // The recipes share most of their foods and a match is slow, so each food name is asked about once.
  const names = [...new Set(a.recipes.flatMap((r) => r.ingredientNames))];
  const missing = new Set(names.filter((n) => homeBreak({ ingredients: [n], kept: a.kept, basics: a.basics, lacks: a.lacks }).length > 0));
  const recipes = a.recipes.map((r) => ({ name: r.name.trim(), names: new Set(r.ingredientNames) }));
  const short = recipes.map((r) => [...r.names].filter((n) => missing.has(n)));

  const foods = candidates.map((row) => {
    const answers = new Set(names.filter((n) => homeFoodMatches(row.name, n)));
    const uses = recipes.filter((r) => [...r.names].some((n) => answers.has(n))).length;
    return { row, answers, uses };
  });

  const rank = (within: 1 | 2): BasketUnlock[] =>
    foods
      .map(({ row, answers, uses }) => {
        const opened = recipes.filter((_, i) => short[i].length >= 1 && short[i].length <= within && short[i].some((n) => answers.has(n)));
        return { uses, unlock: { id: row.id, name: row.name, opens: opened.length, dishes: opened.slice(0, MAX_DISHES).map((r) => r.name), within } };
      })
      .filter((x) => x.unlock.opens > 0)
      // A stable sort, so foods that tie stay in catalog order.
      .sort((x, y) => y.uses - x.uses || y.unlock.opens - x.unlock.opens)
      .slice(0, MAX_UNLOCKS)
      .map((x) => x.unlock);

  const one = rank(1);
  return one.length >= MIN_UNLOCKS_BEFORE_WIDENING ? one : rank(2);
}
