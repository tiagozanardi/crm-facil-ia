/**
 * Testes determinísticos do guardrail de estoque (sem banco, sem IA).
 * Uso: npm run test:stock-guardrail
 */
import assert from 'node:assert/strict';
import {
  buildStockIndex,
  buildStockRepairMessage,
  checkStockClaims,
  enforceStockGuard,
  STOCK_GUARD_FALLBACK_TEXT,
  type StockViolation,
} from '../server/services/stockGuardrail.js';
import { buildSystemPrompt } from '../server/services/openai.js';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error instanceof Error ? error.message : error);
  }
}

const index = buildStockIndex([
  { id: 'h-preto', name: 'Mala de Bordo 10kg Holanda RedTec (ABS)', colors: ['Preto'], stock: 2 },
  { id: 'h-laranja', name: 'Mala de Bordo 10kg Holanda RedTec (ABS)', colors: ['Laranja'], stock: 1 },
  { id: 'h-amarelo', name: 'Mala de Bordo 10kg Holanda RedTec (ABS)', colors: ['Amarelo'], stock: 1 },
  { id: 'h-prata', name: 'Mala de Bordo 10kg Holanda RedTec (ABS)', colors: ['Prata'], stock: 2 },
  { id: 'b-cafe', name: 'Mala de Bordo 10kg Bogotá RedTec (ABS)', colors: ['Café'], stock: 2 },
  { id: 'b-preto', name: 'Mala de Bordo 10kg Bogotá RedTec (ABS)', colors: ['Preto'], stock: 1 },
  { id: 'g-1', name: 'Mala de Bordo 10kg GrandBag (Polipropileno)', colors: ['Preto'], stock: 6 },
  { id: 'g-2', name: 'Mala de Bordo 10kg GrandBag (Polipropileno)', colors: ['Preto'], stock: 8 },
  { id: 'canada', name: 'Mala de Bordo 10kg Canadá RedTec (ABS)', colors: ['Cinza'], stock: 0 },
  { id: 'bolsa', name: 'Bolsa de Viagem', colors: ['Preto', 'Azul Marinho', 'Vinho', 'Vermelho'], stock: 20 },
  { id: 'capa', name: 'Capa para Mala de Bordo 10kg', colors: ['Preto', 'Lilás', 'Azul', 'Vinho'], stock: 80 },
  {
    id: 'kit',
    name: 'Kit Organizadores de Bagagem 6 Peças',
    colors: ['Cinza', 'Vinho', 'Azul Marinho', 'Rosa bebê', 'Rosa Pink', 'Verde'],
    stock: 10,
  },
  { id: 'mini', name: 'Mini Rolo Adesivo', colors: ['Padrão'], stock: 4 },
  { id: 'tuff', name: 'Tuff Sem Passar', colors: ['Padrão'], stock: 4 },
]);

const types = (text: string): string[] =>
  checkStockClaims(text, index).map((violation) => violation.type);

const noViolations = (label: string, text: string) => {
  const violations = checkStockClaims(text, index);
  assert.deepEqual(
    violations.map((violation) => violation.type),
    [],
    `${label}: esperava nenhuma violação, veio ${JSON.stringify(violations)}`,
  );
};

const hasViolation = (label: string, text: string, type: StockViolation['type']) => {
  const violations = checkStockClaims(text, index);
  assert.ok(
    violations.some((violation) => violation.type === type),
    `${label}: esperava ${type}, veio ${JSON.stringify(violations.map((v) => v.type))}`,
  );
};

