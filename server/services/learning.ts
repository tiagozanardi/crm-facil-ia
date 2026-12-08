/**
 * Aprendizado da IA — playbook global da loja (fatias A e B).
 *
 * Duas entradas alimentam este playbook:
 *
 *  1. **Manual** (`POST /api/learnings`): o lojista cadastra uma regra/estilo/CTA direto na tela
 *     "Aprendizados da IA". Nasce `ACTIVE`.
 *  2. **Feedback no chat** (`POST /api/learnings/feedback`): 👍 "usar sempre" cria um `FAQ`;
 *     ✏️ "corrigir" cria uma `CORRECTION` (e, se o lojista escrever uma regra, também uma `RULE`).
 *     Nasce `ACTIVE` e marca `messages.isLearned`.
 *
 * Diferente de `lead_memories` (por lead) e de `ai_knowledge` (FAQ legado), o playbook vale para
 * **todas** as conversas da loja. O prompt recebe os itens ordenados por prioridade
 * (`CORRECTION → RULE → OBJECTION → CTA → FAQ → STYLE`) dentro de um orçamento de tokens.
 *
 * Regras de segurança:
 *  - `dedupeKey` normalizado (kind + título + conteúdo) + unique `(storeId, dedupeKey)` evitam
 *    duplicatas quando o mesmo feedback chega duas vezes. O texto novo vence o antigo.
 *  - Tudo filtrado por `storeId` (multi-tenant) e apagar a loja apaga o playbook em cascata.
 *  - Nenhuma conversa bruta é guardada: o feedback persiste apenas o texto da resposta e a
 *    pergunta imediatamente anterior (contexto), com limites de tamanho.
 *  - Seleção por orçamento é uma função pura (`selectPlaybook`), testável sem banco.
 */

import { createHash } from 'node:crypto';
import {
  LearningKind,
  LearningSource,
  LearningStatus,
  MessageSender,
  type AILearning,
} from '@prisma/client';
import { prisma } from '../db.js';

/** Orçamento de tokens do bloco "PLAYBOOK DA LOJA" no system prompt (padrão 3000). */
export const PLAYBOOK_TOKEN_BUDGET = Number(process.env.PLAYBOOK_TOKEN_BUDGET || 3000) || 3000;
/** Limite de itens ativos por tipo (o excedente deve ser arquivado pelo lojista). */
export const MAX_ACTIVE_ITEMS_PER_KIND = 60;
/** Teto de itens no bloco (mesmo que o orçamento permita mais). */
export const MAX_PLAYBOOK_ITEMS = 40;
/** Quantos itens ATIVOS a consulta do prompt carrega no máximo. */
const PLAYBOOK_QUERY_LIMIT = 400;

export const MAX_TITLE_CHARS = 120;
export const MAX_CONTENT_CHARS = 2000;
export const MAX_EXAMPLE_CHARS = 1200;
const MAX_FEEDBACK_ANSWER_CHARS = 1200;
const MAX_CORRECTION_CHARS = 1000;
const MAX_RULE_CHARS = 500;
const MAX_NOTE_CHARS = 300;
const MAX_QUESTION_CHARS = 600;
const CHARS_PER_TOKEN = 4;
/** Custo fixo por item (prefixo "- ", exemplo, separadores) na estimativa de tokens. */
const ITEM_OVERHEAD_CHARS = 40;

/** Ordem de prioridade do playbook no prompt. */
export const PLAYBOOK_PRIORITY: readonly LearningKind[] = [
  LearningKind.CORRECTION,
  LearningKind.RULE,
  LearningKind.OBJECTION,
  LearningKind.CTA,
  LearningKind.FAQ,
  LearningKind.STYLE,
];

/** Títulos das seções do bloco no prompt (a ordem segue `PLAYBOOK_PRIORITY`). */
const KIND_SECTION_TITLES: Record<LearningKind, string> = {
  [LearningKind.CORRECTION]: 'Correções (não repita estes erros)',
  [LearningKind.RULE]: 'Regras do negócio',
  [LearningKind.OBJECTION]: 'Como tratar objeções',
  [LearningKind.CTA]: 'Chamadas para ação',
  [LearningKind.FAQ]: 'Perguntas frequentes',
  [LearningKind.STYLE]: 'Jeito de falar',
};

