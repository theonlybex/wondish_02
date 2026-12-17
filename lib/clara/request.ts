import { parseLocalDateStrict } from "@/lib/journal";
import { parseChatBasket, type ChatBasket } from "./basket-dinner";
import { parseChatPlace, type ChatPlace } from "./place";

export interface ClaraRequestOptions {
  clientDate?: string;
  tzOffsetMinutes?: number;
  surface: "web" | "ios" | "unknown";
  /** This week's basket dinners from the app's Grocery tab; absent when none was sent or it was malformed. */
  basket?: ChatBasket;
  /** Where the person is, as their phone named it (city, region, country); absent when not sent or malformed. */
  place?: ChatPlace;
}

/**
 * Additive, optional extensions to the pinned chat body. Invalid values are
 * DROPPED, never 400: an old or buggy client must keep chatting exactly as it
 * does today. `messages` validation stays in lib/chat-history.ts.
 *
 * `tzOffsetMinutes` is minutes EAST of UTC (UTC-5 ⇒ -300) — the same sign
 * convention as the web client's `-getTimezoneOffset()` and iOS's
 * `TimeZone.secondsFromGMT() / 60`.
 */
export function parseClaraRequestOptions(body: unknown): ClaraRequestOptions {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

  const rawDate = b.clientDate;
  const clientDate =
    typeof rawDate === "string" && parseLocalDateStrict(rawDate) ? rawDate : undefined;

  const rawOffset = b.tzOffsetMinutes;
  const tzOffsetMinutes =
    typeof rawOffset === "number" && Number.isInteger(rawOffset) && Math.abs(rawOffset) <= 840
      ? rawOffset
      : undefined;

  const surface = b.surface === "web" || b.surface === "ios" ? b.surface : "unknown";

  const basket = parseChatBasket(b.basket);

  const place = parseChatPlace(b.place);

  return { clientDate, tzOffsetMinutes, surface, ...(basket ? { basket } : {}), ...(place ? { place } : {}) };
}
