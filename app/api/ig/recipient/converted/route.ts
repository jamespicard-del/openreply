import { NextResponse } from "next/server";
import { z } from "zod";
import { markRefConverted } from "@/lib/instagram/ig-session";
import { isServiceRequestAuthorized } from "@/lib/instagram/setting-flow";
import { parseRecipientToken } from "@/lib/tracking/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  ref: z.string().min(1),
});

export async function POST(request: Request) {
  if (!isServiceRequestAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const ref = parseRecipientToken(parsed.data.ref);
  if (!ref) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const marked = await markRefConverted(ref);
  if (!marked) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(marked);
}
