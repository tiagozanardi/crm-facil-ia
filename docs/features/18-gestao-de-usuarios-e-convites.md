# Feature Handoff: Gestão de Equipe & Convites
- **Data**: 2026-12-02
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ **Concluído** (complementado pela doc 20 — flag `devAccess`)

### 1. Objetivo da Feature
Dar ao ADMIN uma forma simples de **convidar e gerenciar quem pode entrar no CRM**, sem terminal nem Prisma Studio. O login continua **por convite** (Fase 17): o e-mail precisa existir em `users` com `active = true`; a pessoa entra com a conta Google.

A tela permite:
- listar a equipe (ativos e inativos), papel, status do Google e último login;
- **convidar** por e-mail + nome + papel (`ADMIN`, `SELLER`, `DEV`);
- editar nome/papel;
- **ativar/desativar** o acesso (sem apagar histórico);
- copiar o link do CRM e abrir o console do Google para adicionar o e-mail em **Test users**.

### 2. Arquivos criados ou modificados
- `server/routes/users.ts` (**novo**): `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`; `requireRole(ADMIN)` em todas; listagem/updates limitados ao `storeId` da sessão; sem `DELETE`.
- `server/app.ts`: registra `/api/users` no bloco autenticado.
- `src/views/TeamView.tsx` (**novo**): tela "Equipe & Convites" (métricas, lista, convite, edição, ativar/desativar, aviso de Test users, copiar link).
- `src/App.tsx`: `ViewType 'team'`, rota e guarda `canAdmin`; incluída em `ADMIN_ONLY_VIEWS`.
- `src/components/Sidebar.tsx`: item **Equipe & Convites** (ADMIN).
- `src/views/SettingsView.tsx`: atalho "Equipe & Convites" no cabeçalho.
- `src/context/CRMContext.tsx`: `ViewType` ganhou `team`.
- `src/services/api.ts`: `getTeamUsers`, `inviteTeamUser`, `updateTeamUser` (com `ApiRequestError.code`).
- `src/types/index.ts`: `TeamUser`.
- `docs/features/18-gestao-de-usuarios-e-convites.md` (**novo**), `HANDOFF.md`, `docs/features/17-autenticacao-google.md` e dicionário do banco.
- `tmp/team-test.ts` e `tmp/team-ui-check.mjs` (descartáveis, gitignored).

### 3. Decisões técnicas tomadas
- **ADMIN-only, escopo da loja**: `usersRouter.use(requireRole(Role.ADMIN))` e toda query/update com `storeId` da sessão. Outra loja recebe 404 (testado).
- **Convite = linha em `users`**: `POST` normaliza o e-mail em minúsculo, deriva o nome do e-mail quando vazio e cria com `active = true`. Não há envio de e-mail (o CRM não tem SMTP); a UI orienta a pessoa a entrar com o Google e a cadastrar o Gmail em **Test users** enquanto o app estiver em Testing.
- **Sem `DELETE`**: desativar (`active = false`) revoga a sessão na hora (o middleware relê o banco) e preserva histórico/leads atribuídos. A lista mostra os inativos para reativar.
- **Travas de segurança**:
  - ninguém altera o **próprio papel** (`CANNOT_CHANGE_OWN_ROLE`);
  - ninguém **desativa a si mesmo** (`CANNOT_DEACTIVATE_SELF`);
  - a loja não pode ficar sem ADMIN ativo (`LAST_ADMIN`, defesa em profundidade).
- **Duplicidade amigável**: e-mail já ativo → **409 `EMAIL_EXISTS`**; e-mail existente inativo → **409 `EMAIL_EXISTS_INACTIVE`** com instrução para ativar na lista.
- **`devAccess` (doc 20)**: ADMIN pode ver tudo, menos a Área Dev, quando a flag está desligada. O checkbox “Acesso aos logs de desenvolvedor” só aparece para quem já tem a flag; conceder/revogar é exclusivo de ADMIN com `devAccess`, e ninguém altera a própria flag. Ver [`20-acesso-dev-por-usuario.md`](./20-acesso-dev-por-usuario.md).
- **Sem migration na Fase 18**: a tabela `users` já tinha os campos; a coluna `devAccess` veio na migration aditiva da doc 20.
- **Google continua sendo o provedor**: a tela não cria senha nem token; apenas libera o e-mail. `googleConnected` reflete `googleId != null`, e `lastLoginAt` é formatado no fuso `APP_TIME_ZONE`.
- **UI**: item no menu + atalho em Configurações; SELLER/DEV não veem a tela (menu/rota/guarda) e o backend devolve 403 se tentarem a API.

