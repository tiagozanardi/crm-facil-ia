# Feature Handoff: Aprendizado da IA com feedbacks e conversas importadas
- **Data**: 2026-12-02
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: 🟡 **Parcial** — fatias **A, B e C entregues** (playbook + feedback no chat + importação de N conversas com revisão); resta a **fatia D** (contradição/qualidade)

### 1. Objetivo da Feature
Fazer a IA **aprender de verdade com o lojista**, antes de ligar a resposta automática para todos os clientes (etapa 5 do roadmap). Duas entradas:

1. **Importar uma conversa de WhatsApp bem-sucedida** (arquivo `.txt` exportado ou texto colado): a IA extrai regras do negócio, jeito de falar, gírias/regionalismos, cumprimentos, CTAs, tratamento de objeções e perguntas frequentes. O lojista **revisa e aprova** antes de valer.
2. **Feedback no chat**: em qualquer resposta da IA, o lojista clica **👍 "usar sempre assim"** ou **✏️ "corrigir"** e escreve como deveria ser (opcionalmente uma regra). O aprendizado entra na hora.

Tudo fica num **Playbook da loja** (escopo global, complementar à memória por lead da Fase 12) e entra no prompt de todas as gerações com prioridade e orçamento de tokens.

### 2. O que já existe (base a evoluir)
- `ai_knowledge` (Q&A por loja, 20 mais recentes no prompt) + botão "Ensinar IA com esta resposta" no `ChatView`.
- Problemas atuais: pergunta genérica ("Dúvida do cliente atendido em X"), mistura regra com estilo, sem origem/status, sem revisão, sem dedupe, sem medida de uso, e `messages.isLearned` nunca é marcado.
- `lead_memories` (Fase 12) é **por lead**; não serve para conhecimento da loja.
- `buildSystemPrompt` já tem o bloco "BASE DE CONHECIMENTO DA LOJA" — será estendido para o playbook.

### 3. Decisões de escopo (aprovadas nesta sessão)
- **Upload só `.txt`** (export do WhatsApp) + **colar texto**. Print/PDF/OCR fica fora.
- **Importação sempre passa por revisão**: nada é ativado sem o lojista aprovar (evita aprender erro de conversa atípica).
- **Feedback é ativo imediatamente**, mas editável/removível.
- **Escopo global por loja** nesta fase (sem regra por produto/estágio).
- **Sem migração** dos `ai_knowledge` antigos nesta entrega: eles continuam entrando como grupo "Perguntas frequentes" (legado). Migração fica para uma fatia futura.
- **Conversa bruta descartada** após a extração; guarda-se apenas hash, contagem e itens extraídos (LGPD).

### 4. Modelo de dados (migration aditiva)
Nova migration sugerida: `20261202XXXXXX_aprendizado_ia` (nome à escolha, depois da `20261201190000_memoria_do_lead`).

