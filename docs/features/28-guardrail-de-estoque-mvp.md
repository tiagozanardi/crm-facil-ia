# Feature Handoff: Guardrail determinístico de estoque e cores (MVP)
- **Data**: 2026-12-17
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: Concluído — validado em produção (deploy `f4786ab`) e nos testes locais.

### 1. Objetivo da Feature
Impedir que a resposta da IA ofereça estoque/cor inexistente ou quantidade acima do estoque real, sem depender só do prompt. O guardrail valida a resposta final contra o catálogo antes de gravar/enviar.

Cobre:
- cor inexistente para o produto;
- cor cadastrada mas sem estoque;
- cor disponível sendo dita como esgotada/indisponível;
- quantidade afirmada acima do estoque conhecido;
- produto sem estoque sendo oferecido.

Não cobre preço, Pix ou link (ficam para guardrails próprios).

### 2. Arquivos Criados ou Modificados
- `server/services/stockGuardrail.ts` (novo): índice determinístico do catálogo (`buildStockIndex`), validação de claims (`checkStockClaims`), prompt de correção (`buildStockRepairMessage`) e fluxo de reparo/fallback (`enforceStockGuard`).
- `server/services/ai.ts`: integração no `generateAIReply` — busca todos os produtos ativos (o prompt continua só com estoque > 0), valida a resposta sanitizada, faz **1 tentativa de reparo** com os fatos reais, cai no fallback se necessário; em conversa com lead, pausa a IA (`pauseAIForLead`, `interventionPauseHours`) e move para `INTERVENCAO_HUMANA`. Registra `metadata.stockGuard` no `AI_CALL` e um `DevLog WARN` quando há violação; tokens/custo somam também a chamada de reparo.
- `server/services/openai.ts`: catálogo do prompt agora soma linhas repetidas da mesma cor (GrandBag preta 6 + 8 → `Preto 14`).
- `scripts/stock-guardrail-test.ts` (novo) e `package.json` (`npm run test:stock-guardrail`): 16 testes determinísticos sem banco/IA.
- `.env.example`: flag `STOCK_GUARD_ENABLED` (padrão `true`; `false` desliga o guardrail).
- `docs/features/27-modelos-e-cache-ia.md` e `HANDOFF.md`: referências cruzadas e status.

Sem migration/schema novo.

### 3. Decisões Técnicas Tomadas
- **Pós-resposta, sem JSON obrigatório.** A resposta natural continua igual; o backend valida o texto final. Foi o caminho de menor impacto para o chat/WhatsApp e para o Playground.
- **Índice do catálogo**: agrupa por nome normalizado do produto; soma estoque de linhas duplicadas da mesma cor; guarda cores e disponibilidade inclusive de produtos ativos com estoque 0. Produtos com várias cores numa única linha têm o total como teto (não há estoque por cor nesses casos — ver pendências).
- **Vocabulário de cores**: sinônimos de gênero/plural (preto/preta/pretas etc.) e nomes compostos (azul marinho, rosa bebê…); valores que não são cor (ex.: `Padrão`) são ignorados para evitar falso positivo com “padrão ANAC”.
- **Polaridade**: texto dividido em frases e orações; negações por oração (`não temos azul, mas temos laranja` não gera falso positivo). “Não temos 3 Bogotá pretas” com estoque 1 é reconhecido como negativa correta (não vira “cor indisponível”).
- **Quantidades**: lê números e números por extenso (1–20 e dezenas); ignora preços (`R$`, `reais`, centavos), medidas (`55 x 35 x 25 cm`, `10kg`) e índices de lista (`1.`, `2)`, `3 -`). A quantidade pertence ao produto mais próximo no segmento (quebra em pontuação, conjunções e ` e `), depois à cor daquele produto; só então compara com o estoque (da cor, se conhecido; senão o total do produto).
- **Violação → reparo → fallback**: uma chamada corretiva usa o mesmo prompt/histórico + a resposta ruim + mensagem interna com as violações e os fatos do catálogo. Se o reparo falhar (erro, vazio ou nova violação), envia `STOCK_GUARD_FALLBACK_TEXT` (“Vou confirmar o estoque certinho com a consultora e já te respondo.”).
- **Fallback com handoff**: quando há `leadId`, a IA do lead/conversa é pausada pelo `interventionPauseHours` da loja e o estágio vai para `INTERVENCAO_HUMANA`. No Playground (sem lead) só aparece o fallback.
- **Custo e observabilidade**: a chamada de reparo entra em `tokensIn/tokensOut`, cache e `costUsd` da resposta final; o `AI_CALL` tem `metadata.stockGuard` e há um `DevLog WARN` separado com as violações (sem texto do cliente).
- **Kill switch**: `STOCK_GUARD_ENABLED=false` desliga o guardrail sem deploy. Os logs e o teste de falha aberta continuam existindo.
- **DevLog confiável em serverless**: a gravação do `AI_CALL` em `generateAIReply` e em `generateDevDiagnosis` passou a ser **aguardada** (com `.catch(() => {})`). Antes, a promise solta se perdia em produção quando a função terminava; a WARN do guardrail já era aguardada. Falha de log continua sem derrubar a resposta.

