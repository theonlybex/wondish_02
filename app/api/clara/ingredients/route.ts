import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { buildDietMatchers, derivePatientBans, PATIENT_DIET_INCLUDE } from "@/lib/diet-match";
import { loadCatalogRows } from "@/lib/clara/kept-foods-db";
import { getIngredients, putIngredients, type IngredientsDeps } from "@/lib/clara/ingredients-handlers";

// The Clara app's "at home", favourite and Bad foods.
// GET -> the catalog the diet allows, grouped, with the person's marks, plus the Bad block
//        (the person's own bans and the locked rules from their profile).
// PUT -> save the marks for the foods shown, and the person's own bans when `bad` is sent
//        (no `bad` leaves them alone); anything else they have is left alone.
// The work itself is in lib/clara/ingredients-handlers.ts (tested there).

const deps: IngredientsDeps = { db: prisma, loadCatalogRows };

async function gate() {
  const { userId } = await auth();
  if (!userId) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { success } = await rateLimit("clara-ingredients", userId, 120, 60);
  if (!success) return { error: NextResponse.json({ error: "Too many requests. Please slow down." }, { status: 429 }) };
  const patient = await prisma.patient.findFirst({
    where: { account: { clerkId: userId } },
    include: PATIENT_DIET_INCLUDE,
  });
  if (!patient) return { error: NextResponse.json({ error: "Profile not found" }, { status: 404 }) };
  // Without the diner's own dislikes: this is where a "not for me" is seen and undone.
  const matchers = buildDietMatchers(derivePatientBans(patient, new Date(), { dislikes: false }));
  return { patientId: patient.id, patient, matchers };
}

export async function GET() {
  const g = await gate();
  if ("error" in g) return g.error;
  return NextResponse.json(await getIngredients(g, deps));
}

export async function PUT(req: NextRequest) {
  const g = await gate();
  if ("error" in g) return g.error;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const reply = await putIngredients(g, raw, deps);
  return NextResponse.json(reply.body, { status: reply.status });
}
