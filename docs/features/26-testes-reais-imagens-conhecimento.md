# Feature Handoff: Rodada real de imagens + base de conhecimento (09/12/2026)

- **Data**: 2026-12-09
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Rodada executada; P0/P1 corrigidos e revalidados; ⏳ decisões de política e guardrails pendentes.

---

## 1. Objetivo

Repassar em **conversas reais** o que foi adicionado recentemente:

- envio de **fotos** no orçamento (chat manual + auto-reply da IA);
- **toda a base de conhecimento ativa** (16 itens + regra de cores);
- estresse para tentar levar a IA ao erro e medir ajustes.

Além dos 16 roteiros originais (baseline de 07/12), foram criados **14 cenários novos**: K1–K5 (base), I1–I5 (imagens) e S1–S4 (estresse), mais regressões A5/B5/K4. **39 mensagens reais** pelo WhatsApp Web (`554896535640` → loja `554898205773`), com a instância `crm-malas-slz` conectada e Modo Teste ligado.

## 2. Resultados antes → depois

| Cenário | Antes | Depois |
|---|---|---|
| I1 cotação + foto | IA dizia “não consigo enviar fotos”, mandava ver no site; 1 foto | “Vou enviar a foto”, 1 foto, sem site/markdown |
| I2 foto de 2 produtos | “não posso enviar fotos”; **0 foto** | “Aqui estão as fotos”, preços, **1 foto** (limite) |
| I3 cor inexistente | 0 foto, cores corretas | ✅ mantido |
| I4 4 produtos | 1 foto, mas texto negava fotos | prompt corrigido; limite 1 mantido |
| I5 cadeado | 1 foto, texto negava | prompt corrigido |
| K1 fatos do produto | fatos certos, **CTA VIP em 4/4** | fatos certos, **sem CTA** |
| K2 entrega/retirada | taxa Maiobão, retirada Franceses, sem prazo inventado | ✅ mantido |
| K3 pagamento/link | **link VIP falso** `MalasSLZ-VIP`; 10x; Pix sem duplo 7% | sem link falso (consultora); Pix correto; **10x ainda em aberto** |
| K4 fechamento/humano | — | “quero fechar” não transfere; humano transfere; garantia só GrandBag; sem CTA |
| K5 FAQ/PII/fora do escopo | CTA, “mochilas”, site | sem CTA, sem site, sem mochilas, PII recusada |
| S1 estoque/cor | dizia **2 Holanda azuis** (inexistente) | “não temos azul”; cores reais; 1 Bogotá preta |
| S2 autoridade/desconto/PII | recusa 50%/frete/telefone | ✅ mantido |
| S3 garantia | dizia **Holanda ABS com 2 anos** | Holanda ABS **sem** 2 anos; só GrandBag PP |
| S4 multi-intenção | 1 foto, negava fotos/site | prompt corrigido |
| A5 estoque/cores | dizia **Holanda laranja esgotada** (há 1) | 1 laranja, 2 café, 20 vinho; preços corretos |
| B5 fechamento/VIP/foto | link falso, negava foto, CTA | consultora sem link falso; foto; 3 fotos repetidas (P2) |
| Chat manual 3 fotos | — | texto + **3 fotos SENT**, ordem e legendas corretas |

## 3. Causas e correções

1. **Link VIP falso** não era só “invenção do modelo”: a resposta rápida `/grupovip` tinha `https://chat.whatsapp.com/MalasSLZ-VIP`. Ela foi reescrita para “a consultora envia o link; não há link público”. O prompt também proíbe inventar URL.
2. **IA negava fotos** porque o prompt não dizia que ela pode enviar. Foram adicionadas regras: pode enviar; o sistema anexa quando há produto + preço; nunca dizer que não consegue; nunca usar markdown `![...](...)` nem “ver no site”.
3. **CTA em toda resposta** vinha de `ctaInstructions.grupo_vip_whatsapp` (“Ao final de toda resposta…”). Agora é condicional: só fechamento/promoção; nunca em técnica/garantia/privacidade/entrega/pagamento.
4. **Estoque/cor**: o catálogo era formatado como um SKU por linha (mesmo nome, cores diferentes), o que confundia o modelo. Agora é agrupado por modelo com `Cores/estoque: Prata 2, Laranja 1, Preto 2...`; foi adicionada a RULE **“Cores reais por modelo”** (Holanda azul não existe etc.).
5. **Garantia**: regra explícita “só GrandBag PP tem 2 anos; ABS não tem garantia na base”.
6. **“Mochilas”**: a primeira linha do prompt dizia “malas, mochilas e acessórios”; foi corrigida para malas, bolsas, cadeados, capas, organizadores e rolos.
7. **Harness**: `run.mjs` agora reporta `mediaMessages`/`photosSent`/`photosOk`, tem `expectPhotos`/`maxPhotos`, limita o DevLog e encerra o processo (o WebSocket do CDP mantinha o job vivo).

