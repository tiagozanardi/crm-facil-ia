# Dicionário do Banco de Dados — CRM Fácil IA

> **Público-alvo:** desenvolvedor(a) júnior que acabou de receber acesso ao banco e nunca viu este projeto.
> **Objetivo:** explicar, tabela por tabela, *o que é*, *para que serve*, *quem escreve/lê* e *as pegadinhas* de cada campo.
> **Fonte da verdade:** `prisma/schema.prisma` (este documento foi conferido contra o banco real — **15 tabelas, 18 enums, 19 chaves estrangeiras, 188 colunas e 41 índices** gerenciados pelo Prisma; `_prisma_migrations` fica de fora dessas contagens).
> **Última atualização:** 2026-12-01 · **Banco:** PostgreSQL no Supabase · **ORM:** Prisma 6
> **Onda 1 / Modo Teste:** `stores.testModeEnabled` e `stores.testModeNumbers` (migration `20261123120000_modo_teste_allowlist`) e as colunas de envio da Evolution em `messages`/`ai_configs` (migration `20261118153000_whatsapp_onda1`).
> **Memória do lead (2026-12-01):** `lead_memories` + `ai_configs.memoryEnabled`/`historyTokenBudget` (migration `20261201190000_memoria_do_lead`).

---

## Como usar este documento

- Se você só quer **entender o negócio**, leia a seção 1, 3 (diagrama) e 4 (fluxo de uma mensagem).
- Se você vai **mexer em uma tela**, procure a tabela na seção 5 e veja "quem usa".
- Se você vai **rodar uma consulta**, pule para as receitas da seção 7.
- Se algo parecer estranho (enum em maiúsculo, campo repetido em duas tabelas, data "sem fuso"), veja as pegadinhas da seção 9.

---

## 1. Visão geral

O CRM é **multi-tenant desde o nascimento**: existe uma loja (`stores`) e **todo dado de negócio aponta para ela** com a coluna `storeId`. Não existe tabela global de dados de cliente: se você esquecer o filtro `storeId`, vai misturar lojas. Hoje o projeto roda com uma loja piloto (`Malas SLZ`), mas o modelo já suporta N lojas.

São **15 tabelas** agrupadas em 5 domínios:

| Domínio | Tabelas | Para que serve |
|---|---|---|
| **Tenant & pessoas** | `stores`, `users` | Identidade da loja (cores, logo, WhatsApp) e atendentes |
| **Catálogo** | `products` | Malas, mochilas e acessórios com preço, Pix, estoque e medidas ANAC |
| **Atendimento** | `leads`, `conversations`, `messages`, `whatsapp_instances` | Funil de vendas, inbox do WhatsApp, histórico de mensagens e a instância conectada |
| **Inteligência** | `ai_configs`, `ai_knowledge`, `lead_memories`, `ai_learnings`, `ai_process_rules`, `knowledge_imports`, `quick_replies` | Como a IA fala, o que ela aprendeu, a memória de cada lead, o playbook da loja, as regras de processo e os atalhos do atendente |
| **Operação** | `follow_up_campaigns`, `dev_logs` | Campanhas de follow-up e trilha técnica (tokens, erros, diagnóstico) |

**Como o código acessa:** o backend Express (`server/`) usa o Prisma Client (`server/db.ts`, singleton). O frontend **nunca** fala com o banco direto — sempre pela API `/api/*`.

---

## 2. Convenções que valem para todas as tabelas

| Convenção | Detalhe |
|---|---|
| **IDs** | `String` no formato **cuid** (ex.: `cmwlcr0bn0001434ocrc9lowd`). São gerados pelo Prisma, não pelo banco. |
| **Nomes** | Tabelas em `snake_case` (`ai_configs`, `dev_logs`); colunas em `camelCase` (`storeId`, `createdAt`). **No SQL puro, sempre aspire colunas camelCase:** `SELECT "storeId" FROM leads;` |
| **Multi-tenant** | Toda tabela de negócio tem `storeId` com FK para `stores.id` e `ON DELETE CASCADE`. |
| **Dinheiro** | `Decimal(10,2)` no banco (`numeric(10,2)` no Postgres). No código vira `number` por `Number(...)`. **Nunca use `float` para preço.** |
| **Listas** | `text[]` no Postgres (`tags`, `colors`). No Prisma é `String[]`. A coluna aceita `NULL`, mas o app sempre grava `[]`. |
| **Datas** | `timestamp without time zone`, gravadas em **UTC**. A API formata toda data exibida com o fuso de `APP_TIME_ZONE` (padrão `America/Sao_Paulo`), **independente do UTC da Vercel**. `createdAt` tem default `CURRENT_TIMESTAMP`; `updatedAt` é mantido **pelo Prisma** (não tem default no banco). |
| **Enums** | Valores em MAIÚSCULO no banco (`ATENDIMENTO_IA`) e em minúsculo na API/frontend (`atendimento_ia`). A conversão é feita nos mappers do backend. |
| **Exclusão** | Quase tudo é `CASCADE` a partir da loja. Produto e usuário têm "soft delete" via `active = false`; não apague produto que já apareceu em conversa sem pensar. |
| **JSON** | `dev_logs.metadata` é `jsonb` livre — o formato depende de quem gerou o log (veja seção 5.11). |

---

## 3. Diagrama de relacionamentos

```mermaid
erDiagram
    STORES ||--o{ USERS : "atendentes"
    STORES ||--|| AI_CONFIGS : "1 configuração por loja"
    STORES ||--o{ PRODUCTS : "catálogo"
    STORES ||--o{ LEADS : "funil"
    STORES ||--o{ CONVERSATIONS : "inbox"
    STORES ||--o{ AI_KNOWLEDGE : "RAG"
    STORES ||--o{ AI_LEARNINGS : "playbook"
    STORES ||--o{ KNOWLEDGE_IMPORTS : "lotes de importação"
    KNOWLEDGE_IMPORTS |o--o{ AI_LEARNINGS : "candidatos"
    STORES ||--o{ QUICK_REPLIES : "atalhos"
    STORES ||--o{ FOLLOW_UP_CAMPAIGNS : "campanhas"
    STORES ||--o{ DEV_LOGS : "logs técnicos"

    USERS |o--o{ LEADS : "assignedTo (opcional)"

    LEADS ||--|| CONVERSATIONS : "1 conversa por lead"
    LEADS |o--o{ AI_LEARNINGS : "origem do feedback"
    CONVERSATIONS ||--o{ MESSAGES : "histórico"

    STORES {
      text id PK
      text slug UK
      text name
      int interventionPauseHours
    }
    LEADS {
      text id PK
      text storeId FK
      text phone
      enum stage
      enum aiStatus
      timestamp pausedUntil
    }
    CONVERSATIONS {
      text id PK
      text leadId FK_UK
      text storeId FK
      text lastMessage
      timestamp lastMessageAt
    }
    MESSAGES {
      text id PK
      text conversationId FK
      enum sender
      text text
      boolean read
    }
    AI_CONFIGS {
      text id PK
      text storeId FK_UK
      enum tone
      enum ctaStrategy
      int maxWordsPerReply
    }
```

**Resumo das cardinalidades:**
- `stores` 1 : N `users`, `products`, `leads`, `conversations`, `ai_knowledge`, `ai_learnings`, `knowledge_imports`, `quick_replies`, `follow_up_campaigns`, `dev_logs`
- `stores` 1 : 1 `ai_configs` (`storeId` é **unique**)
- `leads` 1 : 1 `conversations` (`conversations.leadId` é **unique**)
- `leads` 1 : N `ai_learnings` (`sourceLeadId`, opcional — `SET NULL` ao apagar o lead)
- `knowledge_imports` 1 : N `ai_learnings` (`importId`, opcional)
- `conversations` 1 : N `messages`
- `users` 1 : N `leads` (`leads.assignedToId`, opcional)

---

## 4. O caminho de uma mensagem (leitura recomendada)

Entender esta sequência resolve 80% das dúvidas sobre o banco:

1. **Chega uma mensagem do cliente** (hoje via teste/seed; no futuro, webhook da Evolution API).
2. O backend encontra (ou cria) o **`leads`** daquele telefone e a **`conversations`** correspondente (`ensureConversationForLead`).
3. A mensagem é gravada em **`messages`** com `sender = 'CLIENT'`, `read = false`.
4. `conversations.lastMessage`/`lastMessageAt` são atualizados (para a lista do inbox não precisar de `JOIN`).
5. `leads.lastInteraction` é atualizado e `leads.unreadCount` incrementa.
6. Quando o atendente ou a IA respondem:
   - a resposta vira outro registro em **`messages`** com `sender = 'AGENT'` ou `'AI'`;
   - se foi **humano**, a IA é pausada: `leads.aiStatus = PAUSED`, `pausedUntil = agora + stores.interventionPauseHours` (padrão 24h) — e o mesmo estado é espelhado em `conversations`.
