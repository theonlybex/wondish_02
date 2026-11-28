import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import Anthropic from "@anthropic-ai/sdk";
import { createAnthropic, claraBusyStatus, CLARA_BUSY_MESSAGE, HAIKU_MODEL } from "@/lib/anthropic";
import { prisma } from "@/lib/db";
import { ingredientGroupsFromCatalog } from "@/lib/ingredient-catalog-db";
import { specifyCookingOil, oilAllowedBy } from "@/lib/clara/oil";
import { staplesFor } from "@/lib/kitchen-basics";
import {
  derivePatientBans,
  buildDietMatchers,
  bannedNamesForPrompt,
  PATIENT_DIET_INCLUDE,
} from "@/lib/diet-match";
import {
  validateFridgeRecipeSnapshot,
  applyAllergenFilter,
  SUGGEST_RECIPES_SCHEMA,
  type FridgeRecipe,
} from "@/lib/fridge";
import {
  passesSanity,
  persistValidatedRecipes,
  normalizeCuisine,
  CLARA_RECIPE_TAG,
} from "@/lib/clara/recipe-generation";
import { guardAiSpend, remainingAiSpend, chargeAiSpend } from "@/lib/ai-budget";
import { acquireInFlight } from "@/lib/in-flight-lock";
import { withReadableProse } from "@/lib/dish-plausibility";
import {
  computeAllMetrics,
  computeMealCalories,
  resolveSex,
  type CaloricProfileInput,
} from "@/lib/caloric-engine";

// POST /api/pantry/cook-day — Clara builds ONE full day of meals (breakfast /
// lunch / dinner / snack) from the patient's pantry, sized to their personal
// daily calorie target from the caloric engine. Limited to ~once per day
// (charge-before-model, one retry headroom) — this is the "AI helps once a
// day" surface, not an unlimited generator.
//
// Same doctrine as every AI surface here: Clara proposes, the deterministic
// machinery disposes — word-boundary allergen filter, macro sanity bounds,
// and a pantry-coverage check (≤1 missing ingredient per dish; staples free).
// Survivors persist as ordinary public Recipe rows, so they immediately count
// as "cookable now" and are loggable like any dish.

// 300s (Vercel's current default ceiling) not 60: a real week generation was
// measured at 55-73s, so the old cap killed it mid-build — and it had also
// forced ANTHROPIC_TIMEOUT_MS down to 25s, which timed out the recipe
// top-up and left slots filled by one repeated dish (2026-09-24).
export const maxDuration = 300;


