import type { MessageSender } from '@prisma/client';
import { prisma } from '../db.js';
import { createAuxChatCompletion, extractUsageMetrics } from './openai.js';
import { estimateAiCostUsd } from './aiPricing.js';

/**
 * Memória do lead — duas camadas complementares ao histórico literal:
 *
 *  1. Janela por orçamento de tokens (`trimHistoryByBudget`): em vez de mandar sempre as
 *     últimas 10 mensagens, manda o máximo que couber em `AIConfig.historyTokenBudget`
 *     (padrão 1800), preservando a ordem cronológica.
 *  2. Resumo rolante + fatos (`refreshLeadMemoryIfDue`/`buildMemoryBlock`): as mensagens que
 *     saem da janela viram um parágrafo curto e um JSON de fatos (nome, destino, orçamento,
 *     cor, pagamento...). O prompt recebe esse bloco antes do histórico recente.
 *
 * Regras de segurança:
 *  - Nunca lança para o chamador: falha de OpenAI/banco vira `DevLog` WARN e a resposta
 *    segue sem memória (fail-open).
 *  - Tudo filtrado por `storeId`/`leadId` (multi-tenant); apagar o lead apaga a memória.
 *  - O resumo é incremental e idempotente (`lastSummarizedMessageId`).
 */

export interface HistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

export interface LeadFacts {
  [key: string]: string;
}

export interface LeadMemorySnapshot {
  summary: string | null;
  facts: LeadFacts;
  lastSummarizedMessageId: string | null;
  lastSummarizedAt: Date | null;
  updatedAt: Date | null;
}

export const DEFAULT_HISTORY_TOKEN_BUDGET = 1800;

/** Mensagens recentes que ficam sempre literais e nunca entram no resumo. */
export const KEEP_RECENT_MESSAGES = 8;
/** Quantas mensagens antigas não resumidas disparam um novo resumo. */
export const SUMMARY_TRIGGER_MESSAGES = 10;

const CHARS_PER_TOKEN = 4;
const MAX_HISTORY_ENTRIES = 60;
const MAX_MESSAGE_CHARS = 1500;
const MAX_SUMMARY_CHARS = 1600;
const MAX_FACT_KEYS = 12;
const MAX_FACT_KEY_CHARS = 40;
const MAX_FACT_VALUE_CHARS = 120;
const MAX_MESSAGES_SCANNED = 200;
const MAX_TRANSCRIPT_CHARS = 12_000;
const TRANSCRIPT_MESSAGE_CHARS = 700;

// ------------------------------------------------------------
// Janela por orçamento de tokens
// ------------------------------------------------------------

/** Estimativa barata (~4 caracteres por token) — não precisa de tokenizer. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN) + 4;
}

/**
 * Corta o histórico da mensagem mais antiga para a mais nova até caber no orçamento.
 * Sempre mantém pelo menos a última mensagem (truncada), para o modelo não ficar sem turno.
 * Função pura: usada no prompt e nos testes.
 */
export function trimHistoryByBudget(
  history: HistoryEntry[],
  budgetTokens: number = DEFAULT_HISTORY_TOKEN_BUDGET,
): { entries: HistoryEntry[]; tokens: number } {
  const valid = (history ?? []).filter(
    (entry) =>
      entry &&
      (entry.role === 'user' || entry.role === 'assistant') &&
      typeof entry.content === 'string' &&
      entry.content.trim() !== '',
  );

  const budget = Number.isFinite(budgetTokens) && budgetTokens > 0
    ? Math.floor(budgetTokens)
    : DEFAULT_HISTORY_TOKEN_BUDGET;

  const picked: HistoryEntry[] = [];
  let tokens = 0;

  for (let i = valid.length - 1; i >= 0 && picked.length < MAX_HISTORY_ENTRIES; i -= 1) {
    const original = valid[i].content.trim();
    let content = original.slice(0, MAX_MESSAGE_CHARS);
    let cost = estimateTokens(content);

    if (tokens + cost > budget) {
      // Primeira (mais recente) entrada nunca é descartada: entra truncada pelo que restar.
      if (picked.length > 0) break;
      const room = Math.max(budget - tokens, 60);
      content = content.slice(0, room * CHARS_PER_TOKEN);
      cost = estimateTokens(content);
      if (content.trim() === '') break;
    }

    picked.unshift({ role: valid[i].role, content });
    tokens += cost;
  }

  return { entries: picked, tokens };
}

// ------------------------------------------------------------
// Fatos estruturados
// ------------------------------------------------------------

const FACT_KEY_PATTERN = /^[a-zA-ZÀ-ÿ0-9 _-]{1,40}$/;

function sanitizeFactValue(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const value = raw.trim().replace(/\s+/g, ' ');
    return value ? value.slice(0, MAX_FACT_VALUE_CHARS) : null;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw).slice(0, MAX_FACT_VALUE_CHARS);
  }
  return null;
}