7. Para gerar a resposta da IA, o backend lê **`ai_configs`** (tom/emojis/gírias/CTA), **`products`** (só ativos com estoque), **`quick_replies`**, os **`ai_learnings` ativos** (playbook, cortado por orçamento) e **`ai_knowledge`** (últimos 20 ensinamentos legados) e monta o prompt.
8. Toda chamada de LLM grava um **`dev_logs`** com `level = 'AI_CALL'`, tokens e latência — é o que a Área Dev mostra.
9. Quando o humano ensina a IA pelo botão antigo, nasce um **`ai_knowledge`** (`source = 'HUMANO_CHAT'`).
10. Quando o humano dá **👍/✏️** numa resposta da IA, nasce (ou é atualizado) um **`ai_learnings`** (`source = 'FEEDBACK'`) e a mensagem vira `isLearned = true`. Esse é o caminho recomendado desde a **Fase 13** (feature 16).

---

## 5. Dicionário das tabelas

Legenda das colunas: **Nulo?** = aceita `NULL`. **Padrão** = valor aplicado pelo banco/Prisma quando o campo não é enviado.

---

### 5.1 `stores` — a loja (tenant)

**Para que serve:** é a raiz de tudo. Guarda a identidade visual (cores, logo), o WhatsApp público e as regras de negócio da loja. Existe uma configuração de IA por loja (`ai_configs.storeId` é `unique`).
**Quem escreve:** seed e tela "Configurações & Cores" (`PUT /api/store`).
**Quem lê:** praticamente todo o backend (`getDefaultStore()`), o tema do frontend e o prompt da IA.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `name` | text | — | — | Nome fantasia (ex.: "Malas SLZ"). Aparece no prompt e no header. |
| `slug` | text | — | — | Identificador único legível (ex.: `malas-slz`). O backend procura por ele em `getDefaultStore()`. |
| `segment` | text | sim | `'Malas de Viagem & Acessórios'` | Segmento de atuação. |
| `whatsappNumber` | text | — | — | WhatsApp público da loja (texto livre, com máscara). Vai para o prompt e para o cliente. |
| `address` | text | sim | — | Endereço físico. Usado quando o CTA é "convidar para a loja". |
| `logoUrl` | text | sim | `/logo-malas-slz.jpg` | Caminho da logo usada no CRM. |
| `primaryColor` | text | — | `#B3471A` | Cor primária (terracota). Vira a variável CSS `--color-brand-500`. |
| `accentColor` | text | — | `#D97706` | Cor de destaque (caramelo). |
| `surfaceColor` | text | sim | `#FAF8F5` | Cor de fundo/off-white. |
| `interventionPauseHours` | integer | — | `24` | **Regra central:** quantas horas a IA fica em silêncio depois que um humano responde. |
| `vipGroupLink` | text | sim | — | Link do Grupo VIP (usado no CTA de mesmo nome). |
| `testModeEnabled` | boolean | — | `false` | **Modo Teste (Onda 1.5):** quando `true`, o webhook descarta qualquer contato fora de `testModeNumbers` **sem gravar nada** (nem Lead, Message ou DevLog) e a IA só responde automaticamente para esses números. |
| `testModeNumbers` | text[] | sim | `[]` | Números permitidos no modo teste, em **E.164 só com dígitos** (ex.: `5598988451290`). Máximo de 10 por loja (validado na API). |
| `createdAt` | timestamp | — | `now()` | Criação. |
| `updatedAt` | timestamp | — | Prisma | Última alteração. |

**Índices/constraints:** PK em `id`; **unique** em `slug`.
**Exemplo:** `{ "name": "Malas SLZ", "slug": "malas-slz", "whatsappNumber": "+55 98 98845-1290", "interventionPauseHours": 24 }`

---

### 5.2 `users` — atendentes e administradores

**Para que serve:** pessoas que operam o CRM (1 a 5 atendentes + admin/dev). É a lista de **convites** do login com Google.
**Quem escreve:** a tela **Equipe & Convites** (`GET/POST/PATCH /api/users`, somente ADMIN — Fase 18), o seed (`npm run seed:auth`), o primeiro login (atualiza `googleId`/`avatarUrl`/`lastLoginAt`) e ajustes manuais de convite.
**Importante:** desde a Fase 17 o login é **por convite**: o e-mail precisa existir aqui com `active = true`. O JWT da sessão guarda só o `id`; papel/loja/`active` são relidos do banco a cada request. `passwordHash` continua vazio (sem senha local). A gestão não apaga linhas: **desativar** (`active = false`) revoga a sessão na hora e preserva histórico/leads atribuídos.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `name` | text | — | — | Nome do atendente. |
| `email` | text | — | — | **Unique** no banco; login futuro. |
| `passwordHash` | text | sim | — | Hash da senha (vazio hoje; não usar em produção sem auth). |
| `role` | enum `Role` | — | `SELLER` | `ADMIN` (tudo; Área Dev só com `devAccess`), `SELLER` (atendimento/produtos, sem configurações) ou `DEV` (logs/diagnóstico + leitura). Validado no backend por `requireRole`. |
| `active` | boolean | — | `true` | Desativa sem apagar histórico. **Revoga a sessão na hora**: o middleware recarrega o usuário do banco a cada request. |
| `devAccess` | boolean | — | `false` | Fase 17 (doc 20). Só é considerada para `ADMIN`: `true` libera `/api/dev-logs` e a Área Dev; `false` dá tudo, menos logs (ex.: dono da loja). O papel `DEV` tem acesso por definição. Só quem tem a flag pode conceder/revogar. |
| `googleId` | text | sim | — | **Unique** (Fase 17). `sub` do ID token do Google; preenchido no primeiro login. Vários `NULL` convivem no Postgres. |
| `avatarUrl` | text | sim | — | Foto do perfil Google, usada no Header. |
| `lastLoginAt` | timestamp | sim | — | Último login bem-sucedido (auditoria). |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Relações:** `store`; `assignedLeads` (leads em que é responsável).
**Índices:** PK `id`; unique `email`; unique `googleId`; índice `(storeId)` para listar a equipe de uma loja.

---

### 5.3 `products` — catálogo e estoque

**Para que serve:** o que a loja vende. É a fonte do catálogo que a IA pode oferecer e das propostas enviadas no chat.
**Quem escreve:** tela "Produtos & Estoque" (`POST/PUT/PATCH/DELETE /api/products`).
**Quem lê:** listagem de produtos, modal "Enviar Produto" no chat e o prompt da IA (somente `active = true` e `stock > 0`).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `name` | text | — | — | Nome comercial (ex.: "Kit Mala de Bordo + Frasqueira Rígida"). |
| `sku` | text | sim | — | Código interno (ex.: `KIT-BORDO-TERRA`). Não é unique no banco. |
| `category` | enum `ProductCategory` | — | `BORDO` | `BORDO`, `MEDIA_GRANDE`, `FRASQUEIRA`, `MOCHILA`, `ACESSORIOS`. |
| `price` | numeric(10,2) | — | — | Preço cheio em R$. |
| `pixPrice` | numeric(10,2) | sim | — | Preço com desconto Pix (usado no prompt e na proposta). |
| `stock` | integer | — | `0` | Quantidade física. **Não pode ser negativo** (API usa `Math.max(0, ...)`). |
| `minStock` | integer | — | `3` | Alerta de reposição (estoque baixo). |
| `dimensions` | text | sim | — | Medidas (ex.: `55 x 35 x 25 cm (Padrão ANAC)`). |
| `colors` | text[] | sim | `[]` | Cores disponíveis (ex.: `["Terracota","Preto"]`). |
| `imageUrl` | text | — | — | URL/caminho da foto. |
| `description` | text | sim | — | Descrição comercial. |
| `active` | boolean | — | `true` | Soft delete: produto inativo some da API e da IA. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Relações:** `store` apenas. Não há vínculo produto↔conversa: quando a IA cita um produto, é texto livre.
**Índices:** PK `id`; índice composto `(storeId, active)` — cobre a listagem da loja e a query da IA (`active = true`).
**Uso pela IA:** o prompt lista nome, preço, Pix, estoque, cores, medidas e descrição. Produto com `stock = 0` **não** entra no contexto.

---

### 5.4 `leads` — funil de vendas

**Para que serve:** o "cliente potencial" e o estágio dele no funil. É a tabela que o Kanban/Funil arrasta.
**Quem escreve:** seed, `PATCH /api/leads/:id/stage`, `/ai-status`, `/urgency`, e o envio de mensagens (atualiza `lastInteraction`/`unreadCount`).
**Quem lê:** Dashboard, Funil, Kanban e a lista de Chats.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `name` | text | — | — | Nome do cliente (ex.: "Dra. Camila Vasconcelos"). |
| `phone` | text | — | — | Telefone **como texto livre, com máscara** (`(98) 99123-4455`). Não há normalização E.164 ainda. |
| `interest` | text | sim | — | Interesse principal (ex.: "Kit Mala de Bordo + Frasqueira Terracota"). |
| `estimatedValue` | numeric(10,2) | — | `0` | Valor potencial da venda (métrica do funil). |
| `stage` | enum `LeadStage` | — | `NOVO` | Etapa do funil: `NOVO`, `ATENDIMENTO_IA`, `INTERVENCAO_HUMANA`, `EM_NEGOCIACAO`, `FECHADO`, `PERDIDO`. |
| `aiStatus` | enum `AIStatus` | — | `ACTIVE` | Se a IA responde (`ACTIVE`), está pausada (`PAUSED`) ou desligada (`DISABLED`). |
| `pausedUntil` | timestamp | sim | — | Até quando a pausa vale. **Se já passou, a IA volta sozinha** na próxima leitura (`resumeExpiredPauses`). |
| `lastInteraction` | timestamp | — | `now()` | Última movimentação (mensagem/estágio). Usada para ordenar. |
| `urgent` | boolean | — | `false` | Marca "precisa de atenção" (vermelho no Dashboard). |
| `urgentReason` | text | sim | — | Motivo da urgência (ex.: "embarque em 48h"). |
| `unreadCount` | integer | — | `0` | **Contador incremental** de mensagens não lidas do cliente. Ver pegadinha 9.6 (não é decrementado hoje). |
| `tags` | text[] | sim | `[]` | Etiquetas livres (`["Alta Intenção","Pix"]`). |
| `assignedToId` | text | sim | — | FK → `users.id` com **ON DELETE SET NULL** (se o usuário for apagado, o lead fica sem responsável). |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Relações:** `store`; `assignedTo` (User); `conversation` (1:1).
**Índices:** PK `id`; `(storeId, stage)` para o funil/Kanban; `(storeId, lastInteraction)` para a ordenação do pipeline; `(storeId, aiStatus, pausedUntil)` para o "quem está pausado e até quando".
**Espelhamento importante:** `stage` e `aiStatus`/`pausedUntil` existem também em `conversations` e são mantidos em sincronia pelo backend (`server/services/leadState.ts`). Se você atualizar um, atualize o outro.

