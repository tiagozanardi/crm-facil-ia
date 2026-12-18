# Feature Handoff: Modelos por tarefa e cache de prompt
- **Data**: 2026-12-17
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: Concluído — GPT-6 Luna + cache no atendimento e DeepSeek V4.1 Flash nas auxiliares validados em produção (2026-12-17); restam os roteiros de comunicação e os testes reais de memória/importação com DeepSeek.

### 1. Objetivo da Feature
Sair do `gpt-4o-mini` (geração antiga) com dois modelos por papel e reduzir o custo de entrada:

- **Atendimento** (auto-resposta do WhatsApp, botão "Responder com IA" e Playground): **GPT-6 Luna** (`gpt-6-luna`), com cache explícito do prefixo estável do prompt.
- **Tarefas auxiliares** (resumo rolante da memória do lead, extração da importação de conversas e diagnóstico de DevLog): **DeepSeek V4.1 Flash** (`deepseek-flash`), com fallback automático para o modelo OpenAI quando a chave DeepSeek não existe.
- Observabilidade de tokens de cache e custo estimado por chamada na Área Dev.

Nada de schema/migration foi alterado.

### 2. Arquivos Criados ou Modificados
- `server/services/openai.ts`: seleção de modelo por tarefa (`getChatModelSelection`/`getAuxModelSelection`), cliente DeepSeek (base URL OpenAI-compatible), wrapper `createAuxChatCompletion` (DeepSeek com `thinking: disabled` e `max_tokens`; OpenAI com `max_completion_tokens`/`reasoning_effort`), extração de tokens/cache dos dois formatos, `buildSystemPromptParts` (prefixo estável + parte dinâmica) e helper de breakpoint de cache.
- `server/services/aiPricing.ts` (novo): estimativa de custo por chamada em USD (tabela de preços oficial de 17/12/2026, faixa peak/off-peak do DeepSeek e tarifas de cache).
- `server/services/ai.ts`: `generateAIReply` usa GPT-6 Luna com cache explícito (breakpoint no prefixo estável, `prompt_cache_key` por loja/`prompt_cache_options` 30m) e grava provider/model/cachedTokens/costUsd no DevLog; `generateDevDiagnosis` passa a usar o wrapper auxiliar.
- `server/services/leadMemory.ts`: resumo rolante via modelo auxiliar, com provider/model/cache/custo no DevLog.
- `server/services/learningImport.ts`: extração e consolidação via modelo auxiliar; tokens de cache somados por bloco e no log final; provider/model/cache/custo no DevLog.
- `server/routes/devLogs.ts`: resumo de 30 dias passa a somar `metadata.costUsd` (logs antigos sem esse campo continuam no preço do `gpt-4o-mini`).
- `src/views/DevAdminView.tsx`: exibe provider/modelo, tokens em cache e custo estimado por log; rótulos "OpenAI (LLM)" viraram "IA (LLM)" e o serviço exibido vira "DeepSeek" quando `metadata.provider = deepseek`.
- `src/mock/initialData.ts`: log de demonstração atualizado para `gpt-6-luna`.
- `.env.example` / `.env` local (gitignored): novas variáveis de modelo, cache e DeepSeek.

### 3. Decisões Técnicas Tomadas
- **Um provedor para atendimento, outro para auxiliar.** O atendimento continua na OpenAI (mesmo SDK, menos atrito); as tarefas auxiliares vão para DeepSeek, que tem API compatível com OpenAI. `OPENAI_MODEL` continua sendo o modelo de atendimento; `OPENAI_AUX_MODEL` permite sobrescrever o fallback das auxiliares.
- **Cache explícito no atendimento.** O prompt foi separado em:
  - `stable`: regras absolutas + tom + emojis + regionalismo + CTA + playbook;
  - `dynamic`: catálogo/estoque (muda a cada venda), respostas rápidas, base legada e dados da loja.
  
  A parte estável é enviada como bloco com `prompt_cache_breakpoint: { mode: "explicit" }` e a requisição usa `prompt_cache_options: { mode: "explicit", ttl: "30m" }` + `prompt_cache_key` estável por loja. O catálogo/estoque fica fora do breakpoint. Em modelos sem suporte (ex.: `gpt-4o-mini`), o cache explícito é desligado automaticamente e o prompt volta a ser uma string única.
