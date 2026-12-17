/**
 * Estimativa de custo das chamadas de IA em USD.
 *
 * Usada nos DevLogs (metadata.costUsd de cada chamada e resumo de 30 dias).
 * Preços oficiais consultados em 17/12/2026 — revise quando trocar de modelo.
 *
 *  - Tokens de entrada: `tokensIn` inclui cache hit e cache write. Os três grupos
 *    (comum, cache hit, cache write) são cobrados em tarifas diferentes e somam
 *    exatamente `tokensIn` (sem cobrança aditiva no write).
 *  - DeepSeek: preço off-peak/peak por faixa UTC; cache hit não tem cobrança de write.
 */

export interface ModelPricing {
  /** USD por 1M de tokens de entrada (sem cache). */
  input: number;
  /** USD por 1M de tokens de saída. */
  output: number;
  /** USD por 1M de tokens de entrada lidos do cache. */
  cachedInput: number;
  /** USD por 1M de tokens de entrada gravados no cache. */
  cacheWriteInput: number;
}

const OPENAI_PRICING: Record<string, ModelPricing> = {
  'gpt-6-luna': { input: 0.1, output: 0.5, cachedInput: 0.01, cacheWriteInput: 0.125 },
  'gpt-6.1-terra': { input: 1, output: 5, cachedInput: 0.05, cacheWriteInput: 1.25 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cachedInput: 0.075, cacheWriteInput: 0.15 },
  'gpt-4o': { input: 2.5, output: 10, cachedInput: 1.25, cacheWriteInput: 2.5 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cachedInput: 0.1, cacheWriteInput: 0.4 },
};

const DEEPSEEK_OFF_PEAK: ModelPricing = {
  input: 0.15,
  output: 0.6,
  cachedInput: 0.003,
  cacheWriteInput: 0.15,
};

const DEEPSEEK_PEAK: ModelPricing = {
  input: 0.3,
  output: 1.2,
  cachedInput: 0.006,
  cacheWriteInput: 0.3,
};

/** Modelo usado nas chamadas antigas que não gravaram `metadata.costUsd`. */
export const LEGACY_COST_MODEL = 'gpt-4o-mini';

/**
 * Pico do DeepSeek: 01:00–04:00 e 06:00–10:00 UTC, de segunda a sexta.
 * Feriados chineses não são considerados (estimativa best-effort).
 */
export function isDeepSeekPeak(at: Date = new Date()): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

export interface AiCostInput {
  provider?: string | null;
  model?: string | null;
  tokensIn: number;
  tokensOut: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  /** Momento da chamada (para o preço peak/off-peak do DeepSeek). */
  at?: Date;
}

export function estimateAiCostUsd(input: AiCostInput): number {
  const model = (input.model || '').trim().toLowerCase();
  const isDeepSeek = input.provider === 'deepseek' || model.startsWith('deepseek-');

  let pricing: ModelPricing;
  if (isDeepSeek) {
    pricing = isDeepSeekPeak(input.at) ? DEEPSEEK_PEAK : DEEPSEEK_OFF_PEAK;
  } else {
    pricing = OPENAI_PRICING[model] || OPENAI_PRICING[LEGACY_COST_MODEL];
  }

  const tokensIn = Math.max(0, input.tokensIn || 0);
  const tokensOut = Math.max(0, input.tokensOut || 0);
  const cached = Math.min(tokensIn, Math.max(0, input.cachedTokens || 0));
  const written = Math.min(tokensIn - cached, Math.max(0, input.cacheWriteTokens || 0));
  const uncached = Math.max(0, tokensIn - cached - written);

  return (
    uncached * pricing.input +
    cached * pricing.cachedInput +
    written * pricing.cacheWriteInput +
    tokensOut * pricing.output
  ) / 1_000_000;
}