---

### 5.5 `conversations` — a "aba" de conversa do inbox

**Para que serve:** representa a conversa de WhatsApp de um lead. Guarda o resumo exibido na lista (última mensagem/hora) para o inbox não precisar varrer `messages` a cada render.
**Quem escreve:** `ensureConversationForLead` (cria sob demanda), envio de mensagens e mudanças de estágio/pausa.
**Quem lê:** tela Chats (lista + cabeçalho).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `leadId` | text | — | — | FK → `leads.id` (CASCADE) e **unique** → garante **1 conversa por lead**. |
| `phone` | text | — | — | Cópia denormalizada do telefone do lead. |
| `leadName` | text | — | — | Cópia denormalizada do nome (evita join na lista). |
| `stage` | enum `LeadStage` | — | `NOVO` | Espelho de `leads.stage`. |
| `aiStatus` | enum `AIStatus` | — | `ACTIVE` | Espelho de `leads.aiStatus`. |
| `pausedUntil` | timestamp | sim | — | Espelho de `leads.pausedUntil`. |
| `lastMessage` | text | sim | — | Prévia da última mensagem. |
| `lastMessageAt` | timestamp | — | `now()` | Quando foi a última mensagem. **Ordena o inbox** (`orderBy lastMessageAt desc`). |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Relações:** `store`; `lead` (1:1); `messages` (1:N).
**Índices:** PK; **unique** em `leadId` (1:1); `(storeId, lastMessageAt)` para ordenar o inbox da loja.

---

### 5.6 `messages` — histórico do chat

**Para que serve:** cada mensagem trocada, com autor e status de leitura. É o contexto que a IA usa para responder.
**Quem escreve:** o webhook da Evolution (`server/routes/webhooks.ts`), `POST /api/conversations/:leadId/messages`, `POST .../ai-reply` (a resposta da IA é persistida aqui) e o envio real do S4/auto-resposta (`server/services/whatsappFlow.ts`).
**Quem lê:** tela Chats e o `generateAIReply` (últimas 10–14 mensagens montam o histórico multi-turno).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `conversationId` | text | — | — | FK → `conversations.id` (CASCADE). |
| `sender` | enum `MessageSender` | — | — | Quem enviou: `CLIENT` (cliente), `AI` (agente virtual) ou `AGENT` (atendente humano). |
| `text` | text | — | — | Conteúdo da mensagem. Em mensagem de foto, é a **legenda curta** (nome + preço/Pix). |
| `mediaUrl` | text | sim | — | URL curta da mídia enviada. Hoje as fotos de produto usam `/api/products/:id/image` (servido com sessão e `storeId`). **Nunca** guarda base64: o chat faz polling de 5 s. |
| `mediaType` | text | sim | — | `image` quando a mensagem é uma foto de produto enviada pelo WhatsApp; `null` para texto. |
| `externalId` | text | sim | — | **Unique.** `key.id` do WhatsApp (webhook e envio). É a chave de dedupe das reentregas e da correlação dos ticks. Sem ele, o webhook **descarta** a mensagem. Funciona igual para texto e mídia (`MESSAGES_UPDATE` casa pelo id da imagem). |
| `status` | enum `MessageStatus` | — | `SENT` | `PENDING → SENT → DELIVERED → READ`, ou `FAILED`. O envio do S4 nasce `PENDING` e vira `SENT` (com `externalId`) ou `FAILED` (com `error`). |
| `error` | text | sim | — | Motivo da falha de envio (só quando `status = FAILED`). |
| `delivered` | boolean | — | `true` | Se a mensagem chegou ao destino. Com o envio real, mensagens `PENDING`/`FAILED` ficam `false`. |
| `read` | boolean | — | `false` | Para mensagens do cliente, indica se o atendente já leu. O badge de "não lidas" usa **este campo**. |
| `isLearned` | boolean | — | `false` | Marca que a mensagem virou ensinamento da IA. **Hoje só o seed preenche**; o botão "Ensinar IA" cria o `ai_knowledge` mas ainda não marca a mensagem. |
| `createdAt` | timestamp | — | `now()` | Ordem cronológica do chat (`orderBy createdAt asc`). No webhook, usa o `messageTimestamp` do WhatsApp (segundos) quando disponível. |

**Índices:** PK `id`; índice composto `(conversationId, createdAt)` — é exatamente o acesso do chat (mensagens de uma conversa em ordem cronológica) e o do histórico da IA; **unique** em `externalId` (dedupe).

---

### 5.7 `ai_configs` — como a IA fala

**Para que serve:** traduz as escolhas visuais do lojista (tom, emojis, gírias, CTA, limite de palavras, horário) em dados que o prompt usa. O lojista **nunca digita prompt**.
**Quem escreve:** `GET/PUT /api/ai-config` (a tela "Linguagem da IA" salva a cada clique).
**Quem lê:** `generateAIReply` em toda geração de resposta (incluindo o orçamento de histórico e o liga/desliga da memória).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE) e **unique** → 1 config por loja. |
| `tone` | enum `AITone` | — | `CONSULTIVO` | Tom de voz: `CONSULTIVO`, `VENDEDOR`, `DIRETO`, `AFETUOSO`. |
| `emojiIntensity` | enum `EmojiIntensity` | — | `MODERATE` | `NONE`, `MODERATE`, `EXPRESSIVE`. |
| `slangType` | enum `SlangType` | — | `DESCONTRAIDO` | `NEUTRO`, `REGIONAL_SLZ`, `DESCONTRAIDO`, `FORMAL`. |
| `ctaStrategy` | enum `CTAStrategy` | — | `GRUPO_VIP_WHATSAPP` | `LINK_PAGAMENTO`, `DIRECIONAR_LOJA_FISICA`, `GRUPO_VIP_WHATSAPP`, `CONSULTOR_HUMANO`. |
| `maxWordsPerReply` | integer | — | `55` | Limite de palavras por resposta (instrução do prompt). API valida 20–200. |
| `activeHoursStart` | text | — | `08:00` | Início do horário de atendimento (`HH:MM`). **Ainda não é aplicado** no envio automático. |
| `activeHoursEnd` | text | — | `22:00` | Fim do horário de atendimento. |
| `respondOffHours` | boolean | — | `true` | Se deve responder fora do horário. **Ainda não aplicado.** |
| `historyTokenBudget` | integer | — | `1800` | **Memória (fatia 1):** orçamento de tokens do histórico literal enviado ao modelo (~4 caracteres por token). A API valida 400–8000; substitui o antigo corte fixo de 10 mensagens. |
| `memoryEnabled` | boolean | — | `true` | **Memória (fatia 2):** liga o resumo rolante + fatos do lead no prompt. Desligar aqui faz a IA voltar ao comportamento antigo sem deploy. |
| `autoReplyEnabled` | boolean | — | `false` | Liga a resposta automática no WhatsApp em produção. **A Onda 2/S6 ainda não implementou a automação geral**; no Modo Teste a IA responde mesmo com esta flag `false` (a lista de números é a trava). |
| `replyDelaySeconds` | integer | — | `8` | Debounce entre a mensagem do cliente e a resposta automática. No webhook do Modo Teste o atraso é **capado em 2 s** (limite da Vercel); a Onda 2 deve mover a automação para uma fila. |
| `dailyReplyLimit` | integer | — | `200` | Proteção de custo/loop por loja. **Ainda não aplicado** (a Onda 2/S6 aplica). |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Criação sob demanda:** se a loja não tiver configuração, o `GET /api/ai-config` cria uma com os defaults (`ensureAIConfig`).
**Índices:** PK `id`; **unique** em `storeId` (garante 1 config por loja).

---

### 5.8 `ai_knowledge` — base de conhecimento antiga (FAQ legado)

**Para que serve:** pares pergunta/resposta que o lojista ensina (pelo botão antigo no chat ou manualmente) e que entram no prompt como FAQ legado.
**Quem escreve:** `POST /api/knowledge` (botão "Ensinar IA com esta resposta" e cadastro manual na tela de IA).
**Quem lê:** `generateAIReply` (os **20 mais recentes**), no bloco `## BASE DE CONHECIMENTO DA LOJA (perguntas frequentes · legado)`.