export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "Clara is not configured in this environment." },
      { status: 503 }
    );
  }

  // Cuisine must be chosen before any generation. A body without a cuisine key
  // at all is rejected; an explicit "Surprise me" resolves to null (no
  // constraint) and is allowed.
  let cuisineRaw: unknown;
  try {
    const body = await req.json();
    cuisineRaw = (body as { cuisine?: unknown })?.cuisine;
  } catch {
    cuisineRaw = undefined;
  }
  if (cuisineRaw == null || cuisineRaw === "") {
    return NextResponse.json({ error: "Pick a cuisine first." }, { status: 422 });
  }
  const cuisine = normalizeCuisine(cuisineRaw);

  const patient = await prisma.patient.findFirst({
    where: { account: { clerkId: userId } },
    include: { ...PATIENT_DIET_INCLUDE, physicalActivity: true, gender: true },
  });
  if (!patient) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

  const pantry = await prisma.patientPantryItem.findMany({
    where: { patientId: patient.id },
    select: { ingredientId: true, ingredient: { select: { name: true } } },
  });
  if (pantry.length < 3) {
    return NextResponse.json(
      { error: "Add at least 3 ingredients so Clara has something to cook with." },
      { status: 422 }
    );
  }

  // One cook-day per user at a time (S13): every accepted dish is persisted
  // as a PUBLIC recipe, so a double-tap used to leave a duplicate day in the
  // shared catalog. maxDuration is 60s; the window covers the slowest run.
  //
  // Spend-adjacent lock: it is the only guard against a double-tap persisting
  // duplicate PUBLIC recipes (and paying Anthropic twice), so it carries the
  // "ai-" prefix that makes lib/rate-limit.ts degrade it to the per-instance
  // counter on a backend error rather than failing open like a burst bucket.
  // The QUOTA is checked before the in-flight lock, not after.
  //
  // It was the other way round, and the lock is a 90-second rate limit: a
  // request refused for quota had already taken it, so the user's next click
  // was told "Clara is already cooking your day — give her a moment" when
  // nothing was cooking. The real reason was hidden behind a false one for a
  // minute and a half (QA 2026-09-25). Checking the cheap, truthful refusal
  // first also means a user out of allowance never touches the lock at all.
  // READ the allowance here, spend it only once Clara has answered (below).
  // It was spent up front, so a model error — which bills almost nothing —
  // still cost the user their cook-my-day while the message said "Nothing was
  // used up" (final system bot, 2026-09-26). Charging after the call makes that
  // sentence true without adding any model spend to the budget.
  const guard = await remainingAiSpend(userId, "cookDay");
  // …and an attempt left: failed days are refunded, but not without limit.
  const attemptLeft = guard.ok ? await remainingAiSpend(userId, "cookDayAttempt", guard.tier) : guard;
  if (!attemptLeft.ok) return NextResponse.json(attemptLeft.body, { status: attemptLeft.status });
  if (!guard.ok) {
    // The guard's OWN body, verbatim — not a rewritten sentence.
    //
    // This route replaced the message with "Clara already cooked your day
    // today — update your fridge and come back tomorrow" and returned only
    // `error`, dropping the `upgrade` flag quotaExceededBody sets. So
    // PantryClient's `data?.upgrade === true` was always false and QuotaError
    // correctly hid a link it was never told to show: the component was fixed
    // and the route feeding it was not, which is why QA found this surface
    // still a dead end in the very commit named after fixing it.
    //
    // The rewritten copy was also wrong twice over: it said "today" for a
    // weekly-shaped limit and told the user to update their fridge, which
    // cannot help. The guard's sentence names the limit and what lifts it.
    return NextResponse.json(guard.body, { status: guard.status });
  }

  // Only now the in-flight lock: one cook-my-day at a time, so a double-tap
  // cannot generate a second set of PUBLIC recipes (and pay Anthropic twice).
  //
  // This was a rate limit — `rateLimit("ai-cookday-inflight", userId, 1, 90)` —
  // and a rate limit cannot be released. A day that cooked successfully in
  // eight seconds left the user locked out of their own feature for the other
  // eighty-two, told Clara was "already cooking" something that had finished.
  // A lock has a release; that is the whole difference, and it is why the 90
  // seconds below is now a CRASH GUARD rather than a cooldown (lib/in-flight-lock.ts).
  const lock = await acquireInFlight("cookday", userId, 90);
  if (!lock.acquired) {
    return NextResponse.json(
      { error: "Clara is already cooking your day — give her a moment." },
      { status: 409 }
    );
  }

  // Everything below runs holding the lock, so every exit goes through the
  // finally. A thrown error releases it too: the next click then gets the real
  // failure instead of a busy message about a request that already died.
  try {

    // ── Daily calorie target from the same engine the meal plan uses ───────────
    let dailyCalories = 2000;
    if (patient.weight && patient.height && patient.birthday && patient.physicalActivity?.level) {
      const sex = resolveSex(patient.sexAtBirth, patient.gender?.name);
      if (sex) {
        const input: CaloricProfileInput = {
          sex,
          birthday: new Date(patient.birthday),
          heightValue: patient.height,
          heightUnit: patient.heightUnit === "in" ? "in" : "cm",
          cbwValue: patient.weight,
          cbwUnit: (patient.weightUnit === "lbs" ? "lbs" : "kg") as "kg" | "lbs",
          activityLevel: patient.physicalActivity.level,
          utbwValue: patient.goalWeight,
          utbwUnit: (patient.goalWeightUnit === "lbs" ? "lbs" : "kg") as "kg" | "lbs" | null,
        };
        dailyCalories = Math.round(computeAllMetrics(input).dailyCalories);
      }
    }
    const mealCals = computeMealCalories(dailyCalories);

    const mealTypes = await prisma.mealType.findMany();
    const order = ["breakfast", "lunch", "dinner", "snack"];
    const slots = mealTypes
      .filter((mt) => order.includes(mt.name.toLowerCase()))
      .sort((a, b) => order.indexOf(a.name.toLowerCase()) - order.indexOf(b.name.toLowerCase()));
    if (slots.length === 0) {
      return NextResponse.json({ error: "No meal types configured." }, { status: 500 });
    }

    const bans = derivePatientBans(patient);
    const matchers = buildDietMatchers(bans);
    const bannedNames = bannedNamesForPrompt(bans);
    const onHandNames = pantry.map((p) => p.ingredient.name);
    const onHandLower = new Set(onHandNames.map((n) => n.toLowerCase()));
    // Kitchen basics kept, plus pepper / garlic powder only if on hand.
    const staples = staplesFor(patient.missingStaples, onHandNames);

    const system = [
      `You are Clara, Wondish's nutrition assistant. Build ONE full day of home-cooked meals from ONLY what the user has at home.`,
      `On hand: ${onHandNames.join(", ")}.`,
      // Only basics the diner kept (water is always assumed).
      `Free staples you may also use: ${["salt", "water"].filter((n) => staples.has(n)).join(", ")}.`,
      `Generate exactly one dish per meal type:`,
      ...slots.map(
        (s) => `- ${s.name}: target ≈${Math.round(mealCals[s.name.toLowerCase()] ?? dailyCalories / slots.length)} kcal per serving`
      ),
      `The four dishes together must land within ±10% of ${dailyCalories} kcal total.`,
      `Rules:`,
      `- Name the oil you cook with (e.g. "olive oil", "avocado oil", "toasted sesame oil") in the ingredients and the steps — never "cooking oil", "oil" or "cooking spray": the shopping list has to say which bottle to buy.`,
      `- usesIngredients may ONLY contain items from the on-hand list (plus the free staples), named exactly as given.`,
      `- List EVERY ingredient in usesIngredients; leave missingIngredients empty.`,
      `- perServing macros must be realistic and self-consistent (protein/carbs/fat roughly explain the calories).`,
      `- mealType must be exactly one of: ${slots.map((s) => s.name).join(", ")}.`,
      cuisine ? `- EVERY dish must be authentic ${cuisine} cuisine (using only the on-hand ingredients).` : ``,
      bannedNames.length > 0
        ? `- NEVER include these ingredients or anything containing them: ${bannedNames.join(", ")}.`
        : ``,
    ].join("\n");

    let recipes: FridgeRecipe[];
    try {
      const anthropic = createAnthropic();
      const msg = await anthropic.messages.create({
        model: HAIKU_MODEL,
        max_tokens: 5376, // 4096 on Haiku 4.5; Haiku 5.5 counts ~30% more tokens
        thinking: { type: "disabled" },
        system,
        tools: [
          {
            name: "suggest_recipes",
            description: "Return one dish per requested meal type for the day.",
            input_schema: SUGGEST_RECIPES_SCHEMA,
          },
        ],
        tool_choice: { type: "tool", name: "suggest_recipes" },
        messages: [{ role: "user", content: `Cook my whole day from my fridge now.` }],
      });
      const toolUse = msg.content.find(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
      );
      // Clara answered: the tokens are spent, so the allowance is too (user
      // bucket and the org-wide ceiling). Never refuses a day already paid for.
      // The attempt, metered here with the org-wide ceiling; the allowance
      // itself only when a day is delivered (chargeAiSpend below).
      await guardAiSpend(userId, "cookDayAttempt", guard.tier);
      const rawList = (toolUse?.input as { recipes?: unknown } | undefined)?.recipes;
      recipes = Array.isArray(rawList)
        ? rawList
            .map((item) => validateFridgeRecipeSnapshot(item))
            .filter((r): r is FridgeRecipe => r !== null)
        : [];
    } catch (err) {
      const busy = claraBusyStatus(err);
      if (busy) return NextResponse.json({ error: CLARA_BUSY_MESSAGE }, { status: busy });
      return NextResponse.json(
        { error: "Clara couldn't cook right now. Nothing was used up — try again." },
        { status: 502 }
      );
    }

    // ── Deterministic gates ────────────────────────────────────────────────────
    const slotByName = new Map(slots.map((s) => [s.name.toLowerCase(), s]));
    const filled = new Map<string, { recipe: FridgeRecipe; mealTypeId: string }>();
    // Why each dish was turned away, so a "couldn't build a safe day" in
    // production can be explained from the log alone (the final bot saw two
    // in five runs for a vegan + hypertension + kidney profile, unexplained).
    // Cook-my-day uses only what the diner has: a kept basic or an on-hand oil.
    const named = recipes.map((r) => specifyCookingOil(r, oilAllowedBy(matchers, { staples, basket: onHandNames })));
    // The catalog's groups, read once and kept in memory for ten minutes (the Clara app's dish path does the same).
    const groupsOf = await ingredientGroupsFromCatalog();
    const allowed = applyAllergenFilter(named, matchers, groupsOf);
    const why: Record<string, number> = { generated: recipes.length, allergen: recipes.length - allowed.length };
    const note = (k: string) => { why[k] = (why[k] ?? 0) + 1; };
    for (const r of allowed) {
      if (!passesSanity(r)) { note("sanity"); continue; }
      const slot = slotByName.get((r.mealType ?? "").toLowerCase());
      if (!slot) { note("unknown-slot"); continue; }
      if (filled.has(slot.id)) { note("slot-already-filled"); continue; }
      // Pantry coverage: every ingredient on hand (staples free); allow at most
      // one miss so a near-perfect day isn't discarded — the miss is surfaced.
      const missing = r.usesIngredients.filter(
        (n) => !onHandLower.has(n.trim().toLowerCase()) && !staples.has(n.trim().toLowerCase())
      );
      if (missing.length > 1) { note("needs-2+-missing-ingredients"); continue; }
      filled.set(slot.id, { recipe: r, mealTypeId: slot.id });
    }
    console.info(`[cook-day] filled=${filled.size}/${slots.length} ${JSON.stringify(why)}`);

    if (filled.size === 0) {
      return NextResponse.json(
        // Clara answered, so this attempt counted; say so rather than invite a
        // retry a free user no longer has.
        { error: "Clara couldn't build a safe day from these ingredients. It didn't count against today's cook-my-day — add a few more ingredients and try again." },
        { status: 422 }
      );
    }

    const accepted = Array.from(filled.values());
    const createdIds = await persistValidatedRecipes(accepted, [CLARA_RECIPE_TAG, "pantry-day"], undefined, cuisine);
    // Delivered: now it is one of the day's cook-my-day plans.
    if (createdIds.length > 0) await chargeAiSpend(userId, "cookDay", guard.tier);
    const createdRows = await prisma.recipe.findMany({
      where: { id: { in: createdIds } },
      select: {
        id: true, name: true, emoji: true, description: true, calories: true,
        protein: true, carbs: true, fat: true, steps: true,
        mealType: { select: { name: true } },
        ingredients: { select: { quantity: true, unit: true, ingredient: { select: { name: true } } } },
      },
    });
    const bySlotOrder = createdRows.sort(
      (a, b) =>
        order.indexOf((a.mealType?.name ?? "").toLowerCase()) -
        order.indexOf((b.mealType?.name ?? "").toLowerCase())
    );
    const totalCalories = Math.round(
      bySlotOrder.reduce((s, r) => s + (r.calories ?? 0), 0)
    );

    return NextResponse.json({
      // Amounts and steps too, as the user should read them. The cards listed
      // ingredient NAMES only, so a day Clara had just cooked could not be
      // cooked from the page it was offered on (QA cycle 17).
      meals: bySlotOrder.map(withReadableProse).map((r) => ({
        id: r.id,
        name: r.name,
        emoji: r.emoji,
        description: r.description,
        calories: r.calories,
        protein: r.protein,
        carbs: r.carbs,
        fat: r.fat,
        mealType: r.mealType?.name ?? null,
        ingredients: r.ingredients.map((ri) => ri.ingredient.name),
        amounts: r.ingredients.map((ri) => ({ name: ri.ingredient.name, quantity: ri.quantity, unit: ri.unit })),
        steps: r.steps,
      })),
      totalCalories,
      targetCalories: dailyCalories,
      slotsFilled: filled.size,
      slotsRequested: slots.length,
    });
  } finally {
    await lock.release();
  }
}
