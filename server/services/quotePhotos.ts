/**
 * Fase 2 — descoberta determinística de "cotação" na resposta da IA.
 *
 * Regra: só anexamos foto quando a resposta **cita um produto e um preço** (`R$`). Menção sem
 * preço não dispara foto. A escolha é por SKU: se a resposta citar uma cor, preferimos o produto
 * daquela cor; nomes repetidos (variantes) viram uma única foto.
 *
 * Não mudamos o formato da resposta do modelo: a decisão é 100% pós-processamento do texto.
 */

import type { Product } from '@prisma/client';
import { prisma } from '../db.js';
import { getProductMedia, MAX_PROPOSAL_PHOTOS } from './productMedia.js';

/** Palavras que não identificam o modelo (aparecem em quase todo produto). */
const GENERIC_WORDS = new Set([
  'mala',
  'malas',
  'de',
  'do',
  'da',
  'das',
  'dos',
  'bordo',
  'media',
  'grande',
  'pequena',
  'kg',
  '10kg',
  'com',
  'para',
  'por',
  'em',
  'e',
  'kit',
  'unidade',
  'un',
  'polipropileno',
  'abs',
  'redtec',
]);

export function normalizeForMatch(value: string): string {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cores que a IA costuma citar. A foto só é anexada quando a cor citada perto do produto
 * realmente existe naquele SKU; evita mandar "Holanda azul" com foto de uma Holanda prata.
 */
const COLOR_WORDS = new Set([
  'preto',
  'preta',
  'pretos',
  'pretas',
  'branco',
  'branca',
  'brancos',
  'brancas',
  'cinza',
  'cinzas',
  'prata',
  'pratas',
  'dourado',
  'dourada',
  'dourados',
  'douradas',
  'bege',
  'marrom',
  'cafe',
  'caramelo',
  'vinho',
  'vermelho',
  'vermelha',
  'vermelhos',
  'vermelhas',
  'rosa',
  'rosas',
  'pink',
  'roxo',
  'roxa',
  'lilas',
  'azul',
  'azuis',
  'marinho',
  'verde',
  'verdes',
  'amarelo',
  'amarela',
  'amarelos',
  'amarelas',
  'laranja',
  'laranjas',
  'terracota',
  'nude',
  'grafite',
  'gold',
  'rose',
]);

const COLOR_CANONICAL: Record<string, string> = {
  preta: 'preto',
  pretos: 'preto',
  pretas: 'preto',
  branca: 'branco',
  brancos: 'branco',
  brancas: 'branco',
  cinzas: 'cinza',
  pratas: 'prata',
  dourada: 'dourado',
  dourados: 'dourado',
  douradas: 'dourado',
  vermelha: 'vermelho',
  vermelhos: 'vermelho',
  vermelhas: 'vermelho',
  rosas: 'rosa',
  roxa: 'roxo',
  azuis: 'azul',
  verdes: 'verde',
  amarela: 'amarelo',
  amarelos: 'amarelo',
  amarelas: 'amarelo',
  laranjas: 'laranja',
  marinho: 'azul',
};

function canonicalColor(word: string): string {
  return COLOR_CANONICAL[word] ?? word;
}

function colorsNear(haystack: string, product: Product, mentionIndex: number): string[] {
  const positions: number[] = [];
  const normalizedName = normalizeForMatch(product.name);
  for (let i = haystack.indexOf(normalizedName); i >= 0; i = haystack.indexOf(normalizedName, i + 1)) {
    positions.push(i);
  }
  for (const token of significantTokens(product.name)) {
    for (let i = haystack.indexOf(token); i >= 0; i = haystack.indexOf(token, i + 1)) {
      positions.push(i);
    }
  }
  if (positions.length === 0) positions.push(mentionIndex);

  const colors: string[] = [];
  const wordPattern = /[a-z0-9]+/g;
  let match: RegExpExecArray | null;
  while ((match = wordPattern.exec(haystack)) !== null) {
    const word = match[0];
    if (!COLOR_WORDS.has(word)) continue;
    // Cor "da Holanda laranja" gruda no produto; a cor de outro produto na mesma frase não.
    const distance = Math.min(...positions.map((position) => Math.abs(match!.index - position)));
    if (distance <= 34) colors.push(canonicalColor(word));
  }

  return [...new Set(colors)];
}

function significantTokens(name: string): string[] {
  return normalizeForMatch(name)
    .split(' ')
    .filter((token) => token.length >= 3 && !GENERIC_WORDS.has(token) && !/^\d+$/.test(token));
}

function priceVariants(product: Product): string[] {
  const values = [product.price, product.pixPrice].filter(
    (value): value is NonNullable<typeof value> => value !== null && value !== undefined,
  );
  return values.flatMap((value) => {
    const fixed = Number(value).toFixed(2);
    return [fixed, fixed.replace('.', ',')];
  });
}

interface Candidate {
  product: Product;
  score: number;
  mentionIndex: number;
}

/** `true` quando a resposta realmente passa um orçamento (produto + valor). */
export function looksLikeQuote(responseText: string): boolean {
  const text = responseText ?? '';
  return /R\$\s*\d/i.test(text) || /\b\d+\s*(?:reais|conto)\b/i.test(text);
}

function candidateFor(
  product: Product,
  haystack: string,
  words: Set<string>,
): Candidate | null {
  const tokens = significantTokens(product.name);
  if (tokens.length === 0) return null;

  const hits = tokens.filter((token) => words.has(token));
  if (hits.length === 0) return null;

  const normalizedName = normalizeForMatch(product.name);
  let mentionIndex = haystack.indexOf(normalizedName);
  if (mentionIndex < 0) {
    const indexes = tokens
      .map((token) => haystack.indexOf(` ${token} `))
      .filter((index) => index >= 0);
    mentionIndex = indexes.length > 0 ? Math.min(...indexes) : Number.MAX_SAFE_INTEGER;
  }
  if (mentionIndex === Number.MAX_SAFE_INTEGER) return null;

  const productColors = (product.colors ?? []).map((color) =>
    canonicalColor(normalizeForMatch(color).split(' ')[0] ?? ''),
  );
  const mentionedColors = colorsNear(haystack, product, mentionIndex);
  const colorMatch = mentionedColors.some((color) =>
    productColors.some((productColor) => productColor === color),
  );
  // A resposta falou de uma cor que este SKU não tem: não manda foto errada.
  if (mentionedColors.length > 0 && !colorMatch) return null;

  let score = hits.length * 3;
  if (haystack.includes(normalizedName)) score += 5;
  if (colorMatch) score += 4;

  for (const price of priceVariants(product)) {
    if (haystack.includes(price)) score += 2;
  }

  return { product, score, mentionIndex };
}

/**
 * Produtos com foto citados numa resposta de orçamento, na ordem de menção.
 * Limite padrão 3; a chamada da auto-resposta passa 1.
 */
export async function findQuotedProductsForPhotos(
  storeId: string,
  responseText: string,
  limit = MAX_PROPOSAL_PHOTOS,
): Promise<Product[]> {
  if (!looksLikeQuote(responseText)) return [];

  const normalized = normalizeForMatch(responseText);
  const haystack = ` ${normalized} `;
  const words = new Set(normalized.split(' ').filter(Boolean));

  const products = await prisma.product.findMany({
    where: { storeId, active: true, stock: { gt: 0 } },
    orderBy: { createdAt: 'desc' },
  });

  // Um candidato por modelo (nome normalizado); variantes de cor disputam a vaga.
  const bestByModel = new Map<string, Candidate>();
  for (const product of products) {
    if (!getProductMedia(product)) continue;

    const candidate = candidateFor(product, haystack, words);
    if (!candidate) continue;

    const key = normalizeForMatch(product.name);
    const current = bestByModel.get(key);
    if (!current || candidate.score > current.score) {
      bestByModel.set(key, candidate);
    }
  }

  return [...bestByModel.values()]
    .sort((a, b) => a.mentionIndex - b.mentionIndex || b.score - a.score)
    .slice(0, Math.min(limit, MAX_PROPOSAL_PHOTOS))
    .map((candidate) => candidate.product);
}