> **Caminho novo (Fase 13, feature 16):** o playbook `ai_learnings` (seção 5.11.3) é o lugar recomendado para ensinar a IA — tem tipo, origem, revisão, dedupe e métrica de uso. Esta tabela continua funcionando e será migrada numa fatia futura; não a apague sem plano.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `question` | text | — | — | Pergunta/contexto (API limita a 500 caracteres). |
| `answer` | text | — | — | Resposta ensinada. |
| `source` | enum `KnowledgeSource` | — | `HUMANO_CHAT` | `HUMANO_CHAT` (aprendido no atendimento) ou `MANUAL`. |
| `createdAt` | timestamp | — | `now()` | Usado para escolher os 20 mais recentes. |

**Limitação atual:** não há embeddings/busca semântica — o prompt recebe os 20 mais recentes (ver 9.9).
**Índices:** PK `id`; `(storeId, createdAt)` para buscar os ensinamentos mais recentes da loja.

---

### 5.9 `quick_replies` — atalhos do atendente

**Para que serve:** respostas prontas que o atendente insere no chat com um clique (ex.: medidas ANAC, condições de pagamento). Também vão para o prompt da IA.
**Quem escreve:** `POST /api/quick-replies` (tela "Linguagem da IA" + modal do chat).
**Quem lê:** chips do chat, modal de respostas rápidas e o prompt da IA.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `title` | text | — | — | Título exibido no chip (ex.: "Medidas Padrão ANAC"). |
| `shortcut` | text | — | — | Atalho normalizado pela API (`/bordo`, `/pagamento`). **Único por loja é garantido pelo banco** (`unique (storeId, shortcut)`), com 409 amigável na API. |
| `category` | text | — | `geral` | Texto livre validado pela API: `medidas`, `precos`, `envio`, `garantia`, `pagamento`, `geral`. **Não é enum no banco.** |
| `content` | text | — | — | Texto que será inserido no chat. |
| `createdAt` | timestamp | — | `now()` | Ordem dos chips no chat (mais antigos primeiro). |

**Índices:** PK; **unique composta `(storeId, shortcut)`** — o banco agora é a última linha de defesa contra atalho duplicado (a API também pré-checa para dar mensagem amigável e converte `P2002` em **409**).

---

### 5.10 `follow_up_campaigns` — campanhas de follow-up

**Para que serve:** campanhas automáticas para reaquecer leads parados (ex.: 24h sem resposta).
**Quem escreve:** seed hoje. A tela "Campanhas Follow-up" **ainda usa dados mock** e não persiste.
**Quem lê:** futuro agendador (scheduler).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `title` | text | — | — | Nome da campanha. |
| `triggerHours` | integer | — | `24` | Gatilho: horas sem resposta. |
| `targetStage` | enum `LeadStage` | — | `ATENDIMENTO_IA` | Público-alvo da campanha. |
| `messageTemplate` | text | — | — | Texto com placeholders futuros (ex.: `{{nome}}`). |
| `active` | boolean | — | `true` | Liga/desliga a campanha. |
| `conversionsCount` | integer | — | `0` | Quantas conversões foram atribuídas. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Status:** tabela pronta, **sem execução automática** ainda (não existe cron/scheduler no backend).
**Índices:** apenas PK `id` (tabela pequena, sem consulta quente).

---

### 5.11 `dev_logs` — trilha técnica (Área Dev)

**Para que serve:** registrar tudo que é técnico e auditável: chamadas de IA (tokens/latência), erros, avisos e eventos de integração. É a fonte da Área Dev.
**Quem escreve:** `generateAIReply` (sucesso `AI_CALL` e erro `ERROR`), `generateDevDiagnosis`, o envio de mensagem por humano (`INFO`/`CRM_WEBHOOK`) e o seed.
**Quem lê:** `GET /api/dev-logs` e a tela Área Dev.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE) — permite billing por loja no futuro. |
| `level` | enum `LogLevel` | — | `INFO` | `INFO`, `WARN`, `ERROR`, `AI_CALL`. |
| `service` | enum `ServiceName` | — | `CRM_WEBHOOK` | `EVOLUTION_API`, `OPENAI`, `GEMINI`, `CRM_WEBHOOK`, `TOKEN_BILLING`. |
| `message` | text | — | — | Descrição legível do evento. |
| `tokensIn` | integer | sim | `0` | Tokens de entrada consumidos (só em chamadas de LLM). |
| `tokensOut` | integer | sim | `0` | Tokens de saída. |
| `latencyMs` | integer | sim | `0` | Duração em milissegundos. |
| `metadata` | jsonb | sim | — | Dados extras **variam por origem** (veja abaixo). |
| `createdAt` | timestamp | — | `now()` | Quando ocorreu. Ordena a lista (mais recente primeiro). |

**Formatos de `metadata` em uso:**
```jsonc
// Chamada de IA (sucesso) — inclui memória do lead e playbook
{
  "model": "gpt-4o-mini", "source": "Chat do lead", "tone": "consultivo",
  "emojiIntensity": "moderate", "finishReason": "stop",
  "historyEntries": 8, "historyTokensEstimate": 640, "historyTokenBudget": 1800,
  "memoryUsed": true,
  "playbookItems": 3, "playbookTokensEstimate": 210, "playbookOmitted": 0,
  "learningsUsed": ["cmx...", "cmx..."]
}
// Chamada de IA (erro)
{ "error": "...", "model": "gpt-4o-mini", "source": "Chat do lead" }
// Memória do lead (resumo rolante)
{ "kind": "lead-memory", "leadId": "cmw...", "summarizedMessages": 12, "facts": 6, "summaryChars": 540 }
// Feedback no chat (👍/✏️)
{ "kind": "learning-feedback", "rating": "negative", "leadId": "cmw...", "messageId": "cmw...", "learningIds": ["cmx..."], "created": 1, "updated": 0 }
// Importação de conversas (extração)
{ "kind": "learning-import", "importId": "cmx...", "files": 5, "conversations": 5, "messagesParsed": 374,
  "chunks": 5, "chunkLatenciesMs": [6574, 6357, 4414, 4756, 4207], "reduceLatencyMs": 6922,
  "learnings": 12, "duplicates": 0, "extractionTokensIn": 10297, "extractionTokensOut": 2862 }
// Importação aplicada (aprovação)
{ "kind": "learning-import-apply", "importId": "cmx...", "approved": 2, "archived": 1 }
// Intervenção humana
{ "leadId": "cmw...", "conversationId": "cmw..." }
// Diagnóstico da Área Dev
{ "source": "dev-diagnosis", "model": "gpt-4o-mini" }
```

**Status:** append-only. Não há rotina de retenção/limpeza (ver 9.11). Custo estimado é calculado com base no preço do gpt-4o-mini.
**Índices:** PK `id`; `(storeId, createdAt)` para a lista e o resumo de 30 dias; `(storeId, level)` para os filtros por nível.

---

### 5.11.1 `whatsapp_instances` — conexão do WhatsApp (Evolution API)

**Para que serve:** uma linha por loja com o espelho da instância na Evolution: status da conexão, número conectado, cache do QR Code e último evento recebido. É o que alimenta o card "Conexão WhatsApp" e o badge do Header.
**Quem escreve:** `POST /api/whatsapp/instance` e `/connect|logout|restart`, o webhook (`CONNECTION_UPDATE`, `QRCODE_UPDATED`) e o `GET /api/whatsapp/instance?refresh=1` (consulta ao vivo).
**Quem lê:** card e badge de conexão, `deliverOutboundMessage` (checa `status === CONNECTED`) e a Área Dev.

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE) e **unique** → 1 instância por loja nesta fase. |
| `instanceName` | text | — | — | Nome único na Evolution (ex.: `crm-malas-slz`). |
| `instanceToken` | text | sim | — | Token específico da instância (não é exposto ao frontend). |
| `phoneNumber` | text | sim | — | Número conectado em E.164 (ex.: `554898205773`). |
| `status` | enum `WhatsAppStatus` | — | `DISCONNECTED` | `DISCONNECTED`, `CONNECTING`, `CONNECTED`, `ERROR`. |
| `qrCodeBase64` | text | sim | — | Cache do último QR recebido (some quando conecta). |
| `qrUpdatedAt` | timestamp | sim | — | Quando o QR foi gerado (o QR vence em ~30 s; o frontend renova). |
| `lastSeenAt` | timestamp | sim | — | Último evento/consulta bem-sucedida da Evolution — indica instância viva. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Pegadinha:** o `status` é um **espelho** do que a Evolution reportou; se o webhook falhar, ele fica defasado (a tela mostra `webhookWarning`). O `GET ?refresh=1` consulta a Evolution de verdade e atualiza o cache.
**Índices:** PK `id`; **unique** em `storeId`; **unique** em `instanceName`.

---

### 5.11.2 `lead_memories` — memória do lead (resumo rolante + fatos)