/** Rótulos curtos usados na tela "Aprendizados da IA". */
export const KIND_LABELS: Record<LearningKind, string> = {
  [LearningKind.CORRECTION]: 'Correções',
  [LearningKind.RULE]: 'Regras do negócio',
  [LearningKind.OBJECTION]: 'Objeções',
  [LearningKind.CTA]: 'CTAs',
  [LearningKind.FAQ]: 'Perguntas frequentes',
  [LearningKind.STYLE]: 'Jeito de falar',
};

export class LearningValidationError extends Error {
  statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'LearningValidationError';
  }
}

function invalid(message: string): never {
  throw new LearningValidationError(message);
}

// ------------------------------------------------------------
// Normalização e dedupe
// ------------------------------------------------------------

/** Texto comparável: minúsculo, sem acentos, sem pontuação e com espaços colapsados. */
export function normalizeForDedupe(value: string): string {
  return (value ?? '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Chave de dedupe estável. Inclui o `kind` para o mesmo texto poder existir como regra e como
 * FAQ sem que um sobrescreva o outro. SHA-256 em hex (64 caracteres).
 */
export function computeDedupeKey(
  kind: LearningKind,
  title: string,
  content: string,
): string {
  const normalized = `${kind}|${normalizeForDedupe(title)}|${normalizeForDedupe(content)}`;
  return createHash('sha256').update(normalized).digest('hex');
}

/** Limpa espaços e corta no limite. Devolve `''` quando não sobra nada. */
export function sanitizeText(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, maxChars);
}

/** Sanitiza preservando quebras de linha (textos de exemplo e correção). */
function sanitizeMultiline(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .slice(0, maxChars);
}

// ------------------------------------------------------------
// Conversão API <-> Prisma (a API expõe minúsculo, como os outros enums)
// ------------------------------------------------------------

export type LearningKindApi = 'rule' | 'style' | 'cta' | 'faq' | 'correction' | 'objection';
export type LearningStatusApi = 'pending' | 'active' | 'archived';
export type LearningSourceApi = 'upload' | 'feedback' | 'manual';

export function fromApiKind(raw: unknown): LearningKind | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  return (Object.values(LearningKind) as string[]).includes(value)
    ? (value as LearningKind)
    : null;
}

export function fromApiStatus(raw: unknown): LearningStatus | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  return (Object.values(LearningStatus) as string[]).includes(value)
    ? (value as LearningStatus)
    : null;
}

export function fromApiSource(raw: unknown): LearningSource | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  return (Object.values(LearningSource) as string[]).includes(value)
    ? (value as LearningSource)
    : null;
}

export function toApiKind(kind: LearningKind): LearningKindApi {
  return kind.toLowerCase() as LearningKindApi;
}

export function toApiStatus(status: LearningStatus): LearningStatusApi {
  return status.toLowerCase() as LearningStatusApi;
}

export function toApiSource(source: LearningSource): LearningSourceApi {
  return source.toLowerCase() as LearningSourceApi;
}

// ------------------------------------------------------------
// Seleção por prioridade e orçamento (função pura)
// ------------------------------------------------------------

export interface PlaybookCandidate {
  id: string;
  kind: LearningKind;
  title: string;
  content: string;
  example?: string | null;
  /** Quando informado, só `ACTIVE` entra (linhas já filtradas pelo banco podem omitir). */
  status?: LearningStatus;
  createdAt?: Date;
  useCount?: number;
}

export interface PlaybookSelection {
  items: PlaybookCandidate[];
  /** Estimativa de tokens do bloco inteiro (itens + cabeçalho). */
  tokensEstimate: number;
  usedIds: string[];
  /** Quantos itens elegíveis ficaram fora por orçamento/teto. */
  omitted: number;
}

/** Estimativa barata (~4 caracteres por token) do custo de um item no prompt. */
export function estimatePlaybookItemTokens(item: {
  title: string;
  content: string;
  example?: string | null;
}): number {
  const chars =
    (item.title?.length ?? 0) + (item.content?.length ?? 0) + (item.example?.length ?? 0);
  return Math.ceil((chars + ITEM_OVERHEAD_CHARS) / CHARS_PER_TOKEN);
}

