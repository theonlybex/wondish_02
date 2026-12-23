// The weekly basket of the Clara app's Grocery tab (owner, 2026-12-09): one
// list for the week that says what it fixes. Chosen in code, never by the model.
//
// What goes in, in this order:
//  1. what the week's dinners need that is not at home, with amounts;
//  2. one strong source for each nutrient the person is low on, when neither
//     the kitchen nor the basket so far has one;
//  3. one food for each food family that is thin at home;
//  4. what the person added themselves.
// The person's own edits always win: a removed food stays out and is not
// replaced by the next one, and a swapped food is bought in place of the first.
//
// The meter says, for every low nutrient, whether a strong source of it is at
// home, in the basket, or missing, and which foods would fix it. "Strong
// source" is the same hand-written table the old grocery list used
// (lib/clara/grocery.ts SOURCES). It never claims an amount of a nutrient: the
// catalog has no per-food micronutrient figures.
//
// Pure: no database, no model client.
import { BASKET_STAPLES } from "@/lib/basket-coverage";
import { formatPurchase, type BaseUnit } from "@/lib/grocery-quantities";
import type { FullLevelKey } from "@/lib/level-catalogue";
import { proteinKind } from "./dish-protein";
import { estimatePrice } from "./basket-prices";
import type { BasketUnlock } from "./unlocks";
import { FAMILIES, NO_FOOD_NOTE, SALTY, kindOf, lowLevels, richRows } from "./grocery";
import type { CatalogRow } from "./kept-foods";
import type { PictureLevels, SteerRow } from "./level-steer";

// ─── what the app sends ──────────────────────────────────────────────────────

export type BasketVariety = "familiar" | "mixed" | "new";
export interface BasketSettings {
  /** How many people each dinner feeds. */
  people: number;
  /** Dinners to shop for this week; 0 for foods only. */
  dinners: number;
  /** The longest a dinner may take, in minutes; null for any. */
  maxMinutes: number | null;
  variety: BasketVariety;
  /** What they want to spend this week, in dollars; null for no budget. */
  budget: number | null;
}
export const DEFAULT_SETTINGS: BasketSettings = { people: 2, dinners: 4, maxMinutes: null, variety: "mixed", budget: null };
export const MAX_PEOPLE = 8;
export const MAX_DINNERS = 7;

export interface BasketEdits {
  /** Foods they took off the basket. */
  removed: readonly string[];
  /** Foods they added. */
  added: readonly string[];
  /** Buy `to` in place of `from`. */
  swaps: readonly { from: string; to: string }[];
}
export const NO_EDITS: BasketEdits = { removed: [], added: [], swaps: [] };

/** Reads the app's settings, holding every number inside its range. */
export function parseSettings(raw: unknown): BasketSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const int = (v: unknown, min: number, max: number, or: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : or);
  const minutes = typeof o.maxMinutes === "number" && Number.isFinite(o.maxMinutes) && o.maxMinutes > 0 ? int(o.maxMinutes, 10, 180, 30) : null;
  const budget = typeof o.budget === "number" && Number.isFinite(o.budget) && o.budget > 0 ? int(o.budget, 5, 2000, 100) : null;
  return {
    people: int(o.people, 1, MAX_PEOPLE, DEFAULT_SETTINGS.people),
    dinners: int(o.dinners, 0, MAX_DINNERS, DEFAULT_SETTINGS.dinners),
    maxMinutes: minutes,
    variety: o.variety === "familiar" || o.variety === "new" ? o.variety : "mixed",
    budget,
  };
}

// ─── what goes in ────────────────────────────────────────────────────────────

/** One ingredient of a dinner, already scaled to the people it feeds. */
export interface DishNeed { id: string; name: string; base?: number; baseUnit?: BaseUnit; approx?: boolean }
export interface BasketDishIn { id: string; name: string; minutes: number | null; calories: number | null; needs: readonly DishNeed[] }

