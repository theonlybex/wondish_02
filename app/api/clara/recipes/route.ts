import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { guardClaraAppSpend } from "@/lib/ai-budget";
import { createAnthropic, claraBusyStatus, CLARA_BUSY_MESSAGE } from "@/lib/anthropic";
import { buildDietMatchers, derivePatientBans } from "@/lib/diet-match";
import { resolveClaraCaller } from "@/lib/clara/caller";
import { PROFILE_INCOMPLETE_ERROR } from "@/lib/clara/chat-service";
import { accountHasActivePremium } from "@/lib/auth";
import { needsPremium, PREMIUM_REQUIRED } from "@/lib/clara/premium-gate";
import { claraMetric } from "@/lib/clara/metric";
import {
  RECIPE_DISH_TYPES,
  extractDescribedRecipe,
  extractRecipe,
  ownSourceKey,
  parseDescribedBody,
  parseSaveRecipeBody,
  recipeView,
  type ExtractedRecipe,
  type SaveRecipeBody,
} from "@/lib/clara/saved-recipes";

// Recipes saved from cooking videos (2026-12-04).
// POST /api/clara/recipes  { url, caption?, transcript?, author?, frames? }
//   The phone read the post; this turns what it read into a recipe and keeps it.
//   This server never fetches anything from Instagram or TikTok.
// POST /api/clara/recipes  { description }   (2026-12-18)
//   No link: the person describes a dish of their own and Clara writes it up.
//   Same guards, same 20 a day, same table; stored with no link, writtenBy "you".
// GET  /api/clara/recipes  -> { recipes, dishTypes }, newest first.
export const maxDuration = 60;

const MAX_LISTED = 300;
const SAVES_PER_DAY = 20;

const anthropic = createAnthropic({ timeout: 45_000, maxRetries: 0 });

export async function POST(req: NextRequest) {
  try {
    const caller = await resolveClaraCaller();
    if (!caller.ok) return caller.response;
    const { success } = await rateLimit("clara-recipes", caller.userId, 30, 60);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid body" }, { status: 400 });
    }
    // A body with a link is a video; one without is a dish the person describes.
    const hasLink = typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>).url === "string";
    let video: SaveRecipeBody | null = null;
    let described: string | null = null;
    if (hasLink || typeof raw !== "object" || raw === null || typeof (raw as Record<string, unknown>).description !== "string") {
      const body = parseSaveRecipeBody(raw);
      if (!body.ok) {
        return NextResponse.json({ error: body.error, ...(body.code ? { code: body.code } : {}) }, { status: body.status });
      }
      video = body.value;
    } else {
      const body = parseDescribedBody(raw);
      if (!body.ok) {
        return NextResponse.json({ error: body.error, ...(body.code ? { code: body.code } : {}) }, { status: body.status });
      }
      described = body.description;
    }

    if (!caller.patient) {
      return NextResponse.json({ error: PROFILE_INCOMPLETE_ERROR, code: "PROFILE_INCOMPLETE" }, { status: 409 });
    }
    // Saving a recipe, from a video or described, is part of Premium (lib/clara/premium-gate.ts; off until the flag is set).
    if (needsPremium(accountHasActivePremium(caller.account.subscriptions))) return NextResponse.json(PREMIUM_REQUIRED, { status: 402 });
    const patientId = caller.patient.id;
    // The caller's patient is loaded with the diet graph (PATIENT_DIET_INCLUDE
    // inside PATIENT_FOOD_MAP_INCLUDE), so the warnings need no second query.
    const matchers = buildDietMatchers(derivePatientBans(caller.patient));
    const source = video
      ? { sourceKey: video.link.key, sourceUrl: video.link.url, author: video.author }
      : { sourceKey: ownSourceKey(described ?? ""), sourceUrl: "", author: null };
    const where = { patientId_sourceKey: { patientId, sourceKey: source.sourceKey } };

    // This post, or this very description, is already saved: the same recipe, no second model call.
    const existing = await prisma.claraSavedRecipe.findUnique({ where });
    if (existing) return NextResponse.json({ recipe: recipeView(existing, matchers), created: false });

    // The spend guard first: a save refused because Clara is resting must
    // not use up one of the day's 20.
    const guard = await guardClaraAppSpend(caller.userId);
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status });
    const daily = await rateLimit("clara-recipe-save", caller.userId, SAVES_PER_DAY, 86400);
    if (!daily.success) {
      return NextResponse.json({ error: "You have saved 20 recipes today. Try again tomorrow.", code: "DAILY_LIMIT" }, { status: 429 });
    }

    let recipe: ExtractedRecipe | null;
    try {
      recipe = video ? await extractRecipe(anthropic, video) : await extractDescribedRecipe(anthropic, described ?? "");
    } catch (err) {
      const busy = claraBusyStatus(err);
      // Always 503 here: the app reads a 429 from this route as a limit on the person.
      if (busy) return NextResponse.json({ error: CLARA_BUSY_MESSAGE }, { status: 503 });
      throw err;
    }
    if (!recipe) return NextResponse.json({ error: "Clara could not read that" }, { status: 502 });
    if (!recipe.isRecipe) {
      const error = video ? "That video does not seem to have a recipe" : "That does not seem to be about a dish";
      return NextResponse.json({ error, code: "NOT_A_RECIPE" }, { status: 422 });
    }

    let row;
    try {
      row = await prisma.claraSavedRecipe.create({
        data: {
          patientId,
          sourceKey: source.sourceKey,
          sourceUrl: source.sourceUrl,
          author: source.author,
          name: recipe.name,
          dishType: recipe.dishType,
          servings: recipe.servings,
          minutes: recipe.minutes,
          ingredients: recipe.ingredients as unknown as Prisma.InputJsonValue,
          steps: recipe.steps,
          notes: recipe.notes,
          writtenBy: recipe.writtenBy,
        },
      });
    } catch (err) {
      // The same post sent twice at once: the other request's row is the recipe.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      const winner = await prisma.claraSavedRecipe.findUnique({ where });
      if (!winner) throw err;
      return NextResponse.json({ recipe: recipeView(winner, matchers), created: false });
    }
    claraMetric("recipe_saved", {
      dishType: recipe.dishType,
      writtenBy: recipe.writtenBy,
      frames: video?.frames.length ?? 0,
      transcript: (video?.transcript.length ?? 0) > 0,
      caption: (video?.caption.length ?? 0) > 0,
    });
    return NextResponse.json({ recipe: recipeView(row, matchers), created: true });
  } catch (err) {
    console.error("[clara-recipes] save", err);
    return NextResponse.json({ error: "Clara is unavailable right now" }, { status: 500 });
  }
}

export async function GET() {
  try {
    const caller = await resolveClaraCaller();
    if (!caller.ok) return caller.response;
    const { success } = await rateLimit("clara-recipes", caller.userId, 60, 60);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

    if (!caller.patient) return NextResponse.json({ recipes: [], dishTypes: RECIPE_DISH_TYPES });
    // Warnings are worked out on every read, from the diet as it is today.
    const matchers = buildDietMatchers(derivePatientBans(caller.patient));
    const rows = await prisma.claraSavedRecipe.findMany({
      where: { patientId: caller.patient.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_LISTED,
    });
    return NextResponse.json({ recipes: rows.map((r) => recipeView(r, matchers)), dishTypes: RECIPE_DISH_TYPES });
  } catch (err) {
    console.error("[clara-recipes] list", err);
    return NextResponse.json({ error: "Could not load your recipes" }, { status: 500 });
  }
}