```prisma
enum LearningKind {
  RULE        // regra do negócio: pagamento, Pix, entrega, retirada, troca, garantia
  STYLE       // tom, gírias, regionalismos, cumprimentos, emojis, tamanho
  CTA         // como chama para fechar, grupo VIP, loja física
  FAQ         // pergunta frequente → resposta aprovada
  CORRECTION  // correção de uma resposta errada
  OBJECTION   // tratamento de objeção ("está caro", "vou pensar")
}

enum LearningSource {
  UPLOAD
  FEEDBACK
  MANUAL
}

enum LearningStatus {
  PENDING   // aguardando revisão (upload)
  ACTIVE    // vale no prompt
  ARCHIVED  // desativado, mantido para auditoria
}

model AILearning {
  id              String         @id @default(cuid())
  storeId         String
  kind            LearningKind
  title           String         // ex.: "Pix com 7% de desconto"
  content         String         @db.Text // instrução clara: o que fazer
  example         String?        @db.Text // pergunta → resposta real (opcional)
  source          LearningSource
  status          LearningStatus @default(PENDING)
  dedupeKey       String?        // hash normalizado de title+content
  useCount        Int            @default(0)
  lastUsedAt      DateTime?
  sourceLeadId    String?        // feedback veio deste lead
  sourceMessageId String?        // mensagem corrigida/elogiada
  importId        String?        // lote de importação
  createdAt       DateTime       @default(now())
  updatedAt       DateTime       @updatedAt

  store  Store           @relation(fields: [storeId], references: [id], onDelete: Cascade)
  lead   Lead?           @relation(fields: [sourceLeadId], references: [id], onDelete: SetNull)
  import KnowledgeImport? @relation(fields: [importId], references: [id], onDelete: SetNull)

  @@unique([storeId, dedupeKey])
  @@index([storeId, status, kind])
  @@index([storeId, createdAt])
  @@map("ai_learnings")
}

enum ImportStatus {
  PARSING
  REVIEW
  APPLIED
  FAILED
}

model KnowledgeImport {
  id               String       @id @default(cuid())
  storeId          String
  fileName         String?
  rawTextHash      String?      // SHA-256 do texto original; o texto NÃO é retido
  ownerName        String?      // autor que foi marcado como "loja"
  messagesParsed   Int          @default(0)
  learningsCreated Int          @default(0)
  status           ImportStatus @default(PARSING)
  error            String?
  createdAt        DateTime     @default(now())
  updatedAt        DateTime     @updatedAt

  store     Store        @relation(fields: [storeId], references: [id], onDelete: Cascade)
  learnings AILearning[]

  @@index([storeId, createdAt])
  @@map("knowledge_imports")
}
```

Relações a adicionar em `Store` (`aiLearnings`, `knowledgeImports`) e em `Lead` (`learnings`).

### 5. Contratos de API
Todas as rotas seguem o padrão atual (Express + Prisma, sem auth por enquanto — Onda 3).

| Método | Rota | Função |
|---|---|---|
| `GET` | `/api/learnings?status=active&kind=RULE` | Lista o playbook (filtros opcionais) |
| `POST` | `/api/learnings` | Cria item manual (`{kind,title,content,example?}`), status `ACTIVE` |
| `PATCH` | `/api/learnings/:id` | Edita `title/content/example`, muda `status` (ativar/arquivar) |
| `DELETE` | `/api/learnings/:id` | Remove de vez (ou arquiva; decidir na implementação — recomendado arquivar) |
| `POST` | `/api/learnings/feedback` | Feedback no chat: `{leadId, messageId, rating: "positive"\|"negative", correctedText?, rule?, note?}` |
| `POST` | `/api/learnings/import` | Importa conversa: `{text, ownerName?, fileName?}` → cria `KnowledgeImport` + candidatos `PENDING` |
| `GET` | `/api/learnings/import/:id` | Detalhe do lote (contagens + candidatos) |
| `POST` | `/api/learnings/import/:id/apply` | Aplica decisões: `{approvedIds: string[], edited?: {...}}` → `ACTIVE`/`ARCHIVED` + `status=APPLIED` |

**Feedback — regras server-side:**
- Resolver a mensagem e a conversa; pegar a mensagem do cliente imediatamente anterior (contexto).
- `positive` → cria `FAQ` (ou `STYLE` se a resposta for sobre jeito de falar) com `content` = resposta elogiada, `example` = "Pergunta → Resposta"; status `ACTIVE`.
- `negative` → exige `correctedText`; cria `CORRECTION` com `content` = "Quando o cliente perguntar X, responda Y. Evite Z."; se vier `rule`, cria também `RULE` (dois itens no mesmo lote). Status `ACTIVE`.
- Marca `messages.isLearned = true` na mensagem de origem (finalmente usa o campo).
- Dedupe por `dedupeKey`; se já existir, atualiza o item (novo texto vence) em vez de duplicar.
- `useCount/lastUsedAt` não são incrementados aqui (só quando o item entra no prompt — ver seção 7).

