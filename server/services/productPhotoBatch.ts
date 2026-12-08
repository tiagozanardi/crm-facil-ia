/**
 * Lote de fotos de produtos no WhatsApp (MVP do chat + Fase 2 da IA).
 *
 * Cada foto vira uma `Message` independente (uma por produto, na ordem):
 *  - `text` = legenda curta (nome + preço/Pix);
 *  - `mediaUrl` = `/api/products/:id/image` (nunca base64 no banco);
 *  - `mediaType` = `image`;
 *  - status SENT/FAILED + `externalId`/`error`.
 *
 * Falha de uma foto não interrompe as seguintes nem o texto que já saiu.
 */

import { MessageSender, MessageStatus, type Message, type Product, type WhatsAppInstance } from '@prisma/client';
import { prisma } from '../db.js';
import { isEvolutionEnabled } from './evolution.js';
import { getProductMedia, MAX_PROPOSAL_PHOTOS } from './productMedia.js';
import { deliverOutboundMedia, type OutboundDelivery } from './whatsappFlow.js';

export interface ProductPhotoBatchInput {
  storeId: string;
  conversationId: string;
  leadId: string;
  phoneE164: string | null;
  instance: WhatsAppInstance | null;
  /** Já validados como da loja e na ordem desejada. Produtos sem foto são ignorados. */
  products: Product[];
  sender: MessageSender;
  /** Origem no `DevLog` (ex.: "Chat do lead · foto do produto"). */
  source: string;
  /** Limite efetivo (nunca maior que `MAX_PROPOSAL_PHOTOS`). */
  maxPhotos?: number;
  /** `true` quando o texto anterior já confirmou a conexão ao vivo. */
  verifiedConnection?: boolean;
}

export interface ProductPhotoBatchResult {
  messages: Message[];
  deliveries: Array<{ productId: string } & OutboundDelivery>;
}

export async function sendProductPhotoBatch(
  input: ProductPhotoBatchInput,
): Promise<ProductPhotoBatchResult> {
  const willTrySend =
    input.sender !== MessageSender.CLIENT &&
    isEvolutionEnabled() &&
    Boolean(input.phoneE164);

  const limit = Math.min(input.maxPhotos ?? MAX_PROPOSAL_PHOTOS, MAX_PROPOSAL_PHOTOS);
  const messages: Message[] = [];
  const deliveries: Array<{ productId: string } & OutboundDelivery> = [];
  let connectionVerified = input.verifiedConnection === true;
  let orderMs = Date.now();
  let lastCaption: string | null = null;

  for (const product of input.products) {
    if (messages.length >= limit) break;

    const media = getProductMedia(product);
    if (!media) continue;

    orderMs += 1;
    const created = await prisma.message.create({
      data: {
        conversationId: input.conversationId,
        sender: input.sender,
        text: media.caption,
        mediaUrl: media.mediaUrl,
        mediaType: 'image',
        read: true,
        delivered: !willTrySend,
        ...(willTrySend ? { status: MessageStatus.PENDING } : {}),
        createdAt: new Date(orderMs),
      },
    });

    if (willTrySend) {
      const delivery = await deliverOutboundMedia({
        storeId: input.storeId,
        instance: input.instance,
        messageId: created.id,
        phoneE164: input.phoneE164,
        media: media.media,
        mimetype: media.mimetype,
        caption: media.caption,
        source: input.source,
        productId: product.id,
        verifiedConnection: connectionVerified,
      });
      deliveries.push({ productId: product.id, ...delivery });
      if (delivery.attempted) connectionVerified = true;
    }

    const stored = await prisma.message.findUnique({ where: { id: created.id } });
    messages.push(stored ?? created);
    lastCaption = media.caption;
  }

  if (messages.length > 0 && lastCaption) {
    const lastAt = new Date(orderMs);
    await prisma.conversation.update({
      where: { id: input.conversationId, storeId: input.storeId },
      data: { lastMessage: lastCaption, lastMessageAt: lastAt },
    });
    await prisma.lead.update({
      where: { id: input.leadId, storeId: input.storeId },
      data: { lastInteraction: lastAt },
    });
  }

  return { messages, deliveries };
}
