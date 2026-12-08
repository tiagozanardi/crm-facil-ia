/**
 * Mídia de produto para o WhatsApp (feature de fotos no orçamento).
 *
 * Regras:
 *  - a foto enviada é sempre a do produto/`imageUrl` no momento do envio;
 *  - o banco guarda apenas a **URL curta** (`/api/products/:id/image`), nunca o base64 — o chat
 *    faz polling de 5 s e não pode baixar centenas de KB por mensagem;
 *  - produto sem foto retorna `null` (o texto continua).
 */

import type { Product } from '@prisma/client';

/** Limite de fotos por orçamento (MVP e Fase 2). */
export const MAX_PROPOSAL_PHOTOS = 3;

/** Caminho estável servido por `GET /api/products/:id/image` (mesma origem, com sessão). */
export function productImagePath(productId: string): string {
  return `/api/products/${encodeURIComponent(productId)}/image`;
}

/** Legenda curta da foto: nome + preço/Pix. */
export function buildMediaCaption(
  product: Pick<Product, 'name' | 'price' | 'pixPrice'>,
): string {
  const price = Number(product.price ?? 0).toFixed(2);
  const pix = product.pixPrice != null ? ` (Pix R$ ${Number(product.pixPrice).toFixed(2)})` : '';
  return `${product.name} — R$ ${price}${pix}`;
}

export interface ProductMediaPayload {
  /** Data URI ou URL http(s) aceita pelo `sendMedia`. */
  media: string;
  mimetype: string;
  /** URL curta persistida em `Message.mediaUrl`. */
  mediaUrl: string;
  caption: string;
}

function mimeFromPath(path: string): string {
  const clean = path.split('?')[0]?.toLowerCase() ?? '';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/**
 * Resolve o payload de mídia de um produto. `null` quando não há foto utilizável.
 * Data URI é o formato atual do catálogo; URLs públicas e caminhos locais também são aceitos.
 */
export function getProductMedia(
  product: Pick<Product, 'id' | 'name' | 'price' | 'pixPrice' | 'imageUrl'>,
): ProductMediaPayload | null {
  const image = (product.imageUrl ?? '').trim();
  if (!image) return null;

  const mediaUrl = productImagePath(product.id);
  const caption = buildMediaCaption(product);

  const dataUri = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(image);
  if (dataUri) {
    return { media: image, mimetype: dataUri[1].toLowerCase(), mediaUrl, caption };
  }

  if (/^https?:\/\//i.test(image)) {
    return { media: image, mimetype: mimeFromPath(image), mediaUrl, caption };
  }

  // Caminho local do app (ex.: /imagens/produtos/mala.jpg): a Evolution precisa de URL pública.
  if (image.startsWith('/')) {
    const base = (process.env.APP_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
    if (/^https:\/\//i.test(base)) {
      return { media: `${base}${image}`, mimetype: mimeFromPath(image), mediaUrl, caption };
    }
  }

  return null;
}
