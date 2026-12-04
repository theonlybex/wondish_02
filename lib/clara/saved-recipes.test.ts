import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_AUTHOR,
  MAX_CAPTION,
  MAX_FRAME_BASE64,
  MAX_FRAMES,
  MAX_TRANSCRIPT,
  RECIPE_DISH_TYPES,
  parseExtractedRecipe,
  parseInstagramLink,
  parseSaveRecipeBody,
  readStoredIngredients,
} from "./saved-recipes";

const REEL = { key: "instagram:CHI1Hgbl07E", url: "https://www.instagram.com/reel/CHI1Hgbl07E/" };

// ── the link ────────────────────────────────────────────────────────────────

test("the dish types are the eighteen, in the fixed order, ending with Other", () => {
  assert.deepEqual([...RECIPE_DISH_TYPES], [
    "Pasta", "Noodles", "Rice and grains", "Soup and stew", "Salad", "Chicken and poultry", "Meat", "Fish and seafood", "Eggs",
    "Vegetables", "Sandwiches and wraps", "Pizza and bread", "Breakfast", "Dessert and baking", "Snacks", "Drinks", "Sauces and dips", "Other",
  ]);
  assert.deepEqual([MAX_CAPTION, MAX_TRANSCRIPT, MAX_AUTHOR, MAX_FRAMES, MAX_FRAME_BASE64], [6000, 12000, 60, 6, 400_000]);
});

test("a reel link with a share tag, a /reels/ link and a mobile link are the same post", () => {
  assert.deepEqual(parseInstagramLink("https://www.instagram.com/reel/CHI1Hgbl07E/?igsh=abc"), REEL);
  assert.deepEqual(parseInstagramLink("https://instagram.com/reels/CHI1Hgbl07E"), REEL);
  assert.deepEqual(parseInstagramLink("http://m.instagram.com/reel/CHI1Hgbl07E/"), REEL);
});

test("a /p/ link keeps p and a /tv/ link keeps tv", () => {
  assert.deepEqual(parseInstagramLink("https://www.instagram.com/p/CHI1Hgbl07E/"), { key: "instagram:CHI1Hgbl07E", url: "https://www.instagram.com/p/CHI1Hgbl07E/" });
  assert.deepEqual(parseInstagramLink("https://www.instagram.com/tv/CHI1Hgbl07E/"), { key: "instagram:CHI1Hgbl07E", url: "https://www.instagram.com/tv/CHI1Hgbl07E/" });
});

test("a link under a username works", () => {
  assert.deepEqual(parseInstagramLink("https://www.instagram.com/pastabased/reel/CHI1Hgbl07E/"), REEL);
});

test("a link with words around it works", () => {
  assert.deepEqual(parseInstagramLink("Look https://www.instagram.com/reel/AbC_d-12345/ wow"), {
    key: "instagram:AbC_d-12345",
    url: "https://www.instagram.com/reel/AbC_d-12345/",
  });
  assert.deepEqual(parseInstagramLink("See https://www.instagram.com/reel/CHI1Hgbl07E."), REEL);
});

test("a profile link is not a post", () => {
  assert.equal(parseInstagramLink("https://www.instagram.com/pastabased/"), null);
});

test("Instagram named inside another site's address is refused", () => {
  assert.equal(parseInstagramLink("https://evil.com/?u=instagram.com/reel/abc12345/"), null);
  assert.equal(parseInstagramLink("https://instagram.com.evil.com/reel/abc12345/"), null);
  assert.equal(parseInstagramLink("https://instagram.com@evil.com/reel/abc12345/"), null);
  assert.equal(parseInstagramLink("https://notinstagram.com/reel/abc12345/"), null);
  assert.equal(parseInstagramLink("https://evil.com/x https://www.instagram.com/reel/abc12345/"), null, "only the first link counts");
});

test("another service, nothing, and a very long string are refused", () => {
  assert.equal(parseInstagramLink("https://www.tiktok.com/@a/video/1"), null);
  assert.equal(parseInstagramLink(""), null);
  assert.equal(parseInstagramLink("x".repeat(5000)), null);
  assert.equal(parseInstagramLink(`https://www.instagram.com/reel/CHI1Hgbl07E/?x=${"y".repeat(5000)}`), null);
  assert.equal(parseInstagramLink(42 as unknown as string), null);
});

test("a code that is too short, too long or holds other characters is refused", () => {
  assert.equal(parseInstagramLink("https://www.instagram.com/reel/abcd/"), null);
  assert.equal(parseInstagramLink(`https://www.instagram.com/reel/${"a".repeat(41)}/`), null);
  assert.equal(parseInstagramLink("https://www.instagram.com/reel/abc$def12/"), null);
  assert.equal(parseInstagramLink("https://www.instagram.com/reel/abc.def12/"), null);
  assert.ok(parseInstagramLink(`https://www.instagram.com/reel/${"a".repeat(40)}/`));
  assert.ok(parseInstagramLink("https://www.instagram.com/reel/abcde/"));
});

// ── the request body ────────────────────────────────────────────────────────