**Para que serve:** guardar o que a IA precisa lembrar de um lead **fora da janela recente**. Complementa `messages`: enquanto o histórico literal cobre as últimas mensagens, esta tabela carrega o resumo do que já passou e os fatos estruturados (nome, destino, orçamento, cor, pagamento...). Sem ela, a IA "esquece" o começo da conversa.
**Quem escreve:** `refreshLeadMemoryIfDue` (`server/services/leadMemory.ts`), chamado por `generateAIReply` quando há **≥10 mensagens antigas não resumidas**; `DELETE /api/leads/:id/memory`.
**Quem lê:** `generateAIReply` (bloco `## MEMÓRIA DESTE CLIENTE` no prompt) e `GET /api/leads/:id/memory` (diagnóstico).

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE) — mantém o isolamento multi-tenant. |
| `leadId` | text | — | — | FK → `leads.id` (CASCADE) e **unique** → 1 memória por lead. |
| `summary` | text | sim | — | Parágrafo rolante em pt-BR (~900 caracteres gerados; o serviço corta em 1600). |
| `facts` | jsonb | — | `{}` | Slots `chave: valor` (máx. 12 chaves, valores ≤120 chars). Ex.: `{"nome":"Camila","destino":"Portugal","cor_preferida":"preta","orcamento":"450"}`. |
| `lastSummarizedMessageId` | text | sim | — | `messages.id` da última mensagem já resumida (idempotência). **Não é FK de propósito:** mensagens antigas podem ser expurgadas sem quebrar a memória. |
| `lastSummarizedAt` | timestamp | sim | — | `createdAt` dessa última mensagem resumida. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Como entra no prompt:** `system prompt` + bloco de memória + histórico recente literal (limitado por `ai_configs.historyTokenBudget`) + mensagem atual. Se a conversa recente contradisser a memória, **a conversa recente prevalece** (instrução explícita no bloco).
**Quando atualiza:** só quando ≥10 mensagens saíram da janela de 8 mensagens recentes (que ficam sempre literais). A chamada ao `gpt-4o-mini` gera `{ summary, facts }` em JSON e grava um `DevLog` `AI_CALL` com `metadata.kind = "lead-memory"`.
**Custo/latência:** 1 chamada extra a cada ~10 mensagens, feita **antes** da geração quando vencida (o resumo novo já vale para a resposta atual). Falha da OpenAI/banco não derruba a resposta (fail-open, com `DevLog` `WARN`).
**LGPD:** apagar o lead apaga a memória em cascata; `DELETE /api/leads/:id/memory` zera o resumo/fatos sem apagar o lead nem as mensagens.
**Índices:** PK `id`; **unique** em `leadId` (1 por lead, e a busca do prompt é por ele); `storeId` para limpeza/relatórios por loja.

---

### 5.11.3 `ai_learnings` — playbook da IA (conhecimento global da loja)

**Para que serve:** guardar o que a loja ensinou à IA **para todas as conversas** — regras do negócio, jeito de falar, CTAs, tratamento de objeções, perguntas frequentes e correções. É diferente de `lead_memories` (por lead) e de `ai_knowledge` (FAQ legado, sem revisão/origem). Cada linha é um item revisável, com origem, status, dedupe e métrica de uso.
**Quem escreve:** `server/services/learning.ts` via `POST/PATCH /api/learnings` (cadastro manual), `POST /api/learnings/feedback` (👍/✏️ no chat) e `server/services/learningImport.ts` via `POST /api/learnings/import` + `apply` (conversas importadas, `source = 'UPLOAD'` e `importId`).
**Quem lê:** `generateAIReply` (`loadActivePlaybook` + `buildPlaybookBlock` → bloco `## PLAYBOOK DA LOJA` no system prompt) e a tela "Aprendizados da IA".

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE) — isolamento multi-tenant. |
| `kind` | enum `LearningKind` | — | — | `RULE`, `STYLE`, `CTA`, `FAQ`, `CORRECTION`, `OBJECTION`. Define a seção e a prioridade no prompt. |
| `title` | text | — | — | Título curto (≤120 chars). Ex.: "Pix com 7% de desconto". |
| `content` | text | — | — | Instrução clara do que a IA deve fazer (≤2000 chars). É o texto que entra no prompt. |
| `example` | text | sim | — | Pergunta → resposta real que originou o aprendizado (≤1200 chars). Ajuda o modelo sem virar conversa bruta. |
| `source` | enum `LearningSource` | — | — | `FEEDBACK` (👍/✏️), `MANUAL` (tela) ou `UPLOAD` (conversas importadas). |
| `status` | enum `LearningStatus` | — | `PENDING` | `ACTIVE` (vale no prompt), `PENDING` (aguarda revisão) ou `ARCHIVED` (desativado, mantido para auditoria). Feedback e cadastro manual nascem `ACTIVE`. |
| `dedupeKey` | text | sim | — | SHA-256 de `kind + título + conteúdo` normalizados (sem acento/caixa/pontuação). **Unique composta com `storeId`** impede duplicatas; o texto novo vence. |
| `useCount` | integer | — | `0` | Quantas vezes o item entrou no prompt (incrementado de forma assíncrona). |
| `lastUsedAt` | timestamp | sim | — | Última vez que entrou no prompt. |
| `sourceLeadId` | text | sim | — | FK → `leads.id` (**SET NULL**) — lead cujo chat originou o feedback. |
| `sourceMessageId` | text | sim | — | `messages.id` da resposta avaliada. **Sem FK de propósito:** a mensagem pode ser expurgada sem perder o aprendizado. |
| `importId` | text | sim | — | FK → `knowledge_imports.id` (**SET NULL**) — lote de importação que originou o item. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria e ordenação (mais recente primeiro dentro do tipo). |

**Como entra no prompt:** bloco `## PLAYBOOK DA LOJA` depois do CTA e antes do catálogo. Prioridade: `CORRECTION → RULE → OBJECTION → CTA → FAQ → STYLE`; dentro do tipo, os mais recentes primeiro. O bloco inteiro é cortado em **~800 tokens** (`PLAYBOOK_TOKEN_BUDGET`, ~4 chars/token) e no máximo **40 itens**; o excedente fica fora até o lojista arquivar algo. O prompt instrui: regras do negócio vencem o estilo, nunca contradizer o catálogo e, se a conversa recente contradisser, confirmar com o cliente.
**Limite por tipo:** no máximo **60 itens `ACTIVE`** por `kind` (a API responde 409 ao tentar criar o 61º). O `useCount`/`lastUsedAt` é atualizado por `trackPlaybookUsage` (assíncrono, nunca derruba a geração).
**Feedback (`POST /api/learnings/feedback`):** resolve a mensagem (precisa ser `sender = AI`), pega a última mensagem `CLIENT` anterior como contexto e:
- 👍 `positive` → cria/atualiza um `FAQ` com a resposta aprovada e `example = "Pergunta: ... / Resposta: ..."`;
- 👎 `negative` → exige `correctedText` e cria um `CORRECTION` ("responda X, não diga Y"); se vier `rule`, cria também um `RULE` (dois itens no mesmo lote);
- marca `messages.isLearned = true` e grava `DevLog` `INFO`/`CRM_WEBHOOK` com `metadata.kind = "learning-feedback"` (sem telefone nem texto bruto).
**LGPD:** apagar a loja apaga o playbook (CASCADE); apagar o lead mantém o aprendizado, apenas zera `sourceLeadId` (SET NULL). Não se guarda a conversa bruta, só título/conteúdo/exemplo revisados.
**Índices:** PK `id`; **unique** `(storeId, dedupeKey)` (dedupe e upsert); `(storeId, status, kind)` (consulta do prompt por tipo ativo); `(storeId, createdAt)` (lista da tela).

---

### 5.11.4 `knowledge_imports` — lotes de importação de conversas

**Para que serve:** representar uma importação de **N conversas** `.txt`/texto colado do WhatsApp, com o estado da revisão e as contagens. A **conversa bruta não é retida** (LGPD): guarda-se apenas o hash do texto concatenado, os nomes dos arquivos, os autores tratados como "loja" e quantas mensagens/aprendizados resultaram.
**Quem escreve:** `server/services/learningImport.ts` via `POST /api/learnings/import` (cria em `PARSING`, extrai com IA e passa para `REVIEW`) e `POST /api/learnings/import/:id/apply` (vira `APPLIED`). `POST /api/learnings/import/parse` só pré-visualiza e **não grava** nada.
**Quem lê:** `GET /api/learnings/import/:id` e o wizard "Importar conversas" da tela "Aprendizados da IA".

| Coluna | Tipo | Nulo? | Padrão | Descrição |
|---|---|:--:|---|---|
| `id` | text | — | cuid | PK |
| `storeId` | text | — | — | FK → `stores.id` (CASCADE). |
| `fileName` | text | sim | — | Primeiro arquivo do lote (referência curta). |
| `fileNames` | text[] | — | `[]` | Todos os arquivos enviados no lote. |
| `ownerName` | text | sim | — | Autor "loja" principal detectado (ou informado). |
| `ownerNames` | text[] | — | `[]` | Todos os nomes tratados como loja no lote. |
| `rawTextHash` | text | sim | — | SHA-256 do texto concatenado dos arquivos — permite detectar reimportação sem armazenar a conversa. |
| `conversationsParsed` | integer | — | `0` | Quantas conversas (arquivos) entraram no lote. |
| `messagesParsed` | integer | — | `0` | Mensagens de texto efetivamente analisadas (teto de 1.200 por lote). |
| `messagesIgnored` | integer | — | `0` | Mensagens que ficaram de fora pelo teto de custo/tempo. |
| `learningsCreated` | integer | — | `0` | Candidatos gravados em `ai_learnings` (depois do `apply`, vira o número de aprovados). |
| `status` | enum `ImportStatus` | — | `PARSING` | `PARSING` → `REVIEW` → `APPLIED`; `FAILED` + `error` quando a extração falha. Nada entra no prompt antes de `APPLIED` + itens `ACTIVE`. |
| `error` | text | sim | — | Motivo da falha (`FAILED`), sem conteúdo das conversas. |
| `createdAt` / `updatedAt` | timestamp | — | `now()` / Prisma | Auditoria. |

