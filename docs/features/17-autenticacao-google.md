# Feature Handoff: Autenticação com Google (login e proteção da API)
- **Data**: 2026-12-02 (plano) · 2026-12-02 (implementação)
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ **Concluído e validado em produção** (2026-12-02) — sessão, middleware, proteção da API, tenant por sessão e papéis entregues. O **Client ID Web** foi configurado no `.env` local e na **Vercel**, o **login real com o Gmail ADMIN** foi concluído (`googleId` + `lastLoginAt` gravados) e a produção foi validada por cookie assinado, CSRF e botão GIS. A gestão de usuários ganhou tela própria na **Fase 18** ([`18-gestao-de-usuarios-e-convites.md`](./18-gestao-de-usuarios-e-convites.md)). Detalhes na seção 15.

### 1. Objetivo da Feature
Fechar a API e o painel para uso com **clientes reais**, com o menor atrito possível:

1. **Login com Google** por **convite** (só e-mails cadastrados em `users` e ativos entram).
2. **Sessão em cookie `httpOnly`** assinado (sem token no localStorage, sem refresh token).
3. **Proteção de todas as rotas** da API, exceto `health`, `auth` e o webhook da Evolution (que continua público com segredo).
4. **Usuário → loja**: cada request usa o `storeId` do usuário autenticado — fim do `getDefaultStore()` na API e do vazamento entre tenants.
5. **Papéis** (`ADMIN`, `SELLER`, `DEV`) aplicados no backend e na UI (Área Dev deixa de ser um toggle no cliente).
6. Preparar o terreno para a **Onda 2/S6** (auto-resposta geral) sem retrabalho de tenant.

> Isto **não é** a Onda 2 nem mexe na auto-resposta. É o pré-requisito de segurança para atender cliente real e o primeiro passo do multi-tenant.

### 2. Estado atual (o que precisa mudar)
- `server/app.ts` não tem middleware de autenticação; `cors({ origin: true })` é aberto.
- Qualquer pessoa com a URL de produção pode ler/gravar dados e chamar `/api/ai/generate`, `/api/learnings/import` e `/api/dev-logs/:id/diagnose` **gastando a chave da OpenAI**.
- `getDefaultStore()` (`server/helpers/tenant.ts`) sempre resolve `malas-slz`/primeira loja. Não há como atender outra loja.
- Várias rotas atualizam por `id` **sem filtrar `storeId`** (ex.: `PATCH /api/leads/:id`, `PATCH /api/leads/:id/urgency`, `GET/POST /api/conversations/:leadId`). Com uma loja só não aparece; com duas vira vazamento.
- `users` (2 registros) e `roles` existem, mas não há login/tela; `User.passwordHash` está vazio.
- A Área Dev é liberada por um **toggle no Header** (`devMode` no cliente), sem senha/perfil.
- O webhook (`/api/webhooks/evolution`) já é protegido por segredo `x-evolution-webhook-secret` e **deve continuar público**.

### 3. Decisões propostas (confirmar com o usuário antes de codar)
- **D1 — Google Identity Services (GIS) direto**, com validação do **ID token** no backend.
  - Só precisa do **Client ID** (público). **Sem Client Secret**, sem redirect OAuth, sem servidor de auth.
  - Alternativa descartada por ora: Supabase Auth (mais peças: provider no painel, SDK, JWT/JWKS, dois conceitos de usuário) e OAuth code flow no Express (precisa de secret e callback).
- **D2 — Login por convite** (recomendado): e-mail precisa existir em `users` com `active = true`. Sem cadastro aberto nesta fase. Rejeitar com 403 amigável.
- **D3 — Sessão**: JWT HS256 (`jose`) em cookie `crm_session`, `httpOnly`, `SameSite=Lax`, `Secure` em produção, `Path=/`, 7 dias. **O middleware carrega o usuário do banco a cada request** (checa `active` e papel atuais), então desativar um usuário revoga o acesso imediatamente. Sem refresh token; expirou → login de novo.
- **D4 — Tenant**: `users.storeId` (1 loja por usuário nesta fase). Middleware anexa `req.auth = { user, store }`; rotas usam `req.auth.store.id`. `getDefaultStore()` fica só para seeds/scripts.
- **D5 — Papéis** (matriz na seção 6): `ADMIN` tudo (a Área Dev depende da flag `devAccess`, doc 20); `SELLER` atendimento/produtos sem configurações, playbook, importação, conexão ou Dev; `DEV` logs/diagnóstico + leitura.
- **D6 — Rotas públicas**: `/api/health`, `/api/auth/*`, `/api/webhooks/evolution` (segredo). Todo o resto exige sessão.
- **D7 — CSRF/CORS**: cookie `SameSite=Lax` + checagem de `Origin` nas escritas; CORS restrito a `APP_PUBLIC_URL` e `http://localhost:3000` com `credentials: true` (sem `origin: true`).
- **D8 — Rate limit**: adiado para a Onda 3. A autenticação já fecha o abuso anônimo; usuários são convidados. Registrar como pendência.
- **D9 — Migration aditiva** em `users`: `googleId String? @unique`, `avatarUrl String?`, `lastLoginAt DateTime?`. `passwordHash` permanece para o futuro.
- **D10 — Sem UI de gestão de usuários** nesta fase: convidar = inserir/ativar a linha em `users` (script/DB). O usuário informa os e-mails.

