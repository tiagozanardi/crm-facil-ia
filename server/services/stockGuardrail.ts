/**
 * Guardrail determinístico de estoque/cores (MVP).
 *
 * A resposta da IA é validada contra o catálogo real ANTES de ser exibida/enviada:
 *  - cor inexistente para o produto;
 *  - cor existente mas sem estoque (ou esgotada);
 *  - cor disponível sendo dita como esgotada/indisponível;
 *  - quantidade afirmada acima do estoque conhecido;
 *  - produto sem estoque sendo oferecido.
 *
 * Limitação conhecida: o catálogo guarda um `stock` por linha de Product. Quando uma linha
 * mistura várias cores, só existe o total do produto; nesse caso não é possível validar
 * quantidade por cor (usamos o total como teto e só bloqueamos o que passa dele). As malas
 * de bordo têm uma linha por cor, então nelas o estoque por cor é exato.
 *
 * Também não validamos preço/Pix/link aqui — este guardrail cobre apenas estoque/cor.
 */

import { normalizeForMatch } from './quotePhotos.js';

export interface StockGuardProductInput {
  id: string;
  name: string;
  colors: string[];
  stock: number;
}

export interface ColorStockInfo {
  key: string;
  label: string;
  /** Estoque exato da cor; `null` quando alguma linha com essa cor tem várias cores (só há o total). */
  stock: number | null;
  available: boolean;
}

export interface ProductStockGroup {
  key: string;
  name: string;
  aliases: string[];
  totalStock: number;
  colors: Map<string, ColorStockInfo>;
}

export interface StockIndex {
  groups: Map<string, ProductStockGroup>;
  aliasTerms: Array<{ term: string; groupKey: string }>;
  colorTerms: Array<{ term: string; key: string }>;
}

export type StockViolationType =
  | 'unknown_color'
  | 'unavailable_color'
  | 'false_unavailable'
  | 'quantity_exceeds_stock'
  | 'unavailable_product';

export interface StockViolation {
  type: StockViolationType;
  productKey: string;
  productName: string;
  colorKey?: string;
  colorLabel?: string;
  claimedQuantity?: number;
  availableStock?: number;
  message: string;
}

export interface StockGuardResult {
  text: string;
  action: 'pass' | 'repaired' | 'blocked';
  violations: StockViolation[];
  repairViolations: StockViolation[];
  repairAttempted: boolean;
  repairError?: string;
  guardError?: string;
}

export const STOCK_GUARD_FALLBACK_TEXT =
  'Vou confirmar o estoque certinho com a consultora e já te respondo.';

// ------------------------------------------------------------
// Vocabulário de cores (nomes canônicos + variações)
// ------------------------------------------------------------

const COLOR_SYNONYMS: Record<string, string[]> = {
  preto: ['preto', 'preta', 'pretos', 'pretas'],
  branco: ['branco', 'branca', 'brancos', 'brancas'],
  cinza: ['cinza', 'cinzas'],
  prata: ['prata', 'pratas'],
  dourado: ['dourado', 'dourada', 'dourados', 'douradas'],
  bege: ['bege'],
  marrom: ['marrom', 'marrons'],
  cafe: ['cafe'],
  caramelo: ['caramelo'],
  vinho: ['vinho', 'vinhos'],
  vermelho: ['vermelho', 'vermelha', 'vermelhos', 'vermelhas'],
  rosa: ['rosa', 'rosas'],
  roxo: ['roxo', 'roxa', 'roxos', 'roxas'],
  lilas: ['lilas'],
  azul: ['azul', 'azuis'],
  'azul marinho': ['azul marinho', 'marinho'],
  'azul claro': ['azul claro'],
  'azul escuro': ['azul escuro'],
  verde: ['verde', 'verdes'],
  amarelo: ['amarelo', 'amarela', 'amarelos', 'amarelas'],
  laranja: ['laranja', 'laranjas'],
  terracota: ['terracota'],
  nude: ['nude'],
  grafite: ['grafite'],
  gold: ['gold'],
  'rosa bebe': ['rosa bebe'],
  'rosa pink': ['rosa pink', 'pink'],
};

const COLOR_VARIANT_TO_KEY = new Map<string, string>();
for (const [key, variants] of Object.entries(COLOR_SYNONYMS)) {
  for (const variant of variants) {
    COLOR_VARIANT_TO_KEY.set(normalizeForMatch(variant), key);
  }
}

