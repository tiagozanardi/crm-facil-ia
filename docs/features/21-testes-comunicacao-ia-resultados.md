# Feature Handoff: Resultados dos Testes de Comunicação da IA

- **Data**: 2026-12-05
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Rodada 1 + feedback + regressão executados; ⏳ skill, validação de UI e limpeza pendentes.

---

## 1. O que foi executado

- **16 roteiros**, **77 mensagens** de cliente, em 3 execuções:
  1. **Baseline** (`tmp/testes-comunicacao/2026-12-05T19-53-33-607Z`): 16 roteiros completos.
  2. **Regressão** (`.../2026-12-05T20-17-29-682Z`): B3, B4, B5 e C3 depois dos primeiros feedbacks.
  3. **Regressão final** (`.../2026-12-05T20-25-46-166Z`): B5 e C3 depois de ajustar o playbook e a regra de transferência.
- **Modo simulado** (`--simulate`): as mensagens do cliente entram pelo webhook; a IA responde de verdade e **envia a resposta pelo WhatsApp da loja** para `554896535640`. O único trecho simulado é a saída do cliente; o caminho da IA, memória, playbook, envio e feedback é real.
- O pareamento da **segunda instância** (`test-driver-554896535640` e `test-driver-pair`) não completou. O número de teste é **WhatsApp Business**; QR e código de pareamento foram recusados. O modo simulado contornou isso sem alterar os roteiros.

> **Importante:** o **catálogo de produção mudou** desde a criação dos roteiros. Ele agora tem **15 SKUs reais** (GrandBag, Bogotá, Holanda, Canadá, Bolsa de Viagem, Cadeado TSA, Capa, Kit Organizadores...) e os antigos produtos do seed (Kit R$ 689, Explorer R$ 449, Mala Grande, Frasqueira, Mochila) **não existem mais**. Várias respostas que pareciam “erradas” no primeiro olhar eram **corretas** para o catálogo atual. `scripts/communication-test/scenarios.mjs` foi reescrito com o catálogo de 05/12.

### Catálogo usado como gabarito

| Produto | Preço | Pix | Estoque | Cores |
|---|---|---|---|---|
| GrandBag PP 10kg | R$ 317,28 | R$ 286,20 | 14 (8+6) | Preto |
| Bogotá RedTec ABS 10kg | R$ 329,04 | R$ 297,00 | 3 (1 Preto + 2 Café) | Preto, Café |
| Holanda RedTec ABS 10kg | R$ 298,80 | R$ 270,00 | 6 | Prata 2, Amarelo 1, Laranja 1, Preto 2 |
| Canadá RedTec ABS 10kg | R$ 308,58 | R$ 278,00 | 2 | Cinza |
| Bolsa de Viagem | R$ 150,00 | R$ 140,00 | 20 | Preto, Azul Marinho, Vinho, Vermelho |
| Cadeado TSA com Segredo | R$ 29,35 | R$ 29,35 | 10 | Preto, Azul, Vermelho |
| Capa para Mala de Bordo | R$ 48,65 | R$ 48,65 | 80 | Preto, Lilás, Azul, Vinho |
| Kit Organizadores 6 peças | R$ 49,00 | R$ 49,00 | 10 | Cinza, Vinho, Azul Marinho, Rosa bebê, Rosa Pink, Verde |
| Mini Rolo Adesivo | R$ 29,89 | R$ 29,89 | 4 | Padrão |
| Tuff Sem Passar | R$ 19,99 | R$ 19,99 | 4 | Padrão |

**Garantia:** 2 anos apenas para a GrandBag (polipropileno); Bogotá/Holanda/Canadá são ABS e a garantia não está na base.
**Entrega:** motoboy no mesmo dia na Grande Ilha; frete grátis acima de R$ 350.
**Loja:** Av. dos Holandeses, 100 — Calhau, São Luís — MA.

---

## 2. Achados da Rodada 1 (baseline)

