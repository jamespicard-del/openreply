import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    igConversation: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    igNudgeDelivery: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      findUnique: vi.fn(),
    },
    linkClick: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/queue/enqueue", () => ({ enqueueDmJob: vi.fn() }));

import { executeIgNudge, markRefConverted } from "@/lib/instagram/ig-session";
import { MESSAGING_WINDOW_MS } from "@/lib/instagram/setting-flow";

const openedAt = new Date("2026-12-08T00:00:00.000Z");

function conversation() {
  return {
    id: "conv_1",
    automationId: "auto_1",
    recipientHash: "AbCdEfGhIjKlMnOpQrSt12",
    windowOpenedAt: openedAt,
    convertedAt: null as Date | null,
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
    mockPrisma.igNudgeDelivery.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.igNudgeDelivery.delete.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.findUnique.mockResolvedValue({
      sentAt: new Date(),
      cancelledAt: null,
    });
    mockPrisma.igConversation.findMany.mockResolvedValue([]);
    mockPrisma.igConversation.updateMany.mockResolvedValue({ count: 0 });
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

  it("does not send when the conversation is already converted", async () => {
    mockPrisma.igConversation.findUnique.mockResolvedValue({
      ...conversation(),
      convertedAt: new Date("2026-12-08T01:00:00.000Z"),
    });
    const send = vi.fn();
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "3h",
        now: new Date(openedAt.getTime() + 3 * 60 * 60 * 1000),
        send,
      })
    ).resolves.toBe("converted");
    expect(send).not.toHaveBeenCalled();
    expect(mockPrisma.igNudgeDelivery.create).not.toHaveBeenCalled();
  });

  it("does not send when a retry finds a cancelled claim", async () => {
    mockPrisma.igNudgeDelivery.create.mockRejectedValue({ code: "P2002" });
    mockPrisma.igNudgeDelivery.findUnique.mockResolvedValue({
      sentAt: null,
      cancelledAt: new Date("2026-12-08T02:00:00.000Z"),
    });
    const send = vi.fn();
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "20h",
        now: new Date(openedAt.getTime() + 20 * 60 * 60 * 1000),
        send,
      })
    ).resolves.toBe("converted");
    expect(send).not.toHaveBeenCalled();
  });

  it("drops the send if conversion lands after the claim", async () => {
    mockPrisma.igConversation.findUnique
      .mockResolvedValueOnce(conversation())
      .mockResolvedValueOnce({ convertedAt: new Date("2026-12-08T02:00:00.000Z") });
    const send = vi.fn();
    await expect(
      executeIgNudge({
        conversationId: "conv_1",
        slot: "3h",
        now: new Date(openedAt.getTime() + 60_000),
        send,
      })
    ).resolves.toBe("converted");
    expect(send).not.toHaveBeenCalled();
    expect(mockPrisma.igNudgeDelivery.update).toHaveBeenCalledWith({
      where: { id: "conv_1:3h" },
      data: { cancelledAt: expect.any(Date) },
    });
  });
});

describe("markRefConverted", () => {
  const now = new Date("2026-12-08T04:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.igConversation.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.igNudgeDelivery.create.mockResolvedValue({});
    mockPrisma.igNudgeDelivery.updateMany.mockResolvedValue({ count: 1 });
  });

  it("marks the conversation and cancels both unsent nudges once", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([
      {
        id: "conv_1",
        windowOpenedAt: openedAt,
        convertedAt: null,
        nudges: [],
      },
    ]);
    await expect(markRefConverted("AbCdEfGhIjKlMnOpQrSt12", now)).resolves.toEqual({
      converted: true,
      cancelledNudges: 2,
    });
    expect(mockPrisma.igConversation.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["conv_1"] }, convertedAt: null },
      data: { convertedAt: now },
    });
    expect(mockPrisma.igNudgeDelivery.create).toHaveBeenCalledTimes(2);

    mockPrisma.igConversation.findMany.mockResolvedValue([
      {
        id: "conv_1",
        windowOpenedAt: openedAt,
        convertedAt: now,
        nudges: [
          { id: "conv_1:3h", slot: "3h", sentAt: null, cancelledAt: now },
          { id: "conv_1:20h", slot: "20h", sentAt: null, cancelledAt: now },
        ],
      },
    ]);
    await expect(markRefConverted("AbCdEfGhIjKlMnOpQrSt12", now)).resolves.toEqual({
      converted: true,
      cancelledNudges: 0,
    });
    expect(mockPrisma.igConversation.updateMany).toHaveBeenCalledTimes(1);
  });

  it("leaves an already sent nudge alone", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([
      {
        id: "conv_1",
        windowOpenedAt: openedAt,
        convertedAt: null,
        nudges: [
          { id: "conv_1:3h", slot: "3h", sentAt: openedAt, cancelledAt: null },
        ],
      },
    ]);
    await expect(markRefConverted("ref", now)).resolves.toEqual({
      converted: true,
      cancelledNudges: 1,
    });
    expect(mockPrisma.igNudgeDelivery.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.igNudgeDelivery.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.igNudgeDelivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ slot: "20h", cancelledAt: now }),
    });
  });

  it("returns null when the ref is unknown", async () => {
    mockPrisma.igConversation.findMany.mockResolvedValue([]);
    await expect(markRefConverted("missing", now)).resolves.toBeNull();
  });
});
