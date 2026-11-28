import { auth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { sanitizeChatHistory, hasOverlongMessage, MAX_MESSAGE_CHARS } from "@/lib/chat-history";
import { accountHasActivePremium, getAccountWithSubscription } from "@/lib/auth";
import { guardAiSpend } from "@/lib/ai-budget";
import { PATIENT_FOOD_MAP_INCLUDE, buildFoodMapText } from "@/lib/food-map";
import { startClaraLoop } from "@/lib/clara/loop";
import { createAnthropicClient } from "@/lib/clara/anthropic-client";
import { withBusyRetry } from "@/lib/clara/busy-retry";
import { parseClaraRequestOptions } from "@/lib/clara/request";
import { resolveToday } from "@/lib/clara/dates";
import { buildTodaysPlanText } from "@/lib/clara/today-plan";
import { maxToolRounds } from "@/lib/clara/budget";
import {
  CHAT_SKILLS,
  resolveActiveSkills,
  buildToolDefs,
  buildSystemPrompt,
  findTool,
} from "@/lib/clara/registry";
import { loadMemoryBlock, appendMemoryBlock } from "@/lib/clara/skills/memory";
import type { ClaraContext, ToolResult } from "@/lib/clara/types";
import { createAnthropic, claraBusyStatus, CLARA_BUSY_MESSAGE } from "@/lib/anthropic";

// Streaming chat: up to 6 tool rounds for premium, each a separate request,
// so the per-request timeout can be generous while maxDuration bounds the
// whole turn.
// 300s (Vercel's current default ceiling) not 60: a real week generation was
// measured at 55-73s, so the old cap killed it mid-build — and it had also
// forced ANTHROPIC_TIMEOUT_MS down to 25s, which timed out the recipe
// top-up and left slots filled by one repeated dish (2026-09-24).
export const maxDuration = 300;

// 55s x 1 attempt stays under the 60s function budget. maxRetries is 0 on
// purpose: the SDK retries timeouts, so 55s x (1 + 1 retry) would run to 110s
// and the platform would kill the function mid-retry — a bare 504 with no JSON
// body, which is the exact failure this factory exists to prevent. A 529
// instead surfaces immediately as "Clara is busy" and the user retries.
const anthropic = createAnthropic({ timeout: 55_000, maxRetries: 0 });

// Last-resort boundary: an uncaught throw here used to surface as an empty
// 500 with no log line, which is indistinguishable from a network failure
// for the client. Always answer JSON and always say why in the server log.
export async function POST(req: NextRequest) {
  try {
    return await handleChat(req);
  } catch (err) {
    console.error("[dish-checker] unhandled", err);
    return NextResponse.json({ error: "Clara is unavailable right now" }, { status: 500 });
  }
}

async function handleChat(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Per-user: max 20 requests / 60s (shared across instances via Upstash).
  // This burst check must fire first — cheaper than the account lookup below
  // and stops hammering clients before they cost us a DB round trip.
  const { success } = await rateLimit("dish-checker", userId, 20, 60);
  if (!success) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment before asking again." },
      { status: 429 }
    );
  }

  // Ordering contract: validate-before-charge — body parsing/history validation
  // must run before the account fetch and daily credit gate below, so a
  // malformed/invalid request 400s without ever touching a user's quota.
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  if (hasOverlongMessage((body as { messages?: unknown })?.messages)) {
    return NextResponse.json(
      { error: `A message can be at most ${MAX_MESSAGE_CHARS.toLocaleString()} characters.` },
      { status: 400 }
    );
  }
  const history = sanitizeChatHistory((body as { messages?: unknown })?.messages);
  if (history === null || history.length === 0) {
    return NextResponse.json({ error: "Invalid messages" }, { status: 400 });
  }

  // Single account+subscription lookup serves both the credit gate below and
  // the patient/prompt lookups further down — do not duplicate this fetch.
  const account = await getAccountWithSubscription(userId);
  if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });

  // Anthropic spend guard: per-user daily quota + global daily ceiling. Runs
  // before any model call so a gated request costs zero tokens. This is the
  // abuse/cost backstop (not a paywall — the limit is generous). Replaces the
  // former premium-only CHAT_DAILY_FREE credit gate.
  const guard = await guardAiSpend(userId, "claraChat");
  if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status });

  const patient = await prisma.patient.findFirst({
    where: { accountId: account.id },
    include: PATIENT_FOOD_MAP_INCLUDE,
  });

  // NOTE: `patient` may be null — an account can exist without a Patient row,
  // and this route has always answered for them (buildFoodMapText tolerates
  // null). That behavior is pinned: no 404. Such a caller simply gets no
  // toolbox, which reproduces the pre-loop response exactly.
  const options = parseClaraRequestOptions(body);
  const resolution = resolveToday(options.clientDate, options.tzOffsetMinutes, new Date());
  // A server-derived date is NOT the caller's: on a UTC deploy it would tell a
  // UTC-7 user it is already tomorrow. Assert a date only when they sent one.
  const promptToday = resolution.source === "server" ? null : resolution.localDate;

  const isPremium = accountHasActivePremium(account.subscriptions);
  const firstName = account.firstName ?? "there";

  const activeSkills = patient ? resolveActiveSkills(CHAT_SKILLS, process.env.CLARA_SKILLS) : [];
  // Registered but switched off — only the server can tell this from "never
  // built", so it authors the FLAGGED_OFF verdict rather than the model.
  const activeNames = new Set(activeSkills.map((s) => s.name));
  const disabledSkills = CHAT_SKILLS.filter((s) => !activeNames.has(s.name)).map((s) => s.name);

  const ctx: ClaraContext | null = patient
    ? {
        patientId: patient.id,
        accountId: account.id,
        firstName,
        isPremium,
        today: resolution.localDate,
        surface: options.surface,
        disabledSkills,
      }
    : null;

  const basePrompt =
    buildSystemPrompt(firstName, buildFoodMapText(patient), activeSkills, promptToday) +
    // Give Clara today's dishes + steps so she can help with cooking.
    (patient ? await buildTodaysPlanText(patient.id, resolution.localDate) : "");
  // Read-only: what Clara remembers about them, appended after the old prompt
  // (no memory tools here). A failed read is logged inside and skipped; an
  // empty block leaves the prompt byte-identical to before.
  const systemPrompt = patient
    ? appendMemoryBlock(basePrompt, await loadMemoryBlock(firstName, patient.id))
    : basePrompt;

  const execute = async (
    name: string,
    input: Record<string, unknown>,
    toolUseId: string
  ): Promise<ToolResult> => {
    if (!ctx) return { ok: false, reason: "FAILED", message: "No tools are available." };
    const tool = findTool(activeSkills, name);
    // Deliberately does not echo the model-supplied name back into the next
    // round's tool_result.
    if (!tool) return { ok: false, reason: "FAILED", message: "That tool does not exist." };
    return tool.handler(ctx, input, toolUseId);
  };

  // Round 1 is opened here (not inside the stream) so connect-time errors —
  // rate limits, overload — still become clean JSON responses instead of an
  // HTTP 200 that dies mid-stream.
  let generator;
  try {
    generator = await startClaraLoop({
      // One more try on the provider's immediate "busy" answers, as the app's chat does (lib/clara/busy-retry.ts).
      client: withBusyRetry(createAnthropicClient(anthropic)),
      system: systemPrompt,
      tools: buildToolDefs(activeSkills),
      messages: history,
      maxToolRounds: maxToolRounds(isPremium),
      execute,
      onError: (err) => console.error("clara loop error", err),
    });
  } catch (err) {
    const busy = claraBusyStatus(err);
    if (busy) return NextResponse.json({ error: CLARA_BUSY_MESSAGE }, { status: busy });
    return NextResponse.json({ error: "Clara is unavailable right now" }, { status: 500 });
  }

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      try {
        for await (const chunk of generator) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      } catch (err) {
        console.error("dish-checker stream error", err);
        controller.error(err);
      }
    },
  });

  return new Response(readable, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
