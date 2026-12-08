import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, sendDirectMessage, createInstagramContext } = vi.hoisted(() => ({
  mockPrisma: {
    igConversation: { findMany: vi.fn(), updateMany: vi.fn() },
    igNudgeDelivery: { create: vi.fn(), updateMany: vi.fn() },
  },
  sendDirectMessage: vi.fn(),
  createInstagramContext: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/instagram/provider", () => ({
  sendDirectMessage,
  createInstagramContext,
}));

import { GET, POST } from "@/app/api/ig/recipient/route";
import { POST as convert } from "@/app/api/ig/recipient/converted/route";
import { hashRecipientId } from "@/lib/tracking/server";

const ref = hashRecipientId("commenter_999");
const openedAt = new Date("2026-12-08T00:00:00.000Z");

function row(windowOpenedAt: Date | null) {
  return {
    recipientHash: ref,
    commenterId: "commenter_999",
    commenterName: "ada",
    windowOpenedAt,
    updatedAt: openedAt,
    automation: { id: "auto_1", name: "Quiz" },
    instagramAccount: {
      id: "acc_row",
      instagramId: "ig_owner",
      provider: "ZERNIO",
      workspaceId: "ws",
      zernioAccountId: "za",
      accessToken: "encrypted",
    },
  };
}

function authed(url: string, init?: RequestInit) {
  return new Request(url, {
    ...init,
    headers: {
      authorization: "Bearer test-service-key",
      ...(init?.headers ?? {}),
    },
  });
}

describe("/api/ig/recipient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("IG_SERVICE_KEY", "test-service-key");
    vi.useFakeTimers();
    vi.setSystemTime(openedAt.getTime() + 60 * 60 * 1000);
    mockPrisma.igConversation.findMany.mockResolvedValue([row(openedAt)]);
    createInstagramContext.mockResolvedValue({
      provider: "ZERNIO",
      apiKey: "not-logged",
      accountId: "za",
      instagramId: "ig_owner",
    });
    sendDirectMessage.mockResolvedValue({ message_id: "mid" });
    mockPrisma.igConversation.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.igNudgeDelivery.create.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.updateMany.mockResolvedValue({ count: 0 });
  });

  it("rejects a missing or wrong key", async () => {
    const missing = await GET(
      new Request(`https://openreply.example/api/ig/recipient?ref=${ref}`)
    );
    expect(missing.status).toBe(401);
    const wrong = await GET(
      new Request(`https://openreply.example/api/ig/recipient?ref=${ref}`, {
        headers: { authorization: "Bearer other-key" },
      })
    );
    expect(wrong.status).toBe(401);
    expect(mockPrisma.igConversation.findMany).not.toHaveBeenCalled();
  });

  it("returns the commenter and the open window from ref", async () => {
    const response = await GET(
      authed(`https://openreply.example/api/ig/recipient?ref=${ref}`)
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ref,
      commenterId: "commenter_999",
      commenterName: "ada",
      instagramAccountId: "ig_owner",
      automationId: "auto_1",
      campaign: "Quiz",
      windowOpen: true,
    });
    expect(body.remainingMs).toBeGreaterThan(0);
    expect(body.windowExpiresAt).toBe(
      new Date(openedAt.getTime() + 24 * 60 * 60 * 1000).toISOString()
    );
    expect(JSON.stringify(body)).not.toContain("encrypted");
    expect(JSON.stringify(body)).not.toContain("test-service-key");
  });

  it("prefers the conversation whose 24h window is still open", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([
      row(null),
      { ...row(openedAt), commenterName: "ada-open", automation: { id: "auto_open", name: "Quiz ouvert" } },
    ]);
    const response = await GET(
      authed(`https://openreply.example/api/ig/recipient?ref=${ref}`)
    );
    const body = await response.json();
    expect(body.commenterName).toBe("ada-open");
    expect(body.campaign).toBe("Quiz ouvert");
    expect(body.windowOpen).toBe(true);
  });

  it("returns 404 for an unknown ref", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([]);
    const response = await GET(
      authed(`https://openreply.example/api/ig/recipient?ref=${ref}`)
    );
    expect(response.status).toBe(404);
  });

  it("sends a text DM while the window is open", async () => {
    const response = await POST(
      authed("https://openreply.example/api/ig/recipient", {
        method: "POST",
        body: JSON.stringify({ ref, text: "Ton quiz t'attend" }),
      })
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ sent: true });
    expect(sendDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        instagramAccountId: "ig_owner",
        userId: "commenter_999",
        message: "Ton quiz t'attend",
      })
    );
  });

  it("refuses to send once the window is closed", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([row(null)]);
    const response = await POST(
      authed("https://openreply.example/api/ig/recipient", {
        method: "POST",
        body: JSON.stringify({ ref, text: "hello" }),
      })
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: "window_closed",
      windowOpen: false,
      remainingMs: 0,
    });
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("marks the conversation converted only after the DM is sent", async () => {
    mockPrisma.igConversation.findMany
      .mockResolvedValueOnce([row(openedAt)])
      .mockResolvedValueOnce([
        {
          id: "conv_1",
          windowOpenedAt: openedAt,
          convertedAt: null,
          nudges: [],
        },
      ]);
    const response = await POST(
      authed("https://openreply.example/api/ig/recipient", {
        method: "POST",
        body: JSON.stringify({ ref, text: "Merci", markConverted: true }),
      })
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sent: true,
      converted: true,
      cancelledNudges: 2,
    });
    expect(sendDirectMessage).toHaveBeenCalled();
    expect(mockPrisma.igConversation.updateMany).toHaveBeenCalled();
  });

  it("does not mark converted when the DM fails", async () => {
    sendDirectMessage.mockRejectedValue(new Error("no"));
    const response = await POST(
      authed("https://openreply.example/api/ig/recipient", {
        method: "POST",
        body: JSON.stringify({ ref, text: "Merci", markConverted: true }),
      })
    );
    expect(response.status).toBe(502);
    expect(mockPrisma.igConversation.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean markConverted", async () => {
    const response = await POST(
      authed("https://openreply.example/api/ig/recipient", {
        method: "POST",
        body: JSON.stringify({ ref, text: "Merci", markConverted: "yes" }),
      })
    );
    expect(response.status).toBe(400);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/ig/recipient/converted", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("IG_SERVICE_KEY", "test-service-key");
    mockPrisma.igConversation.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.igNudgeDelivery.create.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.updateMany.mockResolvedValue({ count: 0 });
  });

  it("rejects a missing key", async () => {
    const response = await convert(
      new Request("https://openreply.example/api/ig/recipient/converted", {
        method: "POST",
        body: JSON.stringify({ ref }),
      })
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
  });

  it("rejects a body without ref", async () => {
    const response = await convert(
      authed("https://openreply.example/api/ig/recipient/converted", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "invalid_request" });
  });

  it("returns 404 when the ref is unknown", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([]);
    const response = await convert(
      authed("https://openreply.example/api/ig/recipient/converted", {
        method: "POST",
        body: JSON.stringify({ ref }),
      })
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "not_found" });
  });

  it("converts and reports how many nudges were cancelled", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([
      {
        id: "conv_1",
        windowOpenedAt: openedAt,
        convertedAt: null,
        nudges: [],
      },
    ]);
    const response = await convert(
      authed("https://openreply.example/api/ig/recipient/converted", {
        method: "POST",
        body: JSON.stringify({ ref }),
      })
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      converted: true,
      cancelledNudges: 2,
    });
  });
});