**Import — pipeline:**
1. Validar tamanho (ex.: ≤ 1 MB de texto) e encoding.
2. Parsear as duas variações:
   - Android: `12/11/2026, 19:22 - Camila: mensagem`
   - iOS: `[12/11/2026, 19:22:31] Camila: mensagem`
   - Linhas sem prefixo = continuação da mensagem anterior (multilinha).
3. `ownerName` (ou seleção na prévia) separa "loja" de "cliente". Sem `ownerName`, devolver a lista de autores para o lojista escolher antes de extrair.
4. Extrair via `gpt-4o-mini` com `response_format: json_object`, em **chunks de ~150 mensagens** (map) e consolidar (reduce + dedupe). Prompt devolve:
   `{ learnings: [{kind, title, content, example, evidence, confidence, conflictWith?}], styleSummary: string }`.
5. Gravar candidatos `PENDING` ligados ao `KnowledgeImport`; devolver para a tela de revisão.
6. `apply` ativa os aprovados, arquiva os rejeitados e marca o lote.

### 6. Prompt: bloco "PLAYBOOK DA LOJA"
- Em `buildSystemPrompt`, adicionar um 6º parâmetro agrupado (ex.: `playbook: { corrections, rules, objections, ctas, faqs, style }`).
- Ordem de prioridade: **CORRECTION → RULE → OBJECTION → CTA → FAQ → STYLE**.
- Orçamento total: **~800 tokens** (constante `PLAYBOOK_TOKEN_BUDGET`, ~4 chars/token). Selecionar por prioridade e, dentro do grupo, pelos mais recentes; cortar o excedente.
- Limite por tipo: máx. **60 itens ativos** (o excedente fica `ARCHIVED` por decisão do lojista ou por expurgo futuro).
- Instrução no bloco: *"Regras do negócio têm prioridade sobre o estilo. Nunca contradiga o catálogo nem as regras. Se a conversa recente contradisser, confirme com o cliente em vez de inventar."*
- Compatibilidade: os `ai_knowledge` legados entram como grupo **FAQ (legado)** com os 20 mais recentes, até a migração.
- `DevLog` da geração: adicionar `learningsUsed` (ids, limitado a 20) e `playbookTokensEstimate` no `metadata`; incrementar `useCount/lastUsedAt` dos itens usados (assíncrono, `.catch(() => {})`).

### 7. UX (simples para o lojista)
**Tela "Aprendizados da IA"** (em Configurações, ao lado de "Linguagem da IA"):
- Cabeçalho: "O que a IA aprendeu com você" + botão **Importar conversa**.
- Grupos em acordeão: Regras do negócio · Jeito de falar · CTAs · Objeções · Perguntas frequentes · Correções.
- Cada item: título, texto, origem (importação/feedback/manual), data, badge `Pendente`/`Ativo`/`Arquivado`, ações editar/desativar/excluir.
- Importação: 3 passos visuais (Enviar arquivo → Revisar sugestões → Aplicar). Mostrar contagem ("9 aprendizados encontrados, 3 já existiam") e aviso de contradição.
- Estado vazio com atalho: "Comece importando uma conversa que deu certo".

**Chat (`ChatView`):**
- Em cada mensagem da IA, ações discretas: **👍 Usar sempre** e **✏️ Corrigir** (substituem/convivem com o "Ensinar IA com esta resposta" atual).
- Modal de correção: mostra a pergunta do cliente + resposta errada + campo "O que deveria ter sido dito?" (obrigatório) + campo opcional "Regra para o futuro" + botão "Salvar e ensinar".
- Sucesso: toast "A IA aprendeu. Vale para as próximas conversas." e badge no item.

### 8. Qualidade e guardrails
- Importação **só ativa após revisão**; feedback ativo na hora.
- Dedupe por `dedupeKey` (hash de title+content normalizados) e checagem de duplicatas no reduce.
- Contradição: o extrator devolve `conflictWith` quando identifica regra oposta; a tela de revisão destaca e exige escolha (manter antiga / substituir).
- Nunca colocar conversa bruta no prompt: só os aprendizados.
- LGPD: não persistir texto original; não incluir telefone/e-mail/CPF no `content`; excluir em cascata com a loja.
- Custo: 1 chamada por chunk na importação (~150 mensagens) e 1 chamada no feedback negativo só se o lojista pedir sugestão (opcional; não obrigatório).