/** Normaliza o JSON devolvido pelo modelo: chaves/valsões curtos, sem objetos aninhados. */
export function sanitizeFacts(raw: unknown): LeadFacts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const facts: LeadFacts = {};
  for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(facts).length >= MAX_FACT_KEYS) break;

    const key = rawKey.trim().slice(0, MAX_FACT_KEY_CHARS);
    if (!key || !FACT_KEY_PATTERN.test(key)) continue;

    const value = sanitizeFactValue(rawValue);
    if (value) facts[key] = value;
  }
  return facts;
}

/** Fatos novos sobrescrevem os antigos (o mais recente manda); nada é apagado. */
export function mergeFacts(previous: LeadFacts, incoming: LeadFacts): LeadFacts {
  const merged: LeadFacts = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    merged[key] = value;
  }

  // Mantém no máximo MAX_FACT_KEYS, descartando as chaves mais antigas (ordem de inserção).
  const keys = Object.keys(merged);
  if (keys.length > MAX_FACT_KEYS) {
    for (const key of keys.slice(0, keys.length - MAX_FACT_KEYS)) delete merged[key];
  }
  return merged;
}

/** Bloco injetado no prompt. `null` quando ainda não há nada memorizado. */
export function buildMemoryBlock(memory: Pick<LeadMemorySnapshot, 'summary' | 'facts'> | null): string | null {
  if (!memory) return null;

  const summary = memory.summary?.trim() ?? '';
  const factEntries = Object.entries(memory.facts ?? {});
  if (!summary && factEntries.length === 0) return null;

  const lines: string[] = ['## MEMÓRIA DESTE CLIENTE (de mensagens anteriores)'];
  if (summary) lines.push(`Resumo: ${summary}`);
  if (factEntries.length > 0) {
    lines.push(
      `Fatos confirmados: ${factEntries.map(([key, value]) => `${key}: ${value}`).join(' | ')}`,
    );
  }
  lines.push(
    'Use essas informações para não repetir perguntas e para personalizar a resposta. Se a conversa recente abaixo contradisser a memória, a conversa recente prevalece. Nunca invente fatos que não estejam aqui.',
  );
  return lines.join('\n');
}

// ------------------------------------------------------------
// Leitura/atualização da memória
// ------------------------------------------------------------

const EMPTY_MEMORY: LeadMemorySnapshot = {
  summary: null,
  facts: {},
  lastSummarizedMessageId: null,
  lastSummarizedAt: null,
  updatedAt: null,
};

function toSnapshot(row: {
  summary: string | null;
  facts: unknown;
  lastSummarizedMessageId: string | null;
  lastSummarizedAt: Date | null;
  updatedAt: Date;
} | null): LeadMemorySnapshot {
  if (!row) return { ...EMPTY_MEMORY };
  return {
    summary: row.summary,
    facts: sanitizeFacts(row.facts),
    lastSummarizedMessageId: row.lastSummarizedMessageId,
    lastSummarizedAt: row.lastSummarizedAt,
    updatedAt: row.updatedAt,
  };
}

/** Memória atual do lead (sem chamar a OpenAI). */
export async function getLeadMemory(leadId: string): Promise<LeadMemorySnapshot | null> {
  const row = await prisma.leadMemory.findUnique({ where: { leadId } });
  if (!row) return null;
  return toSnapshot(row);
}

/** Apaga a memória do lead (direito ao esquecimento / reset manual). */
export async function clearLeadMemory(leadId: string): Promise<number> {
  const result = await prisma.leadMemory.deleteMany({ where: { leadId } });
  return result.count;
}

const SUMMARY_SYSTEM_PROMPT = `Você é um analista de CRM especializado em atendimento de varejo.
Receba o resumo atual, os fatos já conhecidos e as mensagens novas de um atendimento via WhatsApp.
Devolva SOMENTE um JSON válido, sem markdown, neste formato:
{"summary": "texto", "facts": {"chave": "valor"}}

Regras:
- "summary": até 900 caracteres, em português do Brasil. Registre o que a IA precisa lembrar para continuar o atendimento: o que o cliente procura, restrições, objeções, decisões tomadas e próximo passo combinado.
- "facts": apenas o que o cliente disse explicitamente. Use chaves curtas em snake_case, por exemplo: nome, destino, data_viagem, orcamento, cor_preferida, forma_pagamento, produto_interesse, restricoes, objecoes.
- Os fatos novos substituem os antigos quando houver conflito (ex.: cor mudou de terracota para preta). Preserve os fatos antigos que continuam válidos.
- NUNCA invente informação. Se um dado não foi dito, omita a chave.
- Não inclua telefone, e-mail, CPF ou endereço completo no resumo (privacidade).`;

function senderLabel(sender: MessageSender): string {
  return sender === 'CLIENT' ? 'Cliente' : 'Loja';
}

function buildTranscript(messages: Array<{ sender: MessageSender; text: string }>): string {
  const lines: string[] = [];
  let total = 0;

  // Do mais antigo para o mais novo, mas corta o excedente pelo começo (mantém o miolo recente).
  const rendered = messages.map((message) => {
    const text = message.text.trim().replace(/\s+/g, ' ').slice(0, TRANSCRIPT_MESSAGE_CHARS);
    return `${senderLabel(message.sender)}: ${text}`;
  });

  for (let i = rendered.length - 1; i >= 0; i -= 1) {
    const line = rendered[i];
    if (total + line.length + 1 > MAX_TRANSCRIPT_CHARS) break;
    lines.unshift(line);
    total += line.length + 1;
  }
  return lines.join('\n');
}

