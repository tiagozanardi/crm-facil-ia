/**
 * Importação de conversas do WhatsApp para o playbook da IA (fatia C).
 *
 * Fluxo:
 *  1. `parseImportFiles` — parser puro (iOS/Android, multilinha, mídia e avisos de sistema).
 *  2. `detectStoreAuthors` — descobre quem é a "loja" em cada conversa (nome informado,
 *     número da loja ou o autor que mais escreve).
 *  3. `buildExtractionChunks` — transcript anonimizado ("LOJA"/"CLIENTE"), chunks de ~150
 *     mensagens, com teto de mensagens para controlar custo/tempo.
 *  4. `extractPatterns` — map paralelo + reduce via modelo auxiliar (DeepSeek, JSON), extraindo padrões
 *     de comunicação e regras gerais da loja.
 *  5. Persistência de candidatos `PENDING` em `ai_learnings` + `KnowledgeImport` (REVIEW).
 *     Nada entra no prompt antes de `applyLearningImport` aprovar.
 *
 * Privacidade (LGPD): a conversa bruta **não é gravada** — só o SHA-256 do texto, contagens e
 * os aprendizados revisados. Os prompts proíbem nomes/telefones/e-mails/endereços no conteúdo.
 */

import { createHash } from 'node:crypto';
import {
  ImportStatus,
  LearningKind,
  LearningSource,
  LearningStatus,
  type AILearning,
  type KnowledgeImport,
} from '@prisma/client';
import { prisma } from '../db.js';
import {
  createAuxChatCompletion,
  extractUsageMetrics,
  getAuxModelSelection,
} from './openai.js';
import { estimateAiCostUsd } from './aiPricing.js';
import {
  LearningValidationError,
  MAX_CONTENT_CHARS,
  MAX_EXAMPLE_CHARS,
  MAX_TITLE_CHARS,
  archiveLearning,
  computeDedupeKey,
  normalizeForDedupe,
  sanitizeText,
  updateLearning,
} from './learning.js';

// ------------------------------------------------------------
// Limites
// ------------------------------------------------------------

export const MAX_IMPORT_FILES = 30;
export const MAX_FILE_CHARS = 1_000_000;
export const MAX_TOTAL_TEXT_CHARS = 3_000_000;
/** Teto de mensagens processadas por lote (controla custo/tempo da extração). */
export const MAX_IMPORT_MESSAGES = 1200;
/** Mensagens por bloco enviado ao modelo. */
export const CHUNK_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 400;
const MAX_CHUNKS = Math.ceil(MAX_IMPORT_MESSAGES / CHUNK_MESSAGES);
const MAX_EXTRACTED_ITEMS = 30;
const MAX_CONSOLIDATED_ITEMS = 20;
const MIN_CONFIDENCE = 0.35;
const MAX_IMPORT_ERROR_CHARS = 400;

// ------------------------------------------------------------
// Tipos
// ------------------------------------------------------------

export interface ImportFileInput {
  name: string;
  text: string;
}

export interface ParsedMessage {
  author: string;
  text: string;
}

export interface ParsedConversation {
  fileName: string;
  messages: ParsedMessage[];
  authors: Array<{ name: string; count: number }>;
  ignoredMessages: number;
}

export interface ImportAuthorSummary {
  name: string;
  count: number;
  files: string[];
}

export interface ImportPreviewConversation {
  fileName: string;
  messages: number;
  participants: Array<{ name: string; count: number }>;
  detectedOwner: string | null;
  ownerSource: 'provided' | 'phone' | 'auto';
}

export interface ImportParseResult {
  conversations: ImportPreviewConversation[];
  authors: ImportAuthorSummary[];
  totals: {
    files: number;
    messages: number;
    participants: number;
    owners: string[];
    ignoredMessages: number;
  };
  warnings: string[];
}

export type ExtractedKind = 'RULE' | 'STYLE' | 'CTA' | 'FAQ' | 'OBJECTION';

export interface ExtractedLearning {
  kind: LearningKind;
  title: string;
  content: string;
  example: string | null;
  confidence: number;
}

export interface ImportBatchView {
  batch: KnowledgeImport;
  candidates: AILearning[];
  duplicates: Array<{ title: string; kind: LearningKind }>;
}

// ------------------------------------------------------------
// Parser
// ------------------------------------------------------------