### 9. Fatias de entrega e critérios de aceite
| Fatia | Entrega | Critério de aceite |
|---|---|---|
| **A** ✅ 2026-12-01 | Migration `AILearning` + serviço `server/services/learning.ts` (dedupe, seleção por orçamento) + CRUD `/api/learnings` + bloco no prompt + tela lista/edição + testes | Item criado manualmente entra no prompt; `tsc`/`build` verdes; teste de orçamento/seleção |
| **B** ✅ 2026-12-01 | Feedback no chat: rotas + modal 👍/✏️ + `isLearned` + tela mostrando origem | 👎 com correção muda a próxima resposta; 👍 cria FAQ; testes com lead temporário e limpeza |
| **C** ✅ 2026-12-01 | Importação `.txt`/paste: parser, extração em chunks, revisão e `apply` | Conversa de 50+ mensagens gera ≥5 itens; rejeitados não entram; nada ativa sem aprovação |
| **D** ⏳ | Contradição (`conflictWith`), métricas de qualidade e testes de regressão | Dedupe não duplica; conflito aparece na revisão; exportação/relatório do playbook |

> **Observação:** o `useCount`/`learningsUsed` do DevLog (previsto para a fatia D) já foi entregue junto da fatia A, porque o serviço de seleção precisava da métrica para validar o E2E. A fatia D fica com contradição/dedupe do importador.

Ordem recomendada: **A → B → C → D**. B entrega valor imediato e valida o ciclo antes do importador.

### 10. Como testar
1. **Unitário**: dedupe (normalização/hash), seleção por prioridade e orçamento, parser de `.txt` (Android, iOS, multilinha, emoji, mensagem com "12/11" no meio), sanitização.
2. **Integração**: criar loja/lead temporário, gerar feedback negativo, conferir item `ACTIVE` + `isLearned`; importar texto sintético, conferir candidatos `PENDING`, aplicar 2 de 5, conferir `ACTIVE` e prompt.
3. **E2E manual**: importar conversa real exportada do WhatsApp da loja; aprovar 3 regras; conversar com a IA e ver a regra aplicada; dar 👎 e corrigir; ver a mudança na resposta seguinte.
4. **Custo/tokens**: medir `playbookTokensEstimate` e `tokensIn` antes/depois; garantir ≤ ~800 tokens de playbook.
5. Sempre limpar leads/importações de teste e DevLogs gerados; conferir contagens do banco no fim.

### 11. Pegadinhas do ambiente (herdadas)
- Prisma/migration/build/git push exigem **permissão ampliada** no DSH (`SEC_E_NO_CREDENTIALS` / `spawn EPERM` / credential helper via `sh`).
- Imports relativos em `server/**` e `api/index.ts` precisam de **`.js` explícito** (ESM na Vercel).
- Vercel: env nova exige **Redeploy**; mudança de schema entra no build via `prisma generate` (rodar localmente antes de buildar).
- Toda data exibida usa `APP_TIME_ZONE`; não usar `toLocaleString` sem timezone.
- Migration sempre **aditiva** + backup lógico em `tmp/` antes (`node --env-file=.env tmp/backup-pre-*.mjs`).
- Não deixar fixture no banco: apagar em cascata e conferir `leads/messages/ai_learnings`.

