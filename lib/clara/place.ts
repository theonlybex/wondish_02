// Local dishes (2026-12-15): where the person is, as their phone named it.
// The app turns its location into a city, region and country ON THE PHONE and
// sends only those names with a chat message; coordinates never reach the server,
// and nothing here is stored. Clara then leans toward dishes popular there.
// PURE: no database, no model client.

export interface ChatPlace {
  city?: string;
  region?: string;
  country: string;
}

const MAX_PART = 60;

// One short name: letters (any script), marks, digits, spaces and . ' - only. The text goes
// into a prompt, so anything else (quotes, colons, line breaks, brackets) is not a place name.
function cleanPart(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  // A line break or any other control character is never part of a name.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return undefined;
  const s = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (s.length === 0 || s.length > MAX_PART) return undefined;
  if (!/^[\p{L}\p{M}\p{N} .'’-]+$/u.test(s)) return undefined;
  if (!/\p{L}/u.test(s)) return undefined;
  return s;
}

/**
 * Lenient, like every optional chat field: anything malformed is dropped (undefined), never a
 * 400, so an old or buggy build keeps chatting. A place needs a country; a bad city or region
 * is left out and the rest is kept.
 */
export function parseChatPlace(raw: unknown): ChatPlace | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const country = cleanPart(o.country);
  if (!country) return undefined;
  const city = cleanPart(o.city);
  const region = cleanPart(o.region);
  return { ...(city ? { city } : {}), ...(region && region !== city ? { region } : {}), country };
}

/** "Lisbon, Portugal" / "Austin, Texas, United States" / "Portugal". */
export function placeText(p: ChatPlace): string {
  return [p.city, p.region, p.country].filter((s): s is string => !!s).join(", ");
}

/** One block of chat context: where they are and how to treat it. */
export function placeContext(firstName: string, p: ChatPlace): string {
  return (
    `Where ${firstName} is now: ${placeText(p)} (named by their phone, with their permission). ` +
    `Dish suggestions lean toward dishes popular there. You may say a dish is a local one when it is. ` +
    `Do not bring up their location otherwise, never guess a more exact place, and never let it outweigh their diet, allergies or rules.`
  );
}

/** One line of the dish writer's prompt. A preference: every rule above and below it comes first. */
export function placeDishLine(p: ChatPlace, meal: string): string {
  return (
    `- They are in ${placeText(p)}. When it fits every other line here, make this ${meal} a dish people there commonly cook and eat, ` +
    `with foods that are easy to find there at this time of year, and name it the way it is known there. ` +
    `This is a preference only: a dish they asked for, what they have at home, their diet, their allergies and every other rule here come first.`
  );
}
