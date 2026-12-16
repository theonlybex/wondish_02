// GET /api/numbers/water?today=YYYY-MM-DD
//   ->  { goal, days: [{ date, glasses }] }   (the last 14 local days, oldest first)
// PUT /api/numbers/water?today=YYYY-MM-DD  { date: "YYYY-MM-DD", glasses: 3, goal?: 8 }
//   ->  { goal, day: { date, glasses } }
// Clara water. The phone counts the glasses and sends each day's count as a
// whole, so sending the same count twice changes nothing. Free for everyone.
import { auth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { parseTodayParam } from "@/lib/meal-log";
import { validateWaterBody, waterGoal, waterWindowStart } from "@/lib/water";

export async function GET(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const patient = await prisma.patient.findFirst({
    where: { account: { clerkId: userId } },
    select: { id: true, waterGoal: true },
  });
  if (!patient) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

  const todayParam = parseTodayParam(new URL(req.url).searchParams.get("today"));
  if (!todayParam.ok) return NextResponse.json({ error: todayParam.error }, { status: todayParam.status });

  const days = await prisma.waterDay.findMany({
    where: { patientId: patient.id, localDate: { gte: waterWindowStart(todayParam.value) } },
    orderBy: { localDate: "asc" },
    select: { localDate: true, glasses: true },
  });
  return NextResponse.json({
    goal: waterGoal(patient.waterGoal),
    days: days.map((d) => ({ date: d.localDate, glasses: d.glasses })),
  });
}

export async function PUT(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Every tap on "Add a glass" is a save, so the limit is roomier than the other numbers writes.
  const { success } = await rateLimit("water-write", userId, 120, 60);
  if (!success) return NextResponse.json({ error: "Too many requests. Please slow down." }, { status: 429 });

  const patient = await prisma.patient.findFirst({
    where: { account: { clerkId: userId } },
    select: { id: true, waterGoal: true },
  });
  if (!patient) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const todayParam = parseTodayParam(new URL(req.url).searchParams.get("today"));
  if (!todayParam.ok) return NextResponse.json({ error: todayParam.error }, { status: todayParam.status });
  const parsed = validateWaterBody(body, todayParam.value);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error, field: parsed.field }, { status: parsed.status });

  const [day] = await prisma.$transaction([
    prisma.waterDay.upsert({
      where: { patientId_localDate: { patientId: patient.id, localDate: parsed.date } },
      create: { patientId: patient.id, localDate: parsed.date, glasses: parsed.glasses },
      update: { glasses: parsed.glasses },
      select: { localDate: true, glasses: true },
    }),
    ...(parsed.goal !== null && parsed.goal !== patient.waterGoal
      ? [prisma.patient.update({ where: { id: patient.id }, data: { waterGoal: parsed.goal }, select: { id: true } })]
      : []),
  ]);

  return NextResponse.json({
    goal: waterGoal(parsed.goal ?? patient.waterGoal),
    day: { date: day.localDate, glasses: day.glasses },
  });
}
