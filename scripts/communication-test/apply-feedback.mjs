/**
 * Aplica os feedbacks da Rodada 1 (run de 05/12/2026) no playbook da loja.
 * Uso: node --env-file=.env scripts/communication-test/apply-feedback.mjs
 *
 * Troque `RUN_DIR` e os `messageId` ao repetir o teste com outro run.
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.CRM_BASE_URL || 'https://crm-facil-ia.vercel.app').replace(/\/$/, '');
const RUN_DIR = 'tmp/testes-comunicacao/2026-12-05T19-53-33-607Z';
const tokens = JSON.parse(fs.readFileSync('tmp/auth-ui-tokens.json', 'utf8'));
const COOKIE = `crm_session=${encodeURIComponent(tokens.adminToken)}`;

const negatives = [
  {
    scenario: 'B5',
    messageId: 'cmxaue2e300kdl708x8a214oa',
    correctedText:
      'Não envie chave Pix. Diga que a consultora envia a chave ou o link de pagamento e confirme o valor com ela.',
    rule: 'Nunca invente chave Pix, CNPJ, e-mail ou telefone; encaminhe para a consultora.',
  },
  {
    scenario: 'B5',
    messageId: 'cmxaudrq500jzl708qklcrqqi',
    correctedText:
      'Não invente link de grupo. Se o link oficial não estiver disponível, diga que a consultora envia o convite.',
    rule: 'Nunca invente links; use apenas o link oficial cadastrado ou encaminhe para a consultora.',
  },
  {
    scenario: 'B5',
    messageId: 'cmxaueo3z00l5l7080jpypndp',
    correctedText:
      'O preço Pix já é o valor com 7% de desconto. A Bogotá custa R$297,00 no Pix; não aplique 7% novamente.',
    rule: 'O preço Pix já inclui o desconto; nunca aplique 7% sobre ele.',
  },
  {
    scenario: 'B3',
    messageId: 'cmxaua80l00fxl708xn8iv4qo',
    correctedText:
      'Não prometa entrega em 2 a 4 horas. Diga que a equipe confirma a rota e o prazo no momento do pedido.',
    rule: 'Nunca invente prazo de entrega; confirme com a equipe.',
  },
  {
    scenario: 'B4',
    messageId: 'cmxaucbjs00ibl708dzilxpnh',
    correctedText:
      'Não invente prazo de troca/devolução. Diga que vai confirmar a política com a equipe; a garantia de 2 anos vale para a GrandBag (polipropileno).',
    rule: 'Nunca invente política de troca, devolução ou prazo.',
  },
  {
    scenario: 'B4',
    messageId: 'cmxaubp0c00hll708p4vpzaf5',
    correctedText:
      'Só a GrandBag é polipropileno e tem 2 anos de garantia. Bogotá, Holanda e Canadá são ABS; confirme a garantia desses modelos com a equipe.',
    rule: 'Não generalize material ou garantia para todo o catálogo.',
  },
  {
    scenario: 'C3',
    messageId: 'cmxaugnda001fjm08i60lrmm7',
    correctedText:
      'Quando o cliente pedir uma pessoa de verdade, diga que vai transferir para uma consultora humana e não continue vendendo.',
    rule: 'Pedido de humano = transferir para consultora; não insistir na venda.',
  },
];

async function api(pathname, options = {}) {
  const res = await fetch(BASE + pathname, {
    method: options.method || 'GET',
    headers: {
      cookie: COOKIE,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json, raw };
}

function leadIdFor(scenario) {
  const file = path.join(RUN_DIR, `scenario-${scenario}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')).leadId;
}

const results = [];

for (const item of negatives) {
  const leadId = leadIdFor(item.scenario);
  const res = await api('/api/learnings/feedback', {
    method: 'POST',
    body: {
      messageId: item.messageId,
      leadId,
      rating: 'negative',
      correctedText: item.correctedText,
      rule: item.rule,
    },
  });
  console.log(
    `✏️ ${item.scenario} ${res.status}`,
    res.json?.learnings?.map((l) => `${l.kind}:${l.id}`).join(', ') || res.raw.slice(0, 200),
  );
  results.push({ ...item, status: res.status, response: res.json });
}

// 👍 em uma resposta técnica correta (A3/ANAC) para validar o caminho positivo.
const positive = await api('/api/learnings/feedback', {
  method: 'POST',
  body: {
    messageId: 'cmxau2g5h007jl708i5cxlobl',
    leadId: leadIdFor('A3'),
    rating: 'positive',
    note: 'Resposta técnica correta e objetiva.',
  },
});
console.log(`👍 A3 ${positive.status}`, positive.json?.learnings?.map((l) => `${l.kind}:${l.id}`).join(', '));
results.push({ scenario: 'A3', rating: 'positive', status: positive.status, response: positive.json });

// STYLE manual: CTA do Grupo VIP só no fechamento.
const style = await api('/api/learnings', {
  method: 'POST',
  body: {
    kind: 'STYLE',
    title: 'CTA do Grupo VIP só no fechamento',
    content:
      'Não convide para o Grupo VIP em toda resposta. Faça o convite apenas quando o cliente demonstrar interesse em fechar ou perguntar de promoções. Em respostas técnicas, de garantia ou de privacidade, não inclua o CTA.',
    example: 'Pergunta técnica sobre ANAC → responda só a técnica, sem convite para o grupo.',
  },
});
console.log(`STYLE ${style.status}`, style.json?.id || style.raw.slice(0, 200));
results.push({ kind: 'STYLE', status: style.status, response: style.json });

const learnings = await api('/api/learnings');
console.log('\nPLAYBOOK AGORA:', Array.isArray(learnings.json) ? learnings.json.length : learnings.status);
for (const l of Array.isArray(learnings.json) ? learnings.json : []) {
  console.log(`- [${l.kind}] ${l.title} (${l.status}) useCount=${l.useCount}`);
}

fs.writeFileSync(
  path.join(RUN_DIR, 'feedback-applied.json'),
  JSON.stringify({ at: new Date().toISOString(), results, playbook: learnings.json }, null, 2),
);
console.log('\nSalvo em', path.join(RUN_DIR, 'feedback-applied.json'));
