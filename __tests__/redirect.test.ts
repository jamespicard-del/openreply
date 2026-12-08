import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    trackedLink: {
      findUnique: vi.fn(),
    },
    linkClick: {
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

import { GET } from "../app/r/[slug]/route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("tracked link redirect route", () => {
  it("logs a workspace-isolated click and redirects to the destination", async () => {
    mockPrisma.trackedLink.findUnique.mockResolvedValue({
      id: "link_123",
      workspaceId: "workspace_123",
      automationId: "automation_123",
      destinationUrl: "https://jpmetrix.com/goulot",
      automation: {
        name: "Offer",
        instagramAccountId: "instagram_account_123",
      },
    });
    mockPrisma.linkClick.create.mockResolvedValue({});

    const response = await GET(
      new Request("https://manychat-alternative.com/r/abc123", {
        headers: {
          "user-agent": "vitest",
          referer: "https://instagram.com/",
          "x-forwarded-for": "203.0.113.10",
        },
      }) as Parameters<typeof GET>[0],
      { params: Promise.resolve({ slug: "abc123" }) }
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://jpmetrix.com/goulot?utm_source=instagram&utm_medium=dm&utm_campaign=Offer"
    );
    expect(mockPrisma.trackedLink.findUnique).toHaveBeenCalledWith({
      where: { slug: "abc123" },
      select: expect.any(Object),
    });
    expect(mockPrisma.linkClick.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "workspace_123",
        automationId: "automation_123",
        instagramAccountId: "instagram_account_123",
        trackedLinkId: "link_123",
        userAgent: "vitest",
        referrer: "https://instagram.com/",
      }),
    });
  });

  it("stores a valid recipient token and ignores a malformed one", async () => {
    mockPrisma.trackedLink.findUnique.mockResolvedValue({
      id: "link_123",
      workspaceId: "workspace_123",
      automationId: "automation_123",
      destinationUrl: "https://jpmetrix.com/goulot?lang=fr",
      automation: { name: "Offer", instagramAccountId: "instagram_account_123" },
    });
    mockPrisma.linkClick.create.mockResolvedValue({});
    const token = "AbCdEfGhIjKlMnOpQrSt_-";

    for (const [query, expected] of [
      [`?r=${token}`, token],
      ["?r=not-a-token", null],
      ["", null],
    ] as const) {
      const response = await GET(
        new Request(`https://manychat-alternative.com/r/abc123${query}`) as Parameters<
          typeof GET
        >[0],
        { params: Promise.resolve({ slug: "abc123" }) }
      );

      const location = new URL(response.headers.get("location")!);
      expect(location.origin + location.pathname).toBe("https://jpmetrix.com/goulot");
      expect(location.searchParams.get("lang")).toBe("fr");
      expect(location.searchParams.get("utm_source")).toBe("instagram");
      expect(location.searchParams.get("utm_medium")).toBe("dm");
      expect(location.searchParams.get("utm_campaign")).toBe("Offer");
      expect(location.searchParams.get("ref")).toBe(expected);
      expect(mockPrisma.linkClick.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ recipientHash: expected }),
      });
    }
  });

  it("keeps utm values already on the quiz and still replaces ref", async () => {
    const token = "AbCdEfGhIjKlMnOpQrSt_-";
    mockPrisma.trackedLink.findUnique.mockResolvedValue({
      id: "link_123",
      workspaceId: "workspace_123",
      automationId: "automation_123",
      destinationUrl:
        "https://jpmetrix.com/goulot?utm_source=partner&utm_campaign=launch&ref=old&lang=fr",
      automation: { name: "Offer", instagramAccountId: "instagram_account_123" },
    });
    mockPrisma.linkClick.create.mockResolvedValue({});

    const response = await GET(
      new Request(`https://manychat-alternative.com/r/abc123?r=${token}`) as Parameters<
        typeof GET
      >[0],
      { params: Promise.resolve({ slug: "abc123" }) }
    );

    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://jpmetrix.com/goulot");
    expect(location.searchParams.get("utm_source")).toBe("partner");
    expect(location.searchParams.get("utm_medium")).toBe("dm");
    expect(location.searchParams.get("utm_campaign")).toBe("launch");
    expect(location.searchParams.get("lang")).toBe("fr");
    expect(location.searchParams.get("ref")).toBe(token);
  });

  it("redirects unknown slugs to the homepage without logging a click", async () => {
    mockPrisma.trackedLink.findUnique.mockResolvedValue(null);

    const response = await GET(
      new Request("https://manychat-alternative.com/r/missing") as Parameters<
        typeof GET
      >[0],
      { params: Promise.resolve({ slug: "missing" }) }
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://manychat-alternative.com/");
    expect(mockPrisma.linkClick.create).not.toHaveBeenCalled();
  });
});