interface RefreshInput {
  storeId: string;
  leadId: string;
  conversationId: string;
}

/**
 * Resume as mensagens que já saíram da janela recente, quando houver pelo menos
 * `SUMMARY_TRIGGER_MESSAGES` pendentes. Chamado antes de gerar a resposta: o resumo novo
 * já vale para esta geração.
 *
 * Nunca lança. Devolve a memória resultante (ou a atual, se nada foi resumido).
 */
export async function refreshLeadMemoryIfDue(input: RefreshInput): Promise<LeadMemorySnapshot | null> {
  const startedAt = Date.now();

  try {
    const current = await prisma.leadMemory.findUnique({ where: { leadId: input.leadId } });
    if (current && current.storeId !== input.storeId) return null;

    const recentMessages = await prisma.message.findMany({
      where: { conversationId: input.conversationId },
      orderBy: { createdAt: 'desc' },
      take: MAX_MESSAGES_SCANNED,
      select: { id: true, sender: true, text: true, createdAt: true },
    });
    const messages = recentMessages.reverse();

    if (messages.length <= KEEP_RECENT_MESSAGES) {
      return current ? toSnapshot(current) : null;
    }

    const older = messages.slice(0, messages.length - KEEP_RECENT_MESSAGES);
    const summarizedIndex = current?.lastSummarizedMessageId
      ? older.findIndex((message) => message.id === current.lastSummarizedMessageId)
      : -1;
    const pending = summarizedIndex >= 0 ? older.slice(summarizedIndex + 1) : older;

    if (pending.length < SUMMARY_TRIGGER_MESSAGES) {
      return current ? toSnapshot(current) : null;
    }

    const previousFacts = sanitizeFacts(current?.facts);
    const transcript = buildTranscript(pending);
    const { completion, config } = await createAuxChatCompletion({
      temperature: 0.2,
      maxTokens: 600,
      jsonMode: true,
      messages: [
        { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            `Resumo atual:\n${current?.summary?.trim() || '(nenhum)'}`,
            `Fatos atuais:\n${JSON.stringify(previousFacts)}`,
            `Mensagens novas ( ${pending.length} ):\n${transcript}`,
          ].join('\n\n'),
        },
      ],
    });

    const raw = completion.choices[0]?.message?.content ?? '{}';
    let parsed: { summary?: unknown; facts?: unknown } = {};
    try {
      parsed = JSON.parse(raw) as { summary?: unknown; facts?: unknown };
    } catch {
      parsed = {};
    }

    const summary = typeof parsed.summary === 'string'
      ? parsed.summary.trim().replace(/\s+/g, ' ').slice(0, MAX_SUMMARY_CHARS)
      : current?.summary ?? null;

    const facts = mergeFacts(previousFacts, sanitizeFacts(parsed.facts));
    const lastMessage = pending[pending.length - 1];

    const saved = await prisma.leadMemory.upsert({
      where: { leadId: input.leadId },
      create: {
        storeId: input.storeId,
        leadId: input.leadId,
        summary,
        facts,
        lastSummarizedMessageId: lastMessage.id,
        lastSummarizedAt: lastMessage.createdAt,
      },
      update: {
        summary,
        facts,
        lastSummarizedMessageId: lastMessage.id,
        lastSummarizedAt: lastMessage.createdAt,
      },
    });

    const usage = extractUsageMetrics(completion.usage);
    const { tokensIn, tokensOut, cachedTokens, cacheWriteTokens } = usage;
    const latencyMs = Date.now() - startedAt;
    const costUsd = estimateAiCostUsd({
      provider: config.provider,
      model: config.model,
      tokensIn,
      tokensOut,
      cachedTokens,
      cacheWriteTokens,
    });

    // Log técnico assíncrono (não pode derrubar a geração da resposta).
    prisma.devLog
      .create({
        data: {
          storeId: input.storeId,
          level: 'AI_CALL',
          service: 'OPENAI',
          message: `Memória do lead: resumo rolante de ${pending.length} mensagem(ns).`,
          tokensIn,
          tokensOut,
          latencyMs,
          metadata: {
            kind: 'lead-memory',
            provider: config.provider,
            model: config.model,
            leadId: input.leadId,
            summarizedMessages: pending.length,
            facts: Object.keys(facts).length,
            summaryChars: summary?.length ?? 0,
            cachedTokens,
            cacheWriteTokens,
            costUsd,
          },
        },
      })
      .catch(() => {});

    return toSnapshot(saved);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    prisma.devLog
      .create({
        data: {
          storeId: input.storeId,
          level: 'WARN',
          service: 'OPENAI',
          message: `Memória do lead indisponível nesta geração: ${message.slice(0, 200)}`,
          latencyMs: Date.now() - startedAt,
          metadata: { kind: 'lead-memory', leadId: input.leadId },
        },
      })
      .catch(() => {});
    try {
      return await getLeadMemory(input.leadId);
    } catch {
      return null;
    }
  }
}
