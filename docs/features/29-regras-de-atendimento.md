# Feature Handoff: Regras de atendimento (Opção B)

- **Data**: 2026-12-29 (UTC 2026-12-30)
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Implementado, migrado e validado; inclui **S1 real no WhatsApp em 2026-12-30 UTC**.

---

## 1. Objetivo

Dar ao lojista um lugar para configurar **processo** — sem escrever prompt e sem depender de
feedback/aprendizado. A primeira versão trata de:

1. **Estoque curto → alternativas** (ex.: 3 Bogotá pretas → 1 preta + 2 café);
2. **Desconto fora da política** (teto adicional; não prometer além; encaminhar);
3. **Campanha/combo** (ex.: 2+ malas → Kit Organizadores por R$49; pausada por padrão).

É a Opção B aprovada pelo usuário: uma aba própria **Regras de atendimento**, separada de
**Aprendizados da IA** (comunicação).

## 2. Arquitetura

### Dados
- Novo enum `ProcessRuleType` (`STOCK_ALTERNATIVES`, `DISCOUNT_POLICY`, `CAMPAIGN`).
- Nova tabela `ai_process_rules` (`AIProcessRule`): `storeId`, `type`, `name`, `description`,
  `enabled`, `priority`, `config` JSON, timestamps; índice `(storeId, enabled, priority)`.
- Migration `20261230010000_regras_de_atendimento` aplicada com `prisma migrate deploy`.
- Seed `prisma/seed-process-rules.ts` / `npm run seed:process-rules` cria as 3 regras se a loja
  ainda não tem nenhuma. Loja Malas SLZ: estoque ativa, desconto ativa (teto extra 0%), campanha
  pausada (2+ malas → Kit Organizadores R$49).

### Motor determinístico (`server/services/processRules.ts`)
- **Catálogo/aliases**: agrupa produtos por nome, extrai aliases do modelo (ex.: `bogota`,
  `holanda`, `grandbag`) e famílias de cor (`preto`, `cafe`, `azul`, ...), com plural/feminino.
- **Interpretação**: quebra a mensagem em segmentos (`e`, vírgula, ponto e vírgula), extrai
  quantidade, modelo, cor e categoria. Ex.: “3 Bogotá pretas e 2 Holanda azuis” →
  `Bogotá preta ×3`, `Holanda azul ×2`.
- **Alternativas**: se a cor não existe ou a quantidade supera o estoque, oferece alternativas
  com estoque real seguindo a ordem configurada:
  1. outras cores do mesmo modelo;
  2. mesma cor em outro modelo;
  3. modelo similar por preço (delta máximo configurável).
- **Desconto**: gera diretiva de processo com teto de desconto adicional, formas de pagamento e
  encaminhamento para consultora.
- **Campanha**: confere vigência, produto oferecido e quantidade/categoria; só injeta quando o
  cliente pede o mínimo configurado.
- **Prompt**: bloco `## REGRAS DE PROCESSO ATIVAS` entra na parte **volátil** do prompt (fora do
  cache), junto ao catálogo. A IA só redige; os fatos vêm do motor.
- **Guard determinístico**: `applyProcessGuard` acrescenta uma frase factual se a resposta da IA
  não mencionar nenhuma alternativa próxima com grupo + cor (cobre omissão, ex.: S1 antigo).
- **API**: `GET/POST/PATCH/DELETE /api/process-rules`, `GET /templates`, `POST /defaults`,
  `POST /simulate` (prévia sem IA); todas exigem ADMIN.
- **Integração**: `generateAIReply` (Playground, chat manual e auto-reply WhatsApp) passa a incluir
  o bloco de processo e o guard; o stock guardrail continua validando preço/estoque/cor.

### Frontend
- Nova aba **Regras de atendimento** no hub de Aprendizados (`AIKnowledgeHubView`), acessada pelo
  menu “Aprendizados da IA”.
- `ProcessRulesView`: lista de regras, pausar/ativar, editar, excluir, “Nova regra” com galeria de
  modelos, editor visual de cada tipo, simulador “Testar o motor” e explicação processo × comunicação.
- Modelos:
  - Alternativas: máximo 1–5, ordem reordenável, faixa de preço, mostrar quantidade, perguntar;
  - Desconto: teto adicional, formas de pagamento, encaminhar consultora;
  - Campanha: quantidade mínima, categoria, produto, preço, brinde, validade.
- Estado vazio oferece “Criar regras recomendadas”.

![Aba Regras de atendimento — lista, simulador e modelos](assets/29-regras-atendimento-ui.png)

## 3. Arquivos

- `prisma/schema.prisma` — enum/modelo/relação Store.
- `prisma/migrations/20261230010000_regras_de_atendimento/migration.sql`.
- `prisma/seed-process-rules.ts` — seed idempotente.
- `server/services/processRules.ts` — CRUD, templates, parser, motor, prompt e guard.
- `server/routes/processRules.ts` — API e validação.
- `server/app.ts` — monta `/api/process-rules`.
- `server/services/ai.ts` — constrói o contexto de processo, injeta no prompt, aplica o guard e
  registra `processRules` no DevLog.