**Limites da API:** até **30 arquivos**, **1 MB por arquivo** e **3 MB de texto** por lote; no máximo **1.200 mensagens** analisadas (as primeiras) e **30 candidatos** por lote. O parser aceita iOS (`[dd/mm/aaaa, hh:mm:ss] Nome: texto`), Android (`dd/mm/aaaa, hh:mm - Nome: texto`) e linhas de continuação; ignora mídia (`<anexado: ...>`, "Mídia oculta" etc.) e avisos de sistema.
**Detecção da loja:** usa `ownerNames` informado pelo lojista, depois o número da loja (`stores.whatsappNumber`) e, por fim, heurística global (autor presente em mais conversas, com mais vocabulário de atendimento e mais texto). O resultado é revisável antes da extração.
**Extração:** 1 chamada ao `gpt-4o-mini` por bloco de ~200 mensagens (em paralelo) + 1 consolidação; timeout de 30s/20s por chamada. Se a consolidação falha, os resultados parciais são unidos localmente (fail-open). A conversa bruta só existe em memória durante a chamada.
**Dedupe:** candidatos com `dedupeKey` já `ACTIVE`/`PENDING` são ignorados (contados como duplicados); um `ARCHIVED` com o mesmo conteúdo volta para `PENDING` e é reaproveitado.
**LGPD:** apagar a loja apaga os lotes (CASCADE); `ai_learnings.importId` é `SET NULL` se o lote for apagado (os aprendizados ficam). Nunca se grava o texto original.
**Índices:** PK `id`; `(storeId, createdAt)` para listar os lotes da loja.

---

### 5.11.5 `ai_process_rules` — regras de processo configuráveis (Opção B)

**Para que serve:** guardar regras de **processo** (diferente de `ai_learnings`, que é comunicação):
alternativas quando falta estoque, política de desconto e campanhas. O backend avalia as regras
antes da IA e injeta os fatos no prompt; a IA só redige. O lojista configura pela aba
**Regras de atendimento** (Aprendizados da IA), sem editar prompt.

| Coluna | Tipo | Obrigatória | Default | Observação |
|---|---|---|---|---|
| `id` | text | sim | cuid | PK |
| `storeId` | text | sim | — | FK → `stores.id` (CASCADE) |
| `type` | enum `ProcessRuleType` | sim | — | `STOCK_ALTERNATIVES`, `DISCOUNT_POLICY`, `CAMPAIGN` |
| `name` | text | sim | — | Nome exibido na lista |
| `description` | text | não | null | Explicação para a equipe |
| `enabled` | boolean | sim | `true` | Pausar/ativar sem apagar |
| `priority` | integer | sim | `100` | Menor número = aplicado primeiro; na v1 é usada a regra ativa de menor prioridade por tipo |
| `config` | jsonb | sim | — | Configuração por tipo (ver abaixo) |
| `createdAt` / `updatedAt` | timestamp | — | now/Prisma | Auditoria básica |

**Config por tipo:** `STOCK_ALTERNATIVES` (`maxAlternatives`, `priority[]`, `maxPriceDeltaPercent`,
`showQuantity`, `askPreference`); `DISCOUNT_POLICY` (`maxExtraDiscountPercent`, `paymentMethods[]`,
`routeToConsultant`); `CAMPAIGN` (`minQuantity`, `triggerCategory`, `offerProductId`, `offerPrice`,
`isFree`, `validUntil`). A API normaliza os campos (limites, enums, datas) antes de gravar.

**Uso no prompt:** `server/services/ai.ts` chama `buildProcessContext` e passa o bloco de processo
na parte **dinâmica** do prompt (fora do cache); `openai.ts` inclui o bloco após o catálogo. O
`applyProcessGuard` cobre omissão de alternativas. O stock guardrail continua validando fatos de
estoque/cor.

**Índice:** PK `id`; `(storeId, enabled, priority)` para selecionar as regras ativas da loja em ordem.

---

### 5.12 Visão consolidada dos índices

O banco tem **43 índices gerenciados pelo Prisma**: **16 chaves primárias** + **27 índices de busca/unicidade** (Fase 10, mais os da Onda 1, da memória do lead, do aprendizado da IA, das regras de atendimento e o unique `users.googleId`). Ordem das colunas importa: um índice `(a, b)` atende consultas por `a` ou por `a + b`, mas **não** só por `b`.

| Índice | Tabela | Colunas | Por que existe |
|---|---|---|---|
| `stores_slug_key` | `stores` | `slug` (unique) | `getDefaultStore()` busca por slug |
| `users_email_key` | `users` | `email` (unique) | Login futuro + evita duplicidade |
| `users_googleId_key` | `users` | `googleId` (unique) | Vincula a conta Google; vários `NULL` permitidos |
| `users_storeId_idx` | `users` | `storeId` | Listar equipe da loja |
| `products_storeId_active_idx` | `products` | `storeId, active` | Catálogo ativo da loja (API e IA) |
| `leads_storeId_stage_idx` | `leads` | `storeId, stage` | Funil/Kanban por estágio |
| `leads_storeId_lastInteraction_idx` | `leads` | `storeId, lastInteraction` | Ordenação do pipeline |
| `leads_storeId_aiStatus_pausedUntil_idx` | `leads` | `storeId, aiStatus, pausedUntil` | Leads pausados e expiração da pausa |
| `leads_storeId_phoneE164_key` | `leads` | `storeId, phoneE164` (unique) | Dedupe do contato do WhatsApp (1 lead por telefone/loja) |
| `conversations_leadId_key` | `conversations` | `leadId` (unique) | Garante 1 conversa por lead |
| `conversations_storeId_lastMessageAt_idx` | `conversations` | `storeId, lastMessageAt` | Inbox ordenado |
| `messages_conversationId_createdAt_idx` | `messages` | `conversationId, createdAt` | Histórico do chat em ordem |
| `messages_externalId_key` | `messages` | `externalId` (unique) | Dedupe e correlação de status da Evolution |
| `whatsapp_instances_storeId_key` | `whatsapp_instances` | `storeId` (unique) | 1 instância por loja |
| `whatsapp_instances_instanceName_key` | `whatsapp_instances` | `instanceName` (unique) | Nome único na Evolution |
| `lead_memories_leadId_key` | `lead_memories` | `leadId` (unique) | 1 memória por lead (leitura do prompt) |
| `lead_memories_storeId_idx` | `lead_memories` | `storeId` | Limpeza/relatórios por loja |
| `ai_configs_storeId_key` | `ai_configs` | `storeId` (unique) | 1 config por loja |
| `ai_knowledge_storeId_createdAt_idx` | `ai_knowledge` | `storeId, createdAt` | 20 ensinamentos mais recentes |
| `ai_learnings_storeId_dedupeKey_key` | `ai_learnings` | `storeId, dedupeKey` (unique) | Dedupe do playbook (upsert do feedback) |
| `ai_learnings_storeId_status_kind_idx` | `ai_learnings` | `storeId, status, kind` | Seleção do prompt por tipo ativo |
| `ai_learnings_storeId_createdAt_idx` | `ai_learnings` | `storeId, createdAt` | Lista da tela "Aprendizados da IA" |
| `ai_process_rules_storeId_enabled_priority_idx` | `ai_process_rules` | `storeId, enabled, priority` | Regras ativas da loja em ordem de prioridade |
| `knowledge_imports_storeId_createdAt_idx` | `knowledge_imports` | `storeId, createdAt` | Listar lotes de importação |
| `quick_replies_storeId_shortcut_key` | `quick_replies` | `storeId, shortcut` (unique) | Atalho único por loja |
| `dev_logs_storeId_createdAt_idx` | `dev_logs` | `storeId, createdAt` | Lista e resumo de 30 dias |
| `dev_logs_storeId_level_idx` | `dev_logs` | `storeId, level` | Filtro por nível na Área Dev |

> `follow_up_campaigns` e as tabelas de ligação não têm índice extra: são pequenas e não têm consulta quente hoje.

---

## 6. Enums (valores fechados)

Enums são tipos do Postgres. No banco ficam em **MAIÚSCULO**; a API converte para minúsculo antes de devolver ao frontend.

