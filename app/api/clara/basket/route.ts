import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { parseSettings } from "@/lib/clara/basket";
import { basketFor, type BasketAsk } from "@/lib/clara/basket-db";
import { resolveClaraCaller } from "@/lib/clara/caller";
import { parseTodayParam } from "@/lib/meal-log";
import { rateLimit } from "@/lib/rate-limit";

// The Clara app's Grocery tab: the weekly basket (lib/clara/basket.ts).
// POST /api/clara/basket
//   { today, settings?: { people, dinners, maxMinutes, variety, budget },
//     removed?: [id], added?: [id], swaps?: [{ from, to }],
//     keptDishes?: [recipeId], skippedDishes?: [recipeId], cookedDishes?: [recipeId], bought?: [id], unbought?: [id] }
//   -> { basket }
// The server keeps nothing about the basket: the app holds the person's dials
// and edits for the week and sends them each time, and the basket is worked
// out again from them. `bought` marks those foods as at home first (the same
// rows the Ingredients tab marks). `unbought` takes a tick back: the app sends
// only foods it ticked on this basket this week, and they are no longer at home.

const MAX_IDS = 200;

const ids = (v: unknown): string[] | null => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_IDS || !v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64)) return null;
  return [...new Set(v as string[])];
};

export async function POST(req: NextRequest) {
  try {
    const caller = await resolveClaraCaller();
    if (!caller.ok) return caller.response;
    const { success } = await rateLimit("clara-basket", caller.userId, 60, 60);
    if (!success) return NextResponse.json({ error: "Too many requests. Please slow down." }, { status: 429 });
    if (!caller.patient) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    const patientId = caller.patient.id;

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const o = (raw ?? {}) as Record<string, unknown>;
    const today = parseTodayParam(typeof o.today === "string" ? o.today : null);
    const removed = ids(o.removed);
    const added = ids(o.added);
    const keptDishes = ids(o.keptDishes);
    const skippedDishes = ids(o.skippedDishes);
    const cookedDishes = ids(o.cookedDishes);
    const bought = ids(o.bought);
    const unbought = ids(o.unbought);
    const swapsRaw = o.swaps === undefined ? [] : o.swaps;
    const swaps = Array.isArray(swapsRaw) && swapsRaw.length <= MAX_IDS && swapsRaw.every((s) => s && typeof s === "object" && ids([(s as { from?: unknown }).from, (s as { to?: unknown }).to])?.length === 2)
      ? (swapsRaw as { from: string; to: string }[]).map((s) => ({ from: s.from, to: s.to }))
      : null;
    if (!today.ok || !removed || !added || !keptDishes || !skippedDishes || !cookedDishes || !bought || !unbought || !swaps) {
      return NextResponse.json({ error: "Body must be { today: YYYY-MM-DD, settings?, removed?, added?, swaps?, keptDishes?, skippedDishes?, bought?, unbought? }" }, { status: 400 });
    }
    const ask: BasketAsk = { settings: parseSettings(o.settings), edits: { removed, added, swaps }, keptDishes, skippedDishes, cookedDishes };

    let result = await basketFor(patientId, today.value, ask);
    if (!result) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    // Only foods this person is shown are taken.
    const mark = bought.filter((id) => result!.visibleIds.has(id));
    const unmark = unbought.filter((id) => result!.visibleIds.has(id) && !mark.includes(id));
    if (mark.length > 0 || unmark.length > 0) {
      if (mark.length > 0) await prisma.patientPantryItem.createMany({ data: mark.map((ingredientId) => ({ patientId, ingredientId })), skipDuplicates: true });
      if (unmark.length > 0) await prisma.patientPantryItem.deleteMany({ where: { patientId, ingredientId: { in: unmark } } });
      // The dinners stay the ones the basket showed when the food was ticked or put back.
      result = (await basketFor(patientId, today.value, { ...ask, keptDishes: result.basket.dishes.map((d) => d.id) })) ?? result;
    }
    return NextResponse.json({ basket: result.basket });
  } catch (err) {
    console.error("[clara-basket] post", err);
    return NextResponse.json({ error: "Could not load the basket" }, { status: 500 });
  }
}