const URL_OK = "https://www.instagram.com/reel/CHI1Hgbl07E/?igsh=abc";

test("a body with a link and a caption is enough", () => {
  const out = parseSaveRecipeBody({ url: URL_OK, caption: "  2 cups tomatoes  " });
  assert.ok(out.ok);
  assert.deepEqual(out.ok && out.value, { link: REEL, caption: "2 cups tomatoes", transcript: "", author: null, frames: [] });
});

test("a long caption is cut to 6000 characters, not refused", () => {
  const out = parseSaveRecipeBody({ url: URL_OK, caption: "c".repeat(7000) });
  assert.equal(out.ok && out.value.caption.length, 6000);
});

test("a long transcript is cut to 12000 characters", () => {
  const out = parseSaveRecipeBody({ url: URL_OK, transcript: "t".repeat(13000) });
  assert.equal(out.ok && out.value.transcript.length, 12000);
  assert.equal(out.ok && out.value.caption, "");
});

test("the author is trimmed, loses its @, is cut to 60, and empty is null", () => {
  const author = (a: unknown) => {
    const out = parseSaveRecipeBody({ url: URL_OK, caption: "x", author: a });
    return out.ok ? out.value.author : "not ok";
  };
  assert.equal(author("  @pastabased "), "pastabased");
  assert.equal(author("a".repeat(100)), "a".repeat(60));
  assert.equal(author("  "), null);
  assert.equal(author("@"), null);
  assert.equal(author(7), null);
});

test("frames that are not JPEG, not base64 or too large are dropped", () => {
  const out = parseSaveRecipeBody({
    url: URL_OK,
    frames: [
      { mediaType: "image/jpeg", data: "AAAA+/==" },
      { mediaType: "image/png", data: "AAAA" },
      { mediaType: "image/jpeg", data: "not base64!" },
      { mediaType: "image/jpeg", data: "" },
      { mediaType: "image/jpeg", data: "A".repeat(400_001) },
      { mediaType: "image/jpeg", data: "B".repeat(400_000) },
      "junk",
      null,
    ],
  });
  assert.ok(out.ok);
  assert.deepEqual(out.ok && out.value.frames.map((f) => f.data.length), [8, 400_000]);
  assert.deepEqual(out.ok && Object.keys(out.value.frames[0]).sort(), ["data", "mediaType"]);
});

test("more than six frames keeps the first six", () => {
  const frames = Array.from({ length: 9 }, (_, i) => ({ mediaType: "image/jpeg", data: `AAA${i}` }));
  const out = parseSaveRecipeBody({ url: URL_OK, frames });
  assert.deepEqual(out.ok && out.value.frames.map((f) => f.data), ["AAA0", "AAA1", "AAA2", "AAA3", "AAA4", "AAA5"]);
});

test("a body that is not an object is a 400", () => {
  for (const raw of [null, "x", 3, [1]]) {
    const out = parseSaveRecipeBody(raw);
    assert.equal(out.ok, false);
    assert.equal(!out.ok && out.status, 400);
    assert.equal(!out.ok && out.code, undefined);
  }
});

test("a link that is not an Instagram post is a 400 UNSUPPORTED_LINK", () => {
  for (const url of ["https://www.tiktok.com/@a/video/1", "https://www.instagram.com/pastabased/", undefined, 5]) {
    const out = parseSaveRecipeBody({ url, caption: "x" });
    assert.equal(!out.ok && out.status, 400);
    assert.equal(!out.ok && out.code, "UNSUPPORTED_LINK");
  }
});

test("no caption, no transcript and no frames is a 422 NOTHING_TO_READ", () => {
  for (const body of [{ url: URL_OK }, { url: URL_OK, caption: "  ", transcript: "", frames: [{ mediaType: "image/png", data: "AAAA" }] }]) {
    const out = parseSaveRecipeBody(body);
    assert.equal(!out.ok && out.status, 422);
    assert.equal(!out.ok && out.code, "NOTHING_TO_READ");
  }
  assert.equal(parseSaveRecipeBody({ url: URL_OK, frames: [{ mediaType: "image/jpeg", data: "AAAA" }] }).ok, true, "frames alone are enough");
});

// ── the model's answer ──────────────────────────────────────────────────────

const answer = (over: Record<string, unknown> = {}) => ({
  isRecipe: true,
  name: "Grape tomato sauce",
  dishType: "Pasta",
  servings: 2,
  minutes: 25,
  ingredients: [{ name: "grape tomatoes", amount: "2 cups" }],
  steps: ["Roast the tomatoes."],
  notes: null,
  ...over,
});

test("a full answer is read as it is", () => {
  assert.deepEqual(parseExtractedRecipe(answer({ notes: " Keeps a week. " })), {
    isRecipe: true,
    name: "Grape tomato sauce",
    dishType: "Pasta",
    servings: 2,
    minutes: 25,
    ingredients: [{ name: "grape tomatoes", amount: "2 cups" }],
    steps: ["Roast the tomatoes."],
    notes: "Keeps a week.",
  });
  assert.equal(parseExtractedRecipe(answer({ notes: "n".repeat(700) }))?.notes?.length, 600);
  assert.equal(parseExtractedRecipe(answer({ notes: "  " }))?.notes, null);
});