### 4. Como testar / validar

**API (automatizado)**
```powershell
npx tsx tmp/team-test.ts   # 49 asserções
```
Cobre: 401 sem cookie, 403 para SELLER, listagem sem `googleId/passwordHash`, convite válido/inválido/duplicado, e-mail inativo, edição de nome/papel, ativar/desativar, 404, auto-papel, auto-desativação e isolamento entre lojas.

**UI (Chrome headless)**
```powershell
npx tsx tmp/auth-ui-tokens.ts        # tokens de ADMIN e SELLER
# Chrome com --remote-debugging-port=9447
node tmp/team-ui-check.mjs           # 18 verificações
```
Cobre: menu/tela para ADMIN, métricas, lista com ADMIN, modal de convite, convite pela UI, **modal compartilhável (copiar/WhatsApp/e-mail)**, e item oculto para SELLER. Screenshots em `tmp/team-*.png`.

**Manual**
1. Entre como ADMIN.
2. Abra **Equipe & Convites** (menu ou Configurações).
3. Clique **Convidar pessoa** → e-mail Gmail + papel → **Criar convite**.
4. Adicione o mesmo Gmail em **Google Auth Platform → Audience → Test users** (ou publique o app).
5. Envie o link do CRM; a pessoa clica em **Fazer Login com o Google**.
6. Teste **Editar**, **Desativar** (a sessão cai na hora) e **Ativar**.

**Produção (2026-12-02, deploy `13ab78e`)** — 12 asserções de API contra `https://crm-facil-ia.vercel.app`: ADMIN 200, anônimo 401, SELLER 403, convite 201, duplicado 409, PATCH de papel, desativação, `Origin` maliciosa 403; e 7 verificações de UI (menu/tela, lista com ADMIN, `Google vinculado`, 0 erros de console) com screenshot em `tmp/prod-team.png`. Banco restaurado com 3 usuários.

### 5. Pendências ou Próximos Passos
1. **Envio automático de e-mail de convite** (SMTP/Resend) — hoje o sistema gera a mensagem pronta para copiar/WhatsApp/e-mail (seção 6).
2. **Exclusão/anonimização** de usuário (LGPD) — hoje só desativa.
3. **Auditoria** de quem convidou/alterou quem (DevLog ou tabela de eventos).
4. **Múltiplas lojas por usuário** (membership) — o modelo continua 1 loja por usuário.
5. **Rate limit** e revogação de sessão por dispositivo (Onda 3).
6. Se o time crescer além de 100 test users, **publicar o app Google** (com `openid/email/profile` não há revisão de escopos).


---

### 6. Convite compartilhável (2026-12-02)

**Objetivo:** depois de criar o convite, gerar uma mensagem pronta com link/instruções e oferecer **copiar, WhatsApp e e-mail** — sem depender de provedor de e-mail.

**Arquivos:** `src/views/TeamView.tsx` (botão **Enviar convite** por linha, modal, `navigator.clipboard`, `wa.me` e `mailto:`), `tmp/team-ui-check.mjs` (18 verificações), este documento e `HANDOFF.md`.

**Decisões:**
- Mensagem gerada no cliente com `window.location.origin` (localhost em dev, Vercel em produção), nome e e-mail do convidado.
- **Sem token mágico**: o link é o app e a pessoa autentica com Google. Não cria sessão sem prova de identidade.
- `mailto:` abre o cliente de e-mail do admin com assunto/corpo prontos; `wa.me` abre o WhatsApp com o texto; **Copiar mensagem** usa a Clipboard API.
- Aviso explícito de **Test users** no modal (enquanto o app Google estiver em Testing).
- O modal abre automaticamente após criar o convite e também pelo botão **Enviar convite** em cada linha ativa.
- Sem backend novo e sem migration.

**Validação:** `tmp/team-ui-check.mjs` **18/18** (modal, WhatsApp, e-mail, instrução de login), `tsc -b`/`npm run build` verdes; screenshot `tmp/team-invite-share.png`.

**Produção (deploy `8be425c`)**: modal compartilhável validado em `https://crm-facil-ia.vercel.app` com a conta real da Thalita — 9 verificações (menu, botão “Enviar convite”, modal, Copiar/WhatsApp/e-mail, e-mail e URL de produção na mensagem) e screenshot `tmp/thalita-invite.png`.

**Pendências:** envio automático (Resend/SMTP) e, se desejado, link de aceite com token.