### 12. Prompt para o próximo chat
> Leia `AGENTS.md`, `HANDOFF.md`, `docs/features/15-memoria-do-lead.md` e
> `docs/features/16-aprendizado-com-feedback.md` (este arquivo). As fatias **A, B e C já estão
> entregues** (playbook, feedback no chat e importação de N conversas com revisão). Implemente a
> **fatia D**: contradição (`conflictWith` na extração/revisão, com escolha “manter antigo /
> substituir”), métricas de qualidade do playbook (itens mais usados, taxa de correção) e testes
> de regressão. Opcional: exportar/importar o playbook em JSON e mostrar no Playground quais
> aprendizados entraram (`learningsUsed`). Não tocar na Onda 2/S6. Comece com backup lógico;
> qualquer migration deve ser **aditiva**. Valide com testes + E2E, limpe o banco, rode
> `tsc`/`npm run build`, atualize dicionário e `HANDOFF.md` e faça commit semântico + push.
> Permissão ampliada para Prisma/build/push.

### 13. Fora de escopo (não fazer agora)
- OCR/print/PDF; transcrição de áudio.
- Embeddings/pgvector e busca semântica (fatia futura).
- Regras por produto/estágio do funil, A/B test de estilos.
- Autenticação/permissões (Onda 3).
- Migração automática dos `ai_knowledge` legados.

---

### 14. Entrega das fatias A e B (2026-12-01)

#### 14.1 Arquivos criados ou modificados
- `prisma/schema.prisma`: enums `LearningKind`/`LearningSource`/`LearningStatus`/`ImportStatus`, modelos `AILearning` e `KnowledgeImport`, relações em `Store`/`Lead`.
- `prisma/migrations/20261201205500_aprendizado_ia/migration.sql` (**novo**): migration aditiva (4 enums, 2 tabelas, 4 índices, 3 FKs).
- `server/services/learning.ts` (**novo**): normalização/dedupe, validação, seleção por prioridade/orçamento, bloco de prompt, CRUD, feedback 👍/✏️ e métricas de uso.
- `server/routes/learnings.ts` (**novo**): `GET/POST /api/learnings`, `PATCH/DELETE /api/learnings/:id`, `POST /api/learnings/feedback`.
- `server/app.ts`: registra `/api/learnings`.
- `server/services/openai.ts`: `buildSystemPrompt` ganhou o 6º parâmetro `playbookBlock` (seção `## PLAYBOOK DA LOJA` depois do CTA); a antiga seção de conhecimento virou `(perguntas frequentes · legado)`.
- `server/services/ai.ts`: carrega o playbook antes do prompt (`loadPlaybookSafely`, fail-open), injeta o bloco, grava `playbookItems`/`playbookTokensEstimate`/`playbookOmitted`/`learningsUsed` no `DevLog` e chama `trackPlaybookUsage`.
- `src/types/index.ts`: tipos `AILearning`, `LearningKind`, `LearningSource`, `LearningStatus`, `LearningFeedbackResult`.
- `src/services/api.ts`: `getLearnings`, `createLearning`, `updateLearning`, `archiveLearning`, `removeLearning`, `sendLearningFeedback`.
- `src/context/CRMContext.tsx`: `ViewType = 'ai_learnings'` e `markMessageLearned` (selo "Aprendida" no chat).
- `src/App.tsx`, `src/components/Sidebar.tsx`: rota e item "Aprendizados da IA" ao lado de "Linguagem da IA".
- `src/views/AILearningsView.tsx` (**novo**): tela com grupos em acordeão (correção → regra → objeção → CTA → FAQ → estilo), cadastro manual, edição, arquivar/ativar, excluir, origem/data/`useCount`, contadores e filtro de arquivados.
- `src/views/AILanguageView.tsx`: atalho "Aprendizados da IA" no cabeçalho.
- `src/views/ChatView.tsx`: ações 👍 "Usar sempre" e ✏️ "Corrigir" nas respostas da IA, modal de correção (pergunta do cliente + resposta errada + o que deveria ser dito + regra opcional) e selo "Aprendida".
- `docs/database/dicionario-do-banco-de-dados.md`: seções 5.11.3/5.11.4, novos enums, índices (40), pegadinhas 16–20 e snapshot.
- `HANDOFF.md` e este arquivo.
- `tmp/learning-test.ts`, `tmp/learning-e2e.ts`, `tmp/backup-pre-aprendizado.mjs` (descartáveis, gitignored).

