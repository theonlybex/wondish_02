// Saved recipes (2026-12-04, owner): a cooking video shared from Instagram
// becomes a recipe the person keeps, listed by dish type in the Log tab.
//
// The phone reads the post (caption, speech, six frames) and sends that here.
// This server never fetches anything from Instagram and never sees the video
// file. One model call turns the material into a recipe; every field is then
// checked and capped in code, so a caption that tries to give orders can only
// ever end up as text inside a recipe field.
//
// Design: docs/superpowers/specs/2026-12-04-clara-saved-recipes-design.md

/** The sections of the Recipes list, in the order the app shows them. */
export const RECIPE_DISH_TYPES: readonly string[] = [
  "Pasta",
  "Noodles",
  "Rice and grains",
  "Soup and stew",
  "Salad",
  "Chicken and poultry",
  "Meat",
  "Fish and seafood",
  "Eggs",
  "Vegetables",
  "Sandwiches and wraps",
  "Pizza and bread",
  "Breakfast",
  "Dessert and baking",
  "Snacks",
  "Drinks",
  "Sauces and dips",
  "Other",
];
const OTHER = "Other";

export const MAX_CAPTION = 6000,
  MAX_TRANSCRIPT = 12000,
  MAX_AUTHOR = 60,
  MAX_FRAMES = 6,
  MAX_FRAME_BASE64 = 400_000;

const MAX_NAME = 80;
const MAX_INGREDIENTS = 40;
const MAX_INGREDIENT_NAME = 80;
const MAX_AMOUNT = 40;
const MAX_STEPS = 30;
const MAX_STEP = 400;
const MAX_NOTES = 600;
/** Longer than any share text Instagram writes; a longer string is not read at all. */
const MAX_LINK_TEXT = 2048;

// ── the link ────────────────────────────────────────────────────────────────

/** `key` names the post ("instagram:CODE"); `url` is its one canonical address. */
export interface InstagramLink {
  key: string;
  url: string;
}

const POST_PATH = /(?:^|\/)(reels?|p|tv)\/([A-Za-z0-9_-]{5,40})(?:\/|$)/;

/**
 * The Instagram post, reel or TV link in a piece of shared text, or null.
 * Only the first http(s) address is read, and its host must be instagram.com
 * itself or a subdomain of it: "instagram.com" appearing anywhere else in an
 * address (a query, a longer host name, the user part) does not count.
 */
export function parseInstagramLink(raw: string): InstagramLink | null {
  if (typeof raw !== "string" || raw.length > MAX_LINK_TEXT) return null;
  const token = raw.match(/https?:\/\/[^\s<>"']+/i)?.[0].replace(/[.,;:!?)\]]+$/, "");
  if (!token) return null;
  let parsed: URL;
  try {
    parsed = new URL(token);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "instagram.com" && !host.endsWith(".instagram.com")) return null;
  const m = parsed.pathname.match(POST_PATH);
  if (!m) return null;
  const kind = m[1] === "reels" ? "reel" : m[1];
  return { key: `instagram:${m[2]}`, url: `https://www.instagram.com/${kind}/${m[2]}/` };
}

// ── the request body ────────────────────────────────────────────────────────

export interface RecipeFrame {
  mediaType: "image/jpeg";
  data: string;
}

export interface SaveRecipeBody {
  link: InstagramLink;
  caption: string;
  transcript: string;
  author: string | null;
  frames: RecipeFrame[];
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max).trim() : "");

function parseFrames(raw: unknown): RecipeFrame[] {
  if (!Array.isArray(raw)) return [];
  const frames: RecipeFrame[] = [];
  for (const item of raw) {
    if (frames.length >= MAX_FRAMES) break;
    if (typeof item !== "object" || item === null) continue;
    const f = item as Record<string, unknown>;
    if (f.mediaType !== "image/jpeg" || typeof f.data !== "string") continue;
    if (f.data.length === 0 || f.data.length > MAX_FRAME_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(f.data)) continue;
    frames.push({ mediaType: "image/jpeg", data: f.data });
  }
  return frames;
}

/**
 * Reads POST /api/clara/recipes. Text that is too long is cut, and a frame
 * that is not a JPEG in base64 is dropped: the phone did its best with a video
 * and a partial reading is still worth a recipe.
 */
export function parseSaveRecipeBody(
  raw: unknown,
):
  | { ok: true; value: SaveRecipeBody }
  | { ok: false; status: 400 | 422; error: string; code?: "UNSUPPORTED_LINK" | "NOTHING_TO_READ" } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, status: 400, error: "Invalid body" };
  const b = raw as Record<string, unknown>;
  const link = typeof b.url === "string" ? parseInstagramLink(b.url) : null;
  if (!link) return { ok: false, status: 400, error: "Clara can save Instagram videos for now", code: "UNSUPPORTED_LINK" };
  const caption = text(b.caption, MAX_CAPTION);
  const transcript = text(b.transcript, MAX_TRANSCRIPT);
  const author = typeof b.author === "string" ? text(b.author.trim().replace(/^@+/, ""), MAX_AUTHOR) : "";
  const frames = parseFrames(b.frames);
  if (caption.length === 0 && transcript.length === 0 && frames.length === 0) {
    return { ok: false, status: 422, error: "Clara could not read this video", code: "NOTHING_TO_READ" };
  }
  return { ok: true, value: { link, caption, transcript, author: author.length > 0 ? author : null, frames } };
}

