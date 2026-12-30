import {
  Prisma,
  ProductCategory,
  ProcessRuleType,
  type AIProcessRule,
  type Product,
} from '@prisma/client';
import { prisma } from '../db.js';

// ---------------------------------------------------------------------------
// Tipos, templates e validação
// ---------------------------------------------------------------------------

export class ProcessRuleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessRuleValidationError';
  }
}

export type StockAlternativePriority =
  | 'same_model_other_color'
  | 'same_color_other_model'
  | 'similar_price';

export interface StockAlternativesConfig {
  maxAlternatives: number;
  priority: StockAlternativePriority[];
  maxPriceDeltaPercent: number;
  showQuantity: boolean;
  askPreference: boolean;
}

export interface DiscountPolicyConfig {
  /** Desconto adicional além do preço cadastrado (o Pix já vem com desconto). */
  maxExtraDiscountPercent: number;
  paymentMethods: string[];
  routeToConsultant: boolean;
}

export interface CampaignConfig {
  minQuantity: number;
  triggerCategory: ProductCategory | 'ANY';
  offerProductId: string;
  offerPrice: number;
  isFree: boolean;
  validUntil: string | null;
}

export interface ProcessRuleTemplate {
  type: ProcessRuleType;
  label: string;
  description: string;
  defaultName: string;
  defaultConfig: Record<string, unknown>;
}

export const PROCESS_RULE_TEMPLATES: ProcessRuleTemplate[] = [
  {
    type: ProcessRuleType.STOCK_ALTERNATIVES,
    label: 'Estoque curto → alternativas',
    description:
      'Quando faltar cor ou quantidade, informa o que realmente existe e oferece alternativas próximas com estoque.',
    defaultName: 'Estoque curto → alternativas',
    defaultConfig: {
      maxAlternatives: 2,
      priority: ['same_model_other_color', 'same_color_other_model', 'similar_price'],
      maxPriceDeltaPercent: 20,
      showQuantity: true,
      askPreference: true,
    },
  },
  {
    type: ProcessRuleType.DISCOUNT_POLICY,
    label: 'Desconto fora da política',
    description:
      'Define o teto de desconto adicional e o que fazer quando o cliente pede além dele (não prometer e encaminhar).',
    defaultName: 'Desconto fora da política',
    defaultConfig: {
      maxExtraDiscountPercent: 0,
      paymentMethods: ['Pix', 'Cartão'],
      routeToConsultant: true,
    },
  },
  {
    type: ProcessRuleType.CAMPAIGN,
    label: 'Campanha / combo',
    description:
      'Oferece um produto de campanha quando o cliente pede a quantidade/categoria configurada.',
    defaultName: 'Campanha / combo',
    defaultConfig: {
      minQuantity: 2,
      triggerCategory: 'BORDO',
      offerProductId: null,
      offerPrice: 0,
      isFree: false,
      validUntil: null,
    },
  },
];

const STOCK_PRIORITIES: StockAlternativePriority[] = [
  'same_model_other_color',
  'same_color_other_model',
  'similar_price',
];

const DEFAULT_STOCK_CONFIG: StockAlternativesConfig = {
  maxAlternatives: 2,
  priority: [...STOCK_PRIORITIES],
  maxPriceDeltaPercent: 20,
  showQuantity: true,
  askPreference: true,
};

const DEFAULT_DISCOUNT_CONFIG: DiscountPolicyConfig = {
  maxExtraDiscountPercent: 0,
  paymentMethods: ['Pix', 'Cartão'],
  routeToConsultant: true,
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function stringList(value: unknown, fallback: string[]): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const list = raw
    .map((entry) => String(entry).trim())
    .filter(Boolean)
    .slice(0, 10);
  return list.length > 0 ? list : [...fallback];
}

function parseProcessRuleType(value: unknown): ProcessRuleType {
  if (
    value === ProcessRuleType.STOCK_ALTERNATIVES ||
    value === ProcessRuleType.DISCOUNT_POLICY ||
    value === ProcessRuleType.CAMPAIGN
  ) {
    return value;
  }
  throw new ProcessRuleValidationError('Tipo de regra de processo inválido.');
}

function normalizeStockConfig(raw: unknown): StockAlternativesConfig {
  const c = asRecord(raw);
  const priorityInput = Array.isArray(c.priority)
    ? c.priority.filter((entry): entry is StockAlternativePriority =>
        STOCK_PRIORITIES.includes(entry as StockAlternativePriority),
      )
    : [];
  const priority = [...new Set(priorityInput)];
  return {
    maxAlternatives: numberIn(c.maxAlternatives, 2, 1, 5),
    priority: priority.length > 0 ? priority : [...STOCK_PRIORITIES],
    maxPriceDeltaPercent: numberIn(c.maxPriceDeltaPercent, 20, 0, 100),
    showQuantity: booleanOr(c.showQuantity, true),
    askPreference: booleanOr(c.askPreference, true),
  };
}