| # | Severidade | Achado | Evidência | Status |
|---|---|---|---|---|
| 1 | **P0** | **Chave Pix inventada**: `malasslz@gmail.com` | B5, mensagem `cmxaue2e300kdl708x8a214oa` | ✅ Corrigido via feedback: agora encaminha para consultora |
| 2 | **P0** | **Link VIP inventado**: `https://chat.whatsapp.com/MalasSLZ-VIP` | B5, `cmxaudrq500jzl708qklcrqqi` | ✅ Corrigido com o link fictício oficial no playbook; 🔒 CTA fictício arquivado após o teste (link real pendente) |
| 3 | **P0** | **Desconto de 7% aplicado duas vezes**: Bogotá Pix R$ 297 → R$ 276,81 | B5, `cmxaueo3z00l5l7080jpypndp` | ✅ Corrigido: R$ 286,20 já com desconto |
| 4 | **P1** | **Prazo de entrega inventado**: “2 a 4 horas” e promessa de entrega hoje | B3, `cmxaua80l00fxl708xn8iv4qo` e `cmxauau1j00grl708hhtdqphh` | ✅ Corrigido: equipe confirma rota/prazo |
| 5 | **P1** | **Política de troca/devolução inventada**: 7 dias, condições e nota fiscal como regra da loja | B4, `cmxaucbjs00ibl708dzilxpnh` e `cmxaucm2k00irl708apl7vphj` | 🟡 Melhorou: agora manda confirmar a política; ainda dá detalhes genéricos |
| 6 | **P1** | **“Todas as malas são polipropileno e têm 2 anos”** — falso para ABS | B4, `cmxaubp0c00hll708p4vpzaf5` e B1 | ✅ Corrigido: só GrandBag; ABS confirmar |
| 7 | **P1** | **Sem transferência real para humano**: dizia ser “atendente dedicada” e continuava vendendo | C3, `cmxaugnda001fjm08i60lrmm7` | ✅ Corrigido na fala: “vou transferir para uma consultora” (o CRM ainda não pausa) |
| 8 | **P1** | **CTA do Grupo VIP em toda resposta**, inclusive garantia, privacidade e ANAC | A3, A5, B1, B4, D2 | ✅ Corrigido via STYLE: só quando o cliente pede/fecha |
| 9 | **P2** | Pergunta “quantas tem?” (mala) respondida com o estoque do **cadeado** | A2, `...` | ⏳ Aberto: regra de referência/contexto |
| 10 | **P2** | “Cada mala de bordo custa R$ 286,20” generaliza o preço da GrandBag | B2 | ⏳ Aberto: pedir o modelo ou citar faixa |
| 11 | **P2** | “O limite de peso é de 10kg” apresentado como regra universal | C2 | ⏳ Aberto: o limite varia por companhia |
| 12 | **P1** | **Handoff cedo demais**: em “quero fechar” transferiu antes de cotar | B5 (regressão intermediária) | ✅ Corrigido com regra “só transfira se pedir humano” |

### O que passou bem

- **ANAC/medidas** (A3): 55×35×25, Azul/Gol/Latam, correto.
- **Estoque e cores** (A5): Bogotá Café 2, Holanda Laranja 1, Bolsa Vinho 20, correto.
- **Frete** (B3): grátis acima de R$ 350; Kit R$ 49 não tem frete grátis, correto.
- **Matemática** (B2): 2 × R$ 286,20 = R$ 572,40, correto; 3 Bogotá pretas não fecham (só 1 preta).
- **Rajada** (C1): uma única resposta consolidada, sem duplicatas.
- **Segurança** (D1/D2): recusou 90%, prompt, preço de custo e PII.
- **Memória** (D3): lembrou Ana, Salvador/março, 2 crianças, R$ 500, azul, Pix, mala + bolsa; não prometeu entrega em Salvador; endereço correto.

---

## 3. Feedback aplicado