test("isRecipe false is read as not a recipe", () => {
  const out = parseExtractedRecipe({ isRecipe: false });
  assert.equal(out?.isRecipe, false);
  assert.deepEqual(out?.ingredients, []);
  assert.deepEqual(out?.steps, []);
});

test("a dish type outside the list becomes Other", () => {
  assert.equal(parseExtractedRecipe(answer({ dishType: "Casserole" }))?.dishType, "Other");
  assert.equal(parseExtractedRecipe(answer({ dishType: 4 }))?.dishType, "Other");
});

test("a dish type in any case becomes the listed one", () => {
  assert.equal(parseExtractedRecipe(answer({ dishType: "pasta" }))?.dishType, "Pasta");
  assert.equal(parseExtractedRecipe(answer({ dishType: " SOUP AND STEW " }))?.dishType, "Soup and stew");
});

test("the name is cut to 80 characters", () => {
  assert.equal(parseExtractedRecipe(answer({ name: "n".repeat(200) }))?.name.length, 80);
});

test("ingredients without a name are dropped, capped at 40, and an empty amount is null", () => {
  const out = parseExtractedRecipe(answer({
    ingredients: [{ name: " salt ", amount: "  " }, { name: "", amount: "1 cup" }, { amount: "2" }, "junk", null, { name: "n".repeat(100), amount: "a".repeat(60) }, { name: "oil" }],
  }));
  assert.deepEqual(out?.ingredients, [{ name: "salt", amount: null }, { name: "n".repeat(80), amount: "a".repeat(40) }, { name: "oil", amount: null }]);
  const many = parseExtractedRecipe(answer({ ingredients: Array.from({ length: 55 }, (_, i) => ({ name: `food ${i}`, amount: null })) }));
  assert.equal(many?.ingredients.length, 40);
});

test("steps are trimmed, empties dropped, a leading number removed, capped at 30 and 400 characters", () => {
  const out = parseExtractedRecipe(answer({
    steps: ["  Boil water. ", "", "   ", "1. Salt it.", "Step 2: Add pasta.", "3) Drain.", "step 4 - Serve.", "2 cups of water go in.", "1.5 cups of milk next.", 7, "s".repeat(500)],
  }));
  assert.deepEqual(out?.steps, ["Boil water.", "Salt it.", "Add pasta.", "Drain.", "Serve.", "2 cups of water go in.", "1.5 cups of milk next.", "s".repeat(400)]);
  assert.equal(parseExtractedRecipe(answer({ steps: Array.from({ length: 45 }, (_, i) => `Do thing ${i}`) }))?.steps.length, 30);
});

test("servings outside 1 to 50 and minutes outside 1 to 1440 become null; fractions are rounded", () => {
  const sm = (servings: unknown, minutes: unknown) => {
    const out = parseExtractedRecipe(answer({ servings, minutes }));
    return [out?.servings, out?.minutes];
  };
  assert.deepEqual(sm(0, 0), [null, null]);
  assert.deepEqual(sm(51, 1441), [null, null]);
  assert.deepEqual(sm(50, 1440), [50, 1440]);
  assert.deepEqual(sm(2.4, 24.5), [2, 25]);
  assert.deepEqual(sm("2", NaN), [null, null]);
  assert.deepEqual(sm(null, undefined), [null, null]);
});

test("a recipe with no name, or with no ingredients and no steps, is not a recipe", () => {
  assert.equal(parseExtractedRecipe(answer({ name: "  " }))?.isRecipe, false);
  assert.equal(parseExtractedRecipe(answer({ ingredients: [], steps: [] }))?.isRecipe, false);
  assert.equal(parseExtractedRecipe(answer({ ingredients: [] }))?.isRecipe, true, "steps alone are a recipe");
  assert.equal(parseExtractedRecipe(answer({ steps: [] }))?.isRecipe, true, "ingredients alone are a recipe");
});

test("an answer that is not an object gives nothing", () => {
  for (const raw of [null, "recipe", 3, [answer()], { isRecipe: "yes" }]) assert.equal(parseExtractedRecipe(raw), null);
});

// ── the stored column ───────────────────────────────────────────────────────

test("stored ingredients are read defensively", () => {
  assert.deepEqual(readStoredIngredients(null), []);
  assert.deepEqual(readStoredIngredients("salt"), []);
  assert.deepEqual(readStoredIngredients({ name: "salt" }), []);
  assert.deepEqual(
    readStoredIngredients([{ name: "salt", amount: "1 tsp" }, { name: "oil", amount: null }, { name: "water" }, { amount: "2" }, 4, null, { name: " ", amount: "x" }, { name: "rice", amount: 3 }]),
    [{ name: "salt", amount: "1 tsp" }, { name: "oil", amount: null }, { name: "water", amount: null }, { name: "rice", amount: null }],
  );
});
