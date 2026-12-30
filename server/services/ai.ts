import type OpenAI from 'openai';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import {
  buildSystemPromptParts,
  createAuxChatCompletion,
  extractUsageMetrics,
  getChatModelConfig,
  OPENAI_PROMPT_CACHE_ENABLED,
  OPENAI_REASONING_EFFORT,
  supportsExplicitPromptCache,
  supportsReasoningEffort,
  type UsageMetrics,
} from './openai.js';
import { estimateAiCostUsd } from './aiPricing.js';
import { buildStockIndex, enforceStockGuard, type StockGuardResult } from './stockGuardrail.js';
import {
  applyProcessGuard,
  buildProcessContext,
  buildProcessFallback,
  type ProcessContext,
} from './processRules.js';
import { pauseAIForLead } from './leadState.js';
import {
  DEFAULT_HISTORY_TOKEN_BUDGET,
  buildMemoryBlock,
  refreshLeadMemoryIfDue,
  trimHistoryByBudget,
} from './leadMemory.js';
import {
  buildPlaybookBlock,
  loadActivePlaybook,
  trackPlaybookUsage,
  type PlaybookSelection,
} from './learning.js';

const STOCK_GUARD_ENABLED =
  (process.env.STOCK_GUARD_ENABLED || 'true').trim().toLowerCase() !== 'false';

function sumUsageMetrics(accumulated: UsageMetrics, next: UsageMetrics): UsageMetrics {
  return {
    tokensIn: accumulated.tokensIn + next.tokensIn,
    tokensOut: accumulated.tokensOut + next.tokensOut,
    cachedTokens: accumulated.cachedTokens + next.cachedTokens,
    cacheWriteTokens: accumulated.cacheWriteTokens + next.cacheWriteTokens,
    reasoningTokens: accumulated.reasoningTokens + next.reasoningTokens,
  };
}

export interface ChatHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateReplyInput {
  storeId: string;
  userMessage: string;
  history?: ChatHistoryEntry[];
  /** Origem da chamada, usada só no log técnico (ex.: "Chat do lead", "Playground IA"). */
  source?: string;
  /** Quando informado, ativa a memória do lead (resumo rolante + fatos) para esta geração. */
  leadId?: string;
  /** Conversa do lead; necessária junto com `leadId` para atualizar a memória. */
  conversationId?: string;
}

export interface GenerateReplyResult {
  response: string;
  model: string;
  tokensUsed: number;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}

/** Erro de chave de API ausente — o chamador deve devolver 503, não 502. */
export class MissingApiKeyError extends Error {
  constructor(message = 'OPENAI_API_KEY não configurada no .env') {
    super(message);
    this.name = 'MissingApiKeyError';
  }
}

/**
 * Guardrail de texto: a feature de fotos já pode enviar imagens, mas o modelo às vezes
 * repete o comportamento antigo ("não consigo enviar fotos") e manda o cliente para um
 * site que não existe. Corrigimos a saída antes de gravar/enviar.
 */
export function sanitizePhotoDenial(text: string): string {
  if (!text) return text;

  let output = text;

  const denial =
    /(desculpe[,\s]*)?(infelizmente[,\s]*)?(mas[,\s]*)?(não|nao)\s+(consigo|posso|tenho como)\s+(te\s+)?(enviar|mandar)\s+(a\s+)?(foto|imagem)[^.!?\n]*[.!?]?/gi;
  output = output.replace(denial, 'Claro! Vou enviar a foto.');

  const site =
    /(mas\s+)?(você|voce)\s+pode\s+(visualizá-la|visualiza-la|ver|conferir)[^.!?\n]*(no|em)\s+(nosso|no)\s+site[^.!?\n]*[.!?]?/gi;
  output = output.replace(site, 'Vou enviar a foto.');

  const impossible =
    /(não|nao)\s+(é|e)\s+possível\s+(enviar|mandar)\s+(a\s+)?(foto|imagem)[^.!?\n]*[.!?]?/gi;
  output = output.replace(impossible, 'Claro! Vou enviar a foto.');

  // Placeholders que o modelo inventa para "marcar" a foto. A imagem real é enviada
  // pelo backend; no texto deve ficar só "Vou enviar a foto".
  output = output.replace(/\s*\[(?:foto|imagem)[^\]]*\]/gi, '');
  output = output.replace(/!\[[^\]]*\]\([^)]*\)/g, '');

  return output.replace(/\s{2,}/g, ' ').replace(/\s+([.!?])/g, '$1').trim();
}