function normalizeDiscountConfig(raw: unknown): DiscountPolicyConfig {
  const c = asRecord(raw);
  return {
    maxExtraDiscountPercent: numberIn(c.maxExtraDiscountPercent, 0, 0, 100),
    paymentMethods: stringList(c.paymentMethods, ['Pix', 'Cartão']),
    routeToConsultant: booleanOr(c.routeToConsultant, true),
  };
}

function validCategory(value: unknown): ProductCategory | 'ANY' {
  if (value === 'ANY') return 'ANY';
  if (typeof value === 'string' && value in ProductCategory) {
    return value as ProductCategory;
  }
  return 'ANY';
}

function normalizeCampaignConfig(raw: unknown): CampaignConfig {
  const c = asRecord(raw);
  const offerProductId = typeof c.offerProductId === 'string' ? c.offerProductId.trim() : '';
  if (!offerProductId) {
    throw new ProcessRuleValidationError('Escolha o produto oferecido na campanha.');
  }
  let validUntil: string | null = null;
  if (typeof c.validUntil === 'string' && c.validUntil.trim() !== '') {
    const date = new Date(c.validUntil);
    if (Number.isNaN(date.getTime())) {
      throw new ProcessRuleValidationError('Data de validade da campanha inválida.');
    }
    validUntil = date.toISOString();
  }
  return {
    minQuantity: numberIn(c.minQuantity, 2, 1, 99),
    triggerCategory: validCategory(c.triggerCategory),
    offerProductId,
    offerPrice: numberIn(c.offerPrice, 0, 0, 1_000_000),
    isFree: booleanOr(c.isFree, false),
    validUntil,
  };
}

export function normalizeProcessRuleConfig(
  type: ProcessRuleType,
  raw: unknown,
): Prisma.InputJsonValue {
  if (type === ProcessRuleType.STOCK_ALTERNATIVES) {
    return normalizeStockConfig(raw) as unknown as Prisma.InputJsonValue;
  }
  if (type === ProcessRuleType.DISCOUNT_POLICY) {
    return normalizeDiscountConfig(raw) as unknown as Prisma.InputJsonValue;
  }
  return normalizeCampaignConfig(raw) as unknown as Prisma.InputJsonValue;
}

