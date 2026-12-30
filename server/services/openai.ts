import OpenAI from 'openai';

// ----------------------------------------------------------------
// Clientes e seleção de modelo
//
//  - Atendimento (auto-resposta do WhatsApp, "Responder com IA" e Playground):
//    OpenAI `gpt-6-luna` por padrão.
//  - Tarefas auxiliares (memória do lead, extração da importação de conversas e
//    diagnóstico de log): DeepSeek `deepseek-flash` por padrão, com fallback para
//    o modelo OpenAI de atendimento quando a chave DeepSeek não está configurada.
// ----------------------------------------------------------------

const PLACEHOLDER_KEYS = new Set(['', 'SUA_CHAVE_AQUI', 'sk-...']);

function usableApiKey(value: string | undefined): string | null {
  const key = value?.trim();
  if (!key || PLACEHOLDER_KEYS.has(key)) return null;
  return key;
}

// Singleton do cliente OpenAI
let _client: OpenAI | null = null;

export function getOpenAIClient(): OpenAI {
  if (!_client) {
    const apiKey = usableApiKey(process.env.OPENAI_API_KEY);
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY não configurada no .env');
    }
    _client = new OpenAI({ apiKey });
  }
  return _client;
}

// Atendimento: GPT-6 Luna (configurável por OPENAI_MODEL).
export const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-6-luna';

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

function parseReasoningEffort(value: string | undefined): ReasoningEffort {
  const normalized = (value || 'none').trim().toLowerCase() as ReasoningEffort;
  return REASONING_EFFORTS.includes(normalized) ? normalized : 'none';
}

/**
 * Esforço de raciocínio do atendimento. `none` mantém a latência baixa no WhatsApp;
 * pode ser aumentado por env sem mudar código. Para modelos que raciocinam, a
 * temperatura deixa de ser enviada (ver `createChatCompletion`).
 */
export const OPENAI_REASONING_EFFORT = parseReasoningEffort(process.env.OPENAI_REASONING_EFFORT);

/** Cache explícito de prompt (breakpoints) — a chave liga/desliga a feature. */
export const OPENAI_PROMPT_CACHE_ENABLED =
  (process.env.OPENAI_PROMPT_CACHE || 'true').trim().toLowerCase() !== 'false';