const IOS_LINE =
  /^[\u200e\u200f\ufeff]*\[(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\]\s*([^:\n]{1,80}?):\s?([\s\S]*)$/;
const ANDROID_LINE =
  /^[\u200e\u200f\ufeff]*(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s[-–—]\s([^:\n]{1,80}?):\s?([\s\S]*)$/;

const SYSTEM_PATTERNS = [
  'criptografia de ponta a ponta',
  'mensagens e chamadas sao protegidas',
  'mensagens e ligacoes sao protegidas',
  'messages and calls are end-to-end encrypted',
  'voce entrou usando',
  'voce saiu',
  'voce foi adicionado',
  'voce adicionou',
  'adicionou voce',
  'criou o grupo',
  'mudou o assunto',
  'mudou o icone',
  'mudou o nome do grupo',
  'mudou a descricao',
  'este e um grupo',
  'mensagem apagada',
  'mensagem foi apagada',
  'this message was deleted',
  'dispositivo conectado',
  'mensagens temporarias',
];

const MEDIA_PATTERNS = [
  'anexado:',
  'midia oculta',
  'imagem omitida',
  'audio omitido',
  'video omitido',
  'figurinha omitida',
  'gif omitido',
  'documento omitido',
  'arquivo omitido',
  'contato omitido',
  'localizacao omitida',
  'media omitted',
  'image omitted',
  'sticker omitted',
];

/**
 * Vocabulário típico de quem atende, usado só como desempate na detecção da loja.
 * Palavras fortes valem 3 (quase só a loja usa); fracas valem 1 (cliente também usa).
 */
function storeSignalScore(text: string): number {
  const normalized = normalizeForMatch(text);
  const strong =
    normalized.match(
      /\b(temos|trabalhamos|pronta entrega|oferecer|oferecemos|ofereco|separei|separamos|garantia|troca|retirada|parcel|atendimento|loja|estoque|entrega|envio|posso|podemos)\b/g,
    )?.length ?? 0;
  const weak =
    normalized.match(/\b(pix|desconto|cores?|valor|malas?|produto|comprar|modelo|medidas)\b/g)?.length ??
    0;
  return strong * 3 + weak;
}

function normalizeForMatch(value: string): string {
  return normalizeForDedupe(value);
}

function isSystemMessage(text: string): boolean {
  const normalized = normalizeForMatch(text);
  return SYSTEM_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function isMediaMessage(text: string): boolean {
  const normalized = normalizeForMatch(text);
  if (normalized.startsWith('anexado')) return true;
  return MEDIA_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function cleanAuthor(raw: string): string {
  return raw
    .replace(/^[\u200e\u200f\ufeff]*/, '')
    .replace(/^~\s*/, '')
    .replace(/^["“”']|["“”']$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** Parseia um arquivo `.txt` exportado do WhatsApp (iOS ou Android). */
export function parseConversationText(fileName: string, rawText: string): ParsedConversation {
  const text = String(rawText ?? '').replace(/^\uFEFF/, '');
  const messages: ParsedMessage[] = [];
  const authorCounts = new Map<string, number>();
  let ignoredMessages = 0;
  let current: ParsedMessage | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^[\u200e\u200f]+/, '').trimEnd();
    const match = line.match(IOS_LINE) ?? line.match(ANDROID_LINE);

    if (match) {
      const author = cleanAuthor(match[3]);
      const body = (match[4] ?? '').trim();

      if (!author || !body) {
        ignoredMessages += 1;
        current = null;
        continue;
      }
      if (isSystemMessage(body) || isMediaMessage(body)) {
        ignoredMessages += 1;
        current = null;
        continue;
      }

      current = { author, text: body.slice(0, 2000) };
      messages.push(current);
      authorCounts.set(author, (authorCounts.get(author) ?? 0) + 1);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    if (isSystemMessage(trimmed) || isMediaMessage(trimmed)) {
      ignoredMessages += 1;
      current = null;
      continue;
    }

    // Linha sem prefixo de data/hora = continuação da mensagem anterior (multilinha).
    if (current) {
      current.text = `${current.text}\n${trimmed}`.slice(0, 4000);
    }
  }

  return {
    fileName,
    messages,
    authors: [...authorCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    ignoredMessages,
  };
}

/** Valida o payload de arquivos recebido pela API (texto puro, sem multipart). */
export function validateImportFiles(raw: unknown): ImportFileInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new LearningValidationError(
      'Envie pelo menos uma conversa exportada (.txt) ou cole o texto da conversa.',
    );
  }
  if (raw.length > MAX_IMPORT_FILES) {
    throw new LearningValidationError(
      `Máximo de ${MAX_IMPORT_FILES} arquivos por importação. Envie em lotes menores.`,
    );
  }

  const files: ImportFileInput[] = [];
  let totalChars = 0;

  raw.forEach((item: unknown, index: number) => {
    if (!item || typeof item !== 'object') {
      throw new LearningValidationError(`Arquivo ${index + 1} inválido.`);
    }
    const { name, text } = item as { name?: unknown; text?: unknown };

    if (typeof text !== 'string' || text.trim() === '') {
      throw new LearningValidationError(`O arquivo ${index + 1} está vazio.`);
    }
    if (text.includes('\u0000')) {
      throw new LearningValidationError(
        `O arquivo ${index + 1} parece ser binário. Exporte a conversa do WhatsApp como .txt.`,
      );
    }
    if (text.length > MAX_FILE_CHARS) {
      throw new LearningValidationError(
        `O arquivo ${index + 1} passa de ${Math.round(MAX_FILE_CHARS / 1000)} mil caracteres. Divida a conversa.`,
      );
    }

    totalChars += text.length;
    files.push({
      name:
        sanitizeText(name, 160) ||
        `Conversa ${index + 1}.txt`,
      text,
    });
  });

  if (totalChars > MAX_TOTAL_TEXT_CHARS) {
    throw new LearningValidationError(
      `O lote passa de ${Math.round(MAX_TOTAL_TEXT_CHARS / 1_000_000)} MB de texto. Envie em lotes menores.`,
    );
  }

  return files;
}

/** Parseia todos os arquivos, agrega autores e devolve avisos de qualidade. */
export function parseImportFiles(files: ImportFileInput[]): {
  conversations: ParsedConversation[];
  authors: ImportAuthorSummary[];
  totalMessages: number;
  totalIgnored: number;
  warnings: string[];
} {
  const conversations = files.map((file) => parseConversationText(file.name, file.text));
  const warnings: string[] = [];
  const authorMap = new Map<string, ImportAuthorSummary>();

  for (const conversation of conversations) {
    if (conversation.messages.length === 0) {
      warnings.push(`"${conversation.fileName}" não tem mensagens de texto reconhecidas.`);
    }
    for (const author of conversation.authors) {
      const entry = authorMap.get(author.name) ?? { name: author.name, count: 0, files: [] };
      entry.count += author.count;
      if (!entry.files.includes(conversation.fileName)) entry.files.push(conversation.fileName);
      authorMap.set(author.name, entry);
    }
  }

  const totalMessages = conversations.reduce((total, c) => total + c.messages.length, 0);
  const totalIgnored = conversations.reduce((total, c) => total + c.ignoredMessages, 0);

  if (totalMessages === 0) {
    throw new LearningValidationError(
      'Nenhuma mensagem de texto foi reconhecida. Confira se o arquivo é o export .txt do WhatsApp.',
    );
  }
  if (totalMessages > MAX_IMPORT_MESSAGES) {
    warnings.push(
      `O lote tem ${totalMessages} mensagens; as ${MAX_IMPORT_MESSAGES} primeiras serão analisadas (limite de custo).`,
    );
  }

  const joined = files.map((file) => file.text).join('\n');
  if (joined.includes('\uFFFD')) {
    warnings.push(
      'O arquivo parece ter caracteres corrompidos de codificação. Se houver erros de acento, exporte novamente em UTF-8.',
    );
  }

  return {
    conversations,
    authors: [...authorMap.values()].sort((a, b) => b.count - a.count),
    totalMessages,
    totalIgnored,
    warnings,
  };
}

// ------------------------------------------------------------
// Detecção da loja em cada conversa
// ------------------------------------------------------------

function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

function samePhone(authorName: string, storePhone: string): boolean {
  const authorDigits = digitsOf(authorName);
  const storeDigits = digitsOf(storePhone);
  if (authorDigits.length < 8 || storeDigits.length < 8) return false;
  return (
    authorDigits === storeDigits ||
    storeDigits.endsWith(authorDigits.slice(-9)) ||
    authorDigits.endsWith(storeDigits.slice(-9))
  );
}

export interface OwnerDetection {
  byFile: Map<string, string | null>;
  owners: string[];
  sources: Map<string, 'provided' | 'phone' | 'auto'>;
}

/**
 * Decide quem é a loja em cada conversa:
 *  1. nome explicitamente informado pelo lojista (`ownerNames`);
 *  2. número da loja (`storePhone`) quando o autor aparece como telefone;
 *  3. heurística global: quem aparece em mais conversas, usa mais vocabulário de loja
 *     ("temos", "Pix", "entrega"...) e escreve mais;
 *  4. fallback por conversa: o participante que mais escreveu.
 *
 * A heurística global existe porque, no lote, o autor da loja é o mesmo em todas as conversas
 * (é a conta que exportou), enquanto cada cliente aparece uma única vez. Olhar só a conversa
 * isolada erra quando o cliente fala mais (ex.: uma conversa com 169 mensagens).
 */
export function detectStoreAuthors(
  conversations: ParsedConversation[],
  options: { ownerNames?: string[]; storePhone?: string | null } = {},
): OwnerDetection {
  const provided = (options.ownerNames ?? [])
    .map((name) => normalizeForMatch(name))
    .filter(Boolean);
  const storePhone = options.storePhone ?? '';

  // Estatísticas globais por autor (mesmo nome em conversas diferentes).
  const stats = new Map<
    string,
    { name: string; messages: number; files: Set<string>; signals: number; chars: number }
  >();

  for (const conversation of conversations) {
    const byAuthor = new Map<string, { messages: number; signals: number; chars: number }>();

    for (const message of conversation.messages) {
      const entry = byAuthor.get(message.author) ?? { messages: 0, signals: 0, chars: 0 };
      entry.messages += 1;
      entry.chars += message.text.length;
      entry.signals += storeSignalScore(message.text);
      byAuthor.set(message.author, entry);
    }

    for (const [author, entry] of byAuthor) {
      const global = stats.get(author) ?? {
        name: author,
        messages: 0,
        files: new Set<string>(),
        signals: 0,
        chars: 0,
      };
      global.messages += entry.messages;
      global.signals += entry.signals;
      global.chars += entry.chars;
      global.files.add(conversation.fileName);
      stats.set(author, global);
    }
  }

  const ranked = [...stats.values()].sort(
    (a, b) =>
      b.files.size - a.files.size ||
      b.signals - a.signals ||
      b.chars - a.chars ||
      b.messages - a.messages ||
      a.name.localeCompare(b.name),
  );

  // Se o número da loja aparece como autor (export de contato não salvo), ele vence.
  const phoneOwner =
    storePhone && ranked.length > 0
      ? ranked.find((entry) => samePhone(entry.name, storePhone))?.name ?? null
      : null;

  const providedOwners = ranked
    .filter((entry) => {
      const normalized = normalizeForMatch(entry.name);
      return (
        normalized.length > 0 &&
        provided.some(
          (name) => normalized === name || normalized.includes(name) || name.includes(normalized),
        )
      );
    })
    .map((entry) => entry.name);

  const globalOwner = phoneOwner ?? providedOwners[0] ?? ranked[0]?.name ?? null;
  const byFile = new Map<string, string | null>();
  const sources = new Map<string, 'provided' | 'phone' | 'auto'>();

  for (const conversation of conversations) {
    let owner: string | null = null;
    let source: 'provided' | 'phone' | 'auto' = 'auto';
    const authorNames = conversation.authors.map((author) => author.name);

    const pick = (candidate: string | null | undefined): boolean => {
      if (candidate && authorNames.includes(candidate)) {
        owner = candidate;
        return true;
      }
      return false;
    };

    if (phoneOwner && pick(phoneOwner)) {
      source = 'phone';
    } else if (providedOwners.length > 0) {
      const match = providedOwners.find((name) => pick(name));
      if (match) source = 'provided';
    }

    if (!owner) {
      if (!pick(globalOwner)) {
        // O autor global não participa desta conversa (ex.: outro atendente): usa o topo local.
        owner = conversation.authors[0]?.name ?? null;
      }
      source = 'auto';
    }

    byFile.set(conversation.fileName, owner);
    if (owner) sources.set(conversation.fileName, source);
  }

  const owners = [...new Set([...byFile.values()].filter((name): name is string => Boolean(name)))];

  return { byFile, owners, sources };
}

/** Payload de pré-visualização (sem chamar IA, sem gravar nada). */
export function previewImport(
  files: ImportFileInput[],
  options: { ownerNames?: string[]; storePhone?: string | null } = {},
): ImportParseResult {
  const validated = validateImportFiles(files);
  const parsed = parseImportFiles(validated);
  const detection = detectStoreAuthors(parsed.conversations, options);

  return {
    conversations: parsed.conversations.map((conversation) => ({
      fileName: conversation.fileName,
      messages: conversation.messages.length,
      participants: conversation.authors,
      detectedOwner: detection.byFile.get(conversation.fileName) ?? null,
      ownerSource: detection.sources.get(conversation.fileName) ?? 'auto',
    })),
    authors: parsed.authors,
    totals: {
      files: validated.length,
      messages: parsed.totalMessages,
      participants: parsed.authors.length,
      owners: detection.owners,
      ignoredMessages: parsed.totalIgnored,
    },
    warnings: parsed.warnings,
  };
}

// ------------------------------------------------------------
// Chunks de transcrição para a IA
// ------------------------------------------------------------

export interface ExtractionChunk {
  index: number;
  total: number;
  conversationLabel: string;
  messageCount: number;
  text: string;
}

/**
 * Monta os blocos enviados ao modelo. Cada linha vira "LOJA:" ou "CLIENTE:" e o cabeçalho
 * indica a conversa/arquivo. O excedente de mensagens fica de fora com contagem.
 */
export function buildExtractionChunks(
  conversations: ParsedConversation[],
  detection: OwnerDetection,
): { chunks: ExtractionChunk[]; includedMessages: number; ignoredMessages: number } {
  const blocks: Array<{ conversation: string; lines: string[]; count: number }> = [];
  let includedMessages = 0;

  for (const conversation of conversations) {
    const owner = detection.byFile.get(conversation.fileName) ?? null;
    let lines: string[] = [];
    let count = 0;

    const flush = () => {
      if (lines.length === 0) return;
      blocks.push({
        conversation: conversation.fileName,
        lines,
        count,
      });
      lines = [];
      count = 0;
    };

    for (const message of conversation.messages) {
      if (includedMessages >= MAX_IMPORT_MESSAGES) break;

      const role = owner && message.author === owner ? 'LOJA' : 'CLIENTE';
      const text = message.text.replace(/\s+/g, ' ').slice(0, MAX_MESSAGE_CHARS);
      lines.push(`${role}: ${text}`);
      count += 1;
      includedMessages += 1;

      if (count >= CHUNK_MESSAGES) flush();
    }

    flush();
    if (includedMessages >= MAX_IMPORT_MESSAGES) break;
  }

  const total = Math.min(blocks.length, MAX_CHUNKS);
  const chunks = blocks.slice(0, MAX_CHUNKS).map((block, index) => ({
    index,
    total,
    conversationLabel: block.conversation,
    messageCount: block.count,
    text: `### Conversa "${block.conversation}" — bloco ${index + 1} de ${total}\n${block.lines.join('\n')}`,
  }));

  const totalMessages = conversations.reduce((sum, c) => sum + c.messages.length, 0);
  return {
    chunks,
    includedMessages,
    ignoredMessages: Math.max(totalMessages - includedMessages, 0),
  };
}

// ------------------------------------------------------------
// Extração com IA (map + reduce)
// ------------------------------------------------------------

const EXTRACTION_SYSTEM_PROMPT = `Você é um especialista em atendimento e vendas pelo WhatsApp.
Recebe trechos de conversas REAIS entre a LOJA e CLIENTES e deve extrair apenas padrões
generalizáveis, que valham para futuras conversas — não fatos de um pedido específico.

Procure, nesta ordem de importância:
1. RULE — regras do negócio ditas pela loja: desconto no Pix, formas de pagamento, parcelamento,
   entrega, retirada, prazos, troca, garantia, medidas, estoque.
2. STYLE — como a loja fala: tom, cumprimentos e despedidas, gírias/regionalismos, emojis,
   tamanho das respostas, como se apresenta, tratamento ao cliente.
3. CTA — como a loja conduz para o fechamento (link Pix, grupo VIP, loja física, consultor humano).
4. FAQ — pergunta frequente do cliente com a resposta aprovada da loja (medidas ANAC, cores,
   estoque, garantia, entrega).
5. OBJECTION — como a loja responde a objeções ("está caro", "vou pensar", "achei mais barato",
   "vou ver depois").

Regras rígidas:
- NUNCA invente informação que não esteja nas conversas.
- Ignore detalhes de UM pedido específico (nome do cliente, endereço, valor fechado, cor que ele escolheu).
- Para RULE, descreva a regra geral (ex.: "Pix tem 7% de desconto") e NÃO fixe o preço de um
  pedido específico.
- NUNCA reproduza chave Pix, CNPJ, CPF, nome completo de pessoas, dados bancários ou endereços;
  descreva apenas o processo.
- NUNCA inclua nomes de clientes, telefones, e-mails, CPF ou endereços no título/conteúdo/exemplo.
- title: no máximo 80 caracteres, curto e específico (ex.: "Pix com 7% de desconto").
- content: instrução acionável em até 400 caracteres, no imperativo, dizendo o que a IA deve fazer.
- example: opcional, até 300 caracteres, anonimizado no formato "Cliente: ... / Loja: ...".
- confidence: número de 0 a 1 indicando o quanto o padrão se repete nas conversas.
- Máximo de 8 itens; priorize o que aparece mais de uma vez.
- Se não houver padrão claro, devolva a lista vazia.

Responda SOMENTE com JSON válido, sem markdown:
{"styleSummary":"resumo do jeito de falar da loja em até 400 caracteres","learnings":[{"kind":"STYLE","title":"...","content":"...","example":"...","confidence":0.9}]}`;

const CONSOLIDATION_SYSTEM_PROMPT = `Você consolida extrações de padrões de atendimento feitas em
vários trechos das MESMAS conversas de uma loja de WhatsApp.
Receba uma lista de extrações parciais e devolva uma lista final sem duplicatas.

Regras:
- Una itens equivalentes em um só (mesmo tipo e mesma ideia), mantendo o título mais curto e o
  conteúdo mais claro e acionável.
- Em caso de conflito, escolha o padrão mais frequente/seguro para a loja e descarte o oposto.
- Mantenha os mesmos tipos: RULE, STYLE, CTA, FAQ, OBJECTION.
- No máximo 20 itens, priorizando RULE e os padrões que mais se repetem.
- NUNCA inclua nome de cliente, telefone, e-mail, CPF, CNPJ, chave Pix, dados bancários ou endereço.
- Em RULE, descreva a regra geral e não o preço de um pedido específico.
- Devolva também "styleSummary" com o jeito de falar da loja (até 400 caracteres).

Responda SOMENTE com JSON válido, sem markdown:
{"styleSummary":"...","learnings":[{"kind":"RULE","title":"...","content":"...","example":"...","confidence":0.9}]}`;

interface ChunkResult {
  learnings: ExtractedLearning[];
  styleSummary: string;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  latencyMs: number;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const clean = (raw ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(clean) as Record<string, unknown>;
  } catch {
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    return {};
  }
}

const PII_PHONE = /(\+?55\s*)?\(?\d{2}\)?\s*9?\d{4}[-.\s]?\d{4}/;
const PII_EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PII_DOCUMENT =
  /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|\b\d{10,14}\b/;
const PAYMENT_PII =
  /\b(cpf|cnpj|chave\s+pix|ag[êe]ncia|conta\s+corrente|dados\s+banc[áa]rios)\b/i;

function hasSensitiveNumbers(text: string): boolean {
  return PII_DOCUMENT.test(text) || PII_PHONE.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Troca menções ao nome da loja/atendente por "a loja" (evita nomes próprios no playbook). */
export function scrubOwnerMentions(text: string, ownerNames: string[]): string {
  let output = text;
  for (const name of ownerNames) {
    const variants = new Set([name, name.split('|')[0]]);
    for (const variant of variants) {
      const trimmed = variant.trim();
      if (trimmed.length < 4) continue;
      output = output.replace(new RegExp(escapeRegExp(trimmed), 'gi'), 'a loja');
    }
  }
  return output;
}

/** Normaliza/sanitiza a saída do modelo (tipos válidos, limites, dedupe e guarda de PII). */
export function sanitizeExtractedLearnings(raw: unknown): ExtractedLearning[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { learnings?: unknown })?.learnings)
      ? ((raw as { learnings?: unknown }).learnings as unknown[])
      : [];

  const allowed: LearningKind[] = [
    LearningKind.RULE,
    LearningKind.STYLE,
    LearningKind.CTA,
    LearningKind.FAQ,
    LearningKind.OBJECTION,
  ];
  const seen = new Set<string>();
  const result: ExtractedLearning[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (result.length >= MAX_EXTRACTED_ITEMS) break;

    const record = item as Record<string, unknown>;
    const rawKind = typeof record.kind === 'string' ? record.kind.trim().toUpperCase() : '';
    const kind = allowed.find((value) => value === rawKind);
    if (!kind) continue;

    const title = sanitizeText(record.title, MAX_TITLE_CHARS);
    const content = sanitizeText(record.content, MAX_CONTENT_CHARS);
    if (!title || !content) continue;

    const example = sanitizeText(record.example, Math.min(MAX_EXAMPLE_CHARS, 300)) || null;
    if (
      hasSensitiveNumbers(`${title} ${content} ${example ?? ''}`) ||
      PII_EMAIL.test(`${title} ${content} ${example ?? ''}`)
    ) {
      continue;
    }

    const confidenceRaw = Number(record.confidence);
    const confidence = Number.isFinite(confidenceRaw) ? Math.min(Math.max(confidenceRaw, 0), 1) : 0.6;
    if (confidence < MIN_CONFIDENCE) continue;

    const key = `${kind}|${normalizeForDedupe(title)}|${normalizeForDedupe(content)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    result.push({ kind, title, content, example, confidence });
  }

  return result;
}

function sanitizeStyleSummary(raw: unknown): string {
  return sanitizeText(raw, 600);
}

async function extractChunk(
  chunk: ExtractionChunk,
  storeName: string,
): Promise<ChunkResult> {
  const startedAt = Date.now();

  const { completion } = await createAuxChatCompletion({
    temperature: 0.2,
    maxTokens: 1400,
    jsonMode: true,
    messages: [
      { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Loja: ${storeName}`,
          `Trecho ${chunk.index + 1} de ${chunk.total} (${chunk.messageCount} mensagens, arquivo "${chunk.conversationLabel}").`,
          'Extraia os padrões generalizáveis deste trecho.',
          '',
          chunk.text,
        ].join('\n'),
      },
    ],
    // Limite por chamada: a rota de importação precisa caber no maxDuration da Vercel.
    timeoutMs: 30_000,
    maxRetries: 0,
  });

  const parsed = parseJsonObject(completion.choices[0]?.message?.content ?? '');
  const usage = extractUsageMetrics(completion.usage);
  return {
    learnings: sanitizeExtractedLearnings(parsed),
    styleSummary: sanitizeStyleSummary(parsed.styleSummary),
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    cachedTokens: usage.cachedTokens,
    latencyMs: Date.now() - startedAt,
  };
}