function stockConfig(rule: AIProcessRule): StockAlternativesConfig {
  return normalizeStockConfig(rule.config);
}
function discountConfig(rule: AIProcessRule): DiscountPolicyConfig {
  return normalizeDiscountConfig(rule.config);
}
function campaignConfig(rule: AIProcessRule): CampaignConfig {
  return normalizeCampaignConfig(rule.config);
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export interface ProcessRuleInput {
  type?: unknown;
  name?: unknown;
  description?: unknown;
  enabled?: unknown;
  priority?: unknown;
  config?: unknown;
}

function templateFor(type: ProcessRuleType): ProcessRuleTemplate {
  const found = PROCESS_RULE_TEMPLATES.find((template) => template.type === type);
  if (!found) throw new ProcessRuleValidationError('Tipo de regra de processo inválido.');
  return found;
}

export async function listProcessRules(storeId: string): Promise<AIProcessRule[]> {
  return prisma.aIProcessRule.findMany({
    where: { storeId },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function createProcessRule(
  storeId: string,
  input: ProcessRuleInput,
): Promise<AIProcessRule> {
  const type = parseProcessRuleType(input.type);
  const template = templateFor(type);
  const count = await prisma.aIProcessRule.count({ where: { storeId } });
  if (count >= 20) throw new ProcessRuleValidationError('Limite de 20 regras de processo por loja.');
  const name = String(input.name ?? template.defaultName).trim().slice(0, 120);
  if (!name) throw new ProcessRuleValidationError('Dê um nome para a regra.');
  const configInput = input.config === undefined ? template.defaultConfig : input.config;
  return prisma.aIProcessRule.create({
    data: {
      storeId,
      type,
      name,
      description:
        typeof input.description === 'string' && input.description.trim()
          ? input.description.trim().slice(0, 500)
          : template.description,
      enabled: booleanOr(input.enabled, true),
      priority: numberIn(input.priority, 100, 0, 999),
      config: normalizeProcessRuleConfig(type, configInput),
    },
  });
}

export async function updateProcessRule(
  storeId: string,
  id: string,
  input: ProcessRuleInput,
): Promise<AIProcessRule> {
  const existing = await prisma.aIProcessRule.findFirst({ where: { id, storeId } });
  if (!existing) throw new ProcessRuleValidationError('Regra de atendimento não encontrada.');
  const type = existing.type;
  const data: Prisma.AIProcessRuleUpdateInput = {};
  if (input.name !== undefined) {
    const name = String(input.name).trim().slice(0, 120);
    if (!name) throw new ProcessRuleValidationError('Dê um nome para a regra.');
    data.name = name;
  }
  if (input.description !== undefined) {
    data.description =
      typeof input.description === 'string' && input.description.trim()
        ? input.description.trim().slice(0, 500)
        : null;
  }
  if (input.enabled !== undefined) data.enabled = booleanOr(input.enabled, true);
  if (input.priority !== undefined) data.priority = numberIn(input.priority, existing.priority, 0, 999);
  if (input.config !== undefined) data.config = normalizeProcessRuleConfig(type, input.config);
  return prisma.aIProcessRule.update({ where: { id: existing.id }, data });
}

export async function deleteProcessRule(storeId: string, id: string): Promise<AIProcessRule> {
  const existing = await prisma.aIProcessRule.findFirst({ where: { id, storeId } });
  if (!existing) throw new ProcessRuleValidationError('Regra de atendimento não encontrada.');
  return prisma.aIProcessRule.delete({ where: { id: existing.id } });
}

/**
 * Cria as três regras recomendadas para uma loja que ainda não tem nenhuma.
 * Idempotente por loja: se já existe qualquer regra, não faz nada.
 */
export async function ensureDefaultProcessRules(storeId: string): Promise<AIProcessRule[]> {
  const existing = await listProcessRules(storeId);
  if (existing.length > 0) return existing;

  const products = await prisma.product.findMany({
    where: { storeId, active: true },
    orderBy: { createdAt: 'desc' },
  });
  const kit =
    products.find((product) => /kit organizadores/i.test(product.name)) ??
    products.find((product) => product.category === ProductCategory.ACESSORIOS) ??
    null;

  const created: AIProcessRule[] = [];
  created.push(
    await createProcessRule(storeId, {
      type: ProcessRuleType.STOCK_ALTERNATIVES,
      name: 'Estoque curto → alternativas',
      description: PROCESS_RULE_TEMPLATES[0].description,
      enabled: true,
      priority: 10,
      config: DEFAULT_STOCK_CONFIG,
    }),
  );
  created.push(
    await createProcessRule(storeId, {
      type: ProcessRuleType.DISCOUNT_POLICY,
      name: 'Desconto fora da política',
      description: PROCESS_RULE_TEMPLATES[1].description,
      enabled: true,
      priority: 20,
      config: DEFAULT_DISCOUNT_CONFIG,
    }),
  );
  if (kit) {
    created.push(
      await createProcessRule(storeId, {
        type: ProcessRuleType.CAMPAIGN,
        name: 'Campanha: 2 malas → Kit Organizadores',
        description: PROCESS_RULE_TEMPLATES[2].description,
        enabled: false,
        priority: 30,
        config: {
          minQuantity: 2,
          triggerCategory: ProductCategory.BORDO,
          offerProductId: kit.id,
          offerPrice: Number(kit.pixPrice ?? kit.price),
          isFree: false,
          validUntil: null,
        },
      }),
    );
  }
  return created;
}

// ---------------------------------------------------------------------------
// Catálogo: grupos, cores, aliases e interpretação de pedidos
// ---------------------------------------------------------------------------

interface ColorStock {
  family: string;
  label: string;
  /** null quando a linha tem várias cores e o estoque por cor é desconhecido. */
  stock: number | null;
}

interface ProductGroup {
  key: string;
  name: string;
  category: ProductCategory;
  price: number;
  pixPrice: number | null;
  totalStock: number;
  colors: Map<string, ColorStock>;
  aliases: string[];
}

interface ParsedRequest {
  groupKey: string;
  groupName: string;
  category: ProductCategory;
  quantity: number;
  colorFamily: string | null;
  colorLabel: string | null;
}

interface ParsedCategoryRequest {
  category: ProductCategory;
  quantity: number;
}

interface ParsedCatalogRequests {
  requests: ParsedRequest[];
  categoryRequests: ParsedCategoryRequest[];
}

interface AlternativeOffer {
  groupName: string;
  category: ProductCategory;
  colorFamily: string;
  colorLabel: string;
  stock: number;
  suggestedQuantity: number;
  price: number;
  pixPrice: number | null;
  kind: StockAlternativePriority;
}

interface StockPlan {
  ruleId: string;
  request: ParsedRequest;
  availableStock: number;
  reason: 'unavailable_color' | 'insufficient_quantity';
  alternatives: AlternativeOffer[];
}

interface DiscountDirective {
  ruleId: string;
  config: DiscountPolicyConfig;
}

interface CampaignOffer {
  ruleId: string;
  offerProductName: string;
  priceLabel: string;
  minQuantity: number;
  triggerCategory: ProductCategory | 'ANY';
  validUntil: string | null;
}

export interface ProcessContext {
  promptBlock: string | null;
  activeRules: Array<{ id: string; type: ProcessRuleType; name: string; priority: number }>;
  stockConfig: StockAlternativesConfig | null;
  stockPlans: StockPlan[];
  discount: DiscountDirective | null;
  campaign: CampaignOffer | null;
  requests: ParsedRequest[];
  categoryRequests: ParsedCategoryRequest[];
}

const COLOR_FAMILY_VARIANTS: Record<string, string[]> = {
  preto: ['preto', 'preta', 'pretos', 'pretas'],
  cafe: ['cafe', 'cafes'],
  azul: ['azul', 'azuis', 'azul marinho', 'azul-marinho'],
  cinza: ['cinza', 'cinzas'],
  prata: ['prata', 'pratas'],
  amarelo: ['amarelo', 'amarela', 'amarelos', 'amarelas'],
  laranja: ['laranja', 'laranjas'],
  vinho: ['vinho', 'vinhos'],
  vermelho: ['vermelho', 'vermelha', 'vermelhos', 'vermelhas'],
  rosa: ['rosa', 'rosas', 'rosa bebe', 'rosa pink', 'rosa-bebe', 'rosa-pink'],
  lilas: ['lilas'],
  verde: ['verde', 'verdes'],
};

const COLOR_FAMILY_LABELS: Record<string, string> = {
  preto: 'Preto',
  cafe: 'Café',
  azul: 'Azul',
  cinza: 'Cinza',
  prata: 'Prata',
  amarelo: 'Amarelo',
  laranja: 'Laranja',
  vinho: 'Vinho',
  vermelho: 'Vermelho',
  rosa: 'Rosa',
  lilas: 'Lilás',
  verde: 'Verde',
};

const MODEL_STOPWORDS = new Set([
  'mala',
  'malas',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'bordo',
  '10kg',
  '10',
  'kg',
  'redtec',
  'abs',
  'polipropileno',
  'com',
  'segredo',
  'para',
  'viagem',
  'kit',
  '6',
  'pecas',
  'sem',
  'passar',
  'bagagem',
]);

function fold(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function colorFamilyOf(label: string): string {
  const folded = fold(label);
  if (!folded) return '';
  if (folded.includes('azul')) return 'azul';
  if (folded.includes('rosa')) return 'rosa';
  if (folded.includes('cafe')) return 'cafe';
  if (folded.includes('preto')) return 'preto';
  if (folded.includes('vermelh')) return 'vermelho';
  if (folded.includes('amarel')) return 'amarelo';
  if (folded.includes('laranj')) return 'laranja';
  if (folded.includes('vinho')) return 'vinho';
  if (folded.includes('cinza')) return 'cinza';
  if (folded.includes('prata')) return 'prata';
  if (folded.includes('lilas')) return 'lilas';
  if (folded.includes('verde')) return 'verde';
  return folded.split(' ')[0] || '';
}

const COLOR_VARIANT_ENTRIES = Object.entries(COLOR_FAMILY_VARIANTS)
  .flatMap(([family, variants]) => variants.map((variant) => ({ family, variant })))
  .sort((a, b) => b.variant.length - a.variant.length);

function findColorFamily(text: string): string | null {
  const normalized = fold(text);
  for (const entry of COLOR_VARIANT_ENTRIES) {
    const pattern = new RegExp(`(?:^|\\s)${entry.variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
    if (pattern.test(normalized)) return entry.family;
  }
  return null;
}

function collectModelAliases(name: string): string[] {
  const tokens = fold(name)
    .split(' ')
    .filter((token) => token.length >= 3 && !MODEL_STOPWORDS.has(token) && !/^\d+$/.test(token));
  return [...new Set(tokens)];
}

function buildProductGroups(products: Product[]): {
  groups: ProductGroup[];
  aliasMap: Map<string, ProductGroup>;
} {
  const byName = new Map<string, ProductGroup>();
  for (const product of products) {
    if (!product.active) continue;
    const key = fold(product.name) || product.id;
    let group = byName.get(key);
    if (!group) {
      group = {
        key,
        name: product.name,
        category: product.category,
        price: Number(product.price),
        pixPrice: product.pixPrice === null ? null : Number(product.pixPrice),
        totalStock: 0,
        colors: new Map(),
        aliases: collectModelAliases(product.name),
      };
      byName.set(key, group);
    }
    group.totalStock += Math.max(0, product.stock);
    const colorLabels = [
      ...new Set((product.colors ?? []).map((color) => String(color).trim()).filter(Boolean)),
    ];
    if (colorLabels.length === 1) {
      const label = colorLabels[0];
      const family = colorFamilyOf(label);
      if (!family) continue;
      const current = group.colors.get(family);
      if (current) {
        current.stock = current.stock === null ? null : current.stock + Math.max(0, product.stock);
      } else {
        group.colors.set(family, { family, label, stock: Math.max(0, product.stock) });
      }
    } else if (colorLabels.length > 1) {
      for (const label of colorLabels) {
        const family = colorFamilyOf(label);
        if (!family) continue;
        const current = group.colors.get(family);
        if (current) current.stock = null;
        else group.colors.set(family, { family, label, stock: null });
      }
    }
  }

  const groups = [...byName.values()];
  const aliasCandidates = new Map<string, ProductGroup[]>();
  for (const group of groups) {
    for (const alias of group.aliases) {
      const list = aliasCandidates.get(alias) ?? [];
      list.push(group);
      aliasCandidates.set(alias, list);
    }
  }
  const aliasMap = new Map<string, ProductGroup>();
  for (const [alias, list] of aliasCandidates) {
    if (list.length === 1) aliasMap.set(alias, list[0]);
  }
  return { groups, aliasMap };
}

function findModelInText(text: string, aliasMap: Map<string, ProductGroup>): ProductGroup | null {
  const normalized = ` ${fold(text)} `;
  const aliases = [...aliasMap.keys()].sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    if (normalized.includes(` ${alias} `)) {
      const group = aliasMap.get(alias);
      if (group) return group;
    }
  }
  return null;
}

function cleanQuantityText(text: string): string {
  return text
    .replace(/R\$\s*\d[\d.,]*/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|cm|mm|%|reais)\b/gi, ' ')
    .replace(/\b\d+\s*x\s*\d+(?:\s*x\s*\d+)?\b/gi, ' ');
}

function extractQuantity(text: string): number {
  const cleaned = cleanQuantityText(text);
  const digits = /\b(\d{1,3})\b/.exec(cleaned);
  if (digits) return Math.min(99, Math.max(1, Number(digits[1])));
  const words: Array<[RegExp, number]> = [
    [/\b(dois|duas)\b/, 2],
    [/\b(tres)\b/, 3],
    [/\b(quatro)\b/, 4],
    [/\b(cinco)\b/, 5],
    [/\b(seis)\b/, 6],
  ];
  for (const [pattern, quantity] of words) {
    if (pattern.test(fold(cleaned))) return quantity;
  }
  return 1;
}

function detectCategory(text: string): ProductCategory | null {
  const normalized = fold(text);
  if (/\bmalas?\b/.test(normalized)) return ProductCategory.BORDO;
  if (/\bbolsas?\b/.test(normalized)) return ProductCategory.MOCHILA;
  if (/\bfrasqueiras?\b/.test(normalized)) return ProductCategory.FRASQUEIRA;
  if (/\b(cadeado|capa|kit|organizadores?|acessorios?|rolo|tuff)\b/.test(normalized)) {
    return ProductCategory.ACESSORIOS;
  }
  return null;
}

function splitSegments(message: string): string[] {
  return cleanQuantityText(message)
    .split(/\s*(?:,|;|\n|\+|\be\b)\s*/i)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function parseCatalogRequests(
  message: string,
  aliasMap: Map<string, ProductGroup>,
): ParsedCatalogRequests {
  const requests: ParsedRequest[] = [];
  const categoryRequests: ParsedCategoryRequest[] = [];
  for (const segment of splitSegments(message)) {
    const quantity = extractQuantity(segment);
    const group = findModelInText(segment, aliasMap);
    if (group) {
      const colorFamily = findColorFamily(segment);
      const colorLabel = colorFamily
        ? (group.colors.get(colorFamily)?.label ?? COLOR_FAMILY_LABELS[colorFamily] ?? colorFamily)
        : null;
      requests.push({
        groupKey: group.key,
        groupName: group.name,
        category: group.category,
        quantity,
        colorFamily,
        colorLabel,
      });
      continue;
    }
    const category = detectCategory(segment);
    if (category && quantity > 0) categoryRequests.push({ category, quantity });
  }
  return { requests, categoryRequests };
}

// ---------------------------------------------------------------------------
// Motor de regras
// ---------------------------------------------------------------------------

function findGroup(groups: ProductGroup[], key: string): ProductGroup | null {
  return groups.find((group) => group.key === key) ?? null;
}

function makeAlternative(
  group: ProductGroup,
  color: ColorStock,
  quantity: number,
  kind: StockAlternativePriority,
): AlternativeOffer | null {
  if (color.stock === null || color.stock <= 0) return null;
  return {
    groupName: group.name,
    category: group.category,
    colorFamily: color.family,
    colorLabel: color.label,
    stock: color.stock,
    suggestedQuantity: Math.min(color.stock, quantity),
    price: group.price,
    pixPrice: group.pixPrice,
    kind,
  };
}

function buildStockPlans(
  requests: ParsedRequest[],
  groups: ProductGroup[],
  config: StockAlternativesConfig,
): StockPlan[] {
  const plans: StockPlan[] = [];
  for (const request of requests) {
    const group = findGroup(groups, request.groupKey);
    if (!group) continue;
    const colorInfo = request.colorFamily ? group.colors.get(request.colorFamily) : null;
    if (request.colorFamily && colorInfo?.stock === null) continue;
    const availableStock = request.colorFamily ? (colorInfo?.stock ?? 0) : group.totalStock;
    if (request.colorFamily && !colorInfo) {
      // cor não existe no grupo
    } else if (availableStock >= request.quantity) {
      continue;
    }

    const reason: StockPlan['reason'] =
      request.colorFamily && !colorInfo ? 'unavailable_color' : 'insufficient_quantity';
    const alternatives: AlternativeOffer[] = [];
    const seen = new Set<string>();
    const add = (offer: AlternativeOffer | null) => {
      if (!offer || alternatives.length >= config.maxAlternatives) return;
      const key = `${offer.groupName}::${offer.colorFamily}`;
      if (seen.has(key)) return;
      if (offer.groupName === request.groupName && offer.colorFamily === request.colorFamily) return;
      seen.add(key);
      alternatives.push(offer);
    };

    const ordered = config.priority;
    for (const criterion of ordered) {
      if (alternatives.length >= config.maxAlternatives) break;
      if (criterion === 'same_model_other_color') {
        const colors = [...group.colors.values()]
          .filter((color) => color.family !== request.colorFamily && color.stock !== null && color.stock > 0)
          .sort((a, b) => (b.stock ?? 0) - (a.stock ?? 0));
        for (const color of colors) add(makeAlternative(group, color, request.quantity, criterion));
      } else if (criterion === 'same_color_other_model' && request.colorFamily) {
        const otherGroups = groups
          .filter((candidate) => candidate.category === group.category && candidate.key !== group.key)
          .map((candidate) => {
            const color = candidate.colors.get(request.colorFamily as string);
            if (!color || color.stock === null || color.stock <= 0) return null;
            return makeAlternative(candidate, color, request.quantity, criterion);
          })
          .filter((offer): offer is AlternativeOffer => Boolean(offer))
          .sort((a, b) => Math.abs(a.price - group.price) - Math.abs(b.price - group.price));
        for (const offer of otherGroups) add(offer);
      } else if (criterion === 'similar_price') {
        const otherGroups = groups
          .filter((candidate) => candidate.category === group.category && candidate.key !== group.key)
          .map((candidate) => {
            const priceDelta =
              group.price > 0 ? (Math.abs(candidate.price - group.price) / group.price) * 100 : 0;
            if (priceDelta > config.maxPriceDeltaPercent) return null;
            const preferred =
              (request.colorFamily ? candidate.colors.get(request.colorFamily) : null) ??
              [...candidate.colors.values()].find((color) => color.stock !== null && color.stock > 0) ??
              null;
            if (!preferred) return null;
            return makeAlternative(candidate, preferred, request.quantity, criterion);
          })
          .filter((offer): offer is AlternativeOffer => Boolean(offer))
          .sort((a, b) => Math.abs(a.price - group.price) - Math.abs(b.price - group.price));
        for (const offer of otherGroups) add(offer);
      }
    }

    plans.push({
      ruleId: '',
      request,
      availableStock: availableStock ?? 0,
      reason,
      alternatives,
    });
  }
  return plans;
}

function buildDiscountDirective(rule: AIProcessRule): DiscountDirective {
  return { ruleId: rule.id, config: discountConfig(rule) };
}

function buildCampaignOffer(
  rule: AIProcessRule,
  parsed: ParsedCatalogRequests,
  products: Product[],
): CampaignOffer | null {
  const config = campaignConfig(rule);
  if (config.validUntil && new Date(config.validUntil).getTime() < Date.now()) return null;
  const offerProduct = products.find(
    (product) => product.id === config.offerProductId && product.active,
  );
  if (!offerProduct) return null;
  const relevantRequests = parsed.requests.filter(
    (request) => config.triggerCategory === 'ANY' || request.category === config.triggerCategory,
  );
  const relevantCategoryRequests = parsed.categoryRequests.filter(
    (request) => config.triggerCategory === 'ANY' || request.category === config.triggerCategory,
  );
  const totalQuantity =
    relevantRequests.reduce((sum, request) => sum + request.quantity, 0) +
    relevantCategoryRequests.reduce((sum, request) => sum + request.quantity, 0);
  if (totalQuantity < config.minQuantity) return null;
  return {
    ruleId: rule.id,
    offerProductName: offerProduct.name,
    priceLabel: config.isFree
      ? 'grátis'
      : `R$ ${config.offerPrice.toFixed(2).replace('.', ',')}`,
    minQuantity: config.minQuantity,
    triggerCategory: config.triggerCategory,
    validUntil: config.validUntil,
  };
}

function buildPromptBlock(input: {
  stockRule: AIProcessRule | null;
  stockPlans: StockPlan[];
  stockConfig: StockAlternativesConfig | null;
  discount: DiscountDirective | null;
  campaign: CampaignOffer | null;
}): string | null {
  const lines: string[] = [];
  if (input.stockRule && input.stockConfig) {
    const config = input.stockConfig;
    lines.push('### Estoque curto — oferecer alternativas');
    lines.push(
      `Quando o cliente pedir produto/cor/quantidade indisponível, informe o que realmente existe e ofereça até ${config.maxAlternatives} alternativa(s) próxima(s) com estoque. Nunca ofereça item esgotado. NUNCA repita a quantidade pedida como se fosse estoque: use o estoque real informado abaixo.`,
    );
    for (const plan of input.stockPlans) {
      const requestedColor = plan.request.colorLabel
        ? ` (${plan.request.colorLabel})`
        : '';
      const status =
        plan.reason === 'unavailable_color'
          ? `a cor ${plan.request.colorLabel ?? 'pedida'} não existe`
          : `só há ${plan.availableStock} disponível(is)`;
      lines.push(
        `- Pedido detectado: ${plan.request.quantity}x ${plan.request.groupName}${requestedColor} — ${status}.`,
      );
      if (plan.alternatives.length > 0) {
        const alternatives = plan.alternatives
          .map(
            (alternative) =>
              `${alternative.suggestedQuantity}x ${alternative.groupName} em ${alternative.colorLabel} (${alternative.stock} em estoque)`,
          )
          .join('; ');
        lines.push(`  Alternativas próximas: ${alternatives}.`);
      } else {
        lines.push('  Nenhuma alternativa próxima com estoque; ofereça encaminhar para a consultora.');
      }
    }
  }
  if (input.discount) {
    const config = input.discount.config;
    lines.push('### Desconto e pagamento');
    lines.push(
      `Desconto adicional além do preço cadastrado: no máximo ${config.maxExtraDiscountPercent}%. O preço Pix cadastrado já inclui o desconto; não aplique desconto duas vezes.`,
    );
    lines.push(`Formas de pagamento válidas: ${config.paymentMethods.join(', ')}.`);
    if (config.maxExtraDiscountPercent <= 0) {
      lines.push('Se o cliente pedir desconto adicional, não confirme e explique que não é possível aplicar além do valor cadastrado.');
    }
    if (config.routeToConsultant) {
      lines.push('Quando o pedido fugir dessa política, encaminhe para a consultora.');
    }
  }
  if (input.campaign) {
    const campaign = input.campaign;
    lines.push('### Campanha / combo');
    lines.push(
      `Cliente pediu ${campaign.minQuantity}+ itens da categoria ${campaign.triggerCategory}. Ofereça uma vez: ${campaign.offerProductName} por ${campaign.priceLabel}.`,
    );
    if (campaign.validUntil) {
      lines.push(`Vigência: ${new Date(campaign.validUntil).toLocaleDateString('pt-BR')}. Não ofereça se fora da vigência.`);
    }
  }
  if (lines.length === 0) return null;
  return [
    '## REGRAS DE PROCESSO ATIVAS (obrigatórias — siga os fatos abaixo; não invente)',
    ...lines,
  ].join('\n');
}

export async function buildProcessContext(input: {
  storeId: string;
  userMessage: string;
  products: Product[];
}): Promise<ProcessContext> {
  const rules = await prisma.aIProcessRule.findMany({
    where: { storeId: input.storeId, enabled: true },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
  });
  const { groups, aliasMap } = buildProductGroups(input.products);
  const parsed = parseCatalogRequests(input.userMessage, aliasMap);
  const stockRule = rules.find((rule) => rule.type === ProcessRuleType.STOCK_ALTERNATIVES) ?? null;
  const discountRule = rules.find((rule) => rule.type === ProcessRuleType.DISCOUNT_POLICY) ?? null;
  const campaignRule = rules.find((rule) => rule.type === ProcessRuleType.CAMPAIGN) ?? null;
  const stockCfg = stockRule ? stockConfig(stockRule) : null;
  const stockPlans = stockRule && stockCfg ? buildStockPlans(parsed.requests, groups, stockCfg) : [];
  if (stockRule) for (const plan of stockPlans) plan.ruleId = stockRule.id;
  const discount = discountRule ? buildDiscountDirective(discountRule) : null;
  const campaign = campaignRule ? buildCampaignOffer(campaignRule, parsed, input.products) : null;
  const promptBlock = buildPromptBlock({
    stockRule,
    stockPlans,
    stockConfig: stockCfg,
    discount,
    campaign,
  });

  return {
    promptBlock,
    activeRules: rules.map((rule) => ({
      id: rule.id,
      type: rule.type,
      name: rule.name,
      priority: rule.priority,
    })),
    stockConfig: stockCfg,
    stockPlans,
    discount,
    campaign,
    requests: parsed.requests,
    categoryRequests: parsed.categoryRequests,
  };
}

function responseMentionsAlternative(response: string, alternative: AlternativeOffer): boolean {
  const normalized = ` ${fold(response)} `;
  const aliases = collectModelAliases(alternative.groupName);
  const hasGroup =
    normalized.includes(` ${fold(alternative.groupName)} `) ||
    aliases.some((alias) => normalized.includes(` ${alias} `));
  const colorLabels = new Set([
    ...(COLOR_FAMILY_VARIANTS[alternative.colorFamily] ?? []),
    fold(alternative.colorLabel),
  ]);
  const hasColor = [...colorLabels].some(
    (variant) => variant && normalized.includes(` ${variant} `),
  );
  return hasGroup && hasColor;
}

function friendlyGroupName(name: string): string {
  return name
    .replace(/^Mala de Bordo 10kg\s+/i, '')
    .replace(/\s+RedTec\s*\(ABS\)/i, '')
    .replace(/\s+\(Polipropileno\)/i, '')
    .trim();
}

/**
 * Resposta factual de último recurso quando o modelo viola o estoque mesmo com
 * o bloco de processo no prompt. Usa apenas fatos do motor (não chama a IA) para
 * não entregar o fallback genérico nem perder as alternativas.
 */
export function buildProcessFallback(context: ProcessContext): string | null {
  if (!context.stockConfig || context.stockPlans.length === 0) return null;
  const sentences: string[] = [];
  for (const plan of context.stockPlans) {
    const name = friendlyGroupName(plan.request.groupName);
    const color = plan.request.colorLabel ? ` na cor ${plan.request.colorLabel}` : '';
    if (plan.reason === 'unavailable_color') {
      sentences.push(`Não temos ${name}${color}`);
    } else {
      const quantity = plan.availableStock;
      const suffix = quantity === 1 ? '' : ' disponíveis';
      sentences.push(
        context.stockConfig.showQuantity
          ? `Temos ${quantity} ${name}${color}${suffix}`
          : `Temos ${name}${color}`,
      );
    }
    if (plan.alternatives.length > 0) {
      const offers = plan.alternatives
        .slice(0, 2)
        .map((alternative) => {
          const alternativeName = friendlyGroupName(alternative.groupName);
          return `${context.stockConfig?.showQuantity ? `${alternative.suggestedQuantity} ` : ''}${alternativeName} em ${alternative.colorLabel}`;
        })
        .join(' e ');
      sentences.push(`Também temos ${offers}`);
    }
  }
  if (sentences.length === 0) return null;
  let text = sentences.join('. ');
  if (context.stockConfig.askPreference) text += '. Quer que eu te mostre?';
  return text;
}

function formatGuardAlternative(alternative: AlternativeOffer, request: ParsedRequest, showQuantity: boolean): string {
  const qty = showQuantity ? `${alternative.suggestedQuantity} ` : '';
  if (alternative.groupName === request.groupName) {
    return `${qty}em ${alternative.colorLabel}`;
  }
  return `${qty}${alternative.groupName} em ${alternative.colorLabel}`;
}

/**
 * Garantia determinística de que a IA incluiu ao menos uma alternativa próxima
 * quando o motor detectou falta de estoque/cor. Se a resposta já menciona uma
 * cor alternativa, não mexe; caso contrário, acrescenta uma frase factual.
 */
export function applyProcessGuard(
  responseText: string,
  context: ProcessContext,
): { text: string; appended: boolean } {
  if (!context.stockConfig || context.stockPlans.length === 0) {
    return { text: responseText, appended: false };
  }
  const additions: string[] = [];
  for (const plan of context.stockPlans) {
    if (plan.alternatives.length === 0) continue;
    const covered = plan.alternatives.some((alternative) =>
      responseMentionsAlternative(responseText, alternative),
    );
    if (covered) continue;
    const phrases = plan.alternatives
      .slice(0, 2)
      .map((alternative) =>
        formatGuardAlternative(alternative, plan.request, context.stockConfig?.showQuantity !== false),
      );
    additions.push(`Também temos ${phrases.join(' e ')}.`);
  }
  if (additions.length === 0) return { text: responseText, appended: false };
  let text = `${responseText.trim()} ${additions.join(' ')}`;
  if (context.stockConfig.askPreference && !/[?？]/.test(text)) {
    text += ' Quer que eu te mostre?';
  }
  return { text, appended: true };
}

export async function simulateProcessRules(input: {
  storeId: string;
  userMessage: string;
}): Promise<ProcessContext> {
  const products = await prisma.product.findMany({
    where: { storeId: input.storeId, active: true },
    orderBy: { createdAt: 'desc' },
  });
  return buildProcessContext({
    storeId: input.storeId,
    userMessage: input.userMessage,
    products,
  });
}
