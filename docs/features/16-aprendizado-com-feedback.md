# Feature Handoff: Aprendizado da IA com feedbacks e conversas importadas
- **Data**: 2026-12-01
- **Agente / Plataforma**: DeepSeek Harness (planejamento)
- **Status**: 📝 **Planejado** — nenhum código de produção foi alterado ainda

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
| **A** | Migration `AILearning` + serviço `server/services/learning.ts` (dedupe, seleção por orçamento) + CRUD `/api/learnings` + bloco no prompt + tela lista/edição + testes | Item criado manualmente entra no prompt; `tsc`/`build` verdes; teste de orçamento/seleção |
| **B** | Feedback no chat: rotas + modal 👍/✏️ + `isLearned` + tela mostrando origem | 👎 com correção muda a próxima resposta; 👍 cria FAQ; testes com lead temporário e limpeza |
| **C** | Importação `.txt`/paste: parser, extração em chunks, revisão e `apply` | Conversa de 50+ mensagens gera ≥5 itens; rejeitados não entram; nada ativa sem aprovação |
| **D** | Contradição, dedupe no reduce, métricas (`useCount`, DevLog) e testes de regressão | Dedupe não duplica; conflito aparece na revisão; DevLog registra `learningsUsed` |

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
> `docs/features/16-aprendizado-com-feedback.md` (este arquivo). Implemente as fatias **A e B**
> (playbook + feedback no chat) nesta ordem, sem tocar na Onda 2/S6 (auto-resposta geral).
> Comece com backup lógico, migration aditiva e `prisma migrate deploy`; depois o serviço
> `server/services/learning.ts`, rotas, integração no `buildSystemPrompt` e a tela de
> "Aprendizados da IA". Valide com testes de parser/dedupe/orçamento + um E2E de feedback com lead
> temporário, limpe o banco, rode `tsc` e `npm run build`, atualize o dicionário do banco e o
> `HANDOFF.md`, e faça commit semântico + push. Use permissão ampliada para Prisma/build/push.
> A importação de conversa (fatia C) fica para a rodada seguinte.

### 13. Fora de escopo (não fazer agora)
- OCR/print/PDF; transcrição de áudio.
- Embeddings/pgvector e busca semântica (fatia futura).
- Regras por produto/estágio do funil, A/B test de estilos.
- Autenticação/permissões (Onda 3).
- Migração automática dos `ai_knowledge` legados.