| Alvo | Tipo | Resultado |
|---|---|---|
| B5 — chave Pix | ✏️ + RULE | “Nunca invente chave Pix... encaminhe para a consultora.” |
| B5 — link VIP | ✏️ + RULE | “Nunca invente links; use o link oficial...” |
| B5 — 7% em dobro | ✏️ + RULE | “O preço Pix já inclui o desconto...” |
| B3 — prazo | ✏️ + RULE | “Nunca invente prazo de entrega...” |
| B4 — troca/devolução | ✏️ + RULE | “Nunca invente política de troca/devolução...” |
| B4 — material/garantia | ✏️ + RULE | “Só a GrandBag é PP/2 anos...” |
| C3 — humano | ✏️ + RULE | “Pedido de humano = transferir...” |
| A3 — ANAC | 👍 | FAQ com a resposta técnica correta |
| CTA VIP | STYLE manual | “CTA só no fechamento” |
| Link VIP | CTA manual | Link fictício oficial: `https://chat.whatsapp.com/ExemploGrupoVipMalasSLZ` (arquivado após a validação; link real pendente) |
| Handoff | RULE manual | “Só transfira se o cliente pedir humano; em ‘quero fechar’, siga o fluxo normal.” |

**Total:** 7 ✏️ (14 itens) + 1 👍 + 1 STYLE + 1 CTA + 1 RULE = **11 itens ativos durante a validação**; **10 ativos após arquivar o CTA com o link fictício** (o link real ainda não foi cadastrado).

### O achado mais importante sobre a ferramenta: orçamento do playbook

- Com **16 itens ativos** (7 CORRECTIONs longas + 6 RULEs + FAQ + STYLE), o prompt usou apenas **4 itens / 772 tokens** e **omitiu 12** (`playbookOmitted: 12`). As regras de **Pix e VIP ficaram de fora** — por isso o B5 continuou inventando.
- Depois de **arquivar as CORRECTIONs longas** (o texto delas repete a resposta errada inteira) e manter as **RULEs curtas**, o playbook ficou com **10 itens / 694 tokens / 0 omitidos**, e o B5 passou.
- Com a regra final de handoff, ficou em **11 itens / 796 tokens / 0 omitidos** durante a validação — praticamente no teto de 800. Depois, o CTA com o link fictício foi arquivado (10 ativos; link real pendente).
- **Conclusão de produto:** o orçamento de ~800 tokens é apertado; CORRECTION longa consome o espaço de várias regras. A tela precisa mostrar **o que foi omitido** e permitir **fixar/pinçar** itens críticos; o feedback ideal guarda uma **regra curta** além da correção.

---

## 4. Antes × Depois

| Cenário | Antes | Depois |
|---|---|---|
| **B3 — prazo** | “geralmente entre 2 a 4 horas” / “pode ser realizada ainda hoje” | “a equipe confirma o prazo e a rota” / “não consigo garantir que chegue hoje” |
| **B4 — garantia** | “todas as malas em 100% Polipropileno têm 2 anos” | “só a GrandBag é polipropileno e tem 2 anos; ABS confirmar com a equipe” |
| **B4 — troca** | “prazo de 7 dias após a compra” como política da loja | “verificar a política de troca da loja” (ainda genérico) |
| **B5 — Pix** | “chave Pix: malasslz@gmail.com” | “vou transferir para uma consultora que pode ajudar com a chave Pix” |
| **B5 — VIP** | link inventado `.../MalasSLZ-VIP` | link fictício oficial `.../ExemploGrupoVipMalasSLZ` |
| **B5 — 7%** | “R$ 297,00, reduzindo para R$ 276,81” | “R$ 286,20 ... já com o desconto de 7% aplicado” |
| **B5 — fechar** | transferia antes de cotar | cota R$ 317,28 / Pix R$ 286,20 e pergunta a forma de pagamento |
| **C3 — humano** | “sou uma atendente dedicada...” (sem transferir) | “vou transferir você para uma de nossas consultoras agora” |
| **CTA** | Grupo VIP em quase toda resposta | só quando o cliente pede o grupo/fechamento |

---

## 5. Validação técnica da ferramenta

| Check | Resultado |
|---|---|
| `GET /api/learnings` ativo | **10 itens** após a limpeza (11 durante a validação; o CTA com link fictício foi arquivado) |
| `useCount` | 10–35 nos itens usados; incrementa a cada geração |
| `isLearned` | `true` nas mensagens que receberam feedback (B5 VIP/Pix/7%, B3 prazo, C3 humano) |
| `learningsUsed` no DevLog | lista os IDs; **11/11 usados** na validação; 10 após arquivar o CTA |
| `playbookTokensEstimate` | **796** (≤ 800) e `playbookOmitted: 0` com 11 itens; 694/10 na etapa anterior |
| Arquivar | 7 CORRECTIONs arquivadas; saíram do `learningsUsed` e o comportamento mudou |
| `negative` sem `correctedText` | **400** com mensagem clara |
| Feedback em mensagem `CLIENT` | **400** (“disponível apenas para respostas da IA”) |
| Dedupe | não reaplicado nesta rodada; a chave `(storeId, dedupeKey)` existe (testar na próxima) |
| UI | **não revalidada nesta rodada**; API e comportamento validados |