/** Cabeçalho e instruções do bloco (também contam no orçamento). */
const PLAYBOOK_HEADER = [
  '## PLAYBOOK DA LOJA (aprendizado do lojista)',
  'Regras do negócio têm prioridade sobre o estilo. Nunca contradiga o catálogo nem estas regras. Se a conversa recente contradisser algo abaixo, confirme com o cliente em vez de inventar.',
];

export function estimatePlaybookHeaderTokens(): number {
  return Math.ceil(PLAYBOOK_HEADER.join('\n').length / CHARS_PER_TOKEN) + 4;
}

function timeOf(candidate: PlaybookCandidate): number {
  return candidate.createdAt ? candidate.createdAt.getTime() : 0;
}

/**
 * Seleciona os itens que entram no prompt:
 *  1. por prioridade de tipo (CORRECTION → RULE → OBJECTION → CTA → FAQ → STYLE);
 *  2. dentro do tipo, os mais recentes primeiro;
 *  3. respeitando o orçamento de tokens e o teto de itens.
 *
 * Item que não cabe é pulado (os menores seguintes ainda podem caber) e entra em `omitted`.
 */
export function selectPlaybook(
  candidates: readonly PlaybookCandidate[],
  options: { budget?: number; maxItems?: number } = {},
): PlaybookSelection {
  const budget =
    Number.isFinite(options.budget) && (options.budget ?? 0) > 0
      ? Math.floor(options.budget as number)
      : PLAYBOOK_TOKEN_BUDGET;
  const maxItems =
    Number.isFinite(options.maxItems) && (options.maxItems ?? 0) > 0
      ? Math.floor(options.maxItems as number)
      : MAX_PLAYBOOK_ITEMS;

  const byKind = new Map<LearningKind, PlaybookCandidate[]>();
  for (const candidate of candidates ?? []) {
    if (!candidate || !candidate.id) continue;
    if (candidate.status && candidate.status !== LearningStatus.ACTIVE) continue;
    if (!PLAYBOOK_PRIORITY.includes(candidate.kind)) continue;
    if (!candidate.title?.trim() || !candidate.content?.trim()) continue;

    const group = byKind.get(candidate.kind) ?? [];
    group.push(candidate);
    byKind.set(candidate.kind, group);
  }

  for (const group of byKind.values()) {
    group.sort((a, b) => timeOf(b) - timeOf(a) || b.id.localeCompare(a.id));
  }

  const eligibleCount = [...byKind.values()].reduce(
    (total, group) => total + Math.min(group.length, MAX_ACTIVE_ITEMS_PER_KIND),
    0,
  );

  const items: PlaybookCandidate[] = [];
  const usedIds: string[] = [];
  let tokens = estimatePlaybookHeaderTokens();

  for (const kind of PLAYBOOK_PRIORITY) {
    if (items.length >= maxItems) break;
    const group = byKind.get(kind) ?? [];

    for (const candidate of group.slice(0, MAX_ACTIVE_ITEMS_PER_KIND)) {
      if (items.length >= maxItems) break;

      const cost = estimatePlaybookItemTokens(candidate);
      if (tokens + cost > budget) continue;

      items.push(candidate);
      usedIds.push(candidate.id);
      tokens += cost;
    }
  }

  return {
    items,
    tokensEstimate: items.length > 0 ? tokens : 0,
    usedIds,
    omitted: Math.max(eligibleCount - items.length, 0),
  };
}

/** Bloco injetado no prompt. `null` quando não há nenhum aprendizado ativo. */
export function buildPlaybookBlock(selection: PlaybookSelection | null): string | null {
  if (!selection || selection.items.length === 0) return null;

  const lines = [...PLAYBOOK_HEADER];
  for (const kind of PLAYBOOK_PRIORITY) {
    const group = selection.items.filter((item) => item.kind === kind);
    if (group.length === 0) continue;

    lines.push(`### ${KIND_SECTION_TITLES[kind]}`);
    for (const item of group) {
      lines.push(`- ${item.title.trim()}: ${item.content.trim()}`);
      if (item.example?.trim()) {
        lines.push(`  Exemplo real: ${item.example.trim()}`);
      }
    }
  }

  return lines.join('\n');
}

