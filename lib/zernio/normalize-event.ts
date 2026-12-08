import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { parseCommentEvents } from '@/lib/meta/webhook';

type InstagramPayload = Parameters<typeof parseCommentEvents>[0];

const envelopeSchema = z.object({
  id: z.string().min(1),
  event: z.string(),
  account: z.object({ id: z.string(), platform: z.literal('instagram') }),
  comment: z.object({
    id: z.string().min(1), platformPostId: z.string().min(1), text: z.string(),
    author: z.object({ id: z.string().min(1), username: z.string().optional() }),
  }).optional(),
  message: z.object({
    platformMessageId: z.string().min(1), direction: z.enum(['incoming', 'outgoing']),
    text: z.string().nullable(), sender: z.object({ id: z.string().min(1) }),
  }).optional(),
  conversation: z.object({ participantId: z.string().nullish() }).optional(),
  // Instagram taps are documented as postbackPayload. The message.received
  // overview also mentions interactiveId / interactiveType (typed as WhatsApp
  // on the metadata schema). Both are accepted; a live button tap has to
  // confirm which field Instagram actually sends.
  metadata: z.object({
    postbackPayload: z.string().nullish(),
    postbackTitle: z.string().nullish(),
    interactiveId: z.string().nullish(),
    interactiveType: z.string().nullish(),
  }).nullish(),
  statusAt: z.string().optional(),
});

export function verifyZernioSignature({ rawBody, signature, secret }: {
  rawBody: string; signature: string | null; secret: string;
}): boolean {
  if (!signature || !secret || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

export function normalizeZernioEvent({ payload, account }: {
  payload: unknown; account: { zernioAccountId: string | null; instagramId: string };
}): InstagramPayload | null {
  const parsed = envelopeSchema.safeParse(payload);
  if (!parsed.success || parsed.data.account.id !== account.zernioAccountId) return null;
  const { event, comment, message, metadata, conversation, statusAt } = parsed.data;
  const entry: InstagramPayload['entry'][number] = { id: account.instagramId, time: Date.now() };
  if (event === 'comment.received' && comment) {
    entry.changes = [{ field: 'comments', value: { id: comment.id, text: comment.text, from: comment.author, media: { id: comment.platformPostId } } }];
  } else if (event === 'message.received' && message?.direction === 'incoming') {
    const sender = { id: message.sender.id };
    const postback = readPostback(metadata);
    entry.messaging = [postback
      ? { sender, postback: { mid: message.platformMessageId, payload: postback.payload, title: postback.title } }
      : { sender, message: { mid: message.platformMessageId, text: message.text ?? '' } }];
  } else if (event === 'message.read' && conversation?.participantId) {
    const watermark = statusAt ? Date.parse(statusAt) : undefined;
    entry.messaging = [{ sender: { id: conversation.participantId }, read: { watermark: watermark !== undefined && Number.isFinite(watermark) ? watermark : undefined } }];
  } else {
    return null;
  }
  return { object: 'instagram', entry: [entry] };
}

function readPostback(metadata: {
  postbackPayload?: string | null;
  postbackTitle?: string | null;
  interactiveId?: string | null;
  interactiveType?: string | null;
} | null | undefined): { payload: string; title?: string } | null {
  if (!metadata) return null;
  const title = metadata.postbackTitle ?? undefined;
  const postbackPayload = metadata.postbackPayload?.trim();
  if (postbackPayload) return { payload: postbackPayload, title };
  const interactiveId = metadata.interactiveId?.trim();
  if (!interactiveId) return null;
  const interactiveType = metadata.interactiveType?.trim().toLowerCase();
  // A typed non-button interactive (a Flow submission, an order) is not a tap
  // of the opening-DM button. Missing or button-like types are accepted.
  if (interactiveType && !/postback|button/.test(interactiveType)) return null;
  return { payload: interactiveId, title };
}
