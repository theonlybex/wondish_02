// Local dishes (2026-12-15): where the person is, as their phone named it.
// The app turns its location into a city, region and country ON THE PHONE and
// sends only those names with a chat message; coordinates never reach the server,
// and nothing here is stored. Clara then leans toward dishes popular there.
// PURE: no database, no model client.

export interface ChatPlace {
  city?: string;
  region?: string;
  country: string;
  /** ISO 3166-1 alpha-2, upper case ("PT"). The country NAME comes in the phone's language; this does not. */
  countryCode?: string;
}

const MAX_PART = 60;

// One short name: letters (any script), marks, digits, spaces and . ' - & , ( ) only. The text goes
// into a prompt, so anything else (quotes, colons, line breaks, square or angle brackets) is not a
// place name. "&" and round brackets are in real names the phone sends ("Bosnia & Herzegovina",
// "Myanmar (Burma)", "Frankfurt (Oder)"): without them the whole place was dropped (found 2026-12-17).
function cleanPart(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  // A line break or any other control character is never part of a name.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return undefined;
  const s = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (s.length === 0 || s.length > MAX_PART) return undefined;
  if (!/^[\p{L}\p{M}\p{N} .'’&,()-]+$/u.test(s)) return undefined;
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
  const countryCode = parseCountryCode(o.countryCode);
  return { ...(city ? { city } : {}), ...(region && region !== city ? { region } : {}), country, ...(countryCode ? { countryCode } : {}) };
}

/** "pt" / "PT" → "PT"; anything else → undefined. */
export function parseCountryCode(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z]{2}$/.test(raw) ? raw.toUpperCase() : undefined;
}

// ─── The recipe library's cuisines, by country ──────────────────────────────
// The library tags a recipe with one cuisine (the Ethnic table: American, Mediterranean, Italian,
// Indian, French, Chinese, Mexican, Middle Eastern, Thai, Japanese, Asian, Korean, African,
// Eastern European, Caribbean, South American). A country maps to the cuisines its home cooking
// is closest to. A country with no close cuisine in the library (Germany, the UK, Australia) is
// left out on purpose: no preference is better than a wrong one.
const CUISINES: Readonly<Record<string, readonly string[]>> = (() => {
  const groups: [string, readonly string[]][] = [
    ["US CA", ["american"]],
    ["MX", ["mexican"]],
    ["GT SV HN NI CR PA", ["mexican", "south american"]],
    ["BR AR CL CO PE VE EC BO UY PY", ["south american"]],
    ["JM CU DO HT TT BS BB PR", ["caribbean"]],
    ["IT SM VA", ["italian", "mediterranean"]],
    ["FR MC", ["french", "mediterranean"]],
    ["ES PT GR CY MT HR ME AL", ["mediterranean"]],
    ["TR LB IL PS EG MA DZ TN LY", ["middle eastern", "mediterranean"]],
    ["SA AE QA KW BH OM JO SY IQ IR YE", ["middle eastern"]],
    ["IN PK BD LK NP", ["indian"]],
    ["CN HK TW MO", ["chinese", "asian"]],
    ["JP", ["japanese", "asian"]],
    ["KR", ["korean", "asian"]],
    ["TH", ["thai", "asian"]],
    ["VN MY SG ID PH KH LA MM", ["asian", "thai", "chinese"]],
    ["PL CZ SK HU RO BG UA BY RU RS BA MK MD LT LV EE GE AM AZ KZ UZ KG", ["eastern european"]],
    ["NG GH KE ET ZA SN TZ UG CM CI RW ZM ZW AO MZ", ["african"]],
  ];
  const out: Record<string, readonly string[]> = {};
  for (const [codes, cuisines] of groups) for (const c of codes.split(" ")) out[c] = cuisines;
  return out;
})();

/** The library cuisines (lower case) closest to a country's home cooking; empty when there is none. */
export function cuisinesFor(countryCode: string | undefined): readonly string[] {
  return (countryCode && CUISINES[countryCode.toUpperCase()]) || [];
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