/** Valores que o cadastro usa na coluna `colors` mas que não são cores de verdade. */
const NON_COLOR_KEYS = new Set([
  'padrao',
  'unico',
  'unica',
  'unicos',
  'unicas',
  'sortido',
  'sortida',
  'variado',
  'variada',
  'variados',
  'variadas',
  'diversos',
  'diversas',
  'misto',
  'mista',
  'sem cor',
]);

function canonicalColorKey(label: string): string {
  const normalized = normalizeForMatch(label);
  return COLOR_VARIANT_TO_KEY.get(normalized) ?? normalized;
}

/** Palavras que não identificam o modelo do produto. */
const GENERIC_PRODUCT_WORDS = new Set([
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
  'unidades',
  'un',
  'polipropileno',
  'abs',
  'redtec',
  'sem',
  'passar',
  'viagem',
  'mini',
  'peca',
  'pecas',
  'cor',
  'cores',
]);

/** Palavras que podem ficar entre uma quantidade e a cor/produto sem mudar o sentido. */
const QUANTITY_FILLER_WORDS = new Set([
  'de',
  'do',
  'da',
  'das',
  'dos',
  'e',
  'em',
  'com',
  'na',
  'no',
  'nas',
  'nos',
  'a',
  'as',
  'o',
  'os',
  'so',
  'somente',
  'apenas',
  'ainda',
  'temos',
  'tenho',
  'tem',
  'restam',
  'resta',
  'unidade',
  'unidades',
  'peca',
  'pecas',
  'cor',
  'cores',
  'estoque',
  'disponivel',
  'disponiveis',
  'esta',
  'estao',
  'total',
  'tambem',
  'hoje',
  'posso',
  'consigo',
  'separo',
  'reservo',
]);

const NUMBER_WORDS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
  cem: 100,
};

const NUMBER_WORD_PATTERN = new RegExp(
  `\\b(${Object.keys(NUMBER_WORDS)
    .sort((a, b) => b.length - a.length)
    .join('|')})\\b`,
  'g',
);

/** Negação/indisponibilidade dentro de uma oração. */
const NEGATIVE_CLAUSE_RE =
  /\b(?:nao|nem|esgotad[oa]s?|indisponiv\w*|acabou|acabaram|zerad[oa]|fora de estoque|sem estoque)\b/;

/**
 * Regras de separação de orações para detectar a polaridade local.
 * Ex.: "não temos azul, mas temos laranja" → duas orações.
 * "não temos azul, laranja e prata" → uma oração (as três cores negadas).
 */
const CLAUSE_SPLIT_SOURCE =
  String.raw`;|\b(?:mas|porem|entretanto|contudo|todavia)\b|(?:,\s*|\s+e\s+)(?=(?:nao|temos|tenho|tem|restam|resta|so|somente|apenas|vendemos|trabalhamos|oferecemos|posso|consigo|separo|reservo|disponivel|disponiveis)\b)`;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pluralVariants(token: string): string[] {
  const variants = new Set<string>([token]);
  if (token.length >= 3) {
    variants.add(`${token}s`);
    if (token.endsWith('s')) variants.add(token.slice(0, -1));
  }
  return [...variants];
}

function significantTokens(name: string): string[] {
  return [
    ...new Set(
      normalizeForMatch(name)
        .split(' ')
        .filter(
          (token) =>
            token.length >= 3 &&
            !/^\d+$/.test(token) &&
            !GENERIC_PRODUCT_WORDS.has(token),
        ),
    ),
  ];
}

// ------------------------------------------------------------
// Índice do catálogo
// ------------------------------------------------------------