// ------------------------------------------------------------
// Leitura/uso do playbook pela geração
// ------------------------------------------------------------

/** Carrega os aprendizados ativos da loja e seleciona o que cabe no prompt. */
export async function loadActivePlaybook(storeId: string): Promise<PlaybookSelection> {
  const rows = await prisma.aILearning.findMany({
    where: { storeId, status: LearningStatus.ACTIVE },
    orderBy: { createdAt: 'desc' },
    take: PLAYBOOK_QUERY_LIMIT,
    select: {
      id: true,
      kind: true,
      title: true,
      content: true,
      example: true,
      createdAt: true,
    },
  });

  return selectPlaybook(rows);
}

/**
 * Incrementa `useCount`/`lastUsedAt` dos itens que entraram no prompt. Assíncrono e silencioso:
 * métrica não pode derrubar a resposta ao cliente.
 */
export function trackPlaybookUsage(storeId: string, ids: readonly string[]): void {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 20);
  if (unique.length === 0) return;

  prisma.aILearning
    .updateMany({
      where: { storeId, id: { in: unique } },
      data: { useCount: { increment: 1 }, lastUsedAt: new Date() },
    })
    .catch(() => {});
}

// ------------------------------------------------------------
// Validação e CRUD
// ------------------------------------------------------------

export interface LearningFields {
  kind: LearningKind;
  title: string;
  content: string;
  example: string | null;
}

export function validateLearningFields(input: {
  kind?: unknown;
  title?: unknown;
  content?: unknown;
  example?: unknown;
}): LearningFields {
  const kind = fromApiKind(input.kind);
  if (!kind) {
    invalid(`Tipo de aprendizado inválido. Use: ${Object.values(LearningKind).join(', ')}.`);
  }

  const title = sanitizeText(input.title, MAX_TITLE_CHARS);
  if (!title) invalid('Campo "title" é obrigatório (até 120 caracteres).');

  const content = sanitizeMultiline(input.content, MAX_CONTENT_CHARS);
  if (!content) invalid('Campo "content" é obrigatório (até 2000 caracteres).');

  const example = sanitizeMultiline(input.example, MAX_EXAMPLE_CHARS);

  return { kind, title, content, example: example || null };
}

async function assertKindCapacity(storeId: string, kind: LearningKind): Promise<void> {
  const active = await prisma.aILearning.count({
    where: { storeId, kind, status: LearningStatus.ACTIVE },
  });
  if (active >= MAX_ACTIVE_ITEMS_PER_KIND) {
    throw Object.assign(
      new Error(
        `Limite de ${MAX_ACTIVE_ITEMS_PER_KIND} aprendizados ativos por tipo. Arquive algum antes de criar outro.`,
      ),
      { statusCode: 409 },
    );
  }
}

/**
 * Cria/atualiza um aprendizado por `dedupeKey`. Se o mesmo ensinamento já existir, o texto novo
 * vence (evita duplicar quando o lojista repete o feedback).
 */