| Enum | Valores | Significado | Usado em |
|---|---|---|---|
| `LeadStage` | `NOVO` | Lead recém-chegado | `leads.stage`, `conversations.stage`, `follow_up_campaigns.targetStage` |
| | `ATENDIMENTO_IA` | IA conduzindo | |
| | `INTERVENCAO_HUMANA` | Humano assumiu (IA pausada) | |
| | `EM_NEGOCIACAO` | Negociando preço/pagamento | |
| | `FECHADO` | Venda concluída | |
| | `PERDIDO` | Lead descartado | |
| `AIStatus` | `ACTIVE` | IA respondendo | `leads.aiStatus`, `conversations.aiStatus` |
| | `PAUSED` | Pausada por intervenção humana | |
| | `DISABLED` | Desligada manualmente | |
| `AITone` | `CONSULTIVO` | Tira dúvidas com calma e autoridade | `ai_configs.tone` |
| | `VENDEDOR` | Destaca oferta e cria urgência | |
| | `DIRETO` | Respostas curtas e objetivas | |
| | `AFETUOSO` | Caloroso e empático | |
| `EmojiIntensity` | `NONE` / `MODERATE` / `EXPRESSIVE` | Nenhum / 1–2 / 3–5 emojis por resposta | `ai_configs.emojiIntensity` |
| `SlangType` | `NEUTRO` / `REGIONAL_SLZ` / `DESCONTRAIDO` / `FORMAL` | Estilo de linguagem/gírias | `ai_configs.slangType` |
| `CTAStrategy` | `LINK_PAGAMENTO` | Oferecer link Pix | `ai_configs.ctaStrategy` |
| | `DIRECIONAR_LOJA_FISICA` | Convidar para a loja | |
| | `GRUPO_VIP_WHATSAPP` | Convidar para o grupo VIP | |
| | `CONSULTOR_HUMANO` | Transferir para humano | |
| `ProductCategory` | `BORDO` / `MEDIA_GRANDE` / `FRASQUEIRA` / `MOCHILA` / `ACESSORIOS` | Categorias do catálogo | `products.category` |
| `MessageSender` | `CLIENT` / `AI` / `AGENT` | Quem enviou a mensagem | `messages.sender` |
| `KnowledgeSource` | `HUMANO_CHAT` / `MANUAL` | Como o ensinamento foi criado | `ai_knowledge.source` |
| `LearningKind` | `RULE` | Regra do negócio (Pix, entrega, troca, garantia) | `ai_learnings.kind` |
| | `STYLE` | Tom, gírias, cumprimentos, tamanho da resposta | |
| | `CTA` | Como chamar para fechar (grupo VIP, loja, Pix) | |
| | `FAQ` | Pergunta frequente → resposta aprovada | |
| | `CORRECTION` | Correção de uma resposta errada da IA | |
| | `OBJECTION` | Tratamento de objeção ("está caro", "vou pensar") | |
| `LearningSource` | `UPLOAD` / `FEEDBACK` / `MANUAL` | Importação de conversa / 👍✏️ no chat / cadastro na tela | `ai_learnings.source` |
| `LearningStatus` | `PENDING` | Aguardando revisão (importação) | `ai_learnings.status` |
| | `ACTIVE` | Vale no prompt | |
| | `ARCHIVED` | Desativado, mantido para auditoria | |
| `ImportStatus` | `PARSING` / `REVIEW` / `APPLIED` / `FAILED` | Estado do lote de importação | `knowledge_imports.status` |
| `LogLevel` | `INFO` / `WARN` / `ERROR` / `AI_CALL` | Gravidade/tipo do evento técnico | `dev_logs.level` |
| `ServiceName` | `EVOLUTION_API` / `OPENAI` / `GEMINI` / `CRM_WEBHOOK` / `TOKEN_BILLING` | Origem do evento | `dev_logs.service` |
| `Role` | `ADMIN` / `SELLER` / `DEV` | Perfil do usuário | `users.role` |

---

## 7. Receitas úteis (SQL e Prisma)

> Troque `'<storeId>'` pelo ID da loja. Em SQL puro, **aspas duplas** em colunas camelCase.
> Em `$queryRaw`, `COUNT`/`SUM` voltam como `BigInt` e `numeric`/`ROUND` voltam como string — converta antes de serializar (veja 9.15).

### 7.1 Quantos leads por estágio do funil
```sql
SELECT stage, COUNT(*) AS total
FROM leads
WHERE "storeId" = '<storeId>'
GROUP BY stage
ORDER BY total DESC;
```

### 7.2 Conversa completa de um lead (ordem cronológica)
```sql
SELECT m."createdAt", m.sender, m.text, m.read
FROM messages m
JOIN conversations c ON c.id = m."conversationId"
WHERE c."leadId" = '<leadId>'
ORDER BY m."createdAt" ASC;
```

### 7.3 Leads com a IA pausada e até quando
```sql
SELECT name, phone, "pausedUntil"
FROM leads
WHERE "storeId" = '<storeId>' AND "aiStatus" = 'PAUSED'
ORDER BY "pausedUntil" ASC;
```

### 7.4 Consumo de IA nos últimos 30 dias
```sql
SELECT
  COUNT(*)                        AS chamadas,
  SUM("tokensIn")                 AS tokens_entrada,
  SUM("tokensOut")                AS tokens_saida,
  ROUND(AVG("latencyMs"))         AS latencia_media_ms
FROM dev_logs
WHERE "storeId" = '<storeId>'
  AND level = 'AI_CALL'
  AND "createdAt" >= now() - interval '30 days';
```

### 7.5 Produtos com estoque baixo
```sql
SELECT name, stock, "minStock"
FROM products
WHERE "storeId" = '<storeId>' AND active = true AND stock <= "minStock"
ORDER BY stock ASC;
```

### 7.6 Mesmas consultas no Prisma Client
```ts
// funil
const porEstagio = await prisma.lead.groupBy({
  by: ['stage'],
  where: { storeId },
  _count: { _all: true },
});

// conversa completa
const conversa = await prisma.conversation.findUnique({
  where: { leadId },
  include: { messages: { orderBy: { createdAt: 'asc' } } },
});

// tokens 30 dias
const inicio = new Date(Date.now() - 30 * 24 * 3600 * 1000);
const agregado = await prisma.devLog.aggregate({
  where: { storeId, level: 'AI_CALL', createdAt: { gte: inicio } },
  _count: { _all: true },
  _sum: { tokensIn: true, tokensOut: true },
  _avg: { latencyMs: true },
});
```

### 7.7 Consultas validadas

Todas as receitas desta seção foram executadas contra o banco real em 2026-11-18 e retornaram resultados coerentes (funil 3/1/1, 15 mensagens, 5 chamadas de IA somando 4.574 tokens de entrada e 474 de saída). Os planos de execução das consultas mais quentes foram conferidos com `EXPLAIN` e usam os índices da seção 5.12 (`Index Scan` em `messages(conversationId, createdAt)` e nos filtros por `storeId`). Se você alterar o schema, rode-as novamente.

---

## 8. Acessar e manter o banco

**Variáveis de ambiente (`.env`, nunca versionado):**
```env
DATABASE_URL="postgresql://...pooler.supabase.com:6543/postgres?pgbouncer=true"  # runtime (pooler)
DIRECT_URL="postgresql://...pooler.supabase.com:5432/postgres"                    # migrations/seed (direto)
```

**Ferramentas:**
```powershell
npx prisma studio          # painel visual em http://localhost:5555
npx prisma db pull         # reflete o banco no schema (cuidado: sobrescreve o schema.prisma)
npx prisma db push         # aplica o schema no banco (é o que o projeto usa hoje)
npx prisma migrate dev     # alternativa com histórico de migrations (recomendado ao ir para produção)
```

**Seeds (idempotentes e seguros de rodar):**
```powershell
npm run seed:leads          # cria leads/conversas de demonstração que faltam
npm run seed:quick-replies  # cria atalhos de demonstração que faltam
npx prisma db seed          # ATENÇÃO: apaga e recria TODOS os dados da loja piloto
```

> ⚠️ `prisma db push` **não** mantém histórico de migrations. Em produção, prefira `prisma migrate`. Nunca rode `prisma migrate reset` sem confirmar que o banco é de desenvolvimento.
>
> ⚠️ Ao adicionar um **unique** (como `quick_replies(storeId, shortcut)`), o Prisma pede `--accept-data-loss` mesmo sem perda real: ele só está avisando que o índice falha se houver duplicatas. **Confira antes** com um `GROUP BY ... HAVING COUNT(*) > 1`; se não houver, a flag é segura.

---

## 9. Pegadinhas comuns (leia antes de codar)