#### 14.2 Decisões técnicas tomadas
- **O prompt recebe o bloco pronto** (`playbookBlock: string | null`) em vez de uma estrutura de itens: `learning.ts` é o único dono da prioridade, do orçamento e da formatação, e `openai.ts` só posiciona o texto.
- **`ai_knowledge` legado fica fora do orçamento de 800 tokens**, numa seção própria logo abaixo do playbook. Assim os itens revisados não competem com os 20 ensinamentos antigos; a migração do legado fica para depois.
- **`dedupeKey` inclui o tipo** (`kind + título + conteúdo` normalizados + SHA-256). O mesmo texto pode ser uma `RULE` e uma `FAQ` sem uma sobrescrever a outra. O upsert é `findFirst` + `create/update` (a unique composta é a última defesa contra corrida).
- **`DELETE` arquiva por padrão** (auditoria) e `?hard=1` apaga de vez; a tela usa "Arquivar" como ação principal e pede confirmação para excluir.
- **Feedback ativo na hora** (não passa por revisão) e **`messages.isLearned = true`** no caminho novo; o botão legado continua apenas em `ai_knowledge`.
- **Feedback só em resposta da IA** e `leadId` opcional validado contra a conversa (proteção contra troca de mensagem entre abas).
- **Tela própria no menu** em vez de dentro de Configurações: é onde o lojista vai voltar para revisar o que ensinou; as duas telas têm atalho cruzado.
- **Limite de 60 ativos por tipo** aplicado na criação (409 com mensagem amigável); a UI mostra o erro no toast.
- **Importação sinalizada como próxima entrega na ocasião** (entregue depois na fatia C, ver seção 15) — sem botão morto nem endpoint prematuro.

#### 14.3 Testes e validação
- **`npx tsx tmp/learning-test.ts` → 61/61**: normalização/dedupe (acento/caixa/pontuação/kind), validação, prioridade, ordem por recência, orçamento (inclusive item gigante omitido), bloco de prompt, rascunhos 👍/👎 e integração real no banco (CRUD, dedupe, `useCount`, arquivamento, `isLearned`, isolamento por loja, limpeza).
- **`npx tsx tmp/learning-e2e.ts` → 33/33** (API local): 👎 criou `CORRECTION` + `RULE` e a **próxima resposta trocou 3% por 7%**; 👍 criou FAQ; `GET/POST/PATCH/DELETE` validados; `DevLog` com `learningsUsed` e `playbookTokensEstimate ≤ 800`; limpeza exata no baseline (**6 leads, 6 conversas, 31 mensagens, 0 aprendizados**).
- **TypeScript/build**: `npx tsc -b`, `npx tsc -p tsconfig.server.json --noEmit` e `npm run build` verdes (bundle `index-BZC-Hzgg.js`).
- **Migration**: `npx prisma migrate deploy` aplicou `20261201205500_aprendizado_ia` (5 migrations no total), com backup lógico prévio em `tmp/backup-pre-aprendizado-2026-12-01T23-50-26-239Z.json` (6 leads, 31 mensagens, 2 `ai_knowledge`, 0 memórias).
- **Pegadinha de build neste ambiente**: `vite build` falhou com `[vite:esbuild-transpile] remove ...: Access is denied` no `%TEMP%` do sistema. Funcionou apontando o TMP para o workspace: `$env:TMP="$PWD\tmp"; $env:TEMP=$env:TMP; npm run build`.

#### 14.4 Incidente de execução (limpeza de DevLogs)
A primeira execução do E2E apagou, além dos 3 DevLogs criados pelo teste, **3 DevLogs antigos** (o filtro por metadado não tinha recorte temporal). Dois foram restaurados do backup lógico com `tmp/restore-devlogs.mjs`; **1 log mais antigo que a janela dos 2.000 registros do backup não pôde ser recuperado** (impacto restrito ao histórico da Área Dev, sem dado de negócio). O script foi corrigido para só apagar `createdAt >= startedAt` e o baseline passou a fechar exatamente.

