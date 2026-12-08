import { prisma } from "@/lib/db/client";
import { enqueueDmJob } from "@/lib/queue/enqueue";
import { hashRecipientId } from "@/lib/tracking/server";
import { TRACKED_LINK_ORDER } from "@/lib/tracking/link-order";
import { buildTrackedUrl } from "@/lib/tracking/message";
import {
  classifySendError,
  isConfirmedSendRejection,
} from "@/lib/instagram/delivery-errors";
import {
  IG_NUDGE_JOB_NAME,
  NUDGE_SLOTS,
  NUDGE_DELAY_MS,
  messagingWindow,
  nudgeKind,
  nudgeText,
  type NudgeSlot,
} from "@/lib/instagram/setting-flow";

export async function rememberIgRecipient(input: {
  workspaceId: string;
  automationId: string;
  instagramAccountId: string;
  commenterId: string;
  commenterName?: string | null;
}): Promise<void> {
  const recipientHash = hashRecipientId(input.commenterId);
  await prisma.igConversation.upsert({
    where: {
      automationId_commenterId: {
        automationId: input.automationId,
        commenterId: input.commenterId,
      },
    },
    create: {
      workspaceId: input.workspaceId,
      automationId: input.automationId,
      instagramAccountId: input.instagramAccountId,
      commenterId: input.commenterId,
      commenterName: input.commenterName ?? null,
      recipientHash,
    },
    update: {
      ...(input.commenterName ? { commenterName: input.commenterName } : {}),
      recipientHash,
    },
  });
}

/**
 * Records that the person tapped or replied, which opens the 24h window, and
 * schedules the two fixed nudges. A second tap keeps the original open time.
 */
export async function openWindowAndScheduleNudges(input: {
  workspaceId: string;
  automationId: string;
  instagramAccountId: string;
  platformAccountId: string;
  commenterId: string;
  commenterName?: string | null;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  const recipientHash = hashRecipientId(input.commenterId);
  const row = await prisma.igConversation.upsert({
    where: {
      automationId_commenterId: {
        automationId: input.automationId,
        commenterId: input.commenterId,
      },
    },
    create: {
      workspaceId: input.workspaceId,
      automationId: input.automationId,
      instagramAccountId: input.instagramAccountId,
      commenterId: input.commenterId,
      commenterName: input.commenterName ?? null,
      recipientHash,
      windowOpenedAt: now,
      linkSentAt: now,
    },
    update: {
      ...(input.commenterName ? { commenterName: input.commenterName } : {}),
      linkSentAt: now,
    },
    select: { id: true, windowOpenedAt: true },
  });
  if (!row.windowOpenedAt) {
    await prisma.igConversation.update({
      where: { id: row.id },
      data: { windowOpenedAt: now },
    });
  }
  for (const slot of NUDGE_SLOTS) {
    await enqueueDmJob(
      IG_NUDGE_JOB_NAME,
      {
        instagramAccountId: input.platformAccountId,
        accountConnectionId: input.instagramAccountId,
        conversationId: row.id,
        slot,
      },
      {
        delay: NUDGE_DELAY_MS[slot],
        jobId: `ig_nudge_${row.id}_${slot}`,
      }
    );
  }
}

export type NudgeResult =
  | "sent"
  | "duplicate"
  | "window_closed"
  | "missing";

export async function executeIgNudge(input: {
  conversationId: string;
  slot: NudgeSlot;
  now?: Date;
  send: (text: string) => Promise<void>;
}): Promise<NudgeResult> {
  const now = input.now ?? new Date();
  const conversation = await prisma.igConversation.findUnique({
    where: { id: input.conversationId },
    include: {
      automation: {
        select: {
          id: true,
          trackedLinks: {
            select: { slug: true },
            orderBy: TRACKED_LINK_ORDER,
          },
        },
      },
    },
  });
  if (!conversation?.windowOpenedAt) return "missing";
  const window = messagingWindow(conversation.windowOpenedAt, now.getTime());
  if (!window.open) return "window_closed";

  const click = await prisma.linkClick.findFirst({
    where: {
      automationId: conversation.automationId,
      recipientHash: conversation.recipientHash,
      createdAt: { gte: conversation.windowOpenedAt },
    },
    select: { id: true },
  });
  const kind = nudgeKind(Boolean(click));
  const link = conversation.automation.trackedLinks[0]
    ? buildTrackedUrl(
        conversation.automation.trackedLinks[0].slug,
        undefined,
        conversation.recipientHash
      )
    : null;
  const claimId = `${conversation.id}:${input.slot}`;
  try {
    await prisma.igNudgeDelivery.create({
      data: {
        id: claimId,
        conversationId: conversation.id,
        slot: input.slot,
        kind,
      },
    });
  } catch (error) {
    if (isUniqueConflict(error)) return "duplicate";
    throw error;
  }
  try {
    await input.send(nudgeText(kind, link));
    await prisma.igNudgeDelivery.update({
      where: { id: claimId },
      data: { sentAt: now },
    });
    return "sent";
  } catch (error) {
    const sendError = classifySendError(error);
    if (isConfirmedSendRejection(sendError)) {
      await prisma.igNudgeDelivery.delete({ where: { id: claimId } }).catch(() => {});
    }
    throw sendError;
  }
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export async function findIgRecipient(ref: string) {
  const rows = await prisma.igConversation.findMany({
    where: { recipientHash: ref },
    orderBy: { updatedAt: "desc" },
    take: 20,
    include: {
      automation: { select: { id: true, name: true } },
      instagramAccount: {
        select: {
          id: true,
          instagramId: true,
          provider: true,
          workspaceId: true,
          zernioAccountId: true,
          accessToken: true,
        },
      },
    },
  });
  if (rows.length === 0) return null;
  const now = Date.now();
  return (
    rows.find((row) => messagingWindow(row.windowOpenedAt, now).open) ?? rows[0]
  );
}
