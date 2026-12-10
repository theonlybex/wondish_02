import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { resolveClaraCaller } from "@/lib/clara/caller";

const NOT_FOUND = () => NextResponse.json({ error: "Recipe not found" }, { status: 404 });

// DELETE /api/clara/recipes/{id}
// Scoped to the caller's own recipes: someone else's id is indistinguishable
// from a missing one (404).
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const caller = await resolveClaraCaller();
    if (!caller.ok) return caller.response;
    const { success } = await rateLimit("clara-recipes", caller.userId, 60, 60);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    if (!caller.patient) return NOT_FOUND();

    const { count } = await prisma.claraSavedRecipe.deleteMany({ where: { id: params.id, patientId: caller.patient.id } });
    if (count === 0) return NOT_FOUND();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[clara-recipes] delete", err);
    return NextResponse.json({ error: "Could not delete that recipe" }, { status: 500 });
  }
}