export function buildStockIndex(products: StockGuardProductInput[]): StockIndex {
  interface RowAccumulator {
    colors: string[];
    stock: number;
  }
  interface ColorAccumulator {
    label: string;
    anyAvailable: boolean;
    allSingleColor: boolean;
    singleColorStock: number;
  }

  const groups = new Map<string, ProductStockGroup>();
  const rowsByGroup = new Map<string, RowAccumulator[]>();

  for (const product of products) {
    const key = normalizeForMatch(product.name);
    if (!key) continue;
    let group = groups.get(key);
    if (!group) {
      group = { key, name: product.name, aliases: [], totalStock: 0, colors: new Map() };
      groups.set(key, group);
    }
    const rows = rowsByGroup.get(key) ?? [];
    rows.push({ colors: product.colors ?? [], stock: Math.max(0, Number(product.stock) || 0) });
    rowsByGroup.set(key, rows);
  }

  for (const [key, rows] of rowsByGroup) {
    const group = groups.get(key)!;
    group.totalStock = rows.reduce((sum, row) => sum + row.stock, 0);

    const colorAcc = new Map<string, ColorAccumulator>();
    for (const row of rows) {
      const uniqueKeys = [
        ...new Set(
          (row.colors ?? [])
            .map((color) => canonicalColorKey(color))
            .filter((colorKey) => colorKey.length > 0 && !NON_COLOR_KEYS.has(colorKey)),
        ),
      ];
      const multiColor = uniqueKeys.length !== 1;
      for (const colorKey of uniqueKeys) {
        if (NON_COLOR_KEYS.has(colorKey)) continue;
        const originalLabel =
          (row.colors ?? []).find((color) => canonicalColorKey(color) === colorKey) ?? colorKey;
        let acc = colorAcc.get(colorKey);
        if (!acc) {
          acc = {
            label: originalLabel,
            anyAvailable: false,
            allSingleColor: true,
            singleColorStock: 0,
          };
          colorAcc.set(colorKey, acc);
        }
        if (row.stock > 0) acc.anyAvailable = true;
        if (multiColor) {
          acc.allSingleColor = false;
        } else {
          acc.singleColorStock += row.stock;
        }
      }
    }

    for (const [colorKey, acc] of colorAcc) {
      group.colors.set(colorKey, {
        key: colorKey,
        label: acc.label,
        stock: acc.allSingleColor ? acc.singleColorStock : null,
        available: acc.anyAvailable,
      });
    }
  }

  // Aliases de produto: nome completo + tokens distintivos que aparecem em um único grupo.
  const tokenGroups = new Map<string, Set<string>>();
  const tokensByGroup = new Map<string, string[]>();
  for (const group of groups.values()) {
    const tokens = significantTokens(group.name);
    tokensByGroup.set(group.key, tokens);
    for (const token of tokens) {
      const set = tokenGroups.get(token) ?? new Set<string>();
      set.add(group.key);
      tokenGroups.set(token, set);
    }
  }

  const aliasMap = new Map<string, string>();
  for (const group of groups.values()) {
    aliasMap.set(group.key, group.key);
    for (const token of tokensByGroup.get(group.key) ?? []) {
      if ((tokenGroups.get(token)?.size ?? 0) !== 1) continue;
      for (const variant of pluralVariants(token)) {
        if (!aliasMap.has(variant)) aliasMap.set(variant, group.key);
      }
    }
    group.aliases = [...aliasMap.entries()]
      .filter(([, groupKey]) => groupKey === group.key)
      .map(([term]) => term);
  }

  // Termos de cor: vocabulário geral + cores específicas cadastradas nos produtos.
  const colorMap = new Map<string, string>();
  for (const [key, variants] of Object.entries(COLOR_SYNONYMS)) {
    for (const variant of variants) colorMap.set(normalizeForMatch(variant), key);
  }
  for (const group of groups.values()) {
    for (const color of group.colors.values()) {
      const labelTerm = normalizeForMatch(color.label);
      if (labelTerm && !colorMap.has(labelTerm)) colorMap.set(labelTerm, color.key);
    }
  }

  return {
    groups,
    aliasTerms: [...aliasMap.entries()]
      .map(([term, groupKey]) => ({ term, groupKey }))
      .sort((a, b) => b.term.length - a.term.length),
    colorTerms: [...colorMap.entries()]
      .map(([term, key]) => ({ term, key }))
      .filter(({ term }) => term.length > 0)
      .sort((a, b) => b.term.length - a.term.length),
  };
}

// ------------------------------------------------------------
// Normalização e tokens
// ------------------------------------------------------------

/** Remove preços/valores monetários antes da análise. */
function maskPrices(value: string): string {
  return value
    .replace(/R\$\s*\d[\d.,]*/gi, ' ')
    .replace(/\b\d{1,3}(?:\.\d{3})*,\d{2}\b/g, ' ')
    .replace(/\b\d+\.\d{2}\b/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:reais|conto)\b/gi, ' ');
}