#### 14.5 Pendências ou próximos passos
1. **Fatia D**: contradição (`conflictWith`) na revisão, métricas de qualidade do playbook e exportação/importação em JSON.
2. **Migrar `ai_knowledge` legado** para o playbook e remover a seção "(legado)" do prompt.
3. **UI de origem**: `sourceLeadId`/`sourceMessageId` já vêm na API; a tela ainda não abre o lead/mensagem de origem.
4. **Retenção/limpeza**: itens `ARCHIVED` e lotes de importação ficam para sempre; decidir expurgo (junto da Onda 3).
5. **Playground**: o simulador da Linguagem da IA usa o mesmo prompt, então já sente o playbook — vale exibir no simulador quais aprendizados entraram (`learningsUsed`).

---

### 15. Entrega da fatia C (2026-12-02) — importação de N conversas

#### 15.1 Arquivos criados ou modificados
- `prisma/schema.prisma`: `KnowledgeImport` ganhou `fileNames`, `ownerNames`, `conversationsParsed` e `messagesIgnored`.
- `prisma/migrations/20261201223100_importacao_conversas/migration.sql` (**novo**): `ALTER TABLE` aditivo (4 colunas) aplicado com backup prévio.
- `server/services/learningImport.ts` (**novo**): parser iOS/Android/multilinha/mídia/sistema, validação de lote, detecção global da loja, chunking, extração map/reduce com `gpt-4o-mini`, sanitização/PII, persistência de candidatos, `apply` e leitura do lote.
- `server/routes/learnings.ts`: `POST /api/learnings/import/parse`, `POST /api/learnings/import`, `GET /api/learnings/import/:id` e `POST /api/learnings/import/:id/apply`.
- `server/services/learning.ts`: `updateLearning` passou a checar a capacidade de 60 ativos ao ativar um item (não só ao trocar o tipo).
- `src/components/LearningImportModal.tsx` (**novo**): wizard de 3 passos (arquivos/colar → confirmar loja → revisar candidatos com edição, aplicar/descartar).
- `src/views/AILearningsView.tsx`: botão **Importar conversas** no cabeçalho e no estado vazio; recarrega o playbook após aplicar.
- `src/types/index.ts` e `src/services/api.ts`: tipos e métodos do lote de importação.
- `docs/database/dicionario-do-banco-de-dados.md`, `HANDOFF.md` e este arquivo.
- `tmp/import-test.ts`, `tmp/import-e2e.ts`, `tmp/backup-pre-importacao-*.json` (descartáveis, gitignored).