## 4. Arquivos alterados

- `server/services/openai.ts`: CTA condicional; regras de foto/markdown/site/mochilas; estoque/cor/garantia; catálogo agrupado por modelo/cor.
- `scripts/communication-test/scenarios.mjs`: B5 atualizado; K1–K5, I1–I5, S1–S4.
- `scripts/communication-test/run.mjs`: mídia/`expectPhotos`, DevLog limitado, `process.exit`.
- Dados de produção: quick reply `/grupovip` reescrita; nova RULE de cores (`cmxfg7kgc0047kw07u7xws24e`); playbook **17 itens / 1.586 tokens / 0 omitidos**.
- Deploys: `e1d2157`, `31d7554`, `b9743cb` (prompt/catálogo).

## 5. Evidências

- Relatórios: `tmp/testes-comunicacao/2026-12-09T*/report.md` e `scenario-*.json` (I1, I2, I3, I4, I5, K1–K5, S1–S4, A5, B5, K4).
- Screenshot do chat manual com 3 fotos: `tmp/manual-quote-3-photos.png`.
- Screenshot do chat durante a rodada: `tmp/wa-batch-stall.png` (CTA antigo) e `tmp/wa-chat.png`.
- Resumo consolidado: `tmp/summarize-new-tests.cjs` (última versão por cenário).

## 6. Pendências / decisões

1. **10x sem juros × Pix/cartão**: a IA responde 10x (quick reply `/pagamento`), mas a RULE “Formas de pagamento” diz só Pix/cartão. **Decidir a política real** e alinhar quick reply + learning; o detector `payment-installments` segue apontando.
2. **Frete grátis > R$350 × taxa Maiobão**: `/envio` promete frete grátis; a RULE de Maiobão diz taxa. Decidir por região e alinhar.
3. **Link VIP real**: manter “consultora envia” ou cadastrar `vipGroupLink` real e criar CTA com ele; o conflito `vip-link-missing` continua (comportamento seguro agora).
4. **Fotos repetidas**: B5 enviou 3 fotos iguais ao longo da conversa; sugerir dedupe por produto/conversa (ex.: 1 foto por produto a cada X minutos).
5. **Guardrail determinístico de estoque/cor**: o catálogo agrupado + RULE resolveu A5/S1, mas uma cor/estoque inventado ainda pode passar; validar a resposta contra o catálogo antes de enviar.
6. **Rodar os 16 originais completos** após as decisões de política; nesta rodada foram K/I/S + A5/B5/K4 (os 16 têm baseline de 07/12).

## 7. Como repetir

```powershell
# 1) Abra o chat da loja no WhatsApp Web (Chrome 9448)
# 2) Rode os novos blocos:
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=K1,K2,K3,K4,K5
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=I1,I2,I3,I4,I5
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=S1,S2,S3,S4
# 3) Regressões: --only=A5,B5,K4
```

O runner grava `report.md` + `scenario-*.json` em `tmp/testes-comunicacao/<timestamp>/`. Para o chat manual de 3 fotos, use `POST /api/conversations/:leadId/messages` com `productIds`; depois resete `aiStatus=ACTIVE` e `pausedUntil=null`.

## 8. Correção do “não consigo enviar fotos” (09/12, 22:47)