async function runTests(): Promise<void> {
await test('índice: soma variantes duplicadas e mantém estoque por cor', () => {
  const grandbag = [...index.groups.values()].find((group) => group.name.includes('GrandBag'))!;
  assert.equal(grandbag.totalStock, 14);
  assert.equal(grandbag.colors.get('preto')?.stock, 14);

  const bolsa = [...index.groups.values()].find((group) => group.name === 'Bolsa de Viagem')!;
  assert.equal(bolsa.totalStock, 20);
  assert.equal(bolsa.colors.get('vinho')?.stock, null);
  assert.equal(bolsa.colors.get('vinho')?.available, true);

  const canada = [...index.groups.values()].find((group) => group.name.includes('Canadá'))!;
  assert.equal(canada.colors.get('cinza')?.stock, 0);
  assert.equal(canada.colors.get('cinza')?.available, false);
});

await test('resposta correta com cores e quantidades passa', () => {
  noViolations('lista válida', 'Temos a Holanda laranja com 1 unidade e a preta com 2.');
  noViolations('preço com R$', 'A Holanda laranja custa R$ 298,80.');
  noViolations('medidas ANAC', 'A Holanda laranja tem medidas 55 x 35 x 25 cm.');
  noViolations('preço escrito por extenso', 'A Holanda laranja custa 298,80 reais.');
  noViolations('negação de cor inexistente', 'Não temos a Holanda em azul.');
  noViolations('negação correta com contraste', 'Não temos Holanda azul, mas temos laranja.');
  noViolations('cor disponível negada com correta', 'Não temos a cor azul, mas a laranja está disponível.');
  noViolations('cores listadas sem quantidade', 'Temos Holanda laranja, amarelo e prata.');
  noViolations('estoque por cor de mala', 'Temos 2 Holanda pretas e 1 laranja.');
  noViolations('desconto de estoque por cor', 'Temos 1 Bogotá preta.');
  noViolations('variante correta de gênero/plural', 'Temos 2 Holandas pretas.');
  noViolations('GrandBag com estoque somado', 'Temos 14 GrandBag pretas.');
  noViolations('preço no meio da frase', 'Temos 1 Holanda laranja por R$ 298,80.');
  noViolations('cor existente com quantidade', 'A capa azul está disponível com 80 unidades.');
  noViolations('cor por alias genérico', 'Temos 10 Bolsas de Viagem na cor vinho.');
  noViolations('cor de produto com várias cores', 'A Bolsa de Viagem azul marinho está disponível.');
  noViolations('negação de cor realmente esgotada', 'A Canadá cinza está esgotada.');
  noViolations('cor inexistente negada', 'A Holanda azul não está disponível.');
  noViolations('sem cor, produto com estoque', 'Temos a Holanda disponível.');
  noViolations('negação de quantidade maior que estoque', 'Não temos 3 Bogotá pretas, temos só 1.');
noViolations(
  'quantidade pedida ≠ estoque prometido',
  'Das 3 Bogotá pretas, temos apenas 1 disponível.',
);
  noViolations('número de modelo/dimensão', 'A mala 10kg laranja é ótima.');
  noViolations('quantidades de produtos diferentes na mesma frase', 'Temos 1 mala de bordo 10kg Bogotá preta disponível e 2 malas de bordo 10kg Holanda, mas não temos a cor azul.');
  noViolations('lista numerada não é quantidade', 'Temos: 1. GrandBag - Preto 2. Bogotá - Preto e Café 3. Holanda - Laranja, Preto e Prata 4. Capa - Azul.');
  noViolations('"padrão" não é cor', 'A Bogotá atende ao padrão ANAC e temos o Mini Rolo Adesivo padrão.');
});

await test('detecta cor inexistente', () => {
  hasViolation('azul na Holanda', 'A Holanda azul está disponível.', 'unknown_color');
  hasViolation('azul na Bogotá', 'Temos Bogotá azul com 2 unidades.', 'unknown_color');
});

await test('detecta cor cadastrada sem estoque', () => {
  hasViolation('Canadá cinza', 'Temos a Canadá cinza.', 'unavailable_color');
});

await test('detecta cor disponível dita como esgotada', () => {
  hasViolation('Holanda laranja', 'A Holanda laranja está esgotada.', 'false_unavailable');
  hasViolation('Holanda prata negada', 'Não temos a Holanda prata.', 'false_unavailable');
  hasViolation('negativa de quantidade falsa', 'Não temos 1 Holanda laranja.', 'false_unavailable');
});

await test('detecta quantidade acima do estoque', () => {
  hasViolation('3 Bogotá pretas', 'Temos 3 Bogotá pretas.', 'quantity_exceeds_stock');
  hasViolation('3 Holanda pretas', 'Temos 3 Holanda pretas.', 'quantity_exceeds_stock');
  hasViolation('2 Bogotá pretas (estoque 1)', 'Consigo 2 Bogotá pretas.', 'quantity_exceeds_stock');
  hasViolation('15 GrandBag pretas', 'Temos 15 GrandBag pretas.', 'quantity_exceeds_stock');
  hasViolation('mais que o total da bolsa', 'Temos 21 Bolsas de Viagem azul marinho.', 'quantity_exceeds_stock');
  hasViolation('estoque total de produto sem cor', 'Temos 7 Holandas.', 'quantity_exceeds_stock');
  hasViolation('quantidade por extenso', 'Temos duas Bogotá pretas.', 'quantity_exceeds_stock');
});

await test('detecta produto sem estoque oferecido', () => {
  hasViolation('Canadá sem cor', 'Temos a Canadá disponível.', 'unavailable_product');
});

await test('não confunde preço/dimensão/data com quantidade', () => {
  noViolations('preço antes da cor', 'Por R$ 298,80 a Holanda laranja sai hoje.');
  noViolations('data', 'Temos a Holanda laranja para retirada dia 20.');
  noViolations('prazo', 'A Holanda laranja chega em 2 dias.');
  noViolations('preço com centavos', 'A GrandBag preta custa 317,28 no Pix.');
});

await test('negação de cor com contraste não gera falso positivo', () => {
  noViolations('contraste com mas', 'Não temos azul, mas temos a Holanda laranja.');
  noViolations('contraste com apenas', 'Não temos azul, apenas a Holanda laranja.');
  noViolations('duas frases', 'Não temos azul. A Holanda laranja está disponível.');
  noViolations('pergunta sobre esgotado', 'A Holanda laranja está disponível. Quer que eu separe?');
});

await test('catálogo do prompt soma linhas repetidas da mesma cor', () => {
  const base = {
    name: 'Mala de Bordo 10kg GrandBag (Polipropileno)',
    category: 'bordo',
    price: 317.28,
    pixPrice: 286.2,
    dimensions: '55 x 35 x 25 cm (Padrão ANAC)',
    colors: ['Preto'],
    description: null,
  };
  const prompt = buildSystemPrompt(
    { name: 'Malas SLZ', whatsappNumber: '+55 98 98845-1290' },
    {
      tone: 'consultivo',
      emojiIntensity: 'moderate',
      slangType: 'neutro',
      ctaStrategy: 'consultor_humano',
      maxWordsPerReply: 55,
    },
    [
      { ...base, stock: 6 },
      { ...base, stock: 8 },
    ],
    [],
    [],
    null,
  );
  assert.match(prompt, /Cores\/estoque: Preto 14\b/);
});

await test('prompt de correção contém fatos reais do catálogo', () => {
  const violations = checkStockClaims('Temos 3 Bogotá pretas e 2 Holanda azuis.', index);
  const prompt = buildStockRepairMessage(violations, index, 55);
  assert.match(prompt, /Bogotá/);
  assert.match(prompt, /Holanda/);
  assert.match(prompt, /Preto 1/);
  assert.match(prompt, /55 palavras/);
});

await test('enforceStockGuard: resposta limpa não chama reparo', async () => {
  let called = false;
  const result = await enforceStockGuard({
    responseText: 'Temos a Holanda laranja com 1 unidade.',
    index,
    maxWordsPerReply: 55,
    repair: async () => {
      called = true;
      return 'não deveria ser chamado';
    },
  });
  assert.equal(result.action, 'pass');
  assert.equal(result.repairAttempted, false);
  assert.equal(called, false);
  assert.equal(result.text, 'Temos a Holanda laranja com 1 unidade.');
});

await test('enforceStockGuard: repara com sucesso', async () => {
  let promptSeen = '';
  const result = await enforceStockGuard({
    responseText: 'A Holanda azul está disponível.',
    index,
    maxWordsPerReply: 55,
    repair: async (prompt) => {
      promptSeen = prompt;
      return 'Não temos a Holanda em azul. Temos em preto, laranja, amarelo e prata.';
    },
  });
  assert.equal(result.action, 'repaired');
  assert.equal(result.repairAttempted, true);
  assert.equal(result.violations[0]?.type, 'unknown_color');
  assert.match(promptSeen, /Holanda/);
  assert.match(result.text, /Não temos a Holanda em azul/);
});

await test('enforceStockGuard: usa fallback se um reparo ainda viola', async () => {
  const result = await enforceStockGuard({
    responseText: 'Temos 3 Bogotá pretas.',
    index,
    maxWordsPerReply: 55,
    repair: async () => 'Temos 3 Bogotá pretas.',
  });
  assert.equal(result.action, 'blocked');
  assert.equal(result.text, STOCK_GUARD_FALLBACK_TEXT);
  assert.equal(result.repairViolations[0]?.type, 'quantity_exceeds_stock');
});

await test('enforceStockGuard: usa fallback se o reparo falhar', async () => {
  const result = await enforceStockGuard({
    responseText: 'A Holanda azul está disponível.',
    index,
    maxWordsPerReply: 55,
    repair: async () => {
      throw new Error('falha simulada');
    },
  });
  assert.equal(result.action, 'blocked');
  assert.equal(result.text, STOCK_GUARD_FALLBACK_TEXT);
  assert.equal(result.repairAttempted, true);
  assert.match(result.repairError ?? '', /falha simulada/);
});

await test('enforceStockGuard: sem função de reparo, bloqueia', async () => {
  const result = await enforceStockGuard({
    responseText: 'Temos 3 Bogotá pretas.',
    index,
    maxWordsPerReply: 55,
  });
  assert.equal(result.action, 'blocked');
  assert.equal(result.text, STOCK_GUARD_FALLBACK_TEXT);
  assert.equal(result.repairAttempted, false);
});

}

void runTests()
  .then(() => {
    console.log(`\n${passed} testes verdes, ${failed} vermelhos.`);
    if (failed > 0) process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