// ── the model's answer ──────────────────────────────────────────────────────

export interface SavedIngredient {
  name: string;
  amount: string | null;
}

export interface ExtractedRecipe {
  isRecipe: boolean;
  name: string;
  dishType: string;
  servings: number | null;
  minutes: number | null;
  ingredients: SavedIngredient[];
  steps: string[];
  notes: string | null;
}

/** The listed dish type for whatever was written, in any case; anything else is Other. */
function dishTypeOf(v: unknown): string {
  if (typeof v !== "string") return OTHER;
  const wanted = v.trim().toLowerCase();
  return RECIPE_DISH_TYPES.find((t) => t.toLowerCase() === wanted) ?? OTHER;
}

function wholeBetween(v: unknown, min: number, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const n = Math.round(v);
  return n >= min && n <= max ? n : null;
}

function ingredientsOf(raw: unknown): SavedIngredient[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedIngredient[] = [];
  for (const item of raw) {
    if (out.length >= MAX_INGREDIENTS) break;
    if (typeof item !== "object" || item === null) continue;
    const i = item as Record<string, unknown>;
    const name = text(i.name, MAX_INGREDIENT_NAME);
    if (name.length === 0) continue;
    const amount = text(i.amount, MAX_AMOUNT);
    out.push({ name, amount: amount.length > 0 ? amount : null });
  }
  return out;
}

// "1. ", "2) ", "Step 3: ", "step 4 - ": the app numbers the steps itself.
// A step that only starts with an amount ("2 cups…", "1.5 cups…") is left alone.
const STEP_NUMBER = /^(?:step\s*)?\d{1,2}\s*[.):-]\s+/i;

function stepsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_STEPS) break;
    if (typeof item !== "string") continue;
    const step = text(item.trim().replace(STEP_NUMBER, ""), MAX_STEP);
    if (step.length > 0) out.push(step);
  }
  return out;
}

/**
 * Reads the model's JSON. null when it is not the expected shape. Whatever
 * the model wrote, the result holds only these fields, each within its cap,
 * and a "recipe" with no name or with nothing to cook from is not a recipe.
 */
export function parseExtractedRecipe(raw: unknown): ExtractedRecipe | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.isRecipe !== "boolean") return null;
  const name = text(r.name, MAX_NAME);
  const ingredients = ingredientsOf(r.ingredients);
  const steps = stepsOf(r.steps);
  const notes = text(r.notes, MAX_NOTES);
  return {
    isRecipe: r.isRecipe && name.length > 0 && (ingredients.length > 0 || steps.length > 0),
    name,
    dishType: dishTypeOf(r.dishType),
    servings: wholeBetween(r.servings, 1, 50),
    minutes: wholeBetween(r.minutes, 1, 1440),
    ingredients,
    steps,
    notes: notes.length > 0 ? notes : null,
  };
}

/** The `ingredients` Json column of a stored recipe, read without trusting its shape. */
export function readStoredIngredients(raw: unknown): SavedIngredient[] {
  return ingredientsOf(raw);
}