/**
 * Memória do lead: atualiza o resumo rolante quando houver mensagens antigas suficientes
 * e devolve o bloco para o prompt. Falhas nunca derrubam a geração (o serviço é fail-open).
 */
async function loadMemoryBlock(input: GenerateReplyInput): Promise<string | null> {
  if (!input.leadId || !input.conversationId) return null;
  try {
    const snapshot = await refreshLeadMemoryIfDue({
      storeId: input.storeId,
      leadId: input.leadId,
      conversationId: input.conversationId,
    });
    return buildMemoryBlock(snapshot);
  } catch {
    return null;
  }
}

/**
 * Playbook da loja: seleciona os aprendizados ativos que cabem no orçamento. Falha de banco
 * nunca derruba a geração (a resposta segue só com o catálogo/configs).
 */
async function loadPlaybookSafely(storeId: string): Promise<PlaybookSelection> {
  try {
    return await loadActivePlaybook(storeId);
  } catch {
    return { items: [], tokensEstimate: 0, usedIds: [], omitted: 0 };
  }
}

/**
 * Monta o system prompt a partir do banco (loja + catálogo + configs da IA +
 * respostas rápidas + base de conhecimento + playbook), chama a OpenAI e registra o
 * DevLog com tokens e latência.
 */
export async function generateAIReply({
  storeId,
  userMessage,
  history = [],
  source = 'Chat',
  leadId,
  conversationId,
}: GenerateReplyInput): Promise<GenerateReplyResult> {
  const chatConfig = getChatModelConfig();

  const [store, products, quickReplies, aiConfig, knowledgeItems, playbook] = await Promise.all([
    prisma.store.findUnique({ where: { id: storeId } }),
    // Busca todos os ativos para o guardrail de estoque; o prompt recebe só os disponíveis.
    prisma.product.findMany({
      where: { storeId, active: true },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.quickReply.findMany({
      where: { storeId },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.aIConfig.findFirst({ where: { storeId } }),
    prisma.aIKnowledge.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    loadPlaybookSafely(storeId),
  ]);

  if (!store) {
    throw new Error('Loja não encontrada no banco de dados.');
  }

  const promptProducts = products.filter((product) => product.stock > 0);
  const stockIndex = buildStockIndex(
    products.map((product) => ({
      id: product.id,
      name: product.name,
      colors: product.colors,
      stock: product.stock,
    })),
  );

  // Regras de processo (Opção B): avaliadas agora, antes da IA, com o catálogo real.
  // A IA recebe fatos prontos; o guard determinístico cobre omissão de alternativas.
  const processContext: ProcessContext = await buildProcessContext({
    storeId,
    userMessage,
    products,
  });

  const configContext = {
    tone: aiConfig?.tone?.toLowerCase() || 'consultivo',
    emojiIntensity: aiConfig?.emojiIntensity?.toLowerCase() || 'moderate',
    slangType: aiConfig?.slangType?.toLowerCase() || 'neutro',
    ctaStrategy: aiConfig?.ctaStrategy?.toLowerCase() || 'consultor_humano',
    maxWordsPerReply: aiConfig?.maxWordsPerReply || 55,
    vipGroupLink: store.vipGroupLink || undefined,
  };

  const promptParts = buildSystemPromptParts(
    {
      name: store.name,
      whatsappNumber: store.whatsappNumber,
      address: store.address || undefined,
    },
    configContext,
    promptProducts.map((p) => ({
      name: p.name,
      category: p.category.toLowerCase(),
      price: Number(p.price),
      pixPrice: p.pixPrice ? Number(p.pixPrice) : null,
      stock: p.stock,
      dimensions: p.dimensions || null,
      colors: p.colors,
      description: p.description || null,
    })),
    quickReplies.map((qr) => ({
      title: qr.title,
      shortcut: qr.shortcut,
      content: qr.content,
    })),
    knowledgeItems.map((k) => `P: ${k.question} | R: ${k.answer}`),
    buildPlaybookBlock(playbook),
    processContext.promptBlock,
  );

  const memoryEnabled = aiConfig?.memoryEnabled !== false;
  const historyBudget = aiConfig?.historyTokenBudget ?? DEFAULT_HISTORY_TOKEN_BUDGET;
  const memoryBlock = memoryEnabled ? await loadMemoryBlock({ storeId, userMessage, history, source, leadId, conversationId }) : null;

  const trimmedHistory = trimHistoryByBudget(history, historyBudget);

  // Cache explícito: marca o fim do prefixo estável (regras + tom + playbook). O catálogo
  // e o estoque ficam de fora do breakpoint porque mudam a cada venda.
  const promptCacheEnabled =
    OPENAI_PROMPT_CACHE_ENABLED && supportsExplicitPromptCache(chatConfig.model);

  const systemMessage: OpenAI.ChatCompletionSystemMessageParam = promptCacheEnabled
    ? {
        role: 'system',
        content: [
          {
            type: 'text',
            text: promptParts.stable,
            prompt_cache_breakpoint: { mode: 'explicit' },
          },
          { type: 'text', text: promptParts.dynamic },
        ],
      }
    : { role: 'system', content: promptParts.full };

  const messages: OpenAI.ChatCompletionMessageParam[] = [
    systemMessage,
    ...(memoryBlock ? [{ role: 'system' as const, content: memoryBlock }] : []),
    ...trimmedHistory.entries,
    { role: 'user', content: userMessage.trim() },
  ];

  const startTime = Date.now();
  const reasoningSupported = supportsReasoningEffort(chatConfig.model);
  const reasoningEffort = reasoningSupported ? OPENAI_REASONING_EFFORT : 'none';

  const callChat = (requestMessages: OpenAI.ChatCompletionMessageParam[]) =>
    chatConfig.client.chat.completions.create({
      model: chatConfig.model,
      messages: requestMessages,
      // Com raciocínio ativo o modelo não aceita temperatura na Chat Completions.
      ...(reasoningEffort === 'none' ? { temperature: 0.7 } : {}),
      ...(reasoningSupported
        ? { max_completion_tokens: 300, reasoning_effort: reasoningEffort }
        : { max_tokens: 300 }),
      ...(promptCacheEnabled
        ? {
            prompt_cache_key: `crm:${storeId}:chat:v1`,
            prompt_cache_options: { mode: 'explicit' as const, ttl: '30m' as const },
          }
        : {}),
    });

  try {
    const completion = await callChat(messages);
    let finishReason: string | null = completion.choices[0]?.finish_reason ?? null;
    const rawResponseText = completion.choices[0]?.message?.content?.trim() || '';
    // Guardrail determinístico: mesmo que o modelo escorregue, o cliente nunca
    // recebe "não consigo enviar fotos" nem é mandado para um site inexistente.
    let responseText = sanitizePhotoDenial(rawResponseText);
    let processGuardAppended = false;
    if (processContext.stockPlans.length > 0) {
      const guarded = applyProcessGuard(responseText, processContext);
      responseText = guarded.text;
      processGuardAppended = guarded.appended;
    }
    let usage = extractUsageMetrics(completion.usage);
    let stockGuardResult: StockGuardResult | null = null;
    let stockGuardPaused = false;
    let stockGuardPauseError: string | null = null;
    let processFallbackUsed = false;

    if (STOCK_GUARD_ENABLED) {
      stockGuardResult = await enforceStockGuard({
        responseText,
        index: stockIndex,
        maxWordsPerReply: configContext.maxWordsPerReply,
        repair: async (repairMessage) => {
          const repairMessages: OpenAI.ChatCompletionMessageParam[] = [
            ...messages,
            { role: 'assistant', content: responseText },
            { role: 'user', content: repairMessage },
          ];
          const repairCompletion = await callChat(repairMessages);
          usage = sumUsageMetrics(usage, extractUsageMetrics(repairCompletion.usage));
          finishReason = repairCompletion.choices[0]?.finish_reason ?? finishReason;
          const repairedRaw = repairCompletion.choices[0]?.message?.content?.trim() || '';
          return sanitizePhotoDenial(repairedRaw);
        },
      });
      responseText = stockGuardResult.text;

      // Se o guard bloqueou por causa de um pedido que o motor de processo já
      // conhece, responde com os fatos/alternativas do motor em vez do fallback
      // genérico — e não pausa a IA (a resposta entregue é determinística e segura).
      if (stockGuardResult.action === 'blocked' && processContext.stockPlans.length > 0) {
        const matchesStockPlan = stockGuardResult.violations.some((violation) =>
          processContext.stockPlans.some(
            (plan) =>
              Boolean(violation.productName) &&
              violation.productName === plan.request.groupName,
          ),
        );
        if (matchesStockPlan) {
          const fallback = buildProcessFallback(processContext);
          if (fallback) {
            responseText = fallback;
            processFallbackUsed = true;
          }
        }
      }

      if (stockGuardResult.action === 'blocked' && leadId && !processFallbackUsed) {
        try {
          await pauseAIForLead(store.id, leadId, store.interventionPauseHours);
          stockGuardPaused = true;
        } catch (error) {
          stockGuardPauseError = error instanceof Error ? error.message : String(error);
        }
      }
    }

    const latencyMs = Date.now() - startTime;
    const { tokensIn, tokensOut, cachedTokens, cacheWriteTokens, reasoningTokens } = usage;
    const costUsd = estimateAiCostUsd({
      provider: chatConfig.provider,
      model: chatConfig.model,
      tokensIn,
      tokensOut,
      cachedTokens,
      cacheWriteTokens,
    });
    const stockGuardMetadata = STOCK_GUARD_ENABLED
      ? {
          enabled: true,
          action: stockGuardResult?.action ?? 'pass',
          violations: stockGuardResult?.violations ?? [],
          repairViolations: stockGuardResult?.repairViolations ?? [],
          repairAttempted: stockGuardResult?.repairAttempted ?? false,
          repairError: stockGuardResult?.repairError ?? null,
          guardError: stockGuardResult?.guardError ?? null,
          pausedLead: stockGuardPaused,
          pauseError: stockGuardPauseError,
          processFallbackUsed,
        }
      : { enabled: false };

    // Log técnico aguardado (falha de log é engolida): em serverless, uma promise solta
    // pode se perder quando a função termina antes do insert.
    await prisma.devLog
      .create({
        data: {
          storeId: store.id,
          level: 'AI_CALL',
          service: 'OPENAI',
          message: `${source}: "${userMessage.substring(0, 60)}..."`,
          tokensIn,
          tokensOut,
          latencyMs,
          metadata: {
            provider: chatConfig.provider,
            model: chatConfig.model,
            source,
            tone: configContext.tone,
            emojiIntensity: configContext.emojiIntensity,
            finishReason,
            historyEntries: trimmedHistory.entries.length,
            historyTokensEstimate: trimmedHistory.tokens,
            historyTokenBudget: historyBudget,
            memoryUsed: Boolean(memoryBlock),
            playbookItems: playbook.items.length,
            playbookTokensEstimate: playbook.tokensEstimate,
            playbookOmitted: playbook.omitted,
            learningsUsed: playbook.usedIds.slice(0, 20),
            cachedTokens,
            cacheWriteTokens,
            reasoningTokens,
            promptCache: promptCacheEnabled ? 'explicit' : 'off',
            costUsd,
            processRules: {
              active: processContext.activeRules.map((rule) => rule.type),
              stockPlans: processContext.stockPlans.length,
              guardAppended: processGuardAppended,
              fallbackUsed: processFallbackUsed,
              campaign: Boolean(processContext.campaign),
            } as unknown as Prisma.InputJsonValue,
            stockGuard: stockGuardMetadata as unknown as Prisma.InputJsonValue,
          },
        },
      })
      .catch(() => {});

    if (STOCK_GUARD_ENABLED && stockGuardResult && stockGuardResult.action !== 'pass') {
      await prisma.devLog
        .create({
          data: {
            storeId: store.id,
            level: 'WARN',
            service: 'OPENAI',
            message: `Guardrail de estoque: ${
              stockGuardResult.action === 'repaired'
                ? 'resposta reescrita'
                : 'resposta substituída pelo fallback'
            } (${stockGuardResult.violations.length} violação(ões)${
              stockGuardPaused ? '; IA pausada para intervenção humana' : ''
            }).`,
            tokensIn,
            tokensOut,
            latencyMs,
            metadata: {
              kind: 'stock-guard',
              source,
              action: stockGuardResult.action,
              violations: stockGuardResult.violations as unknown as Prisma.InputJsonValue,
              repairViolations: stockGuardResult.repairViolations as unknown as Prisma.InputJsonValue,
              repairAttempted: stockGuardResult.repairAttempted,
              repairError: stockGuardResult.repairError ?? null,
              guardError: stockGuardResult.guardError ?? null,
              pausedLead: stockGuardPaused,
              pauseError: stockGuardPauseError,
            },
          },
        })
        .catch(() => {});
    }

    // Métrica de uso do playbook (assíncrona: nunca atrasa nem derruba a resposta).
    trackPlaybookUsage(store.id, playbook.usedIds);

    return {
      response: responseText,
      model: chatConfig.model,
      tokensUsed: tokensIn + tokensOut,
      tokensIn,
      tokensOut,
      latencyMs,
    };
  } catch (err: any) {
    const latencyMs = Date.now() - startTime;

    prisma.devLog
      .create({
        data: {
          storeId: store.id,
          level: 'ERROR',
          service: 'OPENAI',
          message: `Erro na geração IA (${source}): ${err?.message || 'erro desconhecido'}`,
          latencyMs,
          metadata: {
            error: err?.message,
            provider: chatConfig.provider,
            model: chatConfig.model,
            source,
          },
        },
      })
      .catch(() => {});

    throw err;
  }
}

/** Lança MissingApiKeyError quando a chave não está configurada. */
export function assertApiKeyConfigured(): void {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey === 'SUA_CHAVE_AQUI' || apiKey.startsWith('sk-...')) {
    throw new MissingApiKeyError();
  }
}

export interface DevDiagnosisInput {
  service: string;
  level: string;
  message: string;
  metadata?: unknown;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs?: number | null;
  storeName?: string;
  storeId: string;
}

export interface DevDiagnosisResult {
  diagnosis: string;
  model: string;
  tokensUsed: number;
  latencyMs: number;
}

/**
 * Agente Dev: analisa um DevLog técnico e devolve causa raiz + ações.
 * Usa um prompt de engenheiro sênior (diferente do prompt de atendimento).
 */
export async function generateDevDiagnosis(input: DevDiagnosisInput): Promise<DevDiagnosisResult> {
  const metadataText = input.metadata
    ? JSON.stringify(input.metadata, null, 2).slice(0, 1200)
    : 'Sem metadados adicionais.';

  const systemPrompt = `Você é um engenheiro de software sênior especializado em CRM multi-tenant, WhatsApp (Evolution API), OpenAI, Node.js/Express, Prisma e PostgreSQL.
Sua tarefa é diagnosticar um log técnico de produção de forma objetiva.

Responda SEMPRE em português brasileiro, neste formato, sem introdução:
- **Causa Raiz:** (1 a 2 frases, a explicação técnica mais provável)
- **Impacto:** (o que o lojista/cliente final sente)
- **Severidade:** (Baixa | Média | Alta)
- **Ação Recomendada:** (até 3 passos numerados e concretos)

Seja específico e curto (máximo 180 palavras). Se os dados não permitirem concluir, diga exatamente qual informação falta investigar.`;

  const userPrompt = `Log técnico para analisar:
- Loja: ${input.storeName ?? 'desconhecida'} (${input.storeId})
- Serviço: ${input.service}
- Nível: ${input.level}
- Mensagem: ${input.message}
- Tokens entrada/saída: ${input.tokensIn ?? 0} / ${input.tokensOut ?? 0}
- Latência: ${input.latencyMs ?? 0}ms
- Metadados: ${metadataText}`;

  const startTime = Date.now();

  const { completion, config } = await createAuxChatCompletion({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
    maxTokens: 400,
  });

  const latencyMs = Date.now() - startTime;
  const diagnosis = completion.choices[0]?.message?.content?.trim() || '';
  const usage = extractUsageMetrics(completion.usage);
  const { tokensIn, tokensOut, cachedTokens, cacheWriteTokens } = usage;
  const costUsd = estimateAiCostUsd({
    provider: config.provider,
    model: config.model,
    tokensIn,
    tokensOut,
    cachedTokens,
    cacheWriteTokens,
  });

  await prisma.devLog
    .create({
      data: {
        storeId: input.storeId,
        level: 'AI_CALL',
        service: 'OPENAI',
        message: `Diagnóstico Dev IA executado sobre um log de ${input.service}.`,
        tokensIn,
        tokensOut,
        latencyMs,
        metadata: {
          source: 'dev-diagnosis',
          provider: config.provider,
          model: config.model,
          cachedTokens,
          cacheWriteTokens,
          costUsd,
        },
      },
    })
    .catch(() => {});

  return {
    diagnosis,
    model: config.model,
    tokensUsed: tokensIn + tokensOut,
    latencyMs,
  };
}
