import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MetaApiError } from "@/lib/meta/client";
import {
  IG_REPLY_RELAY_URL,
  MESSAGING_WINDOW_MS,
  NUDGE_DELAY_MS,
  OPENING_DM_TEXT_FALLBACK,
  appendQuizTracking,
  bearerToken,
  hashServiceToken,
  isLienReply,
  isNonFollowerButtonRejection,
  messagingWindow,
  nudgeKind,
  nudgeText,
  relayBody,
  serviceKeysMatch,
  signRelayBody,
} from "@/lib/instagram/setting-flow";
import { forwardUnmatchedReply } from "@/lib/instagram/reply-relay";
import { hashRecipientId } from "@/lib/tracking/server";

describe("opening DM fallback and LIEN", () => {
  it("recognizes only the non-follower button subcode", () => {
    expect(
      isNonFollowerButtonRejection(
        new MetaApiError(10, 1545133, "trace", "not a follower")
      )
    ).toBe(true);
    expect(
      isNonFollowerButtonRejection(
        new MetaApiError(100, undefined, undefined, "sub=1545133")
      )
    ).toBe(true);
    expect(
      isNonFollowerButtonRejection(
        new MetaApiError(100, undefined, undefined, "invalid for a private reply")
      )
    ).toBe(false);
    expect(OPENING_DM_TEXT_FALLBACK).toBe("Réponds LIEN");
  });

  it("accepts LIEN as a whole reply and nothing longer", () => {
    expect(isLienReply("LIEN")).toBe(true);
    expect(isLienReply("  lien! ")).toBe(true);
    expect(isLienReply("envoie le lien")).toBe(false);
    expect(isLienReply("LIEN merci")).toBe(false);
  });
});

describe("quiz redirect query", () => {
  it("forwards r as ref onto the goulot quiz and fills missing utm tags", () => {
    const ref = hashRecipientId("17841400000000001");
    const destination = appendQuizTracking(
      "https://jpmetrix.com/goulot?keep=1",
      { ref, campaign: "Quiz novembre" }
    );
    const url = new URL(destination);
    expect(url.origin + url.pathname).toBe("https://jpmetrix.com/goulot");
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.get("ref")).toBe(ref);
    expect(url.searchParams.get("utm_source")).toBe("instagram");
    expect(url.searchParams.get("utm_medium")).toBe("dm");
    expect(url.searchParams.get("utm_campaign")).toBe("Quiz novembre");
  });

  it("keeps utm values already on the destination and still replaces ref", () => {
    const destination = appendQuizTracking(
      "https://jpmetrix.com/goulot?utm_source=partner&utm_medium=bio&utm_campaign=launch&ref=old&lang=fr",
      { ref: "AbCdEfGhIjKlMnOpQrSt12", campaign: "Quiz novembre" }
    );
    const url = new URL(destination);
    expect(url.searchParams.get("utm_source")).toBe("partner");
    expect(url.searchParams.get("utm_medium")).toBe("bio");
    expect(url.searchParams.get("utm_campaign")).toBe("launch");
    expect(url.searchParams.get("lang")).toBe("fr");
    expect(url.searchParams.get("ref")).toBe("AbCdEfGhIjKlMnOpQrSt12");
  });

  it("leaves a non-url destination untouched", () => {
    expect(appendQuizTracking("not a url", { ref: "abc", campaign: "Quiz" })).toBe(
      "not a url"
    );
  });
});

describe("24h window and nudge choice", () => {
  const opened = new Date("2026-12-08T00:00:00.000Z");

  it("reports the window from the tap and closes it at 24h", () => {
    const inside = messagingWindow(opened, opened.getTime() + 3 * 60 * 60 * 1000);
    expect(inside.open).toBe(true);
    expect(inside.remainingMs).toBe(MESSAGING_WINDOW_MS - 3 * 60 * 60 * 1000);
    const outside = messagingWindow(opened, opened.getTime() + MESSAGING_WINDOW_MS);
    expect(outside.open).toBe(false);
    expect(outside.remainingMs).toBe(0);
    expect(messagingWindow(null).open).toBe(false);
  });

  it("schedules both nudges inside the window and picks the copy at send time", () => {
    expect(NUDGE_DELAY_MS["3h"]).toBe(3 * 60 * 60 * 1000);
    expect(NUDGE_DELAY_MS["20h"]).toBe(20 * 60 * 60 * 1000);
    expect(NUDGE_DELAY_MS["20h"]).toBeLessThan(MESSAGING_WINDOW_MS);
    expect(nudgeKind(false)).toBe("not_clicked");
    expect(nudgeKind(true)).toBe("clicked_not_filled");
    expect(nudgeText("not_clicked", "https://example.com/r/a")).toContain(
      "pas encore ouvert"
    );
    expect(nudgeText("clicked_not_filled", "https://example.com/r/a")).toContain(
      "pas terminé"
    );
  });
});

describe("service key", () => {
  it("compares the sha256 of the bearer token and never the raw value", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(serviceKeysMatch("abc", "abc")).toBe(true);
    expect(serviceKeysMatch("abc", "abd")).toBe(false);
    expect(serviceKeysMatch("", "abc")).toBe(false);
    expect(hashServiceToken("abc")).toMatch(/^[a-f0-9]{64}$/);
    expect(hashServiceToken("abc")).not.toContain("abc");
  });
});

describe("ghl reply relay", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it("skips the call when the hmac secret is unset", async () => {
    delete process.env.IG_REPLY_RELAY_SECRET;
    const post = vi.fn();
    await expect(
      forwardUnmatchedReply(
        {
          instagramAccountId: "ig",
          senderId: "person",
          messageId: "mid",
          text: "bonjour",
        },
        post
      )
    ).resolves.toBe("skipped");
    expect(post).not.toHaveBeenCalled();
  });

  it("posts ig_reply signed with the env secret and does not call the network itself", async () => {
    vi.stubEnv("IG_REPLY_RELAY_SECRET", "relay-test-secret");
    const post = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    await forwardUnmatchedReply(
      {
        instagramAccountId: "ig",
        senderId: "person",
        messageId: "mid",
        text: "bonjour",
        receivedAt: "2026-12-08T00:00:00.000Z",
      },
      post
    );
    expect(post).toHaveBeenCalledTimes(1);
    const [url, init] = post.mock.calls[0];
    expect(url).toBe(IG_REPLY_RELAY_URL);
    const body = relayBody({
      instagramAccountId: "ig",
      senderId: "person",
      messageId: "mid",
      text: "bonjour",
      receivedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(init.body).toBe(body);
    expect(JSON.parse(init.body).event).toBe("ig_reply");
    const expected = createHmac("sha256", "relay-test-secret").update(body).digest("hex");
    expect(init.headers["x-openreply-signature"]).toBe(`sha256=${expected}`);
    expect(signRelayBody(body, "relay-test-secret")).toBe(expected);
    expect(init.body).not.toContain("relay-test-secret");
  });
});
