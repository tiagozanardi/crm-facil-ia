import type { Product } from '@prisma/client';
import { prisma } from '../db.js';
import { productImagePath } from './productMedia.js';

/**
 * Detecta pedido explícito de foto. Nesse caso a foto pode ser reenviada mesmo
 * que o produto já tenha sido enviado antes na conversa.
 */
const PHOTO_REQUEST_PATTERN = /\b(foto|fotografia|imagem)\b|me\s+mostra|manda(r)?\s+(a\s+)?foto|envia(r)?\s+(a\s+)?foto/i;

export function clientAskedForPhoto(text: string): boolean {
  return PHOTO_REQUEST_PATTERN.test(String(text ?? ''));
}

/**
 * Evita repetir a mesma foto no auto-reply. O backend anexa foto sempre que a
 * resposta cita produto + preço; sem isso a mesma imagem era reenviada a cada
 * nova menção de preço. Conta qualquer mídia da conversa (chat manual ou IA) e
 * considera o productId/cor — SKUs diferentes (cores diferentes) continuam
 * podendo receber foto.
 */
export async function filterUnsentQuotedProducts(
  conversationId: string,
  products: Product[],
): Promise<Product[]> {
  if (products.length === 0) return [];

  const urls = products.map((product) => productImagePath(product.id));
  const sent = await prisma.message.findMany({
    where: {
      conversationId,
      mediaUrl: { in: urls },
    },
    select: { mediaUrl: true },
  });

  const sentUrls = new Set(sent.map((message) => message.mediaUrl));
  return products.filter((product) => !sentUrls.has(productImagePath(product.id)));
}