### 4. Como Testar / Validar
1. **Unitário**: `npm run test:stock-guardrail` — 16 testes (cores, quantidades, preços/dimensões/datas/listas, negação, prompt de reparo e o fluxo `enforceStockGuard`).
2. **Local com o modelo real**: `npx tsx tmp/guardrail-e2e.ts` (3 perguntas; sem lead, não pausa ninguém; remove logs e restaura o playbook). Ver o `metadata.stockGuard` no DevLog.
3. **Reparo sem chamar a API real**: `npx tsx tmp/guardrail-fake-ai-e2e.ts` — intercepta o `fetch` do SDK: 1ª resposta viola, 2ª corrige; confirma 2 chamadas, tokens somados e `action: repaired`.
4. **Bloqueio + pausa**: `npx tsx tmp/guardrail-blocked-e2e.ts` — cria lead/conversa temporários, força violação no reparo e confirma fallback + `PAUSED`/`INTERVENCAO_HUMANA`; apaga tudo no final.
5. **Produção** (após deploy): repetir uma chamada no Playground e conferir na Área Dev se o log `AI_CALL` tem `stockGuard.enabled = true` e `action = pass` (ou `repaired` se necessário). A flag `STOCK_GUARD_ENABLED` não precisa estar na Vercel enquanto o padrão for `true`.
6. **Build**: `npx tsc -p tsconfig.server.json --noEmit`, `npx tsc -b` e `npm run build` verdes.

### 5. Validações Executadas (2026-12-17)
- `npm run test:stock-guardrail`: **16 verdes, 0 vermelhos**.
- E2E local com GPT-6 Luna (3 perguntas reais): todas com `stockGuard.action = pass` e nenhuma violação; a pergunta da GrandBag passou a receber **14 unidades** depois de o prompt somar as linhas duplicadas.
- E2E de reparo com fetch interceptado: 2 chamadas, `action: repaired`, `repairAttempted: true`, tokens 200/10 agregados, resposta final corrigida.
- E2E de bloqueio: resposta final = fallback; lead e conversa `PAUSED` / `INTERVENCAO_HUMANA`; `DevLog WARN` e `AI_CALL` com `stockGuard.action = blocked`.
- Varredura das 120 mensagens `AI` existentes no banco: depois dos ajustes, restaram 7 sinalizações, compatíveis com erros do catálogo atual (azul inexistente em Holanda/Bogotá, laranja esgotada, quantidade acima). Listas numeradas, “padrão ANAC” e quantidades de produtos diferentes na mesma frase não geraram mais falso positivo.
- `tsc` do server, `tsc -b` e `npm run build` verdes.
- **Produção (2026-12-18 UTC, deploy `f4786ab`)**: `/api/ai/generate` → 200, `gpt-6-luna`, 3.986 tokens, 1.333 ms; resposta “Temos 14 unidades em estoque.”; o DevLog `AI_CALL` persistiu com `stockGuard: { enabled: true, action: "pass", violations: [] }` (confirma o await no serverless). O log de teste foi removido.

### 6. Pendências ou Próximos Passos
- **Estoque por cor dos acessórios**: Bolsa/Cadeado/Capa/Organizadores guardam várias cores numa linha com estoque total; hoje o guardrail só usa o total como teto. Para validar quantidade por cor nesses itens, precisa de uma linha/SKU por cor ou tabela de variantes (decisão de dados/UI).
- **Dados duplicados**: a GrandBag continua com duas linhas `Preto` (6 + 8) no banco; prompt e guardrail somam, mas vale consolidar o cadastro.
- **Cobertura de linguagem**: sinônimos de cor fora do dicionário, quantidades em formato não previsto e afirmações indiretas podem escapar. Próximo passo natural é structured output (ofertas estruturadas) se o MVP se mostrar insuficiente.
- **Outros guardrails**: preço/Pix/link VIP são externos a esta entrega.
- **Roteiros de comunicação (16 + 14)**: rodar com o GPT-6 Luna e este guardrail; os cenários S1/A5 e os de quantidade devem ser os primeiros a confirmar.
- **Pausa no fallback**: validar em uma conversa real que o handoff para `INTERVENCAO_HUMANA` é desejado (hoje só é acionado para respostas bloqueadas, ou seja, quando nem o reparo passou).