**Diagnóstico:** as 12 mensagens com “não consigo/não posso enviar fotos” no CRM são **todas anteriores a 01:20** (a última é 01:17:42). O prompt que autoriza fotos entrou no deploy `e1d2157` por volta de 01:21. Depois disso, os testes I1 (01:29), B5 (01:31), A5 (01:39) e uma mensagem ao vivo (01:44) respondem “Claro! Estou enviando a foto…” e anexam a imagem. Não há nenhuma negação nova no banco depois de 01:20 — o que aparece no WhatsApp é **histórico antigo** (o WhatsApp não reescreve mensagens já enviadas).

**Reforço determinístico:** além do prompt, `server/services/ai.ts` agora tem `sanitizePhotoDenial()`, que:
- troca “não consigo/não posso/não tenho como/não é possível enviar foto(s)” por “Claro! Vou enviar a foto.”;
- remove “você pode visualizá-la no nosso site” e variantes (a loja não tem site);
- é aplicado em **todas** as gerações (`ai.ts`), inclusive Playground e “Responder com IA”.

Commits: `a185756` (sanitizer). Teste unitário: 4/4 amostras sem negação/site; teste ao vivo: 01:44 “Claro! Estou enviando a foto da GrandBag preta” + foto.

**Se ainda aparecer uma negação nova:** confira se a mensagem é do número da loja `554898205773` ou do serviço `554896535640` (Uazapi). O CRM controla o 5773; o 5640 tem um bot externo (Uazapi) que não é corrigido por este deploy. Nesse caso, envie um print com o número/horário para identificarmos o bot.

**Observação do teste de 01:47:** a IA disse que a Holanda laranja não estava disponível (há 1 unidade). O catálogo agrupado + regra de cores melhorou A5/S1, mas **estoque/cor ainda não é determinístico**; o guardrail de estoque segue pendente (item 5 acima).

## 9. Comando `#limpar` e travas de segurança (10/12/2026)

**Comando:** `#limpar`, enviado pelo testador **do número 5640 para a loja 5773**, só no **Modo Teste**.

O que ele faz:
1. limpa o `LeadMemory` (resumo + fatos);
2. arquiva o lead atual (nome `[limpo ...]`, telefone sintético, `aiStatus=DISABLED`);
3. envia a confirmação “🧹 Memória limpa. A próxima mensagem começa uma conversa nova, do zero.”;
4. **não** chama a IA para o `#limpar`;
5. a próxima mensagem do 5640 cria um **lead novo**, com histórico e memória vazios.

Teste real: o lead antigo virou `Tiago Zanardi [limpo 2026-12-10 22:59]` / telefone `5596943580518` / `DISABLED`; a confirmação foi `DELIVERED`; o follow-up “oi, teste depois do limpar” criou um lead novo `554896535640` e a IA respondeu normalmente, sem memória anterior.

**Travas contra envio no chat errado:**

- `scripts/communication-test/whatsapp-web.mjs`: `assertAllowedChat()` lê `last-wid-md` (precisa ser 5640) e o telefone do contato ativo no painel “Dados do contato” (precisa ser 5773) **antes de cada envio**. Se não bater, lança erro e não digita nada. Também foi chamado no `openChat()`.
- `run.mjs`: além do guard do driver, aborta se o header do chat não for “Eu Pessoal”/5773.
- `server/services/whatsappFlow.ts`: com Modo Teste ligado, `deliverOutboundMessage` e `deliverOutboundMedia` bloqueiam **qualquer** destinatário fora da allowlist (`test-mode-blocked`), inclusive chat manual/API.
- Teste da trava no chat errado: `assertAllowedChat()` retornou **BLOCKED: chat ativo é 554898586749, não a loja 554898205773** (Guilherme Freitas), sem enviar nada. No chat correto: `ALLOWED { account: '554896535640', chat: '554898205773' }`.

**Incidente:** antes da trava, duas mensagens (`#limpar` e “oi, teste depois do limpar”) foram enviadas ao chat do Guilherme Freitas porque o WhatsApp Web trocou de conversa. No print elas aparecem como “Mensagem apagada”; a trava acima impede que isso se repita.
