import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Private-reply button Meta refuses for someone who does not follow the account. */
export const NON_FOLLOWER_BUTTON_SUBCODE = 1545133;

/** Sent once, as plain text, when the postback button is refused with that subcode. */
export const OPENING_DM_TEXT_FALLBACK = "Réponds LIEN";

export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

export const NUDGE_SLOTS = ["3h", "20h"] as const;
export type NudgeSlot = (typeof NUDGE_SLOTS)[number];

export const NUDGE_DELAY_MS: Record<NudgeSlot, number> = {
  "3h": 3 * 60 * 60 * 1000,
  "20h": 20 * 60 * 60 * 1000,
};

export type NudgeKind = "not_clicked" | "clicked_not_filled";

export const IG_SERVICE_KEY_ENV = "IG_SERVICE_KEY";
export const IG_REPLY_RELAY_SECRET_ENV = "IG_REPLY_RELAY_SECRET";
export const IG_REPLY_RELAY_URL = "https://jpmetrix.com/api/ghl-reply-relay";
export const IG_NUDGE_JOB_NAME = "process-ig-nudge";

export function isNonFollowerButtonRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const subcode = "subcode" in error ? (error as { subcode?: unknown }).subcode : undefined;
  if (subcode === NON_FOLLOWER_BUTTON_SUBCODE) return true;
  const message = error instanceof Error ? error.message : "";
  return /(?:sub=|error_subcode["']?\s*[:=]\s*|subcode\s+)1545133\b/.test(message);
}

/** Whole reply of LIEN, the word the text fallback asks them to send. */
export function isLienReply(text: string): boolean {
  return /^lien[.!?]*$/i.test(text.trim());
}

export function messagingWindow(openedAt: Date | null | undefined, now = Date.now()) {
  if (!openedAt) {
    return { open: false, remainingMs: 0, expiresAt: null as string | null };
  }
  const expiresAtMs = openedAt.getTime() + MESSAGING_WINDOW_MS;
  const remainingMs = expiresAtMs - now;
  return {
    open: remainingMs > 0,
    remainingMs: Math.max(0, remainingMs),
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

/** Click state is read when the nudge is sent, not when it is scheduled. */
export function nudgeKind(hasClick: boolean): NudgeKind {
  return hasClick ? "clicked_not_filled" : "not_clicked";
}

export function nudgeText(kind: NudgeKind, link: string | null): string {
  if (kind === "not_clicked") {
    return link
      ? `Tu n'as pas encore ouvert ton lien. Il est là : ${link}`
      : "Tu n'as pas encore ouvert ton lien.";
  }
  return link
    ? `Tu as ouvert le lien, mais le quiz n'est pas terminé. Reprends ici : ${link}`
    : "Tu as ouvert le lien, mais le quiz n'est pas terminé.";
}

export function campaignUtmValue(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim().slice(0, 100);
  return trimmed || "campaign";
}

/**
 * Forward the tracked-link `r` token as `ref`, plus the Instagram DM campaign
 * tags, onto the automation destination (the quiz at jpmetrix.com/goulot).
 * Params already on that URL stay. A UTM that is already set is kept; `ref`
 * is always replaced by the recipient token.
 */
export function appendQuizTracking(
  destinationUrl: string,
  input: { ref: string | null; campaign: string }
): string {
  let url: URL;
  try {
    url = new URL(destinationUrl);
  } catch {
    return destinationUrl;
  }
  if (input.ref) url.searchParams.set("ref", input.ref);
  setUtmIfAbsent(url, "utm_source", "instagram");
  setUtmIfAbsent(url, "utm_medium", "dm");
  setUtmIfAbsent(url, "utm_campaign", campaignUtmValue(input.campaign));
  return url.toString();
}

function setUtmIfAbsent(url: URL, key: string, value: string) {
  const current = url.searchParams.get(key);
  if (current && current.trim()) return;
  url.searchParams.set(key, value);
}

/** Same hash upstream stores on ServiceKey.tokenHash: sha256 hex of the raw token. */
export function hashServiceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function bearerToken(header: string | null): string | null {
  const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
  return match?.[1] ?? null;
}

export function isServiceRequestAuthorized(request: Request): boolean {
  const expected = process.env[IG_SERVICE_KEY_ENV];
  const presented = bearerToken(request.headers.get("authorization"));
  if (!expected || !presented) return false;
  return serviceKeysMatch(presented, expected);
}

export function serviceKeysMatch(presented: string, expected: string): boolean {
  if (!presented || !expected) return false;
  const left = Buffer.from(hashServiceToken(presented), "hex");
  const right = Buffer.from(hashServiceToken(expected), "hex");
  return timingSafeEqual(left, right);
}

export function relayBody(input: {
  instagramAccountId: string;
  senderId: string;
  messageId: string;
  text: string;
  receivedAt: string;
}): string {
  return JSON.stringify({
    event: "ig_reply",
    instagramAccountId: input.instagramAccountId,
    senderId: input.senderId,
    messageId: input.messageId,
    text: input.text,
    receivedAt: input.receivedAt,
  });
}

export function signRelayBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}