1. **Enum em maiúsculo no SQL.** `WHERE stage = 'em_negociacao'` não retorna nada; o valor no banco é `'EM_NEGOCIACAO'`. Converse com o banco em UPPER e com o frontend em lower.
2. **`Decimal` não é `number`.** O Prisma devolve `Prisma.Decimal`. Sempre `Number(product.price)` antes de somar/formatar; nunca `price + 1` direto.
3. **Datas sem fuso.** As colunas são `timestamp without time zone`, tratadas como UTC. `new Date(row.createdAt)` funciona; comparações com `new Date()` também, mas evite `toISOString()` ingênuo na tela — a API já formata em pt-BR.
4. **`updatedAt` não tem default.** Se você inserir via SQL puro, precisa preencher `"updatedAt" = now()`. Pelo Prisma é automático.
5. **Estágio e IA duplicados.** `leads` e `conversations` guardam `stage`/`aiStatus`/`pausedUntil`. Sempre atualize os dois (use `server/services/leadState.ts`).
6. **`leads.unreadCount` só cresce.** O incremento acontece ao receber mensagem de cliente, mas nada decrementa. O badge da sidebar usa `messages.read`, não este campo. Se for implementar "marcar como lido", faça os dois.
7. **`phone` é texto livre.** Existem `(98) 99123-4455`, `+55 98 ...` etc. Qualquer busca por telefone precisa normalizar (só dígitos).
8. **Índices só funcionam se a consulta casar com o prefixo.** O banco tem 41 índices (ver 5.12), mas um índice `(storeId, stage)` não ajuda uma query ordenada só por `createdAt`. Antes de otimizar, rode `EXPLAIN (ANALYZE)` e veja se aparece `Index Scan`. Em tabelas de demonstração o planejador pode preferir `Seq Scan` por causa do volume — isso não significa que o índice está errado.
9. **RAG não é vetorial (ainda).** `ai_knowledge` entra no prompt por recência (20 últimos), não por similaridade. Ensinamentos antigos podem não ser usados. A memória do lead (`lead_memories`) é diferente: resumo rolante + fatos extraídos por LLM, também sem embeddings (ver 5.11.2).
10. **Unicidade agora é garantida pelo banco.** `quick_replies` tem `@@unique([storeId, shortcut])`; a API ainda pré-checa para devolver mensagem amigável com o dono do atalho e converte violação `P2002` em **409**. Ao criar novas constraints únicas, cheque duplicatas antes e só então rode `prisma db push --accept-data-loss`.
11. **`dev_logs` cresce para sempre.** Não há retenção; para relatórios, filtre por período. Futuro: apagar logs com mais de 90 dias.
12. **`follow_up_campaigns` e `users.passwordHash` são preparação.** A autenticação existe desde a Fase 17, mas é **por convite + Google** (sem senha local): `passwordHash` continua vazio. `follow_up_campaigns` segue sem scheduler.
13. **`isLearned` agora é confiável no caminho novo.** 👍/✏️ no chat marca `messages.isLearned = true` junto com o `ai_learnings`. O botão legado "Ensinar IA com esta resposta" (que grava só em `ai_knowledge`) **continua sem marcar** — se for medir adoção, filtre pela origem `FEEDBACK`.
14. **O tenant agora vem da sessão (Fase 17).** Rotas autenticadas usam `req.auth.store` (`getRequestStore`), e updates por `id` também filtram `storeId` — lead/conversa/produto de outra loja devolve **404**. `getDefaultStore()` ficou restrito a seeds/scripts; o webhook resolve a loja pela instância/lead. Nunca volte a usar "a primeira loja" em rota de API.
15. **`$queryRaw` devolve `BigInt` e string.** `COUNT(*)` e `SUM(...)` chegam como `BigInt` (e quebram `JSON.stringify`); `numeric`/`ROUND(...)` chegam como string (ex.: `"2622"`). Converta com `Number(...)` ou trate no mapper.
16. **`dedupeKey` é nullable, mas o app sempre preenche.** A unique é `(storeId, dedupeKey)`; no Postgres vários `NULL` convivem, então a garantia de dedupe só vale para linhas com hash. O serviço faz `findFirst` + `create/update` (não `upsert` composto) e trata `P2002` como corrida.
17. **Arquivar ≠ excluir.** `DELETE /api/learnings/:id` **arquiva** (soft delete, mantém auditoria); `?hard=1` apaga de vez. Só itens `ACTIVE` entram no prompt — `PENDING` e `ARCHIVED` ficam de fora.
18. **O playbook tem orçamento.** ~800 tokens e no máximo 40 itens no prompt (prioridade `CORRECTION → RULE → OBJECTION → CTA → FAQ → STYLE`). Uma loja com muitos itens pode ter um item ativo que "não aparece" na resposta: ele ficou fora do orçamento. `useCount`/`lastUsedAt` mostram o que realmente entrou.
19. **A importação tem limites e passa por revisão.** Um lote aceita até **30 arquivos**, **3 MB de texto** e analisa no máximo **1.200 mensagens** (as primeiras; o excedente vira `messagesIgnored`). A extração usa IA (1 chamada por ~200 mensagens + consolidação) e leva ~20 s para 5 conversas; nada entra no prompt até `apply` (candidatos `PENDING`).
20. **Feedback só em resposta da IA.** `POST /api/learnings/feedback` valida `messages.sender = 'AI'` e o `storeId` da conversa; mensagem de cliente/atendente ou de outra loja devolve 400/404. O 👎 exige `correctedText`; sem ele, 400.
21. **A sessão não é revogável por token.** O JWT dura 7 dias e não há `sessionVersion`: desativar o usuário bloqueia na hora (o banco é relido a cada request), mas deslogar em outro dispositivo não invalida o token antigo. Aceitável no piloto; resolver na Onda 3.
22. **`users.googleId` é nullable e unique.** Vários `NULL` convivem, então usuários convidados que nunca logaram não colidem. O login grava o `sub` do Google; se a mesma conta Google já estiver vinculada a outro usuário, o `P2002` vira **409**.
23. **`active` é checado em dois momentos.** O login recusa (403 `USER_INACTIVE`) e o middleware também — para não depender do token recém-emitido. Para convidar, crie/ative a linha em `users` (`npm run seed:auth` ou `INVITE_EMAILS`).
24. **`devAccess` só vale para ADMIN.** `DEV` acessa logs por papel; `SELLER` nunca. ADMIN sem a flag recebe **403 `FORBIDDEN_DEV_ACCESS`** em `/api/dev-logs` e não vê o botão/menu/tela. Só ADMIN com a flag pode conceder/revogar, e ninguém altera a própria flag. Ao rebaixar um ADMIN, a flag é zerada.

---

## 10. O que já existe no banco mas ainda não é usado pela aplicação

| Item | Situação |
|---|---|
| `users.passwordHash` | Sem senha local (login é por convite + Google) |
| `users.role` | **Usado desde a Fase 17** (`requireRole` no backend e UI por papel) |
| `users.googleId` / `avatarUrl` / `lastLoginAt` | **Usados desde a Fase 17** (primeiro login com Google) |
| `messages.mediaUrl` / `mediaType` | **Usados desde a feature de fotos** (URL curta `/api/products/:id/image`; sem base64 no banco) |
| `messages.delivered` | Sem confirmação real de entrega |
| `messages.isLearned` | Usado pelo feedback novo (👍/✏️); o botão legado de ensinar ainda não marca |
| `ai_learnings.importId`, `knowledge_imports` | Usados pela importação de conversas; lotes ficam vazios fora de importações |
| `ai_configs.activeHoursStart/End`, `respondOffHours` | Salvos, mas o envio automático não respeita horário |
| `follow_up_campaigns` | Tabela pronta, sem scheduler |
| `dev_logs.level = 'WARN'` / `service = 'TOKEN_BILLING'` | Enums prontos, ainda não emitidos |
| Embeddings/pgvector | Não existem; RAG é por recência |

---

## 11. Snapshot do banco (2026-12-02)

| Tabela | Registros |
|---|---:|
| `stores` | 1 |
| `users` | 5 (3 ADMIN — 1 com `devAccess`, 1 sem e 1 inativo — + 1 SELLER ativo + 1 SELLER inativo) |
| `products` | 6 |
| `leads` | 6 |
| `conversations` | 6 |
| `messages` | 31 |
| `whatsapp_instances` | 1 |
| `ai_configs` | 1 |
| `ai_knowledge` | 2 |
| `lead_memories` | 0 |
| `ai_learnings` | 0 |
| `knowledge_imports` | 0 |
| `quick_replies` | 5 |
| `follow_up_campaigns` | 1 |
| `dev_logs` | ~5.700 (acumulado da Onda 1 + validações) |

> Contagens de um banco de demonstração com a conversa de teste da Onda 1; não são valores esperados em produção.

---

## 12. Glossário rápido

| Termo | Significado no projeto |
|---|---|
| **Tenant** | A loja cliente do CRM (linha em `stores`). |
| **Lead** | Potencial cliente no funil (`leads`). |
| **Conversa** | Inbox de WhatsApp de um lead (`conversations`, 1:1 com o lead). |
| **Intervenção humana** | Atendente respondeu → IA pausada por `interventionPauseHours`. |
| **RAG** | Base de conhecimento que alimenta o prompt (`ai_knowledge`, legado; o caminho novo é o playbook). |
| **Playbook** | Conhecimento global da loja revisável (`ai_learnings`): regras, estilo, CTA, objeções, FAQ e correções. |
| **Feedback** | 👍 "usar sempre" / ✏️ "corrigir" em uma resposta da IA; grava no playbook e marca `messages.isLearned`. |
| **Dedupe key** | Hash normalizado de `kind + título + conteúdo`; unique por loja para não duplicar ensinamento. |
| **Quick reply** | Resposta pronta/atalho do atendente (`quick_replies`). |
| **Playground** | Tela "Linguagem da IA" onde o lojista testa a IA antes de valer no chat. |
| **DevLog** | Evento técnico registrado para auditoria e billing (`dev_logs`). |
| **Soft delete** | Desativar com `active = false` em vez de apagar. |
| **Cuid** | Formato de ID gerado pelo Prisma (string ordenável). |
| **Convite** | Linha em `users` com o e-mail e `active = true`; é o que permite o login Google. |
| **Sessão** | JWT HS256 (`jose`) no cookie `httpOnly` `crm_session`, 7 dias; carrega só o `userId`. |
| **GIS** | Google Identity Services: o frontend recebe um ID token e o backend valida com `google-auth-library`. |


