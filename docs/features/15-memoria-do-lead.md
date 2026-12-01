# Feature Handoff: Memória do lead (fatias 1 + 2)
- **Data**: 2026-12-01
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: Concluído

### 1. Objetivo da Feature
Resolver o "esquecimento rápido" da IA: até aqui cada resposta recebia apenas as últimas **10** mensagens do lead, então nome, destino, orçamento e preferências sumiam no meio da conversa. Foram entregues as duas primeiras camadas do plano de memória:

1. **Janela por orçamento de tokens** — em vez de um corte fixo, o histórico literal usa o máximo que couber em `AIConfig.historyTokenBudget` (padrão **1800 tokens**, ~7.200 caracteres).
2. **Memória persistente por lead** — `lead_memories` guarda um **resumo rolante** e **fatos estruturados** (nome, destino, orçamento, cor, pagamento, objeções...), injetados no prompt antes do histórico recente. O resumo é atualizado de forma incremental e idempotente, e a conversa recente sempre prevalece em caso de conflito.

Tudo funciona no chat do CRM e na auto-resposta do WhatsApp (Modo Teste), sem mudança de UI nesta fatia.

### 2. Arquivos Criados ou Modificados
- `prisma/schema.prisma`: modelo `LeadMemory` (1 por lead) + relação em `Store`/`Lead`; `AIConfig.historyTokenBudget` (1800) e `AIConfig.memoryEnabled` (true).
- `prisma/migrations/20261201190000_memoria_do_lead/migration.sql`: migration aditiva (tabela, índices, FKs e 2 colunas em `ai_configs`).
- `server/services/leadMemory.ts` (**novo**): janela por tokens, saneamento/merge de fatos, bloco de prompt, leitura/limpeza e `refreshLeadMemoryIfDue` (resumo via `gpt-4o-mini` em JSON, com `DevLog` e fail-open).
- `server/services/ai.ts`: `leadId`/`conversationId` no `GenerateReplyInput`; memória carregada antes do prompt; histórico cortado por orçamento; `DevLog` com `historyEntries`, `historyTokensEstimate`, `historyTokenBudget` e `memoryUsed`.
- `server/routes/conversations.ts`: passa `leadId`/`conversationId` na geração do chat.
- `server/services/whatsappFlow.ts`: idem na auto-resposta do Modo Teste.
- `server/routes/aiConfig.ts`: expõe/valida `memoryEnabled` e `historyTokenBudget` no `GET/PUT /api/ai-config`.
- `server/routes/leads.ts`: `GET /api/leads/:id/memory` (diagnóstico) e `DELETE /api/leads/:id/memory` (reset/LGPD).
- `docs/database/dicionario-do-banco-de-dados.md`: seções 5.11.1 (`whatsapp_instances`) e 5.11.2 (`lead_memories`), colunas novas em `ai_configs`, índices e contagens atualizadas.
- `tmp/memory-test.ts`, `tmp/memory-e2e.ts`, `tmp/check-leftovers.mjs` (descartáveis, gitignored).

### 3. Decisões Técnicas Tomadas
- **Três camadas, sem embeddings por enquanto**: fatos estruturados + resumo rolante + janela recente. É o maior ganho por custo; `pgvector` fica para quando o volume justificar (fatia 4 do plano).
- **Resumo incremental e idempotente**: `lastSummarizedMessageId` marca o trecho já resumido; o resumo novo incorpora o anterior + as mensagens pendentes, com teto de 1600 caracteres. Nunca resume o mesmo trecho duas vezes.
- **Janela recente intocada**: as **8** últimas mensagens nunca entram no resumo — ficam literais no prompt. O resumo só é disparado quando há **≥10** mensagens antigas não resumidas.
- **Atualização antes da geração**: quando vence, o resumo é gerado antes da resposta, para valer já naquela interação. Custo é ~1 chamada de `gpt-4o-mini` a cada 10 mensagens. Em caso de falha (OpenAI/banco), a resposta segue sem memória e grava `DevLog` `WARN` (fail-open).
- **Extração em uma única chamada JSON** (`response_format: json_object`): `{ summary, facts }`; chaves curtas, valores ≤120 caracteres, máx. 12 fatos, nada de objetos aninhados. O merge de fatos deixa o valor mais recente vencer.
- **Privacidade já no extrator**: o prompt proíbe telefone/e-mail/CPF/endereço no resumo; `LeadMemory` cai em cascata ao apagar o lead; `DELETE /api/leads/:id/memory` zera a memória sem apagar histórico.
- **Feature flag sem deploy**: `ai_configs.memoryEnabled` desliga resumo + injeção; `historyTokenBudget` ajusta a janela. Ambos expostos na API (a tela ainda não tem controle — próximo passo).
- **Sem alterar o schema de mensagens**: o histórico literal continua em `messages`; a memória só o complementa.