// ─── what comes out ──────────────────────────────────────────────────────────

export interface BasketSwap { id: string; name: string; note?: string; price: number | null }
export interface BasketItem {
  id: string;
  name: string;
  /** "1.5 lb", "3"; absent when no dinner sets an amount. */
  amount?: string;
  /** The amount came through a rough unit conversion. */
  approx?: boolean;
  /** Why it is in the basket, the most particular first: "For Beef taco rice", "For iron". */
  reasons: string[];
  favorite: boolean;
  /** About what it costs, in dollars; null when unknown. */
  price: number | null;
  kind: "dish" | "level" | "variety" | "added";
  /** The food this one replaced. */
  swappedFrom?: string;
  /** What they could buy instead. */
  swaps: BasketSwap[];
}
export interface BasketAisle { key: string; title: string; items: BasketItem[] }
export type MeterState = "home" | "basket" | "little" | "short";
export interface MeterRow {
  key: string;
  name: string;
  /** home: a strong source is in the kitchen. basket: one is in the basket. little: only a small source. short: none. */
  state: MeterState;
  /** The foods that make it so, at most three. */
  by: string[];
  /** Foods that would fix it, for "little" and "short". */
  fixes: { id: string; name: string; favorite: boolean; price: number | null }[];
  note?: string;
}
export interface BasketDishOut { id: string; name: string; minutes: number | null; calories: number | null; toBuy: number }
export interface BasketEstimate { total: number; budget: number | null; over: number; unpriced: number; currency: "USD" }
export interface BasketSaving { from: { id: string; name: string }; to: { id: string; name: string }; save: number }
export interface Basket {
  weekStart: string;
  settings: BasketSettings;
  summary: string;
  meter: MeterRow[];
  dishes: BasketDishOut[];
  aisles: BasketAisle[];
  /** Salt, oil and dried spices the dinners use: usually already in a kitchen, so not counted or priced. */
  cupboard: { id: string; name: string; reasons: string[] }[];
  estimate: BasketEstimate;
  /** When over budget: swaps that keep what the food is there for and cost less. */
  savings: BasketSaving[];
  /** Foods worth buying because they open more dinners (lib/clara/unlocks.ts). Only when they cook from home. */
  unlocks?: BasketUnlock[];
}

/** The most nutrients the basket adds a food for by itself. */
export const MAX_AUTO_LEVELS = 6;
export const MAX_SWAPS = 4;
export const MAX_FIXES = 3;
export const MAX_SAVINGS = 3;
/** A cheaper swap is worth naming from this many dollars. */
export const MIN_SAVING = 1;

const OTHER = { key: "other", title: "Other" };
const lowerFirst = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);
const cents = (n: number) => Math.round(n * 100) / 100;
const isWater = (name: string) => /^(tap |boiling |cold |warm |hot )?water$/i.test(name.trim());
const list = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");

/** The Monday of the week `today` (YYYY-MM-DD) is in. */
export function weekStartOf(today: string): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

interface Entry {
  id: string;
  name: string;
  groupKey: string;
  groupTitle: string;
  favorite: boolean;
  reasons: string[];
  kind: BasketItem["kind"];
  base?: number;
  baseUnit?: BaseUnit;
  approx: boolean;
  /** Two dinners measure it differently: no single amount to show. */
  mixed: boolean;
  swappedFrom?: string;
  dishIds: Set<string>;
  /** The low nutrients it is a strong source of, by lowercase name. */
  levels: string[];
  order: number;
}

/**
 * Dinners for the week from a ranked list: the ones already chosen that are still allowed stay,
 * in their order; the rest are filled from the top, a different protein each while there is one.
 * A skipped dinner never comes back.
 */
