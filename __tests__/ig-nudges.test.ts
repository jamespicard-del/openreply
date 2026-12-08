import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    igConversation: { findUnique: vi.fn() },
    igNudgeDelivery: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    linkClick: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/queue/enqueue", () => ({ enqueueDmJob: vi.fn() }));

import { executeIgNudge } from "@/lib/instagram/ig-session";
import { MESSAGING_WINDOW_MS } from "@/lib/instagram/setting-flow";

const openedAt = new Date("2026-12-08T00:00:00.000Z");

function conversation() {
  return {
    id: "conv_1",
    automationId: "auto_1",
    recipientHash: "AbCdEfGhIjKlMnOpQrSt12",
    windowOpenedAt: openedAt,
    commenterId: "person",
    automation: { id: "auto_1", trackedLinks: [{ slug: "quiz" }] },
  };
}

describe("fixed nudges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.igConversation.findUnique.mockResolvedValue(conversation());
    mockPrisma.linkClick.findFirst.mockResolvedValue(null);
    mockPrisma.igNudgeDelivery.create.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.update.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.delete.mockResolvedValue({});
  });

  it("sends the not-clicked copy at 3h and records the claim", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const result = await executeIgNudge({
      conversationId: "conv_1",
      slot: "3h",
      now: new Date(openedAt.getTime() + 3 * 60 * 60 * 1000),
      send,
    });
    expect(result).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toContain("pas encore ouvert");
    expect(send.mock.calls[0][0]).toContain("/r/quiz?r=AbCdEfGhIjKlMnOpQrSt12");
    expect(mockPrisma.igNudgeDelivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: "conv_1:3h",
        slot: "3h",
        kind: "not_clicked",
      }),
    });
  });

  it("switches to clicked-but-not-filled when a LinkClick exists at send time", async () => {
    mockPrisma.linkClick.findFirst.mockResolvedValue({ id: "click_1" });
    const send = vi.fn().mockResolvedValue(undefined);
    await executeIgNudge({
      conversationId: "conv_1",
      slot: "20h",
      now: new Date(openedAt.getTime() + 20 * 60 * 60 * 1000),
      send,
    });
    expect(send.mock.calls[0][0]).toContain("pas terminé");
    expect(mockPrisma.igNudgeDelivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "clicked_not_filled" }),
    });
  });

  it("does not send a duplicate when the claim already exists", async () => {
    mockPrisma.igNudgeDelivery.create.mockRejectedValue({ code: "P2002" });
    const send = vi.fn();
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "3h",
        now: new Date(openedAt.getTime() + 60_000),
        send,
      })
    ).resolves.toBe("duplicate");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses to send once the 24h window is closed", async () => {
    const send = vi.fn();
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "20h",
        now: new Date(openedAt.getTime() + MESSAGING_WINDOW_MS + 1),
        send,
      })
    ).resolves.toBe("window_closed");
    expect(send).not.toHaveBeenCalled();
    expect(mockPrisma.igNudgeDelivery.create).not.toHaveBeenCalled();
  });

  it("releases the claim on a confirmed rejection so a retry can send once", async () => {
    const { ZernioApiError } = await import("@/lib/zernio/client");
    const send = vi.fn().mockRejectedValue(new ZernioApiError(400));
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "3h",
        now: new Date(openedAt.getTime() + 60_000),
        send,
      })
    ).rejects.toBeInstanceOf(ZernioApiError);
    expect(mockPrisma.igNudgeDelivery.delete).toHaveBeenCalledWith({
      where: { id: "conv_1:3h" },
    });
  });
});