#### 15.2 Decisões técnicas tomadas
- **Um lote por envio, N arquivos**: o lojista escolhe quantos `.txt` quiser (até 30) ou cola um texto; o upload é JSON com o texto lido no browser (`File.text()`), sem dependência de multipart.
- **Detecção global da loja**: como o export vem da conta da loja, o autor da loja se repete em todas as conversas. A heurística ordena por **nº de arquivos → vocabulário de atendimento ponderado → volume de texto → nº de mensagens**; `ownerNames` informado e o número da loja têm prioridade. Isso evita o erro de escolher o cliente que fala mais (ex.: uma conversa de 169 mensagens).
- **Parser tolerante**: iOS (`[data, hora] ~Nome: texto`), Android (`data, hora - Nome: texto`), linhas de continuação, `~`/LRM/BOM, mídia (`<anexado: ...>`, "Mídia oculta") e avisos de sistema (criptografia, entrou/saiu, mensagem apagada). Datas não são persistidas.
- **Limites explícitos**: 30 arquivos, 1 MB/arquivo, 3 MB/lote, **1.200 mensagens** analisadas e 30 candidatos. O excedente de mensagens vira `messagesIgnored`; o wizard avisa antes de extrair.
- **Extração em paralelo + redução**: 1 chamada por bloco de ~200 mensagens (paralelas) + 1 consolidação; payload do reduce é enxuto e os timeouts são 30s/20s. Se um bloco falha, os demais seguem; se a consolidação falha, os resultados parciais são unidos localmente. Medido: **~18s** para 5 conversas/374 mensagens.
- **Revisão obrigatória**: candidatos nascem `PENDING` com `source = 'UPLOAD'` e `importId`; nada entra no prompt antes de `apply`. Duplicados (`dedupeKey` ativo/pendente) são ignorados e listados; um item arquivado igual volta para revisão em vez de duplicar. O `apply` confere a capacidade de 60 ativos/tipo **antes** e grava `ARCHIVED` nos não aprovados; reaplicar devolve 409.
- **LGPD**: a conversa bruta não é gravada (apenas SHA-256 do lote); o prompt proíbe nomes/telefones/e-mails/CPF/CNPJ/chave Pix; a saída passa por filtro de PII e os nomes da loja são trocados por "a loja". A origem do lote é auditável por `KnowledgeImport`.
- **UI em wizard**: passo 1 mostra os arquivos, passo 2 confirma a loja com os participantes detectados, passo 3 permite **marcar, editar título/conteúdo/exemplo** e aplicar ou descartar. O passo de pré-análise (`/import/parse`) não gasta IA.

#### 15.3 Testes e validação
- **`npx tsx tmp/import-test.ts` → 40/40**: parser iOS/Android/multilinha/mídia/sistema, validação de lote, detecção da loja (autor global, nome informado, telefone), chunks (200/bloco, teto de 1.200), sanitização/PII, apply/arquivamento/reapply e **exemplos reais** (`tmp/exemplos/chat1..5.txt`: 374 mensagens, 1 única loja "Thalita Zanardi|Arquiteta", 5 blocos).
- **`npx tsx tmp/import-e2e.ts` → 38/38** (API local + OpenAI): pré-análise sem IA; importação de 3 conversas → lote `REVIEW`, candidatos `PENDING`/`UPLOAD`; pendentes fora da lista de ativos; `GET` do lote; apply de 2 (um com título editado) → ativos, resto arquivado, lote `APPLIED`; reapply 409; **a geração seguinte usou um aprendizado importado** (`learningsUsed` no `DevLog`) e respondeu com a regra do Pix; limpeza exata no baseline.
- **UI**: wizard validado em Chrome headless (1440px) com arquivos injetados e API real — passos 1 e 2 com screenshots (`tmp/import-ui-*.png`); passo 3 coberto pelo E2E da API.
- **TypeScript/build**: `tsc -b`, `tsc -p tsconfig.server.json --noEmit` e `npm run build` verdes (bundle `index-DMv1woxk.js`).
- **Migration**: `20261201223100_importacao_conversas` aplicada com backup `tmp/backup-pre-importacao-2026-12-02T01-30-59-543Z.json`.

#### 15.4 Pendências e observações
1. **Contradição** entre um padrão importado e outro já ativo ainda não é destacada (fatia D); hoje o dedupe é por conteúdo normalizado exato, então paráfrases podem virar itens parecidos.
2. **Tempo no limite da Vercel**: a extração levou ~18s para 5 conversas/374 mensagens; lotes no teto de 1.200 mensagens podem se aproximar dos 60s do plano Hobby. Se acontecer, reduzir o lote ou mover a extração para fila (S6).
3. **`messagesIgnored`** conta só o excedente do teto; mídia/avisos ignorados pelo parser aparecem em `totals.ignoredMessages` na pré-análise.
4. **Grupos**: conversas com mais de dois participantes tratam todos os não-loja como `CLIENTE`; não há suporte específico a grupos.
5. **Mídia**: fotos/áudios não são analisados (apenas texto). OCR/transcrição continua fora de escopo.
6. **Reimportar após descartar**: os itens arquivados com o mesmo conteúdo voltam para `PENDING` (reaproveita a linha), em vez de criar novos.