async function consolidateExtractions(
  results: ChunkResult[],
  storeName: string,
): Promise<{
  learnings: ExtractedLearning[];
  styleSummary: string;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  latencyMs: number;
}> {
  const startedAt = Date.now();
  const payload = results.map((result, index) => ({
    trecho: index + 1,
    style: result.styleSummary.slice(0, 300),
    // Payload enxuto: só o necessário para consolidar (exemplos não ajudam no merge e pesam).
    learnings: result.learnings.map(({ kind, title, content, confidence }) => ({
      kind,
      title,
      content: content.slice(0, 200),
      confidence,
    })),
  }));

  const { completion } = await createAuxChatCompletion({
    temperature: 0.1,
    maxTokens: 1800,
    jsonMode: true,
    messages: [
      { role: 'system', content: CONSOLIDATION_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Loja: ${storeName}`,
          'Extrações parciais:',
          JSON.stringify(payload).slice(0, 24_000),
        ].join('\n'),
      },
    ],
    timeoutMs: 20_000,
    maxRetries: 0,
  });

  const parsed = parseJsonObject(completion.choices[0]?.message?.content ?? '');
  const usage = extractUsageMetrics(completion.usage);
  return {
    learnings: sanitizeExtractedLearnings(parsed).slice(0, MAX_CONSOLIDATED_ITEMS),
    styleSummary: sanitizeStyleSummary(parsed.styleSummary),
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    cachedTokens: usage.cachedTokens,
    latencyMs: Date.now() - startedAt,
  };
}

/** Extrai padrões de todos os chunks (paralelo) e consolida (reduce). */
export async function extractPatterns(
  chunks: ExtractionChunk[],
  storeName: string,
): Promise<{
  learnings: ExtractedLearning[];
  styleSummary: string;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  latencyMs: number;
  chunkLatenciesMs: number[];
  reduceLatencyMs: number;
}> {
  if (chunks.length === 0) {
    return {
      learnings: [],
      styleSummary: '',
      tokensIn: 0,
      tokensOut: 0,
      cachedTokens: 0,
      latencyMs: 0,
      chunkLatenciesMs: [],
      reduceLatencyMs: 0,
    };
  }

  const startedAt = Date.now();
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      try {
        return await extractChunk(chunk, storeName);
      } catch {
        // Um bloco problemático não invalida a importação inteira.
        return {
          learnings: [],
          styleSummary: '',
          tokensIn: 0,
          tokensOut: 0,
          cachedTokens: 0,
          latencyMs: 0,
        };
      }
    }),
  );
  const chunkLatenciesMs = results.map((result) => result.latencyMs);

  if (results.every((result) => result.learnings.length === 0 && !result.styleSummary)) {
    throw new Error('A IA não conseguiu extrair padrões das conversas. Tente novamente.');
  }

  // Um único bloco: não precisa de reduce (economiza uma chamada).
  if (results.length === 1) {
    return {
      learnings: results[0].learnings,
      styleSummary: results[0].styleSummary,
      tokensIn: results[0].tokensIn,
      tokensOut: results[0].tokensOut,
      cachedTokens: results[0].cachedTokens,
      latencyMs: Date.now() - startedAt,
      chunkLatenciesMs,
      reduceLatencyMs: 0,
    };
  }

  const baseTokensIn = results.reduce((sum, result) => sum + result.tokensIn, 0);
  const baseTokensOut = results.reduce((sum, result) => sum + result.tokensOut, 0);
  const baseCachedTokens = results.reduce((sum, result) => sum + result.cachedTokens, 0);
  const reduceStartedAt = Date.now();

  try {
    const consolidated = await consolidateExtractions(results, storeName);
    return {
      learnings: consolidated.learnings,
      styleSummary: consolidated.styleSummary,
      tokensIn: baseTokensIn + consolidated.tokensIn,
      tokensOut: baseTokensOut + consolidated.tokensOut,
      cachedTokens: baseCachedTokens + consolidated.cachedTokens,
      latencyMs: Date.now() - startedAt,
      chunkLatenciesMs,
      reduceLatencyMs: Date.now() - reduceStartedAt,
    };
  } catch {
    // Fail-open: se a consolidação falhar, une os resultados parciais com dedupe local.
    const merged = sanitizeExtractedLearnings(
      results.flatMap((result) => result.learnings),
    ).slice(0, MAX_CONSOLIDATED_ITEMS);
    return {
      learnings: merged,
      styleSummary: results.map((result) => result.styleSummary).filter(Boolean).join(' ').slice(0, 600),
      tokensIn: baseTokensIn,
      tokensOut: baseTokensOut,
      cachedTokens: baseCachedTokens,
      latencyMs: Date.now() - startedAt,
      chunkLatenciesMs,
      reduceLatencyMs: Date.now() - reduceStartedAt,
    };
  }
}

// ------------------------------------------------------------
// Persistência do lote
// ------------------------------------------------------------

/** Cria a importação: parse, detecção de loja, extração e candidatos `PENDING`. */
export async function createLearningImport(input: {
  storeId: string;
  storeName: string;
  storePhone?: string | null;
  files: ImportFileInput[];
  ownerNames?: string[];
}): Promise<ImportBatchView> {
  const files = validateImportFiles(input.files);
  const parsed = parseImportFiles(files);
  const detection = detectStoreAuthors(parsed.conversations, {
    ownerNames: input.ownerNames,
    storePhone: input.storePhone,
  });
  const { chunks, includedMessages, ignoredMessages } = buildExtractionChunks(
    parsed.conversations,
    detection,
  );

  if (chunks.length === 0) {
    throw new LearningValidationError(
      'Nenhuma mensagem de texto suficiente para extrair padrões nestas conversas.',
    );
  }

  const rawTextHash = createHash('sha256')
    .update(files.map((file) => file.text).join('\n\n---\n\n'))
    .digest('hex');

  const batch = await prisma.knowledgeImport.create({
    data: {
      storeId: input.storeId,
      fileName: files[0]?.name ?? null,
      fileNames: files.map((file) => file.name),
      ownerName: detection.owners[0] ?? null,
      ownerNames: detection.owners,
      rawTextHash,
      conversationsParsed: parsed.conversations.length,
      messagesParsed: includedMessages,
      messagesIgnored: ignoredMessages,
      status: ImportStatus.PARSING,
    },
  });

  const startedAt = Date.now();

  try {
    const extraction = await extractPatterns(chunks, input.storeName);

    // A "foto" do jeito de falar vira um item STYLE revisável, quando o modelo devolve.
    const scrub = (value: string): string => scrubOwnerMentions(value, detection.owners);

    const drafts: Array<{
      kind: LearningKind;
      title: string;
      content: string;
      example: string | null;
    }> = extraction.learnings
      .map((learning) => {
        const title = scrub(learning.title);
        const content = scrub(learning.content);
        let example = learning.example ? scrub(learning.example) : null;
        if (example && (PAYMENT_PII.test(example) || hasSensitiveNumbers(example))) {
          example = null;
        }
        return { kind: learning.kind, title, content, example };
      })
      .filter((draft) => draft.title.length > 0 && draft.content.length > 0 && !hasSensitiveNumbers(draft.content));

    if (extraction.styleSummary) {
      const styleContent = scrub(extraction.styleSummary);
      if (styleContent) {
        drafts.push({
          kind: LearningKind.STYLE,
          title: 'Jeito de falar da loja (visão geral)',
          content: styleContent,
          example: null,
        });
      }
    }

    const duplicates: Array<{ title: string; kind: LearningKind }> = [];
    const planned = drafts.map((draft) => ({
      ...draft,
      dedupeKey: computeDedupeKey(draft.kind, draft.title, draft.content),
    }));

    // Uma única consulta resolve dedupe e reaproveitamento (evita N idas ao Supabase).
    const existing = await prisma.aILearning.findMany({
      where: {
        storeId: input.storeId,
        dedupeKey: { in: planned.map((draft) => draft.dedupeKey) },
      },
      select: { id: true, dedupeKey: true, status: true },
    });
    const existingByKey = new Map(existing.map((row) => [row.dedupeKey, row]));

    const toCreate: typeof planned = [];
    const toReuse: Array<{ id: string; draft: (typeof planned)[number] }> = [];

    for (const draft of planned) {
      const found = existingByKey.get(draft.dedupeKey);
      if (found && (found.status === LearningStatus.ACTIVE || found.status === LearningStatus.PENDING)) {
        duplicates.push({ title: draft.title, kind: draft.kind });
        continue;
      }
      if (found && found.status === LearningStatus.ARCHIVED) {
        toReuse.push({ id: found.id, draft });
        continue;
      }
      toCreate.push(draft);
    }

    // Arquivados com o mesmo conteúdo voltam para revisão (mantém o histórico/id).
    await Promise.all(
      toReuse.map(({ id, draft }) =>
        prisma.aILearning.update({
          where: { id },
          data: {
            title: draft.title,
            content: draft.content,
            example: draft.example,
            source: LearningSource.UPLOAD,
            status: LearningStatus.PENDING,
            importId: batch.id,
          },
        }),
      ),
    );

    if (toCreate.length > 0) {
      await prisma.aILearning.createMany({
        data: toCreate.map((draft) => ({
          storeId: input.storeId,
          kind: draft.kind,
          title: draft.title,
          content: draft.content,
          example: draft.example,
          source: LearningSource.UPLOAD,
          status: LearningStatus.PENDING,
          dedupeKey: draft.dedupeKey,
          importId: batch.id,
        })),
        skipDuplicates: true,
      });
    }

    const created = await prisma.aILearning.findMany({
      where: { storeId: input.storeId, importId: batch.id },
      orderBy: { createdAt: 'asc' },
    });

    const updatedBatch = await prisma.knowledgeImport.update({
      where: { id: batch.id },
      data: {
        status: ImportStatus.REVIEW,
        messagesParsed: includedMessages,
        messagesIgnored: ignoredMessages,
        learningsCreated: created.length,
      },
    });

    const auxSelection = getAuxModelSelection();
    const importCostUsd = estimateAiCostUsd({
      provider: auxSelection.provider,
      model: auxSelection.model,
      tokensIn: extraction.tokensIn,
      tokensOut: extraction.tokensOut,
      cachedTokens: extraction.cachedTokens,
    });

    // Log técnico resumido (sem conteúdo das conversas). Aguardado para o teste/limpeza
    // conseguir encontrá-lo de forma determinística; falha de log não derruba a importação.
    await prisma.devLog
      .create({
        data: {
          storeId: input.storeId,
          level: 'AI_CALL',
          service: 'OPENAI',
          message: `Importação de conversas: ${parsed.conversations.length} conversa(s), ${includedMessages} mensagem(ns), ${created.length} aprendizado(s) para revisão.`,
          tokensIn: extraction.tokensIn,
          tokensOut: extraction.tokensOut,
          latencyMs: Date.now() - startedAt,
          metadata: {
            kind: 'learning-import',
            importId: batch.id,
            files: files.length,
            conversations: parsed.conversations.length,
            messagesParsed: includedMessages,
            messagesIgnored: ignoredMessages,
            chunks: chunks.length,
            chunkLatenciesMs: extraction.chunkLatenciesMs,
            reduceLatencyMs: extraction.reduceLatencyMs,
            extractionLatencyMs: extraction.latencyMs,
            learnings: created.length,
            duplicates: duplicates.length,
            extractionTokensIn: extraction.tokensIn,
            extractionTokensOut: extraction.tokensOut,
            cachedTokens: extraction.cachedTokens,
            provider: auxSelection.provider,
            model: auxSelection.model,
            costUsd: importCostUsd,
          },
        },
      })
      .catch(() => {});

    return {
      batch: updatedBatch,
      candidates: created,
      duplicates,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prisma.knowledgeImport
      .update({
        where: { id: batch.id },
        data: { status: ImportStatus.FAILED, error: message.slice(0, MAX_IMPORT_ERROR_CHARS) },
      })
      .catch(() => {});

    await prisma.devLog
      .create({
        data: {
          storeId: input.storeId,
          level: 'ERROR',
          service: 'OPENAI',
          message: `Falha na importação de conversas: ${message.slice(0, 200)}`,
          latencyMs: Date.now() - startedAt,
          metadata: {
            kind: 'learning-import',
            importId: batch.id,
            error: message.slice(0, 400),
            ...getAuxModelSelection(),
          },
        },
      })
      .catch(() => {});

    throw error;
  }
}

export async function getLearningImport(
  storeId: string,
  importId: string,
): Promise<ImportBatchView> {
  const batch = await prisma.knowledgeImport.findFirst({
    where: { id: importId, storeId },
  });
  if (!batch) {
    throw Object.assign(new Error('Importação não encontrada.'), { statusCode: 404 });
  }

  const candidates = await prisma.aILearning.findMany({
    where: { storeId, importId: batch.id, status: LearningStatus.PENDING },
    orderBy: { createdAt: 'asc' },
  });

  return { batch, candidates, duplicates: [] };
}

/**
 * Aplica a revisão: aprovados viram `ACTIVE`, o resto é arquivado e o lote vira `APPLIED`.
 * Valida o limite de 60 ativos por tipo antes de alterar qualquer coisa (sem aplicação parcial).
 */
export async function applyLearningImport(input: {
  storeId: string;
  importId: string;
  approvedIds: string[];
  edited?: Record<string, { title?: unknown; content?: unknown; example?: unknown }>;
}): Promise<{
  batch: KnowledgeImport;
  approved: number;
  archived: number;
}> {
  const { batch, candidates } = await getLearningImport(input.storeId, input.importId);

  if (batch.status === ImportStatus.APPLIED) {
    throw Object.assign(new Error('Esta importação já foi aplicada.'), { statusCode: 409 });
  }
  if (batch.status !== ImportStatus.REVIEW) {
    throw Object.assign(
      new Error(
        batch.status === ImportStatus.FAILED
          ? 'Esta importação falhou na extração. Envie as conversas novamente.'
          : 'Esta importação ainda está sendo processada.',
      ),
      { statusCode: 409 },
    );
  }

  const approvedSet = new Set(
    (input.approvedIds ?? []).filter((id): id is string => typeof id === 'string'),
  );
  const approvedItems = candidates.filter((candidate) => approvedSet.has(candidate.id));

  // Capacidade por tipo: 60 ativos. Checa antes de aplicar para não deixar lote pela metade.
  const byKind = new Map<LearningKind, number>();
  for (const item of approvedItems) {
    byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1);
  }
  for (const [kind, count] of byKind) {
    const active = await prisma.aILearning.count({
      where: { storeId: input.storeId, kind, status: LearningStatus.ACTIVE },
    });
    if (active + count > 60) {
      throw Object.assign(
        new Error(
          `Limite de 60 aprendizados ativos do tipo ${kind}. Arquive algum item antes de aplicar esta importação.`,
        ),
        { statusCode: 409 },
      );
    }
  }

  let approved = 0;
  let archived = 0;

  for (const candidate of candidates) {
    if (approvedSet.has(candidate.id)) {
      const edit = input.edited?.[candidate.id];
      await updateLearning(input.storeId, candidate.id, {
        ...(edit?.title !== undefined ? { title: edit.title } : {}),
        ...(edit?.content !== undefined ? { content: edit.content } : {}),
        ...(edit?.example !== undefined ? { example: edit.example } : {}),
        status: 'active',
      });
      approved += 1;
    } else {
      await archiveLearning(input.storeId, candidate.id);
      archived += 1;
    }
  }

  const updatedBatch = await prisma.knowledgeImport.update({
    where: { id: batch.id },
    data: {
      status: ImportStatus.APPLIED,
      learningsCreated: approved,
      error: null,
    },
  });

  await prisma.devLog
    .create({
      data: {
        storeId: input.storeId,
        level: 'INFO',
        service: 'CRM_WEBHOOK',
        message: `Importação aplicada: ${approved} aprendizado(s) ativo(s), ${archived} arquivado(s).`,
        metadata: {
          kind: 'learning-import-apply',
          importId: batch.id,
          approved,
          archived,
        },
      },
    })
    .catch(() => {});

  return { batch: updatedBatch, approved, archived };
}