### 4. Como Testar / Validar
**Automatizado** (ver seção 5): `npx tsx tmp/memory-test.ts` (24 asserções: janela, fatos, bloco, resumo real, idempotência e limpeza) e `npx tsx tmp/memory-e2e.ts` (5 asserções: com histórico literal vazio, a resposta lembrou **cor preta** e **orçamento R$ 450**).

**Manual (produção/local)**:
1. Abra um chat e mande 20+ mensagens variando o assunto (nome, destino, orçamento, cor).
2. Peça um resumo: "o que eu já te falei sobre a minha viagem?" — a resposta deve citar fatos antigos.
3. `GET /api/leads/:leadId/memory` mostra `summary` e `facts`; `DELETE` no mesmo caminho zera.
4. Na Área Dev, procure `Memória do lead: resumo rolante de N mensagem(ns)` (nível `AI_CALL`, serviço `OpenAI`, `metadata.kind = "lead-memory"`).
5. No WhatsApp (Modo Teste), o mesmo deve ocorrer na auto-resposta: a conversa longa continua coerente.

### 5. Resultado dos testes
- **24/24** asserções em `tmp/memory-test.ts`: orçamento de janela, ordem cronológica, truncamento, saneamento de fatos (objetos/vazios/chaves inválidas), merge/limite de 12 fatos, bloco vazio/cheio, resumo real com fatos extraídos (`Portugal`, cor **preta** após troca), idempotência (sem mensagens novas nada muda; 1 mensagem não dispara resumo) e limpeza em cascata.
- **5/5** asserções em `tmp/memory-e2e.ts`: memória resumida antes da pergunta; resposta correta com `history: []` ("Você escolheu a cor preta ... orçamento é de R$ 450"); `DevLog` com `memoryUsed: true`; limpeza total (lead, memória e DevLogs de teste).
- `npx tsc -p tsconfig.server.json --noEmit` e `npm run build` verdes (bundle do frontend inalterado, `index-D5MmV5vq.js`).
- **Produção (Vercel, 2026-12-01)**: deploy automático em ~30 s confirmado por `/api/ai-config` → `memoryEnabled: true` e `historyTokenBudget: 1800`. Smoke test com lead temporário de 24 mensagens: `POST /api/conversations/:id/ai-reply` (`persist: false`) respondeu 200 e a memória em produção ficou com resumo ("Camila ... Portugal ... orçamento R$ 450 ... mala preta") e **10 fatos** (`nome`, `destino`, `orcamento`, `cor_preferida`, `forma_pagamento`, `restricoes`, `data_viagem`, `data_retirada`, `hora_retirada`, `produto_interesse`); `GET/DELETE /api/leads/:id/memory` funcionaram e o lead temporário foi apagado em cascata.
- Banco restaurado: 6 leads, 6 conversas, 31 mensagens, **0** memórias e nenhum lead de teste.

### 6. Pendências ou Próximos Passos
1. **UI**: mostrar/editável a memória na tela do lead (hoje só API) e um controle de "memória ligada/desligada" + orçamento em "Linguagem da IA".
2. **Resumo fora do caminho crítico**: mover a atualização para fila/`waitUntil` no S6 para não somar ~1–2 s à resposta a cada 10 mensagens.
3. **Fatia 3 (fatos mais ricos)**: hoje os fatos dependem do extrator; vale um schema fixo de slots por segmento e revisão humana quando o lojista ensina.
4. **Fatia 4 (opcional)**: embeddings das mensagens antigas + `pgvector` no Supabase para "aquela mala que falei ontem".
5. **Retenção/LGPD**: rotina de expurgo de mensagens e memória antiga (já prevista na Onda 3), e mascarar PII também nos resumos se o volume crescer.
