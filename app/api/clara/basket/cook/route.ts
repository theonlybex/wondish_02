import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { parseSettings } from "@/lib/clara/basket";
import { BASKET_TOOL } from "@/lib/clara/basket-dinner";
import { basketDinnerFor } from "@/lib/clara/basket-dinner-db";
import { resolveClaraCaller } from "@/lib/clara/caller";
import { makeConversationStore } from "@/lib/clara/conversations";
import { basketDinnerResult } from "@/lib/clara/skills/basket";
import type { ClaraContext } from "@/lib/clara/types";
import { parseTodayParam } from "@/lib/meal-log";
import { rateLimit } from "@/lib/rate-limit";

// The Cook button on a basket dinner (the app's Grocery tab).
// POST /api/clara/basket/cook { today, dishId, people } -> { conversationId, dishId }
// Starts a chat that already holds that dinner as a dish card with its steps, for the people the
// basket is for, so the app can open cooking mode at once. No model call: the recipe is the
// library's, checked against the person's rules again (lib/clara/basket-dinner-db.ts). The saved
// rows are what a chat turn through Clara's basket_dinner tool would have saved, so a later
// message in this chat replays it as that call. 409 when the dinner can no longer be shown.

const store = makeConversationStore();

const cookMessage = (name: string) => `Cook ${name} from my basket`;
const cookReply = (name: string, people: number) =>
  `Here's ${name} from your basket, for ${people} ${people === 1 ? "person" : "people"}.`;

export async function POST(req: NextRequest) {
  try {
    const caller = await resolveClaraCaller();
    if (!caller.ok) return caller.response;
    const { success } = await rateLimit("clara-basket-cook", caller.userId, 20, 60);
    if (!success) return NextResponse.json({ error: "Too many requests. Please slow down." }, { status: 429 });
    if (!caller.patient) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const o = (raw ?? {}) as Record<string, unknown>;
    const today = parseTodayParam(typeof o.today === "string" ? o.today : null);
    const recipeId = typeof o.dishId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(o.dishId) ? o.dishId : null;
    if (!today.ok || !recipeId) return NextResponse.json({ error: "Body must be { today: YYYY-MM-DD, dishId, people? }" }, { status: 400 });
    // The same bounds as the basket's own "people" dial.
    const people = parseSettings({ people: o.people }).people;

    const ctx = {
      patientId: caller.patient.id,
      accountId: caller.account.id,
      firstName: caller.account.firstName ?? "there",
      isPremium: false,
      today: today.value,
      surface: "ios",
      disabledSkills: [],
    } satisfies ClaraContext;
    const built = await basketDinnerFor(ctx, recipeId, people);
    if (!built) return NextResponse.json({ error: "That dinner can't be cooked from here any more. Tap Another to get a different one.", code: "DINNER_UNAVAILABLE" }, { status: 409 });

    const name = built.dish.name;
    const { parts, ...plain } = basketDinnerResult(built, false);
    const conversation = await store.create(ctx.patientId, cookMessage(name), "ios");
    await store.appendAssistant(conversation.id, cookReply(name, people), null, "ios", [
      { id: `basket_${crypto.randomUUID()}`, name: BASKET_TOOL, input: JSON.stringify({ name }), result: JSON.stringify(plain).slice(0, 600), parts },
    ]);
    return NextResponse.json({ conversationId: conversation.id, dishId: built.dish.dishId });
  } catch (err) {
    console.error("[clara-basket-cook] post", err);
    return NextResponse.json({ error: "Could not start cooking" }, { status: 500 });
  }
}
