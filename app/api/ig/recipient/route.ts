import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createInstagramContext,
  sendDirectMessage,
} from "@/lib/instagram/provider";
import { findIgRecipient } from "@/lib/instagram/ig-session";
import {
  IG_SERVICE_KEY_ENV,
  bearerToken,
  messagingWindow,
  serviceKeysMatch,
} from "@/lib/instagram/setting-flow";
import { parseRecipientToken } from "@/lib/tracking/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postBody = z.object({
  ref: z.string().min(1),
  text: z.string().trim().min(1).max(1000),
});

function unauthorized() {
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

function authorize(request: Request): boolean {
  const expected = process.env[IG_SERVICE_KEY_ENV];
  const presented = bearerToken(request.headers.get("authorization"));
  if (!expected || !presented) return false;
  return serviceKeysMatch(presented, expected);
}

function recipientJson(
  row: NonNullable<Awaited<ReturnType<typeof findIgRecipient>>>,
  now = Date.now()
) {
  const window = messagingWindow(row.windowOpenedAt, now);
  return {
    ref: row.recipientHash,
    commenterId: row.commenterId,
    commenterName: row.commenterName,
    instagramAccountId: row.instagramAccount.instagramId,
    automationId: row.automation.id,
    campaign: row.automation.name,
    windowOpen: window.open,
    windowExpiresAt: window.expiresAt,
    remainingMs: window.remainingMs,
  };
}

export async function GET(request: Request) {
  if (!authorize(request)) return unauthorized();
  const ref = parseRecipientToken(new URL(request.url).searchParams.get("ref"));
  if (!ref) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const row = await findIgRecipient(ref);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(recipientJson(row));
}

export async function POST(request: Request) {
  if (!authorize(request)) return unauthorized();
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const parsed = postBody.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const ref = parseRecipientToken(parsed.data.ref);
  if (!ref) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const row = await findIgRecipient(ref);
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const window = messagingWindow(row.windowOpenedAt);
  if (!window.open) {
    return NextResponse.json(
      {
        error: "window_closed",
        windowOpen: false,
        remainingMs: 0,
      },
      { status: 409 }
    );
  }
  try {
    const context = await createInstagramContext(row.instagramAccount);
    await sendDirectMessage({
      context,
      instagramAccountId: row.instagramAccount.instagramId,
      userId: row.commenterId,
      message: parsed.data.text,
    });
  } catch {
    return NextResponse.json({ error: "send_failed" }, { status: 502 });
  }
  return NextResponse.json({ sent: true });
}