- `server/services/openai.ts` — aceita `processBlock` na parte dinâmica do prompt.
- `src/types/index.ts` — tipos das regras/simulação.
- `src/services/api.ts` — métodos `*ProcessRule*`.
- `src/views/ProcessRulesView.tsx` — tela/editor/simulador.
- `src/views/AIKnowledgeHubView.tsx` — abas Aprendizados/Regras.
- `src/App.tsx` — view do hub.
- `docs/features/29-regras-de-atendimento.md` — este documento.

## 4. Decisões e limites

- **Processo ≠ comunicação**: regras de negócio ficam estruturadas; Aprendizados continuam para
  tom, emoji, CTA, objeções e correções.
- **Uma regra ativa por tipo**: o motor usa a regra ativa de menor `priority` para cada tipo
  (estoque/desconto/campanha). Múltiplas regras do mesmo tipo podem ser cadastradas, mas a de
  menor prioridade é a aplicada nesta versão. A UI avisa.
- **Parser determinístico**: reconhece pedidos explícitos com modelo, cor e quantidade. “Essa”,
  “a rosa” dependente de contexto/histórico pode escapar; nesses casos a IA ainda recebe a regra
  geral e o catálogo, mas o guard determinístico só cobre pedidos reconhecidos.
- **Estoque por cor**: o catálogo atual usa uma linha por cor nas malas; quando uma linha tem
  várias cores (ex.: Bolsa/Cadeado/Kit), o estoque por cor é desconhecido e o motor não usa essa
  cor em alternativas. Normalizar variantes por cor é o próximo passo de dados.
- **Desconto/campanha**: são diretivas de prompt; não há ainda um guard que bloqueie uma resposta
  que prometa desconto acima do teto. O stock guardrail cobre fatos de estoque/cor.
- **Sem histórico/rollback por regra** além de `createdAt/updatedAt`; auditar versões é próximo passo.
- **Conflitos**: o detector de conflitos de Aprendizados ainda não considera regras de processo
  (ex.: `/pagamento` com 10x × política de desconto). Revisar juntos.

## 5. Como testar

1. Migração/seed aplicados (`npx prisma migrate deploy`; `npm run seed:process-rules`).
2. `npm run server` + `npm run dev`, abrir **Aprendizados da IA → Regras de atendimento**.
3. Usar **Testar o motor** com `quero 3 Bogotá pretas e 2 Holanda azuis; tem?`; deve mostrar
   Bogotá preta ×3, alternativa 2× Bogotá café, e Holanda azul inexistente + prata/preto.
4. Testar API: `GET /api/process-rules`, `GET /api/process-rules/templates`,
   `POST /api/process-rules/simulate`, CRUD e `/defaults` com sessão ADMIN.
5. IA: `generateAIReply` para a mesma pergunta deve incluir as alternativas; campanha só é
   oferecida com `enabled: true` e `minQuantity` atingido.
6. Rodar `npm run build` e `tsc` do servidor. Se for rodar no WhatsApp, usar a skill
   `comunicacao-testes` e validar o S1 ao vivo.

## 6. Validação já feita (2026-12-30 UTC)

- Migração aplicada; 3 regras criadas (estoque ativa, desconto ativa, campanha pausada).
- Motor S1: `Bogotá preta 1` → alternativa `Bogotá café 2`; `Holanda azul` inexistente →
  `Holanda prata 2` e `Holanda preto 2`. Prompt com bloco e guard.
- Chamada real `generateAIReply` (sem enviar WhatsApp) incluiu:
  “Temos 1 Bogotá preta… 2 Bogotá Café… A Holanda azul não existe… prata ou preta.”
- Campanha teste com `enabled: true` e “quero 2 malas” gerou oferta do Kit R$49; restaurada para
  pausada.
- API CRUD (create/patch/delete) e simulate testados com sessão ADMIN; UI headless confirmou
  hub, aba, lista, simulação e screenshot (`tmp/process-rules-ui.png`).
- `tsc --noEmit` server/client e `npm run build` verdes.
- **S1 real no WhatsApp (2026-12-30 UTC)**: `#limpar` arquivou o lead anterior; lead novo
  `cmy9ee9tz000nl4087at26mgy`; IA respondeu em 5 balões: “Para 3 Bogotá pretas, temos apenas 1
  disponível” / “Posso oferecer 2 Bogotá café (2 em estoque) ou 3 GrandBag pretas (14 em estoque)”
  / “A Holanda azul não existe” / “Temos 2 Holanda prata ou 2 pretas” / “Qual alternativa prefere?”.
  `stockGuard: pass`, `processRules` ativas, `fallbackUsed: false`, 0 fotos, lead ACTIVE. Relatório:
  `tmp/testes-comunicacao/2026-12-30T00-29-29-577Z/scenario-S1.md`.
- Em produção, após deploy, a IA via Playground também passou nas alternativas; durante a
  verificação foi corrigido um falso positivo do guardrail (“Das 3 … temos 1”) e adicionado
  fallback determinístico para bloqueios de estoque.

## 7. Próximos passos

- Normalizar estoque por cor (`ProductVariant`) e ampliar o parser para contexto (“essa”, “a cor
  que vimos antes”).
- Generalizar o motor para regras com escopo por categoria/produto e múltiplas regras do mesmo
  tipo (precedência/escopo).
- Adicionar guard determinístico para desconto e campanha; considerar conflitos com quick replies.
- Adicionar auditoria/versionamento por regra e testes automatizados permanentes.