async function upsertLearning(input: {
  storeId: string;
  fields: LearningFields;
  source: LearningSource;
  status: LearningStatus;
  sourceLeadId?: string | null;
  sourceMessageId?: string | null;
}): Promise<{ row: AILearning; created: boolean }> {
  const { storeId, fields, source, status } = input;
  const dedupeKey = computeDedupeKey(fields.kind, fields.title, fields.content);

  const existing = await prisma.aILearning.findFirst({
    where: { storeId, dedupeKey },
    select: { id: true },
  });

  if (existing) {
    const row = await prisma.aILearning.update({
      where: { id: existing.id },
      data: {
        title: fields.title,
        content: fields.content,
        example: fields.example,
        source,
        status,
        sourceLeadId: input.sourceLeadId ?? null,
        sourceMessageId: input.sourceMessageId ?? null,
      },
    });
    return { row, created: false };
  }

  if (status === LearningStatus.ACTIVE) {
    await assertKindCapacity(storeId, fields.kind);
  }

  try {
    const row = await prisma.aILearning.create({
      data: {
        storeId,
        kind: fields.kind,
        title: fields.title,
        content: fields.content,
        example: fields.example,
        source,
        status,
        dedupeKey,
        sourceLeadId: input.sourceLeadId ?? null,
        sourceMessageId: input.sourceMessageId ?? null,
      },
    });
    return { row, created: true };
  } catch (error) {
    // Corrida entre dois feedbacks iguais: a unique (storeId, dedupeKey) decide e o novo vence.
    if ((error as { code?: unknown }).code === 'P2002') {
      const raced = await prisma.aILearning.findFirst({ where: { storeId, dedupeKey } });
      if (raced) {
        const row = await prisma.aILearning.update({
          where: { id: raced.id },
          data: {
            title: fields.title,
            content: fields.content,
            example: fields.example,
            source,
            status,
          },
        });
        return { row, created: false };
      }
    }
    throw error;
  }
}

export async function createManualLearning(
  storeId: string,
  input: { kind?: unknown; title?: unknown; content?: unknown; example?: unknown },
): Promise<AILearning> {
  const fields = validateLearningFields(input);
  const { row } = await upsertLearning({
    storeId,
    fields,
    source: LearningSource.MANUAL,
    status: LearningStatus.ACTIVE,
  });
  return row;
}

export async function listLearnings(
  storeId: string,
  filters: { status?: unknown; kind?: unknown } = {},
): Promise<AILearning[]> {
  const where: { storeId: string; status?: LearningStatus; kind?: LearningKind } = { storeId };

  if (filters.status !== undefined && filters.status !== null && filters.status !== '') {
    const status = fromApiStatus(filters.status);
    if (!status) invalid('Filtro "status" inválido. Use: pending, active ou archived.');
    where.status = status;
  }
  if (filters.kind !== undefined && filters.kind !== null && filters.kind !== '') {
    const kind = fromApiKind(filters.kind);
    if (!kind) invalid('Filtro "kind" inválido.');
    where.kind = kind;
  }

  return prisma.aILearning.findMany({
    where,
    orderBy: { createdAt: 'desc' },
  });
}

async function findLearningOrThrow(storeId: string, id: string): Promise<AILearning> {
  const row = await prisma.aILearning.findFirst({ where: { id, storeId } });
  if (!row) {
    throw Object.assign(new Error('Aprendizado não encontrado.'), { statusCode: 404 });
  }
  return row;
}