export function pickDishes<T extends { id: string; names: readonly string[] }>(ranked: readonly T[], count: number, kept: readonly string[], skipped: ReadonlySet<string>): T[] {
  if (count <= 0) return [];
  const byId = new Map(ranked.map((r) => [r.id, r]));
  const out: T[] = [];
  const taken = new Set<string>();
  const proteinOf = (r: T) => r.names.map((n) => proteinKind(n)).find((k) => k && k.cls !== "dairy")?.key ?? "";
  const proteins = new Set<string>();
  const take = (r: T) => { out.push(r); taken.add(r.id); proteins.add(proteinOf(r)); };
  for (const id of kept) {
    const r = byId.get(id);
    if (r && !skipped.has(id) && !taken.has(id) && out.length < count) take(r);
  }
  const rest = ranked.filter((r) => !taken.has(r.id) && !skipped.has(r.id));
  for (const r of rest) {
    if (out.length >= count) break;
    if (!proteins.has(proteinOf(r))) take(r);
  }
  for (const r of rest) {
    if (out.length >= count) break;
    if (!taken.has(r.id)) take(r);
  }
  return out;
}

/**
 * The basket. `rows` is the whole catalog the diet allows, with the person's marks; `atHomeIds`
 * is every food marked at home, the catalog's or not (a dinner may use a food outside the catalog).
 */
