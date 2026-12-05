/**
 * Ajusta o playbook para o teste caber no orçamento de ~800 tokens.
 *
 * Descoberta da Rodada 2: com 16 itens (7 CORRECTIONs longas + 6 RULEs + FAQ + STYLE),
 * só 4 itens cabiam (772 tokens) e as regras de Pix/VIP ficavam de fora. Aqui:
 *  - arquivamos as CORRECTIONs (o texto delas inclui a resposta errada inteira e é o que
 *    mais consome orçamento); as RULEs curtas permanecem e cobrem a mesma orientação;
 *  - adicionamos um CTA com o link fictício oficial do Grupo VIP, para a IA não inventar.
 */
import fs from 'node:fs';

const BASE = (process.env.CRM_BASE_URL || 'https://crm-facil-ia.vercel.app').replace(/\/$/, '');
const tokens = JSON.parse(fs.readFileSync('tmp/auth-ui-tokens.json', 'utf8'));
const COOKIE = `crm_session=${encodeURIComponent(tokens.adminToken)}`;

async function api(pathname, options = {}) {
  const res = await fetch(BASE + pathname, {
    method: options.method || 'GET',
    headers: { cookie: COOKIE, ...(options.body ? { 'content-type': 'application/json' } : {}) },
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

const list = await api('/api/learnings?status=active');
const active = Array.isArray(list.json) ? list.json : [];
console.log('Ativos antes:', active.length);

for (const item of active) {
  if (item.kind !== 'correction') continue;
  const res = await api(`/api/learnings/${item.id}`, {
    method: 'PATCH',
    body: { status: 'ARCHIVED' },
  });
  console.log(`arquivada correction ${item.id} → ${res.status}`);
}

const cta = await api('/api/learnings', {
  method: 'POST',
  body: {
    kind: 'CTA',
    title: 'Link oficial do Grupo VIP',
    content:
      'Quando o cliente pedir o link do Grupo VIP, envie exatamente este link: https://chat.whatsapp.com/ExemploGrupoVipMalasSLZ. Não invente outro link.',
    example: 'Cliente: me manda o link do grupo vip → IA: https://chat.whatsapp.com/ExemploGrupoVipMalasSLZ',
  },
});
console.log('CTA link oficial:', cta.status, cta.json?.id || cta.raw.slice(0, 200));

const after = await api('/api/learnings?status=active');
const remaining = Array.isArray(after.json) ? after.json : [];
console.log('\nAtivos depois:', remaining.length);
for (const item of remaining) console.log(`- [${item.kind}] ${item.title}`);
fs.writeFileSync('tmp/testes-comunicacao/playbook-after-prune.json', JSON.stringify(remaining, null, 2));