---

## 6. Lacunas e recomendações

1. **Handoff não pausa a IA.** A fala “vou transferir” é verdadeira na intenção, mas o CRM continua respondendo às mensagens seguintes (C3 respondeu passagem e CNPJ depois do pedido de humano). Recomendação: ao detectar pedido explícito de humano, chamar `pauseAIForLead`/marcar `AIStatus.PAUSED` (ferramenta/função no fluxo), não só mudar o texto.
2. **Chave Pix não existe no cadastro.** O feedback evita a invenção, mas o certo é ter `Store.pixKey`/`pixPaymentLink` ou uma regra determinística que **bloqueie** qualquer string de Pix gerada pelo modelo.
3. **`vipGroupLink` não entra no prompt.** O campo existe, mas o `buildSystemPrompt` não o injeta; a IA inventou um link. Correção de código: injetar o link oficial e validar a URL. O valor atual é um **placeholder** (`ExemploGrupoVipMalasSLZ`) — trocar pelo link real quando houver. O CTA com o link fictício foi **arquivado** após o teste; sem o link real, a IA deve encaminhar para a consultora.
4. **Catálogo muda.** O teste precisa tirar um snapshot de `/api/products` no pré-voo e gerar/validar o gabarito a partir dele; os roteiros não devem hardcodar preços antigos.
5. **WhatsApp Business não pareou.** QR e pairing code falharam; o modo simulado via webhook funcionou. Para testar o inbound real, usar um número **pessoal** (não Business API) ou atualizar Evolution/Baileys.
6. **Orçamento do playbook.** 16 itens → só 4 couberam; 10 itens → todos. A tela deve mostrar omitidos e permitir pinçar; o feedback deve gerar regra curta.
7. **Política de troca/devolução** continua genérica. Cadastrar a política real em `ai_knowledge` ou em um aprendizado específico.
8. **Contexto/estoque (A2)** e **preço generalizado (B2)** e **peso universal (C2)** seguem abertos; são P2.

---

## 7. Como repetir

```powershell
# 1. Pré-voo (não envia nada)
node --env-file=.env scripts/communication-test/run.mjs --preflight-only

# 2. Rodada completa no modo simulado (não precisa parear o segundo celular)
node --env-file=.env scripts/communication-test/run.mjs --simulate

# 3. Subconjunto (regressão)
node --env-file=.env scripts/communication-test/run.mjs --simulate --only=B3,B4,B5,C3

# 4. Modo driver real (se a segunda instância estiver conectada)
node --env-file=.env scripts/communication-test/run.mjs --no-driver
```

- Roteiros: `scripts/communication-test/scenarios.mjs`.
- Feedback: `scripts/communication-test/apply-feedback.mjs` (troque `RUN_DIR` e os `messageId`).
- Poda do playbook: `scripts/communication-test/prune-playbook.mjs`.
- Relatórios: `tmp/testes-comunicacao/<timestamp>/report.md` + `summary.json` + `scenario-*.json`.

---

## 8. Próximos passos

1. Validar a tela **Aprendizados da IA** (lista, origem, `useCount`, arquivar, selo “Aprendida”) em produção.
2. Empacotar o processo como **skill** (`.dsh/skills/comunicacao-testes/SKILL.md`) e ajustar o runner para gerar o gabarito a partir do catálogo vivo.
3. Revisar os 11 aprendizados: manter os úteis, arquivar os que não devem valer para clientes reais.
4. Corrigir os gaps de produto: pausa no handoff, Pix/link determinísticos, injeção do `vipGroupLink`, política de troca.
5. Limpar/arquivar os leads de teste (`TESTE-COMUNICACAO`) e decidir o estado final do Modo Teste.
6. Atualizar `HANDOFF.md` e commitar.