### 4. Pré-requisitos do usuário (bloqueiam o teste real)
1. **Google Cloud**: criar projeto → *OAuth consent screen* (External/**Testing**, adicionar os e-mails como test users) → *Credentials* → **OAuth client ID** → *Web application*.
   - **Authorized JavaScript origins**: `http://localhost:3000` e `https://crm-facil-ia.vercel.app` (sem barra no final).
   - Copiar o **Client ID** (formato `xxxx.apps.googleusercontent.com`).
2. **E-mails Google autorizados** (ADMIN/SELLER). **Definido na entrega:** o ADMIN é `tiago.h.zanardi@gmail.com`. Os e-mails antigos `tiago@malasslz.com.br` e `mariana@malasslz.com.br` foram **desativados** (`active = false`) por não estarem confirmados como contas Google; os demais convites entram depois via `npm run seed:auth`/`INVITE_EMAILS` (ver seção 15).
3. **Segredo de sessão**: gerar `AUTH_SESSION_SECRET` (32+ bytes aleatórios) para `.env` local e Vercel (Production). `VITE_GOOGLE_CLIENT_ID` também na Vercel (build-time) + **Redeploy**.
4. Confirmar **invite-only** (recomendado) e a matriz de papéis da seção 6.

Sem o Client ID ainda é possível implementar e testar a base com cookie assinado; o login real com o botão do Google só valida depois do item 1.

### 5. Arquitetura

**Fluxo de login**
1. Frontend carrega `https://accounts.google.com/gsi/client` e renderiza o botão com o Client ID.
2. Google devolve um **ID token** (`credential`) para o browser.
3. `POST /api/auth/google { credential }` → backend valida com `google-auth-library` (`aud = GOOGLE_CLIENT_ID`, `iss`, `email_verified`, `exp`), busca `users.email` **case-insensitive**, exige `active`, atualiza `googleId`/`avatarUrl`/`lastLoginAt`, assina o cookie de sessão.
4. `GET /api/auth/me` devolve `{ user: { id, name, email, role, avatarUrl }, store: { id, name, slug } }`.
5. `POST /api/auth/logout` limpa o cookie.

**Endpoints novos**
| Método | Rota | Função |
|---|---|---|
| `POST` | `/api/auth/google` | Troca o ID token por sessão (cookie) |
| `GET` | `/api/auth/me` | Usuário + loja da sessão (401 se não logado) |
| `POST` | `/api/auth/logout` | Limpa o cookie |

**Backend**
- `server/auth/session.ts`: `signSession(userId)`, `verifySession(token)` (HS256, `jose`), constantes de cookie.
- `server/auth/google.ts`: `verifyGoogleIdToken(credential)` com `OAuth2Client`.
- `server/auth/middleware.ts`: `requireAuth` (cookie → verify → carrega user/store do banco → `req.auth`), `requireRole(...roles)`, `getAuth(req)`. Aumentar o tipo de `Request` (declaration merging) em `server/types/express.d.ts`.
- `server/routes/auth.ts`: as 3 rotas.
- `server/helpers/tenant.ts`: adicionar `getRequestStore(req)`; **remover `getDefaultStore()` das rotas** (manter para seeds).
- `server/app.ts`: registrar `/api/auth` **antes** do `requireAuth`; aplicar `app.use('/api', requireAuth)` depois de health/auth/webhook; restringir CORS; cookie parser manual (`req.headers.cookie`) ou pacote `cookie`.
- Ajustar **todas** as rotas para `req.auth.store.id` e adicionar `storeId` nos `where` de updates/leituras por `id` (leads, conversations, products, knowledge, quick-replies, learnings, dev-logs, test-mode, whatsapp, store, ai-config).
- Webhook: **não** passa pelo `requireAuth`; continua validando o segredo e resolvendo a loja pela instância/lead.

**Dependências novas**
- `google-auth-library` (validar ID token) e `jose` (assinar/verificar sessão). Cookie pode ser lido à mão para evitar mais uma dependência.

**Env**
```env
GOOGLE_CLIENT_ID="...apps.googleusercontent.com"   # backend
VITE_GOOGLE_CLIENT_ID="...apps.googleusercontent.com" # frontend (build-time)
AUTH_SESSION_SECRET="32+ bytes aleatórios"          # backend, nunca no cliente
APP_PUBLIC_URL="https://crm-facil-ia.vercel.app"    # já existe
```
`.env.example` documentado; Vercel (Production) + Redeploy.

**Frontend**
- `src/auth/AuthContext.tsx`: `user`, `store`, `loading`, `loginWithGoogle(credential)`, `logout`, `refresh`; chama `/api/auth/me` no boot.
- `src/views/LoginView.tsx`: branding da loja, botão Google (GIS), aviso “acesso por convite”, erro amigável para e-mail não autorizado, link para o suporte.
- `App.tsx`: se `loading` → splash; se sem usuário → `LoginView`; senão o app atual.
- `Header`: avatar/nome/e-mail e botão sair; **Área Dev só para `ADMIN`/`DEV`** (remover o toggle livre ou mantê-lo apenas como atalho para quem tem papel).
- `api.ts`: `credentials: 'include'`; tratar **401** → limpar contexto e voltar ao login; 403 → toast.
- `src/types`: `AuthUser`, `AuthStore`, `AuthMe`.

**Migration** (`prisma/migrations/<ts>_auth_google/migration.sql`)
```sql
ALTER TABLE "users"
  ADD COLUMN "googleId" TEXT,
  ADD COLUMN "avatarUrl" TEXT,
  ADD COLUMN "lastLoginAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "users_googleId_key" ON "users"("googleId");
```

### 6. Matriz de proteção e papéis (proposta)
| Módulo / rota | Público | ADMIN | SELLER | DEV |
|---|:--:|:--:|:--:|:--:|
| `/api/health` | ✅ | ✅ | ✅ | ✅ |
| `/api/auth/*` | ✅ | ✅ | ✅ | ✅ |
| `/api/webhooks/evolution` (segredo) | ✅ | — | — | — |
| `/api/leads`, `/api/conversations` (ler/responder) | — | ✅ | ✅ | ✅ |
| `/api/products` (ler) e `/stock` | — | ✅ | ✅ | ✅ |
| `/api/products` (criar/editar/excluir) | — | ✅ | — | — |
| `/api/ai/generate`, `/api/conversations/:id/ai-reply` | — | ✅ | ✅ | ✅ |
| `/api/learnings` (feedback no chat) | — | ✅ | ✅ | ✅ |
| `/api/learnings` (criar/editar/arquivar/importar) | — | ✅ | — | — |
| `/api/ai-config`, `/api/store` (PUT), `/api/test-mode` | — | ✅ | — | — |
| `/api/whatsapp` (criar/conectar/deslogar/reiniciar) | — | ✅ | — | — |
| `/api/dev-logs` (+diagnose) | — | ✅ | — | ✅ |
| `/api/quick-replies`, `/api/knowledge` (escrita) | — | ✅ | — | — |
| `/api/store` (GET) e demais leituras de marca | — | ✅ | ✅ | ✅ |

> Ajustar se o piloto precisar que vendedor edite catálogo/estoque. O importante é o backend negar, não só esconder na UI.

### 7. Plano de implementação (ordem)
1. **Backup lógico** (`tmp/backup-pre-auth-*.json`) e confirmar pré-requisitos da seção 4.
2. **Migration aditiva** em `users` + `prisma migrate deploy` + `prisma generate`.
3. Instalar `google-auth-library` e `jose`; atualizar `.env.example`.
4. Criar `server/auth/*` (sessão, Google, middleware) e `server/routes/auth.ts`; registrar no `app.ts`.
5. **Refatorar as rotas** para `req.auth.store.id` e `storeId` nos `where`; remover `getDefaultStore()` da API; ajustar CORS e o `/api/auth` público.
6. Frontend: `AuthContext`, `LoginView`, gate no `App`, Header, `api.ts` (401/credenciais), papel no Dev.
7. Script/seed de convite: inserir/atualizar os e-mails autorizados (ADMIN/SELLER) com `storeId` da Malas SLZ; `active=true`.
8. Testes automatizados (seção 8) + `tsc`/`npm run build`.
9. Configurar `GOOGLE_CLIENT_ID`, `AUTH_SESSION_SECRET` e `VITE_GOOGLE_CLIENT_ID` na Vercel + Redeploy.
10. Teste manual do botão Google (local e produção) e das permissões; atualizar dicionário/HANDOFF; commit + push.

### 8. Testes e critérios de aceite
**Unitários/integração**
- `signSession`/`verifySession`: válido, expirado, assinatura errada, segredo errado.
- Middleware: sem cookie → 401; cookie inválido/expirado → 401; usuário `active=false` → 403; e-mail não convidado → 403; `storeId` correto anexado.
- `requireRole`: `SELLER` em `/api/dev-logs` → 403; `ADMIN` → 200.
- Isolamento: criar uma 2ª loja/usuário e provar que `GET/PATCH /api/leads/:id` de outra loja → 404 (não vaza).
- Rotas públicas: `/api/health` 200 sem cookie; webhook sem segredo 401 (como hoje).
- Logout: `/api/auth/me` 401 depois.

**E2E (sem depender do Google)**
- Assinar um cookie de sessão de um usuário de teste direto pelo `session.ts` e chamar a API com `Cookie: crm_session=...`; validar `/api/auth/me`, uma rota protegida e o 401 sem cookie. Limpar usuário/cookies no fim.

**Manual (com Client ID)**
- Botão Google aparece em `localhost:3000` e na Vercel; login do Gmail autorizado entra como ADMIN; Gmail não autorizado mostra “acesso por convite”; logout limpa; recarregar mantém a sessão; vendedor não vê Configurações/Dev/Importar; admin vê.

**Build**
- `npx tsc -b`, `npx tsc -p tsconfig.server.json --noEmit`, `npm run build` verdes (TMP em `tmp/` neste ambiente, ver HANDOFF §5).

### 9. Pegadinhas do ambiente
- Vercel: env nova **só vale em novo deployment**; `VITE_*` é build-time.
- Origens do Google **exatas** (sem `/` no fim); `http://localhost:3000` é aceito.
- `SameSite=Lax` + `Secure` em produção; em localhost não use `Secure`.
- `getDefaultStore()` aparece em ~14 módulos de rota: **um esquecido = furo de tenant**. Procure por `getDefaultStore` e zere na API.
- O webhook **não** pode exigir sessão; mantém o segredo e resolve a loja pela instância.
- `api/index.ts` é ESM na Vercel: imports relativos com `.js`.
- Não logar token/cookie; e-mail é PII — logar `userId` quando precisar.
- `google-auth-library` valida `aud` e `iss`; exigir `email_verified`.
- `User.googleId @unique` nullable permite vários `NULL`.
- Se o usuário deslogar em outro dispositivo, a sessão antiga continua válida (sem `sessionVersion`); aceitável no piloto, anotar para a Onda 3.
- Não usar `origin: true` no CORS com `credentials`.
- O modo "Testing" do Google aceita 100 test users e não exige verificação para `email/profile`; não pedir escopos sensíveis.

### 10. Fora de escopo
- Cadastro aberto, tela de convite/gestão de usuários, senha local, reset, MFA, SSO.
- Supabase Auth, Auth0/Clerk, refresh token, “lembrar de mim” avançado.
- Múltiplas lojas por usuário/membership (fica para o multi-tenant SaaS).
- Rate limit por usuário/IP (Onda 3), billing.
- Onda 2/S6 (auto-resposta geral) e qualquer mudança no playbook/importação.

### 11. Prompt para o próximo chat
```text
Leia AGENTS.md, HANDOFF.md, docs/features/17-autenticacao-google.md e docs/features/16-aprendizado-com-feedback.md.
Implemente a autenticação com Google (login por convite) exatamente conforme o plano da feature 17.
Antes de codar, confirme comigo: (a) o Google Client ID (Web) e (b) quais e-mails Google entram como ADMIN/SELLER
(os atuais @malasslz.com.br podem não ser contas Google); e confirme o login por convite.
Se eu ainda não tiver o Client ID, implemente toda a base (sessão, middleware, proteção de rotas, tela de login)
com a variável vazia e teste com cookie assinado; o login real fica para quando eu colar o Client ID.
Escopo: sessão em cookie httpOnly com JWT (jose), validação do ID token (google-auth-library), proteção de toda a API
exceto /api/health, /api/auth/* e /api/webhooks/evolution (segredo), fim do getDefaultStore() na API (storeId da sessão),
storeId em todos os where por id, papéis ADMIN/SELLER/DEV no backend e na UI, tela de login e logout no Header.
Backup lógico antes; migration aditiva (googleId/avatarUrl/lastLoginAt) + prisma migrate deploy; testes unitários e
E2E com cookie assinado; tsc e build verdes; atualizar dicionário, HANDOFF e a feature 17; commit semântico + push.
Não tocar na Onda 2/S6. Use permissão ampliada para Prisma/build/push.
```

---

### 15. Entrega da base (2026-12-02)

#### 15.1 Resultado

A API e o painel deixaram de ser abertos. Está tudo implementado e validado **sem depender do Google**:

- Sessão JWT HS256 (`jose`) no cookie `httpOnly` `crm_session`, 7 dias, `SameSite=Lax`, `Secure` em produção.
- Middleware `requireAuth` que recarrega usuário + loja do banco a cada request (desativar revoga na hora).
- Login **por convite** (`users.email` ativo); e-mail fora da lista → 403 `NOT_INVITED`.
- `/api/health`, `/api/auth/*` e `/api/webhooks/evolution` públicos; **todo o resto** exige sessão.
- Fim do `getDefaultStore()` na API: todas as rotas usam `req.auth.store` e filtram `storeId` nos `where` por `id`.
- Papéis `ADMIN`/`SELLER`/`DEV` no backend (`requireRole`) e na UI (menus, cards e ações).
- Migration aditiva aplicada (`users.googleId/avatarUrl/lastLoginAt`), Prisma Client regenerado e seed de convites rodado.
- Frontend com `AuthContext`, `LoginView` (GIS), gate no `App`, avatar/logout no Header e `api.ts` com `credentials: 'include'` + tratamento de 401/403.

**Status do Client ID**: configurado no `.env` local **e na Vercel** em 2026-12-02 (`1095271829533-...apps.googleusercontent.com`), com o botão oficial do GIS renderizando sem erros em `http://localhost:3000` e em `https://crm-facil-ia.vercel.app`. O backend responde **401 `INVALID_GOOGLE_TOKEN`** para token falso (em vez de 503). **Login real concluído**: o ADMIN `tiago.h.zanardi@gmail.com` entrou pelo Google em 02/12/2026 às 20:13 (local), com `users.googleId` e `lastLoginAt` gravados. Produção validada com cookie assinado local (mesmo `AUTH_SESSION_SECRET`), API fechada, CORS/CSRF e cookie `HttpOnly + Secure + SameSite=Lax`.

#### 15.2 Arquivos criados ou modificados

**Banco / scripts**
- `prisma/schema.prisma`: `User.googleId @unique`, `avatarUrl`, `lastLoginAt`.
- `prisma/migrations/20261202190000_auth_google/migration.sql` (**novo**): `ALTER TABLE users ADD COLUMN ...` + unique `users_googleId_key`.
- `prisma/seed-auth.ts` (**novo**): seed idempotente de convites; garante o ADMIN `tiago.h.zanardi@gmail.com` na loja `malas-slz`, desativa os e-mails antigos não confirmados e aceita `INVITE_EMAILS`.
- `package.json`: `jose` + `google-auth-library`; script `seed:auth`; `prisma.seed` agora roda `seed.ts && seed-auth.ts`.

**Backend**
- `server/auth/session.ts` (**novo**): `signSession`, `verifySession`, cookies (`buildSessionCookie`, `buildExpiredSessionCookie`, `readSessionCookie`), `SessionConfigError`.
- `server/auth/google.ts` (**novo**): `verifyGoogleIdToken` (`google-auth-library`), `findInvitedUserByEmail` (case-insensitive), `isGoogleLoginConfigured`.
- `server/auth/middleware.ts` (**novo**): `requireAuth`, `requireRole`, `getAuth`, tipos `AuthUser`/`AuthContext`.
- `server/auth/origin.ts` (**novo**): CORS fechado com `credentials` e `requireAllowedOrigin` (CSRF).
- `server/routes/auth.ts` (**novo**): `POST /api/auth/google`, `GET /api/auth/me`, `POST /api/auth/logout`.
- `server/types/express.d.ts` (**novo**): `Request.auth`.
- `server/app.ts`: health/auth/webhook montados **antes** do `requireAuth`; CORS restrito; `requireAllowedOrigin` + `requireAuth` em `/api`.
- `server/helpers/tenant.ts`: `getRequestStore(req)`; `getDefaultStore()` restrito a seeds/scripts.
- `server/services/leadState.ts`: `pauseAIForLead(storeId, leadId, hours)`, `resumeAIForLead(storeId, leadId)`, `ensureConversationForLead(storeId, leadId)`.
- `server/services/whatsappFlow.ts` e `server/routes/webhooks.ts`: ajustados às novas assinaturas (webhook segue público com segredo).
- Rotas refatoradas para tenant + papéis: `leads.ts`, `conversations.ts`, `products.ts`, `store.ts`, `ai.ts`, `aiConfig.ts`, `knowledge.ts`, `quickReplies.ts`, `devLogs.ts`, `whatsapp.ts`, `testMode.ts`, `learnings.ts`.

**Frontend**
- `src/auth/AuthContext.tsx` (**novo**): `user`, `store`, `loading`, `sessionExpired`, `loginWithGoogle`, `logout`, `refresh`, `hasRole`, `canAdmin`, `canDev`.
- `src/views/LoginView.tsx` (**novo**): branding Malas SLZ, botão GIS, aviso de convite, erros amigáveis (`NOT_INVITED`, `USER_INACTIVE`, `GOOGLE_NOT_CONFIGURED`...) e estado "aguardando Client ID".
- `src/vite-env.d.ts` (**novo**): tipos do GIS e `VITE_GOOGLE_CLIENT_ID`.
- `src/App.tsx`: `AuthProvider` → splash → `LoginView` → `CRMProvider` + guarda de telas por papel.
- `src/components/Header.tsx`: avatar/nome/papel e botão **Sair**; botão Dev só para `ADMIN`/`DEV`.
- `src/components/Sidebar.tsx` e `MobileBottomNav.tsx`: itens filtrados por papel (SELLER sem Configurações/Linguagem/Aprendizados/Dev).
- `src/context/CRMContext.tsx`: usa `useAuth`; não busca dev-logs para SELLER; não auto-provisiona WhatsApp sem ADMIN; escuta 403 e mostra toast; `storeId` real nos logs.
- `src/services/api.ts`: `apiFetch` com `credentials: 'include'`, eventos `crm:session-expired` (401) e `crm:forbidden` (403), `ApiRequestError.code` e métodos `getMe`/`loginWithGoogle`/`logout`.
- `src/types/index.ts`: `UserRole`, `AuthUser`, `AuthStore`, `AuthMe`.
- `src/views/ChatView.tsx`: "Ensinar IA com esta resposta" e atalho de conexão só para ADMIN.
- `src/views/ProductsView.tsx`: cadastro/edição/exclusão/estoque só para ADMIN (SELLER lê).
- `src/views/DashboardView.tsx`: recomendações/atalhos de configuração da IA e de marca só para ADMIN.
- `.env.example`: `GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID`, `AUTH_SESSION_SECRET`, opcionais `AUTH_COOKIE_SECURE`/`CORS_ALLOWED_ORIGINS`.

**Docs/testes**
- `docs/database/dicionario-do-banco-de-dados.md`: `users` atualizado, contagens reais (15 tabelas, 18 enums, 19 FKs, 187 colunas, 41 índices), pegadinhas 12/14/21–23 e snapshot.
- `HANDOFF.md` e este arquivo.
- `tmp/auth-test.ts` (73 asserções), `tmp/auth-ui-check.mjs` (26 verificações), `tmp/backup-pre-auth-2026-12-02T21-56-48-059Z.json` (descartáveis/gitignored).

#### 15.3 Decisões técnicas tomadas

- **Sessão "stateless" com verdade no banco**: o JWT carrega apenas `sub` (userId). Status, papel e loja vêm do `users`/`stores` a cada request; é o que faz `active = false` revogar imediatamente. Sem refresh token.
- **Cookie e CSRF**: `httpOnly` protege contra XSS ler o token; `SameSite=Lax` + checagem de `Origin` nas escritas cobrem CSRF. CORS fechado (`APP_PUBLIC_URL` + localhost; em dev aceita `http://<IP-da-LAN>:3000` para testar no celular), nunca `origin: true`.
- **Fail-closed**: sem `AUTH_SESSION_SECRET` (ou com menos de 32 caracteres) as rotas de auth devolvem 503 e o middleware recusa; sem `GOOGLE_CLIENT_ID`, `/api/auth/google` devolve 503 e a UI mostra o botão desabilitado.
- **Convite = linha em `users`**: não há cadastro aberto. O login normaliza o e-mail em minúsculo e busca case-insensitive, exigindo `active = true`.
- **Tenant explícito**: `getRequestStore(req)` é a única fonte em rota autenticada. Updates por `id` passaram a usar o "extended where" do Prisma (`where: { id, storeId }`), que devolve `P2025` → **404** quando o registro é de outra loja — sem revelar existência.
- **Papéis (matriz efetiva)**:
  - `ADMIN`: tudo; a Área Dev só com `devAccess = true` (doc 20).
  - `SELLER`: leads/conversas (ler, responder, pausar/retomar IA, urgência, estágio), produtos/estoque **somente leitura**, feedback 👍/✏️ no chat, leitura de loja/ai-config/test-mode/status do WhatsApp.
  - `DEV`: leitura geral + `/api/dev-logs` e diagnóstico; sem escrita de configuração.
  - Escritas de produtos/estoque, loja, ai-config, test-mode, WhatsApp, knowledge, quick-replies, playbook e importação → **ADMIN**.
  - **Desvio consciente do plano**: `GET /api/ai-config` e `GET /api/whatsapp/instance`/`GET /api/test-mode` são liberados a qualquer papel autenticado (o CRM precisa deles no boot/Header). As telas correspondentes ficam ocultas para SELLER e as escritas são negadas.
- **SELLER sem telas de configuração**: além do menu, a guarda no `App` redireciona para Dashboard, e os atalhos do Dashboard/Chat foram escondidos. O backend é a defesa final (403 `FORBIDDEN_ROLE`).
- **API sem `getDefaultStore()`**: o helper ficou só para seeds/scripts. O webhook resolve a loja pela instância/lead e continua público com segredo; `ensureConversationForLead` valida o `storeId` do lead.
- **CORS/`Origin`**: o `cors` responde sem cabeçalho para origem desconhecida e `requireAllowedOrigin` devolve 403 `ORIGIN_NOT_ALLOWED` em escrita — testado.

#### 15.4 Validação executada

- **Backup lógico** antes da migration: `tmp/backup-pre-auth-2026-12-02T21-56-48-059Z.json` (1 loja, 2 usuários, 6 leads, 6 conversas, 31 mensagens, 6 produtos, 5 respostas rápidas, 1 instância WhatsApp).
- **Migration**: `npx prisma migrate deploy` aplicou `20261202190000_auth_google` (7 migrations no total) e `npx prisma generate` regenerou o client.
- **Seed**: `npm run seed:auth` → `tiago.h.zanardi@gmail.com` ADMIN ativo; `tiago@malasslz.com.br` e `mariana@malasslz.com.br` inativos (convite pendente).
- **`npx tsx tmp/auth-test.ts` → 73/73**:
  - sessão válida, adulterada, expirada, segredo errado e segredo ausente;
  - flags do cookie (`httpOnly`, `SameSite=Lax`, `Path=/`, 7 dias, `Secure` quando forçado);
  - 401 sem cookie/inválido/expirado, 403 para inativo e revogação imediata ao desativar;
  - `requireRole`: SELLER 403 em dev-logs e em todas as escritas administrativas; ADMIN 200;
  - rotas públicas (`health` 200, webhook `GET` 405) e login sem Client ID (503 `GOOGLE_NOT_CONFIGURED`);
  - convite case-insensitive e e-mail não convidado → `null`;
  - CSRF com `Origin` maliciosa → 403 `ORIGIN_NOT_ALLOWED`;
  - **isolamento entre lojas**: lista não vaza, PATCH de lead, leitura de conversa/memória e DELETE de produto de outra loja → 404; E2E de escrita com cookie assinado → 200; logout → 200 + `Set-Cookie` expirado; sem cookie depois → 401.
- **UI headless (Chrome/CDP) → 26/26** (`tmp/auth-ui-check.mjs`, screenshots em `tmp/auth-ui-*.png`): ADMIN vê Dashboard/Configurações/Aprendizados/nome/papel; SELLER não vê Configurações/Aprendizados/Linguagem/Área Dev; **ADMIN sem `devAccess` (dono da loja) vê Configurações/Equipe/Aprendizados, mas não vê Área Dev nem botão Dev**; sem sessão cai no LoginView com aviso de convite; layouts 1440 px e 390 px.
- **Client ID configurado (2026-12-02)**: `POST /api/auth/google` com token falso → **401 `INVALID_GOOGLE_TOKEN`** (validação ativa, não mais 503); `tmp/google-button-check.mjs` confirmou `window.google.accounts.id`, iframe `accounts.google.com/gsi/button` com o `client_id` correto e **0 erros de console**; screenshot em `tmp/google-button-check.png`.
- **Login real (2026-12-02 20:13)**: `tiago.h.zanardi@gmail.com` entrou pelo Google; `users.googleId = 111107445915149591570` e `lastLoginAt` gravados; Header com nome/avatar e sessão persistida.
- **Produção validada (2026-12-02)**: `/api/health` 200 `connected`; `/api/auth/me` e `/api/leads` sem cookie → 401 `AUTH_REQUIRED`; webhook `GET` → 405 (público); **cookie assinado local → 200 ADMIN na Vercel** (mesmo `AUTH_SESSION_SECRET`); 6 leads; `/api/dev-logs` 200; logout com `HttpOnly + Secure + SameSite=Lax + Max-Age=0`; escrita com `Origin` maliciosa → 403 `ORIGIN_NOT_ALLOWED`; botão GIS renderizado em `https://crm-facil-ia.vercel.app` (0 erros de console).
- **TypeScript/build**: `npx tsc -b`, `npx tsc -p tsconfig.server.json --noEmit` e `npm run build` verdes (bundle `index-CC5Sv6Ba.js`; build com `TMP` em `tmp/`).
- **Baseline do banco**: 1 loja, 3 usuários, 6 leads, 6 conversas, 31 mensagens, 6 produtos, 5 respostas rápidas — fixtures de teste removidas.

#### 15.5 Como testar (com ou sem Client ID)

1. Suba backend e frontend: `npm run server` (3001) e `npm run dev` (3000).
2. Rode os testes automatizados: `npx tsx tmp/auth-test.ts` (não precisa de browser).
3. **UI com cookie assinado**: gere um token para o ADMIN e cole no browser.
   ```powershell
   npx tsx tmp/auth-ui-tokens.ts   # grava tmp/auth-ui-tokens.json (adminToken/sellerToken)
   ```
   No Chrome: DevTools → Application → Cookies → `http://localhost:3000` → adicione `crm_session` com o valor de `adminToken` e marque `HttpOnly`. Recarregue. Para o vendedor, use `sellerToken`.
4. Para o teste visual automatizado: Chrome com `--remote-debugging-port=9444` + `node tmp/auth-ui-check.mjs`.
5. Sem cookie, `/api/leads` responde **401** e a tela cai no login — comportamento esperado.
6. Se quiser testar o login Google **antes** de produção: crie o Client ID, preencha `GOOGLE_CLIENT_ID` e `VITE_GOOGLE_CLIENT_ID` no `.env`, **reinicie** o backend (tsx não recarrega) e o Vite.

#### 15.6 Como ativar o login real com Google (concluído em 2026-12-02)

1. **Google Cloud** → projeto → *OAuth consent screen* (External/**Testing**, adicione os e-mails como test users) → *Credentials* → **OAuth client ID** → *Web application*. *(feito em 2026-12-02)*
   - **Authorized JavaScript origins**: `http://localhost:3000`, `http://127.0.0.1:3000` e `https://crm-facil-ia.vercel.app` (sem barra no final).
   - Copie o **Client ID** (`xxxx.apps.googleusercontent.com`).
2. Preencha no `.env` local *(feito em 2026-12-02)*:
   ```env
   GOOGLE_CLIENT_ID="...apps.googleusercontent.com"
   VITE_GOOGLE_CLIENT_ID="...apps.googleusercontent.com"
   AUTH_SESSION_SECRET="<32+ bytes aleatórios>"
   ```
   O segredo local tem 64 caracteres. **Nunca** coloque o segredo em variável `VITE_*`.
3. **Vercel (Production)**: cadastre `GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID`, `AUTH_SESSION_SECRET` (e confirme `APP_PUBLIC_URL`) e faça **Redeploy** — `VITE_*` é build-time e env nova não entra em deployment antigo.
4. Teste manual:
   - login com `tiago.h.zanardi@gmail.com` → entra como ADMIN, avatar/nome no Header;
   - Gmail não convidado → "Este e-mail não foi convidado";
   - recarregar mantém a sessão; **Sair** volta ao login e `/api/auth/me` responde 401;
   - criar um convite de teste e entrar como SELLER → sem Configurações/Aprendizados/Dev/Importar; tentar `POST /api/products` com o cookie do vendedor → 403.
5. **Convites**:
   ```powershell
   npm run seed:auth
   $env:INVITE_EMAILS="vendedor@gmail.com:SELLER,dev@gmail.com:DEV"; npm run seed:auth
   ```
   Ou insira/ative a linha em `users` (Prisma Studio) com o `storeId` da Malas SLZ.

#### 15.7 Pendências e próximos passos

1. **Rate limit por usuário/IP** — adiado para a Onda 3 (D8); hoje o convite limita o universo de usuários.
2. **Revogação de sessão por dispositivo** (`sessionVersion` no JWT) — hoje desativar o usuário revoga, mas logout em outro dispositivo não. Onda 3.
3. **Múltiplas lojas por usuário** (`membership`) — o modelo continua 1 loja por usuário.
4. **Preview deployments da Vercel**: se forem usados, cadastrar a origem em `CORS_ALLOWED_ORIGINS` e nas origens do Google.
5. Se o piloto precisar que o **vendedor edite catálogo/estoque**, basta remover `requireRole(Role.ADMIN)` das rotas de produto/estoque e reexibir os controles (`canAdmin` no `ProductsView`).
6. **Onda 2/S6** segue intocada (nenhuma mudança na auto-resposta geral).


#### 15.8 Ao migrar da Vercel para o ambiente real (Google Branding)

> **Checklist completo na seção 9 do [`HANDOFF.md`](./../../HANDOFF.md).** Resumo do que alterar no Google quando o CRM sair da Vercel para o domínio/ambiente definitivo:
>
> - **Branding**: nome do app, logo, homepage, **Política de Privacidade**, **Termos de Serviço**, e-mail de suporte e contato do desenvolvedor.
> - **Authorized domains**: adicionar `<novo-dominio>` (sem `https://`), que cobre homepage/política/termos.
> - **Clientes → OAuth Client ID (Web)**: adicionar `https://<novo-dominio>` em **Origens JavaScript autorizadas** (manter `localhost:3000`); URIs de redirecionamento continuam vazias. **O Client ID atual pode ser reaproveitado** — não é preciso recriar o projeto.
> - **Público**: se sair de “Testing”, **Publicar app**; escopos seguem `openid/email/profile`.
> - **Aplicação**: atualizar `APP_PUBLIC_URL` (e `CORS_ALLOWED_ORIGINS` se houver extras), o webhook da Evolution (`/api/webhooks/evolution`) e testar DNS/SSL, login e o fluxo de convite.
> - **Conteúdo legal**: criar `/privacidade` e `/termos` com URLs públicas e estáveis antes de divulgar o link novo.
>
> Sem isso, o botão do Google pode falhar por origem não autorizada ou o app pode ficar preso em “Testing”.