export async function updateLearning(
  storeId: string,
  id: string,
  input: {
    kind?: unknown;
    title?: unknown;
    content?: unknown;
    example?: unknown;
    status?: unknown;
  },
): Promise<AILearning> {
  const current = await findLearningOrThrow(storeId, id);

  const kind = input.kind !== undefined ? fromApiKind(input.kind) : current.kind;
  if (!kind) invalid('Tipo de aprendizado inválido.');

  const title =
    input.title !== undefined ? sanitizeText(input.title, MAX_TITLE_CHARS) : current.title;
  if (!title) invalid('Campo "title" é obrigatório (até 120 caracteres).');

  const content =
    input.content !== undefined
      ? sanitizeMultiline(input.content, MAX_CONTENT_CHARS)
      : current.content;
  if (!content) invalid('Campo "content" é obrigatório (até 2000 caracteres).');

  let example = current.example;
  if (input.example !== undefined) {
    const clean = sanitizeMultiline(input.example, MAX_EXAMPLE_CHARS);
    example = clean || null;
  }

  const status =
    input.status !== undefined ? fromApiStatus(input.status) : current.status;
  if (!status) invalid('Status inválido. Use: pending, active ou archived.');

  if (
    status === LearningStatus.ACTIVE &&
    (current.status !== LearningStatus.ACTIVE || current.kind !== kind)
  ) {
    await assertKindCapacity(storeId, kind);
  }

  const dedupeKey = computeDedupeKey(kind, title, content);

  try {
    return await prisma.aILearning.update({
      where: { id: current.id },
      data: { kind, title, content, example, status, dedupeKey },
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'P2002') {
      throw Object.assign(
        new Error('Já existe um aprendizado ativo com esse mesmo conteúdo.'),
        { statusCode: 409 },
      );
    }
    throw error;
  }
}

/** Desativa o aprendizado mantendo-o para auditoria (recomendado na tela). */
export async function archiveLearning(storeId: string, id: string): Promise<AILearning> {
  const current = await findLearningOrThrow(storeId, id);
  return prisma.aILearning.update({
    where: { id: current.id },
    data: { status: LearningStatus.ARCHIVED },
  });
}

/** Remove de vez (usado quando o lojista confirma a exclusão de um item arquivado). */
export async function deleteLearning(storeId: string, id: string): Promise<string> {
  const result = await prisma.aILearning.deleteMany({ where: { id, storeId } });
  if (result.count === 0) {
    throw Object.assign(new Error('Aprendizado não encontrado.'), { statusCode: 404 });
  }
  return id;
}

// ------------------------------------------------------------
// Feedback no chat (fatia B)
// ------------------------------------------------------------

export type FeedbackRating = 'positive' | 'negative';

export interface FeedbackLearningDraft {
  kind: LearningKind;
  title: string;
  content: string;
  example: string | null;
}

export interface BuildFeedbackInput {
  rating: FeedbackRating;
  /** Pergunta do cliente imediatamente anterior à resposta (contexto). */
  question?: string | null;
  /** Resposta da IA que recebeu 👍/✏️. */
  answer: string;
  /** Texto que a IA deveria ter dito (obrigatório no 👎). */
  correctedText?: string | null;
  /** Regra geral opcional escrita pelo lojista no 👎. */
  rule?: string | null;
  /** Observação livre opcional. */
  note?: string | null;
}

/**
 * Monta os rascunhos de aprendizado do feedback (função pura, testável):
 *  - 👍 → `FAQ` com a resposta aprovada e a pergunta como exemplo;
 *  - 👎 → `CORRECTION` com o que dizer/evitar + `RULE` quando o lojista escreve uma regra.
 */
export function buildFeedbackLearnings(input: BuildFeedbackInput): FeedbackLearningDraft[] {
  const rating = String(input.rating ?? '').trim().toLowerCase();
  if (rating !== 'positive' && rating !== 'negative') {
    invalid('Campo "rating" deve ser "positive" ou "negative".');
  }

  const answer = sanitizeMultiline(input.answer, MAX_FEEDBACK_ANSWER_CHARS);
  if (!answer) invalid('A mensagem avaliada está vazia.');

  const question = sanitizeText(input.question, MAX_QUESTION_CHARS) || null;
  const note = sanitizeText(input.note, MAX_NOTE_CHARS) || null;
  const noteSuffix = note ? ` Observação do lojista: ${note}.` : '';

  if (rating === 'positive') {
    const title = question
      ? sanitizeText(`Resposta aprovada: ${question}`, MAX_TITLE_CHARS)
      : 'Resposta aprovada pela loja';
    const example = question ? `Pergunta: ${question}\nResposta: ${answer}` : null;

    return [
      {
        kind: LearningKind.FAQ,
        title,
        content: `${answer}${noteSuffix}`,
        example,
      },
    ];
  }

  const corrected = sanitizeMultiline(input.correctedText, MAX_CORRECTION_CHARS);
  if (!corrected) {
    invalid('No 👎, o campo "correctedText" (o que deveria ter sido dito) é obrigatório.');
  }

  const rule = sanitizeText(input.rule, MAX_RULE_CHARS) || null;
  const title = question
    ? sanitizeText(`Correção: ${question}`, MAX_TITLE_CHARS)
    : 'Correção de resposta da IA';

  const drafts: FeedbackLearningDraft[] = [
    {
      kind: LearningKind.CORRECTION,
      title,
      content: `${question ? `Quando o cliente perguntar "${question}", responda: ` : 'Responda assim quando o assunto surgir: '}${corrected} Não diga: ${answer}.${noteSuffix}`,
      example: [
        question ? `Pergunta: ${question}` : null,
        `Resposta errada: ${answer}`,
        `Resposta correta: ${corrected}`,
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];

  if (rule) {
    drafts.push({
      kind: LearningKind.RULE,
      title: sanitizeText(rule, MAX_TITLE_CHARS),
      content: rule,
      example: null,
    });
  }

  return drafts;
}

export interface FeedbackInput {
  storeId: string;
  messageId: string;
  /** Opcional: quando enviado, precisa bater com o lead da mensagem (proteção contra troca). */
  leadId?: string;
  rating: FeedbackRating;
  correctedText?: string | null;
  rule?: string | null;
  note?: string | null;
}

export interface FeedbackResult {
  messageId: string;
  rating: FeedbackRating;
  question: string | null;
  learnings: AILearning[];
  created: boolean[];
}

/**
 * Registra o feedback de uma resposta da IA:
 *  1. valida mensagem/conversa (multi-tenant) e que a mensagem é da IA;
 *  2. busca a pergunta do cliente imediatamente anterior como contexto;
 *  3. cria/atualiza os aprendizados (`FAQ` no 👍, `CORRECTION` (+`RULE`) no 👎);
 *  4. marca `messages.isLearned` e grava um `DevLog` INFO (sem telefone nem texto bruto).
 */
export async function recordMessageFeedback(input: FeedbackInput): Promise<FeedbackResult> {
  const rating = String(input.rating ?? '').trim().toLowerCase() as FeedbackRating;
  if (rating !== 'positive' && rating !== 'negative') {
    invalid('Campo "rating" deve ser "positive" ou "negative".');
  }

  const messageId = sanitizeText(input.messageId, 80);
  if (!messageId) invalid('Campo "messageId" é obrigatório.');

  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { select: { id: true, storeId: true, leadId: true } } },
  });

  if (!message || message.conversation.storeId !== input.storeId) {
    throw Object.assign(new Error('Mensagem não encontrada nesta loja.'), { statusCode: 404 });
  }
  if (input.leadId && input.leadId !== message.conversation.leadId) {
    invalid('A mensagem não pertence ao lead informado.');
  }
  if (message.sender !== MessageSender.AI) {
    invalid('O feedback está disponível apenas para respostas da IA.');
  }

  const previousClientMessage = await prisma.message.findFirst({
    where: {
      conversationId: message.conversationId,
      sender: MessageSender.CLIENT,
      createdAt: { lt: message.createdAt },
    },
    orderBy: { createdAt: 'desc' },
    select: { text: true },
  });

  const question = sanitizeText(previousClientMessage?.text, MAX_QUESTION_CHARS) || null;
  const drafts = buildFeedbackLearnings({
    rating,
    question,
    answer: message.text,
    correctedText: input.correctedText,
    rule: input.rule,
    note: input.note,
  });

  const learnings: AILearning[] = [];
  const created: boolean[] = [];

  for (const draft of drafts) {
    const result = await upsertLearning({
      storeId: input.storeId,
      fields: {
        kind: draft.kind,
        title: draft.title,
        content: draft.content,
        example: draft.example,
      },
      source: LearningSource.FEEDBACK,
      status: LearningStatus.ACTIVE,
      sourceLeadId: message.conversation.leadId,
      sourceMessageId: message.id,
    });
    learnings.push(result.row);
    created.push(result.created);
  }

  await prisma.message.update({ where: { id: message.id }, data: { isLearned: true } });

  prisma.devLog
    .create({
      data: {
        storeId: input.storeId,
        level: 'INFO',
        service: 'CRM_WEBHOOK',
        message:
          rating === 'positive'
            ? 'Feedback positivo no chat: resposta aprovada entrou no playbook da IA.'
            : 'Feedback negativo no chat: correção registrada no playbook da IA.',
        metadata: {
          kind: 'learning-feedback',
          rating,
          leadId: message.conversation.leadId,
          messageId: message.id,
          learningIds: learnings.map((item) => item.id),
          created: created.filter(Boolean).length,
          updated: created.filter((value) => !value).length,
        },
      },
    })
    .catch(() => {});

  return {
    messageId: message.id,
    rating,
    question,
    learnings,
    created,
  };
}
