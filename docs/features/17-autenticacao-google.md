# Feature Handoff: Autenticação com Google (login e proteção da API)
- **Data**: 2026-12-02
- **Agente / Plataforma**: DeepSeek Harness (planejamento)
- **Status**: 📝 **Planejado** — nenhum código de produção foi alterado; aguarda o **Google Client ID** e os e-mails autorizados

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
- **D5 — Papéis** (matriz na seção 6): `ADMIN` tudo; `SELLER` atendimento/produtos sem configurações, playbook, importação, conexão ou Dev; `DEV` logs/diagnóstico + leitura.
- **D6 — Rotas públicas**: `/api/health`, `/api/auth/*`, `/api/webhooks/evolution` (segredo). Todo o resto exige sessão.
- **D7 — CSRF/CORS**: cookie `SameSite=Lax` + checagem de `Origin` nas escritas; CORS restrito a `APP_PUBLIC_URL` e `http://localhost:3000` com `credentials: true` (sem `origin: true`).
- **D8 — Rate limit**: adiado para a Onda 3. A autenticação já fecha o abuso anônimo; usuários são convidados. Registrar como pendência.
- **D9 — Migration aditiva** em `users`: `googleId String? @unique`, `avatarUrl String?`, `lastLoginAt DateTime?`. `passwordHash` permanece para o futuro.
- **D10 — Sem UI de gestão de usuários** nesta fase: convidar = inserir/ativar a linha em `users` (script/DB). O usuário informa os e-mails.

### 4. Pré-requisitos do usuário (bloqueiam o teste real)
1. **Google Cloud**: criar projeto → *OAuth consent screen* (External/**Testing**, adicionar os e-mails como test users) → *Credentials* → **OAuth client ID** → *Web application*.
   - **Authorized JavaScript origins**: `http://localhost:3000` e `https://crm-facil-ia.vercel.app` (sem barra no final).
   - Copiar o **Client ID** (formato `xxxx.apps.googleusercontent.com`).
2. **E-mails Google autorizados** (ADMIN/SELLER). Hoje o banco tem `tiago@malasslz.com.br` e `mariana@malasslz.com.br`; se não forem contas Google reais, o novo chat deve **adicionar/atualizar** os Gmails (ex.: Gmail pessoal do dono como ADMIN, loja `malas-slz`).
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