export function buildBasket(a: {
  rows: readonly CatalogRow[];
  atHomeIds: ReadonlySet<string>;
  week: readonly SteerRow[];
  picture: PictureLevels | null;
  dishes: readonly BasketDishIn[];
  settings: BasketSettings;
  edits: BasketEdits;
  weekStart: string;
}): Basket {
  const rowById = new Map(a.rows.map((r) => [r.id, r]));
  const catalogOrder = new Map(a.rows.map((r, i) => [r.id, i]));
  const atHome = (id: string) => a.atHomeIds.has(id) || rowById.get(id)?.atHome === true;
  // Someone who already gets a lot of sodium is not sent to buy the salty sources.
  const tooMuchSodium = a.week.some((r) => r.key === "sodium" && (r.word === "a lot" || r.word === "more than needed")) || (a.picture?.aLot ?? []).includes("sodium");
  const allowed = (r: CatalogRow) => !(tooMuchSodium && SALTY.has(r.name));
  /** Favourites first, then the order given. */
  const favFirst = <T extends CatalogRow>(rows: readonly T[]) => [...rows.filter((r) => r.favorite), ...rows.filter((r) => !r.favorite)];

  const removed = new Set(a.edits.removed);
  const swapTo = new Map<string, CatalogRow>();
  for (const s of a.edits.swaps) {
    const to = rowById.get(s.to);
    if (to && s.from !== s.to && !atHome(to.id)) swapTo.set(s.from, to);
  }

  const entries = new Map<string, Entry>();
  const cupboard = new Map<string, { id: string; name: string; reasons: string[] }>();
  type Info = { id: string; name: string; groupKey: string; groupTitle: string; favorite: boolean };
  const infoOf = (id: string, name: string): Info => {
    const r = rowById.get(id);
    return r ? { id, name: r.name, groupKey: r.groupKey, groupTitle: r.groupTitle, favorite: r.favorite } : { id, name, groupKey: OTHER.key, groupTitle: OTHER.title, favorite: false };
  };
  /** Puts a food in, or what they swapped it for; nothing when they removed it. Returns the entry. */
  const put = (info: Info, reason: string, kind: Entry["kind"], amount?: { base: number; baseUnit: BaseUnit; approx: boolean }, dishId?: string): Entry | null => {
    let target = info;
    let from: string | undefined;
    const to = swapTo.get(info.id);
    if (to) {
      target = infoOf(to.id, to.name);
      from = info.name;
      // Three peppers are not three of something else; a weight carries over.
      if (amount?.baseUnit === "count") amount = undefined;
    } else if (removed.has(info.id)) {
      return null;
    }
    let e = entries.get(target.id);
    if (!e) {
      e = { ...target, reasons: [], kind, approx: false, mixed: false, dishIds: new Set(), levels: [], order: entries.size };
      entries.set(target.id, e);
    }
    if (!e.reasons.includes(reason)) e.reasons.push(reason);
    if (from) e.swappedFrom = from;
    if (dishId) e.dishIds.add(dishId);
    if (amount && !e.mixed) {
      if (e.base === undefined) {
        e.base = amount.base;
        e.baseUnit = amount.baseUnit;
      } else if (e.baseUnit === amount.baseUnit) {
        e.base += amount.base;
      } else {
        e.mixed = true;
        e.base = undefined;
        e.baseUnit = undefined;
      }
      e.approx = e.approx || amount.approx;
    } else if (!amount && dishId && e.base !== undefined) {
      // A dinner that gives no amount for it: the sum so far is short of the truth.
      e.approx = true;
    }
    return e;
  };

  // 1. What the dinners need.
  for (const d of a.dishes) {
    for (const n of d.needs) {
      if (isWater(n.name) || atHome(n.id)) continue;
      const reason = `For ${d.name}`;
      if (BASKET_STAPLES.has(n.name.trim().toLowerCase())) {
        if (removed.has(n.id)) continue;
        const c = cupboard.get(n.id) ?? { id: n.id, name: rowById.get(n.id)?.name ?? n.name, reasons: [] };
        if (!c.reasons.includes(reason)) c.reasons.push(reason);
        cupboard.set(n.id, c);
        continue;
      }
      const amount = n.base !== undefined && n.base > 0 && n.baseUnit ? { base: n.base, baseUnit: n.baseUnit, approx: n.approx === true } : undefined;
      put(infoOf(n.id, n.name), reason, "dish", amount, d.id);
    }
  }

  // 2. A strong source for each low nutrient that has none at home or in the basket.
  const lows = lowLevels(a.week, a.picture);
  const strongOf = new Map<FullLevelKey, CatalogRow[]>();
  const richOf = new Map<FullLevelKey, CatalogRow[]>();
  for (const low of lows) {
    const rich = richRows(low.key, a.rows);
    richOf.set(low.key, rich.map((x) => x.row));
    strongOf.set(low.key, rich.filter((x) => x.strong).map((x) => x.row));
  }
  let auto = 0;
  for (const low of lows) {
    const strong = strongOf.get(low.key)!;
    if (strong.some((r) => atHome(r.id) || entries.has(r.id))) continue;
    if (auto >= MAX_AUTO_LEVELS) continue;
    const first = favFirst(strong.filter((r) => !atHome(r.id) && allowed(r)))[0];
    if (!first) continue;
    auto++;
    put(infoOf(first.id, first.name), `For ${lowerFirst(low.name)}`, "level");
  }

  // 3. A food for each family that is thin at home, counting what the basket already brings.
  for (const f of FAMILIES) {
    const haveRows = a.rows.filter((r) => f.has(r) && atHome(r.id));
    const kinds = new Set([...haveRows, ...a.rows.filter((r) => f.has(r) && entries.has(r.id))].map(kindOf));
    if (kinds.size >= 2) continue;
    const first = favFirst(f.offer(a.rows).filter((r) => !atHome(r.id) && !entries.has(r.id) && allowed(r) && !kinds.has(kindOf(r))))[0];
    if (!first) continue;
    put(infoOf(first.id, first.name), kinds.size === 0 ? `You have no ${f.one} at home` : `A second ${f.one}, for variety`, "variety");
  }

  // 4. What they added: their call, so a salty food is not held back.
  for (const id of a.edits.added) {
    const r = rowById.get(id);
    if (!r || atHome(id)) continue;
    const e = entries.get(id);
    if (e) continue;
    entries.set(id, { ...infoOf(id, r.name), reasons: ["You added it"], kind: "added", approx: false, mixed: false, dishIds: new Set(), levels: [], order: entries.size });
  }

  // Every food says each low nutrient it is a strong source of, whatever brought it in.
  const strongLevels = new Map<string, string[]>();
  for (const low of lows) {
    const lower = lowerFirst(low.name);
    for (const r of strongOf.get(low.key)!) strongLevels.set(r.id, [...(strongLevels.get(r.id) ?? []), lower]);
  }
  for (const e of entries.values()) {
    e.levels = strongLevels.get(e.id) ?? [];
    for (const lower of e.levels) {
      const reason = `For ${lower}`;
      if (!e.reasons.includes(reason)) e.reasons.push(reason);
    }
  }

  // ─── the meter ─────────────────────────────────────────────────────────────
  const priceOfRow = (r: CatalogRow) => estimatePrice(r.name);
  const meter: MeterRow[] = lows.map((low) => {
    const strong = strongOf.get(low.key)!;
    const small = richOf.get(low.key)!.filter((r) => !strong.includes(r));
    const names = (rows: readonly CatalogRow[]) => rows.slice(0, 3).map((r) => r.name);
    const home = strong.filter((r) => atHome(r.id));
    const inBasket = strong.filter((r) => entries.has(r.id));
    if (home.length > 0) return { key: low.key, name: low.name, state: "home", by: names(home), fixes: [] };
    if (inBasket.length > 0) return { key: low.key, name: low.name, state: "basket", by: names(inBasket), fixes: [] };
    const canBuy = favFirst(strong.filter((r) => allowed(r)));
    const littleBy = small.filter((r) => atHome(r.id) || entries.has(r.id));
    const fixRows = canBuy.length > 0 ? canBuy : favFirst(small.filter((r) => !atHome(r.id) && !entries.has(r.id) && allowed(r)));
    const row: MeterRow = {
      key: low.key,
      name: low.name,
      state: littleBy.length > 0 ? "little" : "short",
      by: names(littleBy),
      fixes: fixRows.slice(0, MAX_FIXES).map((r) => ({ id: r.id, name: r.name, favorite: r.favorite, price: priceOfRow(r) })),
    };
    // Nothing they eat is a strong source: say so, as the old list did.
    if (canBuy.length === 0) row.note = NO_FOOD_NOTE;
    return row;
  });
  const covered = meter.filter((m) => m.state === "home" || m.state === "basket").length;
  const summary = meter.length === 0
    ? "None of your numbers is low this week."
    : covered === meter.length
      ? `Your kitchen and this basket have a strong source for ${meter.length === 1 ? "the one nutrient" : `all ${meter.length} nutrients`} you're low on.`
      : `Your kitchen and this basket have a strong source for ${covered} of the ${meter.length} nutrients you're low on.`;

  // ─── swaps ─────────────────────────────────────────────────────────────────
  const familyOf = (r: CatalogRow) => FAMILIES.find((f) => f.has(r));
  const swapsFor = (e: Entry): BasketSwap[] => {
    const row = rowById.get(e.id);
    if (!row) return [];
    let pool: CatalogRow[];
    if (e.levels.length > 0) {
      // Foods that are there for the same nutrients, the ones that cover the most of them first.
      const mine = new Set(e.levels);
      const score = (r: CatalogRow) => (strongLevels.get(r.id) ?? []).filter((l) => mine.has(l)).length;
      // Within that, the strongest source first (the order of the sources table), not the catalog's.
      const byStrength = [...new Set(lows.filter((l) => mine.has(lowerFirst(l.name))).flatMap((l) => strongOf.get(l.key)!))];
      pool = byStrength.map((r, i) => ({ r, i })).sort((x, y) => score(y.r) - score(x.r) || x.i - y.i).map((x) => x.r);
    } else {
      const fam = familyOf(row);
      pool = fam ? fam.offer(a.rows) : a.rows.filter((r) => r.groupKey === row.groupKey);
    }
    const seen = new Set<string>([kindOf(row)]);
    const out: BasketSwap[] = [];
    for (const r of favFirst(pool.filter((r) => r.id !== e.id && !atHome(r.id) && !entries.has(r.id) && !removed.has(r.id) && allowed(r)))) {
      // One of each kind, and never another of the same: a second rice is no swap.
      const kind = kindOf(r);
      if (seen.has(kind)) continue;
      seen.add(kind);
      const levels = strongLevels.get(r.id) ?? [];
      const note = levels.length > 0 ? `For ${list(levels)}` : r.favorite ? "A favourite" : undefined;
      const amount = e.baseUnit && e.baseUnit !== "count" ? { base: e.base, unit: e.baseUnit } : undefined;
      out.push({ id: r.id, name: r.name, ...(note ? { note } : {}), price: estimatePrice(r.name, amount?.base, amount?.unit) });
      if (out.length >= MAX_SWAPS) break;
    }
    return out;
  };

  // ─── the list, by aisle ────────────────────────────────────────────────────
  const items = new Map<string, BasketItem>();
  for (const e of entries.values()) {
    const item: BasketItem = {
      id: e.id,
      name: e.name,
      reasons: e.reasons,
      favorite: e.favorite,
      price: estimatePrice(e.name, e.base, e.baseUnit),
      kind: e.kind,
      swaps: swapsFor(e),
    };
    if (e.base !== undefined && e.baseUnit) {
      item.amount = formatPurchase(e.base, e.baseUnit);
      if (e.approx) item.approx = true;
    }
    if (e.swappedFrom) item.swappedFrom = e.swappedFrom;
    items.set(e.id, item);
  }
  const aisles: BasketAisle[] = [];
  const sorted = [...entries.values()].sort((x, y) => (catalogOrder.get(x.id) ?? Infinity) - (catalogOrder.get(y.id) ?? Infinity) || x.order - y.order);
  for (const e of sorted) {
    let aisle = aisles.find((s) => s.key === e.groupKey);
    if (!aisle) {
      aisle = { key: e.groupKey, title: e.groupTitle, items: [] };
      aisles.push(aisle);
    }
    aisle.items.push(items.get(e.id)!);
  }
  // Foods outside the catalog go last.
  aisles.sort((x, y) => Number(x.key === OTHER.key) - Number(y.key === OTHER.key));

  // ─── about what it costs ───────────────────────────────────────────────────
  const all = [...items.values()];
  const total = cents(all.reduce((sum, i) => sum + (i.price ?? 0), 0));
  const budget = a.settings.budget;
  const over = budget !== null && total > budget ? cents(total - budget) : 0;
  const savings: BasketSaving[] = [];
  if (over > 0) {
    for (const e of entries.values()) {
      const item = items.get(e.id)!;
      // A dinner's own food is not swapped to save money: the dinner needs it.
      if (item.price === null || e.dishIds.size > 0) continue;
      const mine = new Set(e.levels);
      // Only a swap that still does what this food is there for.
      const best = item.swaps
        .filter((s) => s.price !== null && [...mine].every((l) => (strongLevels.get(s.id) ?? []).includes(l)))
        .map((s) => ({ s, save: cents(item.price! - s.price!) }))
        .sort((x, y) => y.save - x.save)[0];
      if (best && best.save >= MIN_SAVING) savings.push({ from: { id: e.id, name: e.name }, to: { id: best.s.id, name: best.s.name }, save: best.save });
    }
    savings.sort((x, y) => y.save - x.save);
    savings.length = Math.min(savings.length, MAX_SAVINGS);
  }

  return {
    weekStart: a.weekStart,
    settings: a.settings,
    summary,
    meter,
    dishes: a.dishes.map((d) => ({ id: d.id, name: d.name, minutes: d.minutes, calories: d.calories, toBuy: [...entries.values()].filter((e) => e.dishIds.has(d.id)).length })),
    aisles,
    cupboard: [...cupboard.values()],
    estimate: { total, budget, over, unpriced: all.filter((i) => i.price === null).length, currency: "USD" },
    savings,
  };
}