/** Texto normalizado, com pontuação de frase preservada (sem acentos, minúsculo). */
function normalizeGuardText(value: string): string {
  return maskPrices(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/[^a-z0-9\s.,;:!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function maskDimensions(text: string): string {
  return text
    .replace(
      /\b\d+(?:[.,]\d+)?\s*x\s*\d+(?:[.,]\d+)?(?:\s*x\s*\d+(?:[.,]\d+)?)?\b/g,
      (match) => ' '.repeat(match.length),
    )
    .replace(
      /\b\d+(?:[.,]\d+)?\s*(?:cm|mm|kg|g|m)\b/g,
      (match) => ' '.repeat(match.length),
    );
}

function findTerms<T extends { term: string }>(
  text: string,
  terms: T[],
): Array<T & { start: number; end: number }> {
  const occupied = new Uint8Array(text.length);
  const found: Array<T & { start: number; end: number }> = [];
  for (const item of terms) {
    if (!item.term) continue;
    const regex = new RegExp(`\\b${escapeRegex(item.term)}\\b`, 'g');
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      let overlaps = false;
      for (let i = start; i < end; i += 1) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      for (let i = start; i < end; i += 1) occupied[i] = 1;
      found.push({ ...item, start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// ------------------------------------------------------------
// Sentenças, orações e polaridade
// ------------------------------------------------------------

interface Range {
  start: number;
  end: number;
}

interface Clause extends Range {
  negative: boolean;
}

function splitSentences(text: string): Range[] {
  const sentences: Range[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    const endOfText = i === text.length;
    const punctuation = text[i] === '.' || text[i] === '!' || text[i] === '?';
    if (!endOfText && !punctuation) continue;
    if (endOfText || i > start) {
      sentences.push({ start, end: i });
    }
    start = i + 1;
  }
  return sentences.filter((sentence) => text.slice(sentence.start, sentence.end).trim() !== '');
}

/**
 * Segmentos para descobrir a qual produto uma quantidade pertence.
 * Quebra em pontuação, conjunções contrastivas e em cada " e " para que itens de uma lista
 * como "1 mala Bogotá e 2 malas Holanda" não fiquem disputando o produto vizinho.
 */
const OWNERSHIP_SPLIT_SOURCE = String.raw`[.!?;,]|\s+e\s+|\b(?:mas|porem|entretanto|contudo|todavia)\b`;

function buildOwnershipSegments(text: string): Range[] {
  const segments: Range[] = [];
  const splitRegex = new RegExp(OWNERSHIP_SPLIT_SOURCE, 'gi');
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const addSegment = (from: number, to: number) => {
    if (to > from && text.slice(from, to).trim()) segments.push({ start: from, end: to });
  };
  while ((match = splitRegex.exec(text)) !== null) {
    addSegment(lastIndex, match.index);
    lastIndex = match.index + match[0].length;
  }
  addSegment(lastIndex, text.length);
  return segments;
}

function buildClauses(text: string): Clause[] {
  const clauses: Clause[] = [];
  const splitRegex = new RegExp(CLAUSE_SPLIT_SOURCE, 'gi');

  for (const sentence of splitSentences(text)) {
    const snippet = text.slice(sentence.start, sentence.end);
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    const addClause = (from: number, to: number) => {
      if (to <= from) return;
      const content = text.slice(from, to);
      if (!content.trim()) return;
      clauses.push({
        start: from,
        end: to,
        negative: NEGATIVE_CLAUSE_RE.test(content),
      });
    };

    while ((match = splitRegex.exec(snippet)) !== null) {
      addClause(sentence.start + lastIndex, sentence.start + match.index);
      lastIndex = match.index + match[0].length;
    }
    addClause(sentence.start + lastIndex, sentence.end);
  }

  return clauses;
}

function sentenceForPosition(sentences: Range[], position: number): Range | null {
  return (
    sentences.find((sentence) => position >= sentence.start && position < sentence.end) ?? null
  );
}

/**
 * "Das 3 Bogotá pretas, temos apenas 1 disponível" é uma resposta CORRETA: o 3 é a
 * quantidade pedida, não uma promessa de estoque. Só ignoramos a checagem de quantidade
 * quando há, na mesma frase, (a) contexto de pedido imediatamente antes do número e
 * (b) uma afirmação explícita do estoque real ("temos apenas 1", "só temos 1"...).
 * "Temos 3 Bogotá pretas" continua sendo violação.
 */
function isRequestQuantityWithActualStock(
  text: string,
  sentences: Range[],
  token: Range,
  availableStock: number,
): boolean {
  const sentence = sentenceForPosition(sentences, token.start);
  if (!sentence) return false;
  const before = text.slice(Math.max(sentence.start, token.start - 40), token.start);
  const hasRequestContext = /\b(?:das?|dos?|as?|os?|pediu|quer(?:ia)?|para|quero)\s*$/i.test(
    before,
  );
  if (!hasRequestContext) return false;
  const sentenceText = text.slice(sentence.start, sentence.end);
  const stockStatement = new RegExp(
    `\\b(?:temos|temos\\s+apenas|temos\\s+somente|s[oó]\\s+temos|somente\\s+temos|apenas\\s+temos)\\s+(?:apenas\\s+|somente\\s+|s[oó]\\s+)?${availableStock}\\b`,
    'i',
  );
  return stockStatement.test(sentenceText);
}

function clauseForPosition(clauses: Clause[], position: number): Clause | null {
  return clauses.find((clause) => position >= clause.start && position < clause.end) ?? null;
}

function spanDistance(a: Range, b: Range): number {
  if (a.end <= b.start) return b.start - a.end;
  if (b.end <= a.start) return a.start - b.end;
  return 0;
}

// ------------------------------------------------------------
// Validação de claims
// ------------------------------------------------------------

interface ProductMention extends Range {
  group: ProductStockGroup;
}

interface ColorMention extends Range {
  key: string;
}

function overlaps(range: Range, start: number, end: number): boolean {
  return start < range.end && end > range.start;
}

function colorInfosForMention(
  group: ProductStockGroup,
  mentionKey: string,
): ColorStockInfo[] {
  return [...group.colors.values()].filter(
    (info) => info.key === mentionKey || info.key.startsWith(`${mentionKey} `),
  );
}

function colorStockLimit(
  group: ProductStockGroup,
  infos: ColorStockInfo[],
): number {
  if (infos.length > 0 && infos.every((info) => info.stock !== null)) {
    return infos.reduce((sum, info) => sum + (info.stock ?? 0), 0);
  }
  return group.totalStock;
}

function formatColorList(group: ProductStockGroup): string {
  const colors = [...group.colors.values()];
  if (colors.length === 0) return 'sem cores cadastradas';
  return colors
    .map((info) => {
      if (info.stock === null) return `${info.label} (estoque por cor não controlado)`;
      return info.stock > 0 ? `${info.label} ${info.stock}` : `${info.label} (esgotado)`;
    })
    .join(', ');
}

function describeGroupStock(group: ProductStockGroup): string {
  if (group.colors.size === 0) {
    return `sem cores cadastradas; estoque total ${group.totalStock}`;
  }
  const hasUnknownStock = [...group.colors.values()].some((info) => info.stock === null);
  if (hasUnknownStock) {
    return `cores: ${[...group.colors.values()].map((info) => info.label).join(', ')}; estoque total: ${group.totalStock} (não há controle de estoque por cor)`;
  }
  return `cores/estoque: ${[...group.colors.values()]
    .map((info) => (info.stock && info.stock > 0 ? `${info.label} ${info.stock}` : `${info.label} (esgotado)`))
    .join(', ')}`;
}

function quantityFillerAllowed(
  text: string,
  betweenStart: number,
  betweenEnd: number,
  group: ProductStockGroup,
  targetColorStart: number,
  targetColorEnd: number,
  colorMentions: ColorMention[],
  productMentions: ProductMention[],
): boolean {
  if (betweenEnd <= betweenStart) return true;

  // Outra cor no meio quebra a associação quantidade↔cor.
  if (
    colorMentions.some(
      (color) =>
        overlaps(color, betweenStart, betweenEnd) &&
        !(color.start >= targetColorStart && color.end <= targetColorEnd),
    )
  ) {
    return false;
  }

  // Outro produto no meio (de grupo diferente) quebra a associação.
  if (
    productMentions.some(
      (product) =>
        product.group.key !== group.key && overlaps(product, betweenStart, betweenEnd),
    )
  ) {
    return false;
  }

  const allowed = new Set<string>(QUANTITY_FILLER_WORDS);
  for (const word of normalizeForMatch(group.name).split(' ')) {
    if (word) {
      for (const variant of pluralVariants(word)) allowed.add(variant);
    }
  }

  const tokens = text.slice(betweenStart, betweenEnd).match(/[a-z0-9]+/g) ?? [];
  for (const token of tokens) {
    if (/^\d+$/.test(token)) return false;
    if (!allowed.has(token)) return false;
  }
  return true;
}

interface QuantityToken extends Range {
  value: number;
}

function findQuantityTokens(text: string): QuantityToken[] {
  const quantityText = maskDimensions(text);
  const tokens: QuantityToken[] = [];

  const digitRegex = /\b(\d{1,4})\b/g;
  let match: RegExpExecArray | null;
  while ((match = digitRegex.exec(quantityText)) !== null) {
    // "1. GrandBag", "2) Bogotá", "3 - Holanda" são índices de lista, não quantidades.
    const after = text.slice(match.index + match[0].length);
    if (/^\s*[.)\-–—]\s+[a-z]/.test(after)) continue;
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      value: Number(match[1]),
    });
  }

  NUMBER_WORD_PATTERN.lastIndex = 0;
  while ((match = NUMBER_WORD_PATTERN.exec(quantityText)) !== null) {
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      value: NUMBER_WORDS[match[1]] ?? 0,
    });
  }

  return tokens.sort((a, b) => a.start - b.start);
}

function nearestProductMention(
  token: QuantityToken,
  productMentions: ProductMention[],
  sentence: Range | null,
): ProductMention | null {
  if (!sentence) return null;
  let best: ProductMention | null = null;
  let bestDistance = Number.MAX_SAFE_INTEGER;
  for (const product of productMentions) {
    if (product.start < sentence.start || product.start >= sentence.end) continue;
    const distance = spanDistance(token, product);
    if (distance <= 60 && distance < bestDistance) {
      best = product;
      bestDistance = distance;
    }
  }
  return best;
}

export function checkStockClaims(
  responseText: string,
  index: StockIndex,
): StockViolation[] {
  const text = normalizeGuardText(responseText);
  if (!text) return [];

  const sentences = splitSentences(text);
  const clauses = buildClauses(text);
  const ownershipSegments = buildOwnershipSegments(text);

  const productMentions: ProductMention[] = findTerms(text, index.aliasTerms)
    .map((term) => {
      const group = index.groups.get(term.groupKey);
      return group ? { group, start: term.start, end: term.end } : null;
    })
    .filter((mention): mention is ProductMention => mention !== null);

  const colorMentions: ColorMention[] = findTerms(text, index.colorTerms).map((term) => ({
    key: term.key,
    start: term.start,
    end: term.end,
  }));

  const violations: StockViolation[] = [];
  const seen = new Set<string>();
  const addViolation = (violation: StockViolation) => {
    const key = [
      violation.type,
      violation.productKey,
      violation.colorKey ?? '',
      violation.claimedQuantity ?? '',
    ].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    violations.push(violation);
  };

  // Associa cada cor ao produto mais próximo na mesma frase.
  interface Assignment {
    color: ColorMention;
    product: ProductMention;
    infos: ColorStockInfo[];
    available: boolean;
    stockLimit: number;
  }
  const assignments: Assignment[] = [];
  const assignmentByColor = new Map<ColorMention, Assignment>();
  const productsWithColors = new Set<ProductMention>();

  for (const color of colorMentions) {
    const sentence = sentenceForPosition(sentences, color.start);
    if (!sentence) continue;
    let nearest: ProductMention | null = null;
    let nearestDistance = Number.MAX_SAFE_INTEGER;
    for (const product of productMentions) {
      if (product.start < sentence.start || product.start >= sentence.end) continue;
      const distance = spanDistance(color, product);
      if (distance <= 100 && distance < nearestDistance) {
        nearest = product;
        nearestDistance = distance;
      }
    }
    if (!nearest) continue;
    productsWithColors.add(nearest);

    const infos = colorInfosForMention(nearest.group, color.key);
    const available = infos.some((info) => info.available);
    const stockLimit = colorStockLimit(nearest.group, infos);
    const assignment: Assignment = { color, product: nearest, infos, available, stockLimit };
    assignments.push(assignment);
    assignmentByColor.set(color, assignment);
  }

  // Quantidades: associa antes de avaliar disponibilidade. Assim conseguimos reconhecer
  // "não temos 3 pretas" (3 > estoque) como uma negativa correta, sem marcá-la como
  // "a cor está indisponível".
  const quantityTokens = findQuantityTokens(text);
  const quantitiesByColor = new Map<ColorMention, QuantityToken[]>();
  const negativeQuantitySuppressesFalseUnavailable = new Set<Assignment>();

  for (const token of quantityTokens) {
    if (productMentions.some((product) => overlaps(product, token.start, token.end))) continue;

    const sentence = sentenceForPosition(sentences, token.start);
    if (!sentence) continue;

    const tokenClause = clauseForPosition(clauses, token.start);
    const tokenNegative = tokenClause?.negative ?? false;

    // A quantidade pertence ao produto do mesmo segmento ("2 malas ... Holanda"); se o segmento
    // não tem produto, cai no mais próximo da frase. Só então olhamos uma cor DESSE produto.
    const segment =
      ownershipSegments.find((item) => token.start >= item.start && token.start < item.end) ??
      null;
    let product: ProductMention | null = null;
    if (segment) {
      let bestDistance = Number.MAX_SAFE_INTEGER;
      for (const candidate of productMentions) {
        if (
          candidate.start < segment.start ||
          candidate.start >= segment.end ||
          candidate.start < sentence.start ||
          candidate.start >= sentence.end
        ) {
          continue;
        }
        const distance = spanDistance(token, candidate);
        if (distance < bestDistance) {
          bestDistance = distance;
          product = candidate;
        }
      }
    }
    if (!product) product = nearestProductMention(token, productMentions, sentence);
    if (!product) continue;
    const group = product.group;

    let colorForToken: ColorMention | null = null;
    let nearestColorDistance = Number.MAX_SAFE_INTEGER;
    for (const color of colorMentions) {
      if (color.start < sentence.start || color.start >= sentence.end) continue;
      const assignment = assignmentByColor.get(color);
      if (!assignment || assignment.product.group.key !== group.key) continue;
      const distance = spanDistance(token, color);
      if (distance <= 60 && distance < nearestColorDistance) {
        colorForToken = color;
        nearestColorDistance = distance;
      }
    }

    if (colorForToken) {
      const assignment = assignmentByColor.get(colorForToken)!;
      const betweenFrom = colorForToken.start > token.start ? token.end : colorForToken.end;
      const betweenTo = colorForToken.start > token.start ? colorForToken.start : token.start;
      if (
        quantityFillerAllowed(
          text,
          betweenFrom,
          betweenTo,
          group,
          colorForToken.start,
          colorForToken.end,
          colorMentions,
          productMentions,
        )
      ) {
        const current = quantitiesByColor.get(colorForToken) ?? [];
        current.push(token);
        quantitiesByColor.set(colorForToken, current);
        if (
          tokenNegative &&
          assignment.available &&
          assignment.infos.length > 0 &&
          token.value > assignment.stockLimit
        ) {
          negativeQuantitySuppressesFalseUnavailable.add(assignment);
        }
        continue;
      }
    }

    // Sem cor válida associada: valida contra o total do produto.
    if (group.totalStock <= 0) continue;
    if (tokenNegative) continue;

    const betweenFrom = product.start > token.start ? token.end : product.end;
    const betweenTo = product.start > token.start ? product.start : token.start;
    if (
      !quantityFillerAllowed(
        text,
        betweenFrom,
        betweenTo,
        group,
        -1,
        -1,
        colorMentions,
        productMentions,
      )
    ) {
      continue;
    }

    if (token.value > group.totalStock) {
      if (isRequestQuantityWithActualStock(text, sentences, token, group.totalStock)) continue;
      addViolation({
        type: 'quantity_exceeds_stock',
        productKey: group.key,
        productName: group.name,
        claimedQuantity: token.value,
        availableStock: group.totalStock,
        message: `A resposta afirmou ${token.value} unidade(s) de "${group.name}", mas o estoque total é ${group.totalStock}.`,
      });
    }
  }

  // Disponibilidade das cores e quantidades positivas associadas a elas.
  for (const assignment of assignments) {
    const { color, product, infos, available, stockLimit } = assignment;
    const clause = clauseForPosition(clauses, color.start);
    const negative = clause?.negative ?? false;

    if (infos.length === 0) {
      if (!negative) {
        addViolation({
          type: 'unknown_color',
          productKey: product.group.key,
          productName: product.group.name,
          colorKey: color.key,
          colorLabel: color.key,
          message: `A resposta mencionou a cor "${color.key}" para "${product.group.name}", mas essa cor não existe no catálogo (${formatColorList(product.group)}).`,
        });
      }
      continue;
    }

    if (!available) {
      if (!negative) {
        addViolation({
          type: 'unavailable_color',
          productKey: product.group.key,
          productName: product.group.name,
          colorKey: color.key,
          colorLabel: infos.map((info) => info.label).join('/'),
          message: `A resposta ofereceu "${product.group.name}" na cor "${infos.map((info) => info.label).join('/')}", mas essa cor está sem estoque (${formatColorList(product.group)}).`,
        });
      }
      continue;
    }

    if (negative && !negativeQuantitySuppressesFalseUnavailable.has(assignment)) {
      addViolation({
        type: 'false_unavailable',
        productKey: product.group.key,
        productName: product.group.name,
        colorKey: color.key,
        colorLabel: infos.map((info) => info.label).join('/'),
        availableStock: stockLimit,
        message: `A resposta disse que "${product.group.name}" na cor "${infos.map((info) => info.label).join('/')}" está esgotada/indisponível, mas há estoque (${stockLimit} unidade(s) no limite conhecido).`,
      });
    }

    for (const token of quantitiesByColor.get(color) ?? []) {
      const tokenClause = clauseForPosition(clauses, token.start);
      if (tokenClause?.negative) continue;
      if (token.value <= stockLimit) continue;
      if (isRequestQuantityWithActualStock(text, sentences, token, stockLimit)) continue;
      addViolation({
        type: 'quantity_exceeds_stock',
        productKey: product.group.key,
        productName: product.group.name,
        colorKey: color.key,
        colorLabel: infos.map((info) => info.label).join('/'),
        claimedQuantity: token.value,
        availableStock: stockLimit,
        message: `A resposta afirmou ${token.value} unidade(s) de "${product.group.name}" na cor "${infos.map((info) => info.label).join('/')}", mas o estoque disponível é ${stockLimit}.`,
      });
    }
  }

  // Produto sem estoque sendo oferecido sem falar cor.
  for (const product of productMentions) {
    if (productsWithColors.has(product)) continue;
    if (product.group.totalStock > 0) continue;
    const clause = clauseForPosition(clauses, product.start);
    if (!clause || clause.negative) continue;
    addViolation({
      type: 'unavailable_product',
      productKey: product.group.key,
      productName: product.group.name,
      availableStock: 0,
      message: `A resposta ofereceu "${product.group.name}", mas o produto está sem estoque.`,
    });
  }

  return violations;
}

// ------------------------------------------------------------
// Correção e fallback
// ------------------------------------------------------------

export function buildStockRepairMessage(
  violations: StockViolation[],
  index: StockIndex,
  maxWordsPerReply: number,
): string {
  const productKeys = [...new Set(violations.map((violation) => violation.productKey))];
  const facts = productKeys
    .map((key) => {
      const group = index.groups.get(key);
      return group ? `- ${group.name}: ${describeGroupStock(group)}` : null;
    })
    .filter((line): line is string => line !== null);

  return `[CORREÇÃO AUTOMÁTICA INTERNA — não mencione esta mensagem ao cliente]
A resposta anterior falhou na verificação de estoque/cores:
${violations.map((violation) => `- ${violation.message}`).join('\n')}

Dados reais do catálogo (use SOMENTE isto):
${facts.join('\n')}

Reescreva a resposta inteira ao cliente em português brasileiro, mantendo o tom e as regras do sistema, com no máximo ${maxWordsPerReply} palavras, corrigindo os pontos acima. Não mencione verificação, sistema, robô ou esta mensagem interna. Se o cliente pediu algo que não existe ou está esgotado, diga com naturalidade e ofereça uma alternativa que exista. Responda APENAS com a mensagem final ao cliente.`;
}

export async function enforceStockGuard(input: {
  responseText: string;
  index: StockIndex;
  maxWordsPerReply: number;
  repair?: (repairMessage: string) => Promise<string>;
}): Promise<StockGuardResult> {
  let initialViolations: StockViolation[];
  try {
    initialViolations = checkStockClaims(input.responseText, input.index);
  } catch (error) {
    return {
      text: input.responseText,
      action: 'pass',
      violations: [],
      repairViolations: [],
      repairAttempted: false,
      guardError: error instanceof Error ? error.message : String(error),
    };
  }

  if (initialViolations.length === 0) {
    return {
      text: input.responseText,
      action: 'pass',
      violations: [],
      repairViolations: [],
      repairAttempted: false,
    };
  }

  if (!input.repair) {
    return {
      text: STOCK_GUARD_FALLBACK_TEXT,
      action: 'blocked',
      violations: initialViolations,
      repairViolations: [],
      repairAttempted: false,
    };
  }

  let repairedText: string;
  try {
    repairedText = (await input.repair(
      buildStockRepairMessage(initialViolations, input.index, input.maxWordsPerReply),
    )).trim();
  } catch (error) {
    return {
      text: STOCK_GUARD_FALLBACK_TEXT,
      action: 'blocked',
      violations: initialViolations,
      repairViolations: [],
      repairAttempted: true,
      repairError: error instanceof Error ? error.message : String(error),
    };
  }

  if (!repairedText) {
    return {
      text: STOCK_GUARD_FALLBACK_TEXT,
      action: 'blocked',
      violations: initialViolations,
      repairViolations: [],
      repairAttempted: true,
    };
  }

  let repairViolations: StockViolation[];
  try {
    repairViolations = checkStockClaims(repairedText, input.index);
  } catch (error) {
    return {
      text: STOCK_GUARD_FALLBACK_TEXT,
      action: 'blocked',
      violations: initialViolations,
      repairViolations: [],
      repairAttempted: true,
      guardError: error instanceof Error ? error.message : String(error),
    };
  }

  if (repairViolations.length === 0) {
    return {
      text: repairedText,
      action: 'repaired',
      violations: initialViolations,
      repairViolations: [],
      repairAttempted: true,
    };
  }

  return {
    text: STOCK_GUARD_FALLBACK_TEXT,
    action: 'blocked',
    violations: initialViolations,
    repairViolations,
    repairAttempted: true,
  };
}
