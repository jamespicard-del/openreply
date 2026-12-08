import {
  IG_REPLY_RELAY_SECRET_ENV,
  IG_REPLY_RELAY_URL,
  relayBody,
  signRelayBody,
} from "@/lib/instagram/setting-flow";

export type RelayPoster = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number }>;

/**
 * Forwards a free-text DM that matched no keyword. The HMAC secret stays in
 * the env var; a missing secret skips the call instead of sending unsigned.
 */
export async function forwardUnmatchedReply(
  input: {
    instagramAccountId: string;
    senderId: string;
    messageId: string;
    text: string;
    receivedAt?: string;
  },
  post: RelayPoster = defaultPost
): Promise<"sent" | "skipped" | "failed"> {
  const secret = process.env[IG_REPLY_RELAY_SECRET_ENV];
  if (!secret || !input.text.trim()) return "skipped";
  const body = relayBody({
    instagramAccountId: input.instagramAccountId,
    senderId: input.senderId,
    messageId: input.messageId,
    text: input.text,
    receivedAt: input.receivedAt ?? new Date().toISOString(),
  });
  const signature = signRelayBody(body, secret);
  try {
    const response = await post(IG_REPLY_RELAY_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openreply-signature": `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      console.error("[ig-relay] forward failed", response.status);
      return "failed";
    }
    return "sent";
  } catch {
    console.error("[ig-relay] forward failed");
    return "failed";
  }
}

async function defaultPost(
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) {
  const response = await fetch(url, init);
  return { ok: response.ok, status: response.status };
}