- **Raciocínio desligado no atendimento.** `OPENAI_REASONING_EFFORT` tem padrão `none` (latência/custo menor no WhatsApp; com esforço diferente de `none`, a temperatura é omitida porque a Chat Completions não a aceita com raciocínio). O parâmetro é configurável por env.
- **DeepSeek sem thinking.** O padrão do DeepSeek é thinking ligado; o wrapper envia `{"thinking":{"type":"disabled"}}` no corpo (o SDK OpenAI serializa o campo) para usar `temperature` e manter latência estável. Cache do DeepSeek é automático por prefixo; os tokens de hit (`usage.prompt_cache_hit_tokens`) são extraídos e registrados.
- **Fallback de tarefas auxiliares.** `AI_AUX_PROVIDER=deepseek` (padrão). Sem `DEEPSEEK_API_KEY` válida, `getAuxModelSelection()` devolve `openai` (mesmo modelo de atendimento ou `OPENAI_AUX_MODEL`) e o app continua funcionando. Falha de rede/API do DeepSeek com chave presente não cai silenciosamente para OpenAI.
- **DevLog sem migration.** O enum `ServiceName` continua `OPENAI` para todas as chamadas de LLM; `metadata.provider`/`metadata.model` registram o provedor real. Isso evita uma migration só para classificação; um valor `DEEPSEEK` no enum pode ser adicionado depois.
- **Custo.** Cada chamada grava `metadata.costUsd` com a tarifa do modelo e do cache; o resumo de 30 dias usa esse valor (e estima logs antigos com `gpt-4o-mini`). A tarifa peak/off-peak do DeepSeek é calculada pela data/hora UTC da chamada.

### 4. Como Testar / Validar
1. **Local**: preencha `DEEPSEEK_API_KEY` no `.env` (chave própria do DeepSeek, distinta da OpenAI), reinicie o backend (`npm run server`) e rode `npx tsx tmp/ai-model-cache-e2e.ts` (script de teste em `tmp/`, ignorado pelo Git). Ele: chama o atendimento duas vezes, confirma modelo/cache e testa o diagnóstico auxiliar; depois remove os DevLogs criados e restaura os contadores do playbook.
2. **DeepSeek sem chave**: o mesmo script mostra `aux: { provider: 'openai', ... }` e um diagnóstico de fallback — é o comportamento esperado até a chave ser cadastrada.
3. **Formato da chamada DeepSeek** (sem rede externa): `npx tsx tmp/deepseek-wire-test.ts` sobe um servidor local e confirma `model: deepseek-flash`, `max_tokens`, `response_format: json_object` e `thinking: disabled`.
4. **Na Área Dev** (ADMIN com `devAccess`): conferir no log o badge do provedor, o modelo, `N em cache` e o custo estimado no painel do log selecionado.
5. **Vercel (validado em 2026-12-17)**: envs cadastradas em Production (`OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=none`, `OPENAI_PROMPT_CACHE=true`, `AI_AUX_PROVIDER=deepseek`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL=deepseek-flash`) e Redeploy feito. Resultado: `/api/ai/generate` (2×) → 200 com `model: gpt-6-luna` (3.947 tokens de entrada; 1.793 ms e 1.127 ms); DevLog de produção com `provider: openai`, `cachedTokens: 2.844` e `costUsd: 0,00015374`; `POST /api/dev-logs/:id/diagnose` → 200 com `model: deepseek-flash` (1.142 tokens; 1.587 ms). DevLogs de teste removidos e contadores do playbook restaurados. `VITE_*` não muda; env nova não entra em deployment existente.
6. **Local (DeepSeek real, 2026-12-17)**: `npx tsx tmp/aux-deepseek-e2e.ts` → `provider: deepseek`, `model: deepseek-flash`, 576 tokens, 1.904 ms, custo US$ 0,0002124; DevLog de teste removido.
7. **Build**: `npx tsc -p tsconfig.server.json --noEmit`, `npx tsc -b` e `npm run build` verdes.

### 5. Pendências ou Próximos Passos
- **Testes reais restantes com DeepSeek**: o diagnóstico já foi validado localmente e em produção; ainda faltam exercitar com a chave real a **memória do lead** (resumo/fatos em JSON) e a **importação de conversas** (extração/consolidação), conferindo JSON e efeito nos prompts.
- **Roteiros de comunicação**: rodar os 16 originais + 14 novos (K/I/S) com o GPT-6 Luna para medir erro factual, adesão ao playbook/CTA, tamanho da resposta, latência e tokens reais. O guardrail determinístico de estoque/cores foi entregue na Fase 25 (doc 28); os de preço/Pix/link continuam pendentes — o modelo novo não substitui esses dados/regras.
- **Observação de produção**: no teste do diagnóstico, a chamada retornou 200 com `deepseek-flash`, mas o DevLog do diagnóstico não apareceu na consulta seguinte (a gravação é `prisma.devLog.create(...).catch(...)` sem `await`; em serverless o write pode se perder). Os DevLogs do Playground persistiram. **Resolvido na Fase 25**: as gravações de `AI_CALL` em `ai.ts` passaram a ser aguardadas com `.catch()`.
- **Escalonar qualidade**: se o A/B mostrar falhas factuais persistentes, testar `gpt-6.1-terra` no atendimento e ajustar `OPENAI_REASONING_EFFORT`/cache; depois disso, decidir se vale manter.
- **Classificação no DevLog**: avaliar adicionar `DEEPSEEK` ao enum `ServiceName` (e ao filtro da UI) para separar os provedores sem depender de `metadata.provider`.
- **Cache auxiliar**: acompanhar `cachedTokens` nos logs do DeepSeek; o cache é automático e best-effort. Se a importação crescer, considerar Batch/Flex para os blocos.