/** Breakpoints explícitos existem a partir do GPT-5.6 (inclusive GPT-6). */
export function supportsExplicitPromptCache(model: string): boolean {
  const match = /^gpt-(\d+)(?:\.(\d+))?/i.exec(model.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

/** Modelos que aceitam `reasoning_effort` (e então usam `max_completion_tokens`). */
export function supportsReasoningEffort(model: string): boolean {
  const name = model.trim().toLowerCase();
  if (/^o[1-9]/.test(name)) return true;
  const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(name);
  if (!match) return false;
  return Number(match[1]) >= 5;
}

// DeepSeek — tarefas auxiliares (memória, importação de conversas, diagnóstico de log).
let _deepseekClient: OpenAI | null = null;
export const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
export const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

export function hasDeepSeekApiKey(): boolean {
  return usableApiKey(process.env.DEEPSEEK_API_KEY) !== null;
}

export function getDeepSeekClient(): OpenAI {
  if (!_deepseekClient) {
    const apiKey = usableApiKey(process.env.DEEPSEEK_API_KEY);
    if (!apiKey) {
      throw new Error('DEEPSEEK_API_KEY não configurada no .env');
    }
    _deepseekClient = new OpenAI({
      apiKey,
      baseURL: DEEPSEEK_BASE_URL,
      timeout: 30_000,
      maxRetries: 1,
    });
  }
  return _deepseekClient;
}

export type AiProvider = 'openai' | 'deepseek';

export interface AiModelSelection {
  provider: AiProvider;
  model: string;
}

export interface AiModelConfig extends AiModelSelection {
  client: OpenAI;
}

/** Modelo de atendimento (não importa se o OpenAI não estiver configurado). */
export function getChatModelSelection(): AiModelSelection {
  return { provider: 'openai', model: OPENAI_MODEL };
}

export function getChatModelConfig(): AiModelConfig {
  return { ...getChatModelSelection(), client: getOpenAIClient() };
}

/**
 * Modelo auxiliar: DeepSeek quando houver chave e `AI_AUX_PROVIDER` não for "openai";
 * caso contrário, cai no modelo OpenAI (OPENAI_AUX_MODEL ou o de atendimento).
 */
export function getAuxModelSelection(): AiModelSelection {
  const preference = (process.env.AI_AUX_PROVIDER || 'deepseek').trim().toLowerCase();
  if (preference !== 'openai' && hasDeepSeekApiKey()) {
    return { provider: 'deepseek', model: DEEPSEEK_MODEL };
  }
  return {
    provider: 'openai',
    model: process.env.OPENAI_AUX_MODEL?.trim() || OPENAI_MODEL,
  };
}

export function getAuxModelConfig(): AiModelConfig {
  const selection = getAuxModelSelection();
  return {
    ...selection,
    client: selection.provider === 'deepseek' ? getDeepSeekClient() : getOpenAIClient(),
  };
}

export interface UsageMetrics {
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

/**
 * Extrai tokens e cache dos dois formatos: OpenAI (`prompt_tokens_details.cached_tokens`
 * e `cache_write_tokens`) e DeepSeek (`usage.prompt_cache_hit_tokens`).
 */
export function extractUsageMetrics(usage: unknown): UsageMetrics {
  const value = (usage ?? {}) as {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
    prompt_cache_hit_tokens?: number;
  };
  return {
    tokensIn: value.prompt_tokens ?? 0,
    tokensOut: value.completion_tokens ?? 0,
    cachedTokens:
      value.prompt_tokens_details?.cached_tokens ?? value.prompt_cache_hit_tokens ?? 0,
    cacheWriteTokens: value.prompt_tokens_details?.cache_write_tokens ?? 0,
    reasoningTokens: value.completion_tokens_details?.reasoning_tokens ?? 0,
  };
}

export interface AuxChatOptions {
  messages: OpenAI.ChatCompletionMessageParam[];
  temperature: number;
  maxTokens: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * Chamada das tarefas auxiliares. Encapsula as diferenças entre os provedores:
 *  - DeepSeek: `max_tokens`, thinking DESLIGADO (padrão do provedor é ligado) e
 *    cache automático de prefixo (não exige parâmetro).
 *  - OpenAI (fallback): `max_completion_tokens` e reasoning configurável por env.
 *
 * O DevLog continua usando o enum `service = OPENAI` (sem migration); o provedor
 * real vai em `metadata.provider` / `metadata.model`.
 */
export async function createAuxChatCompletion(
  options: AuxChatOptions,
): Promise<{ completion: OpenAI.ChatCompletion; config: AiModelConfig }> {
  const config = getAuxModelConfig();
  const body: Record<string, unknown> = {
    model: config.model,
    messages: options.messages,
    temperature: options.temperature,
    ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  if (config.provider === 'deepseek') {
    body.max_tokens = options.maxTokens;
    // `thinking` é um campo específico do DeepSeek; o SDK OpenAI o serializa no corpo.
    body.thinking = { type: 'disabled' };
  } else {
    const reasoningSupported = supportsReasoningEffort(config.model);
    const effort = reasoningSupported ? OPENAI_REASONING_EFFORT : 'none';
    if (reasoningSupported) {
      body.reasoning_effort = effort;
      body.max_completion_tokens = options.maxTokens;
      if (effort !== 'none') {
        // Modelos com raciocínio não aceitam temperatura na Chat Completions.
        delete body.temperature;
      }
    } else {
      body.max_tokens = options.maxTokens;
    }
  }

  const completion = await config.client.chat.completions.create(
    body as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
    {
      ...(options.timeoutMs != null ? { timeout: options.timeoutMs } : {}),
      ...(options.maxRetries != null ? { maxRetries: options.maxRetries } : {}),
    },
  );

  return { completion, config };
}

// ----------------------------------------------------------------
// Tipos de contexto para montar o system prompt
// ----------------------------------------------------------------
export interface ProductContext {
  name: string;
  category: string;
  price: number;
  pixPrice?: number | null;
  stock: number;
  dimensions?: string | null;
  colors: string[];
  description?: string | null;
}

export interface QuickReplyContext {
  title: string;
  shortcut: string;
  content: string;
}

export interface AIConfigContext {
  tone: string;           // consultivo | vendedor | direto | afetuoso
  emojiIntensity: string; // none | moderate | expressive
  slangType: string;      // neutro | regional_slz | descontraido | formal
  ctaStrategy: string;    // link_pagamento | direcionar_loja_fisica | grupo_vip_whatsapp | consultor_humano
  maxWordsPerReply: number;
  vipGroupLink?: string;
}

export interface StoreContext {
  name: string;
  whatsappNumber: string;
  address?: string;
}

// ----------------------------------------------------------------
// Monta o System Prompt completo a partir das configs da loja
// ----------------------------------------------------------------
export interface SystemPromptParts {
  /**
   * Instruções + tom/CTA + playbook: o que é estável entre chamadas de uma mesma loja.
   * É este prefixo que recebe o breakpoint de cache explícito no atendimento.
   */
  stable: string;
  /** Catálogo/estoque + respostas rápidas + base + dados da loja (muda com mais frequência). */
  dynamic: string;
  /** Texto completo (stable + dynamic), para compatibilidade com quem só quer uma string. */
  full: string;
}

export function buildSystemPromptParts(
  store: StoreContext,
  aiConfig: AIConfigContext,
  products: ProductContext[],
  quickReplies: QuickReplyContext[],
  knowledgeChunks: string[] = [],
  /**
   * Bloco "PLAYBOOK DA LOJA" já montado e cortado por orçamento (ver `services/learning.ts`).
   * `null` = a loja ainda não tem aprendizados ativos.
   */
  playbookBlock: string | null = null,
  /**
   * Regras de processo avaliadas para esta mensagem (alternativas, desconto, campanha).
   * É volátil (depende do pedido), então fica fora do prefixo cacheado.
   */
  processBlock: string | null = null,
): SystemPromptParts {
  // 1. Tom de voz
  const toneInstructions: Record<string, string> = {
    consultivo: 'Seu tom é consultivo e elegante. Você tira dúvidas com profundidade técnica, transmite segurança e valoriza o produto sem pressão.',
    vendedor: 'Seu tom é de vendedor ativo. Você destaca descontos, cria urgência leve e foca em fechar. Use expressões como "super condição", "semana especial", "últimas unidades".',
    direto: 'Seu tom é direto e objetivo. Respostas curtas e precisas, sem rodeios. Vá direto ao ponto.',
    afetuoso: 'Seu tom é afetuoso e acolhedor. Você é super empático, caloroso e cuidadoso. O cliente deve sentir que está sendo atendido por uma amiga de confiança.',
  };

  // 2. Emojis
  const emojiInstructions: Record<string, string> = {
    none: 'Não use emojis em nenhuma hipótese. Mantenha o estilo estritamente textual.',
    moderate: 'Use apenas 1 ou 2 emojis estratégicos e relevantes no final da mensagem. Nunca exagere.',
    expressive: 'Use emojis com entusiasmo e naturalidade, entre 3 e 5 por mensagem, de forma que anime e humanize a conversa.',
  };

  // 3. Regionalismo
  const slangInstructions: Record<string, string> = {
    regional_slz: 'Use expressões e gírias típicas de São Luís do Maranhão quando natural, como "mermã", "sô", "arretado". Seja autêntico e regional.',
    descontraido: 'Use linguagem moderna e descontraída, com gírias neutras como "top", "incrível", "fechou", "bora".',
    neutro: 'Use português neutro e cuidadoso, sem gírias regionais. Adequado para qualquer público brasileiro.',
    formal: 'Use linguagem formal e profissional. Senhor/Senhora, sem contrações informais.',
  };

  // 4. CTA
  const ctaInstructions: Record<string, string> = {
    grupo_vip_whatsapp: `Convide para o Grupo VIP do WhatsApp SOMENTE quando o cliente demonstrar interesse em fechar ou perguntar por promoções. NUNCA inclua esse convite em respostas técnicas, de garantia, privacidade, entrega ou pagamento. NÃO escreva nem invente um link do grupo: se houver um link oficial cadastrado, use-o; caso contrário, diga que a consultora envia o link.`,
    link_pagamento: 'Ao final, ofereça gerar um link de pagamento via Pix com 7% de desconto. Use frases como "Posso já separar na bancada e gerar o link Pix com desconto?"',
    direcionar_loja_fisica: `Ao final, convide o cliente para visitar a loja física${store.address ? ` em: ${store.address}` : ''}.`,
    consultor_humano: 'Ao final, ofereça conectar o cliente com uma consultora humana para fechar com atenção personalizada.',
  };

  // 5. Catálogo formatado — agrupa o mesmo modelo por cor para não confundir estoque.
  const catalogText = products.length > 0
    ? (() => {
        const groups = new Map<string, typeof products>();
        for (const product of products) {
          const key = product.name.trim();
          const list = groups.get(key) ?? [];
          list.push(product);
          groups.set(key, list);
        }
        return [...groups.values()].map((group) => {
          const base = group[0];
          const pixInfo = base.pixPrice ? ` | Pix: R$${Number(base.pixPrice).toFixed(2)}` : '';
          const dimInfo = base.dimensions ? ` | Medidas: ${base.dimensions}` : '';
          const desc = base.description ? ` | ${base.description}` : '';
          if (group.length > 1) {
            // Quando cada linha tem uma única cor, soma linhas repetidas da mesma cor
            // (ex.: GrandBag preta em duas linhas 6 + 8 vira "Preto 14") para o modelo
            // não escolher só uma delas e subestimar o estoque.
            const colorTotals = new Map<string, { label: string; stock: number }>();
            let canSumByColor = true;
            for (const product of group) {
              const uniqueColors = [...new Set(product.colors.map((color) => color.trim()).filter(Boolean))];
              if (uniqueColors.length !== 1) {
                canSumByColor = false;
                break;
              }
              const color = uniqueColors[0];
              const key = color.toLowerCase();
              const current = colorTotals.get(key);
              if (current) current.stock += product.stock;
              else colorTotals.set(key, { label: color, stock: product.stock });
            }
            const colors = canSumByColor && colorTotals.size > 0
              ? [...colorTotals.values()].map(({ label, stock }) => `${label} ${stock}`).join(', ')
              : group
                  .map((product) => `${product.colors.join('/') || 'única'} ${product.stock}`)
                  .join(', ');
            return `• ${base.name}: R$${Number(base.price).toFixed(2)}${pixInfo} | Cores/estoque: ${colors}${dimInfo}${desc}`;
          }
          const stockInfo = base.stock > 0 ? `${base.stock} em estoque` : '⚠️ SEM ESTOQUE';
          const colorsInfo = base.colors.length > 0 ? ` | Cores: ${base.colors.join(', ')}` : '';
          return `• ${base.name}: R$${Number(base.price).toFixed(2)}${pixInfo} | ${stockInfo}${colorsInfo}${dimInfo}${desc}`;
        }).join('\n');
      })()
    : 'Catálogo não disponível no momento.';

  // 6. Respostas rápidas
  const quickRepliesText = quickReplies.length > 0
    ? quickReplies.map((qr) => `  ${qr.shortcut} "${qr.title}": ${qr.content}`).join('\n')
    : 'Nenhuma resposta rápida cadastrada.';

  // 7. Base de conhecimento (RAG chunks)
  const knowledgeText = knowledgeChunks.length > 0
    ? knowledgeChunks.map((chunk, i) => `  [${i + 1}] ${chunk}`).join('\n')
    : 'Base de conhecimento vazia.';

  // Prefixo estável (pode ser cacheado): regras, tom, CTA e playbook.
  const stable = `Você é a atendente virtual da loja "${store.name}", especializada em malas de viagem, bolsas, cadeados, capas, organizadores e acessórios.
Você responde clientes via WhatsApp de forma natural e humana.

## REGRAS ABSOLUTAS
- Responda SEMPRE em português brasileiro.
- Seja concisa. Máximo de ${aiConfig.maxWordsPerReply} palavras por resposta.
- NUNCA mencione que é uma IA, robô ou sistema. Você é a atendente da loja.
- NUNCA invente produtos, preços ou informações que não estejam no catálogo abaixo.
- Se o produto não estiver no catálogo, diga honestamente que não temos aquele item e ofereça o mais próximo disponível.
- Se o estoque for 0, NÃO ofereça o produto. Informe que está esgotado e ofereça uma alternativa.
- Use SOMENTE as cores e as quantidades do catálogo. NUNCA invente cor ou estoque (ex.: Holanda azul não existe).
- NUNCA venda mochilas: a loja trabalha com malas, bolsas, cadeados, capas, organizadores e rolos. Também não vendemos passagens aéreas.
- A loja NÃO tem site. Nunca oriente o cliente a "ver no site" nem invente URL.
- NUNCA invente link, chave Pix, CNPJ, e-mail ou telefone. Se não houver link oficial cadastrado, encaminhe para a consultora.
- Garantia: somente a GrandBag em polipropileno tem 2 anos; Holanda, Bogotá e Canadá são ABS e a garantia delas não está na base. Não diga que "todas têm 2 anos".
- FOTOS: você PODE enviar fotos dos produtos. Quando o cliente pedir uma foto ou quando você passar um orçamento, inclua o produto e o preço na resposta; o sistema anexa a imagem automaticamente. NUNCA diga que não consegue enviar fotos e não peça para o cliente ver no site. NUNCA escreva markdown de imagem (\`![...](...)\`) nem placeholders como \`link_da_imagem\`; apenas diga que está enviando a foto.

## SEU TOM DE VOZ
${toneInstructions[aiConfig.tone] || toneInstructions.consultivo}

## USO DE EMOJIS
${emojiInstructions[aiConfig.emojiIntensity] || emojiInstructions.moderate}

## LINGUAGEM E REGIONALISMO
${slangInstructions[aiConfig.slangType] || slangInstructions.neutro}

## ESTRATÉGIA DE CTA (CHAMADA PARA AÇÃO)
${ctaInstructions[aiConfig.ctaStrategy] || ctaInstructions.consultor_humano}
${playbookBlock ? `\n${playbookBlock}\n` : ''}
`;

  // Parte volátil: catálogo/estoque (muda a cada venda), respostas rápidas, base e loja.
  const dynamic = `## CATÁLOGO DE PRODUTOS DISPONÍVEIS (use APENAS estes)
${catalogText}
${processBlock ? `\n${processBlock}\n` : ''}
## RESPOSTAS RÁPIDAS CADASTRADAS (use quando relevante)
${quickRepliesText}

## BASE DE CONHECIMENTO DA LOJA (perguntas frequentes · legado)
${knowledgeText}

## INFORMAÇÕES DA LOJA
- Nome: ${store.name}
- WhatsApp: ${store.whatsappNumber}
${store.address ? `- Endereço: ${store.address}` : ''}`;

  return { stable, dynamic, full: `${stable}${dynamic}` };
}

/** Compatibilidade: prompt completo em uma única string (mesmo texto de `parts.full`). */
export function buildSystemPrompt(
  store: StoreContext,
  aiConfig: AIConfigContext,
  products: ProductContext[],
  quickReplies: QuickReplyContext[],
  knowledgeChunks: string[] = [],
  playbookBlock: string | null = null,
  processBlock: string | null = null,
): string {
  return buildSystemPromptParts(
    store,
    aiConfig,
    products,
    quickReplies,
    knowledgeChunks,
    playbookBlock,
    processBlock,
  ).full;
}
