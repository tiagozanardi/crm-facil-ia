# Feature Handoff: Acesso à Área Dev por usuário
- **Data**: 2026-12-02
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ **Concluído**

### 1. Objetivo da Feature
Separar “**ADMIN total**” de “**ADMIN sem logs técnicos**”. Caso real: o dono técnico (`tiago.h.zanardi@gmail.com`) mantém acesso à Área Dev; a dona da loja (`slzmalas.23@gmail.com`) administra conta, configurações, equipe, WhatsApp e playbook, mas **não vê logs/diagnóstico de desenvolvedor**.

Antes, todo `ADMIN` via `/api/dev-logs` e o botão “Dev”. Agora:
- `DEV` sempre tem acesso à Área Dev (por papel).
- `ADMIN` só tem com `users.devAccess = true`.
- `SELLER` continua sem acesso (403 `FORBIDDEN_ROLE`).
- ADMIN sem a flag recebe **403 `FORBIDDEN_DEV_ACCESS`** na API e não vê o botão/menu/tela.

### 2. Arquivos criados ou modificados
- `prisma/schema.prisma`: `User.devAccess Boolean @default(false)`.
- `prisma/migrations/20261202235000_dev_access/migration.sql` (**novo**): `ALTER TABLE users ADD COLUMN devAccess ... DEFAULT false`.
- `server/auth/middleware.ts`: `AuthUser.devAccess`; select do usuário; novo `requireDevAccess` (DEV sempre; ADMIN só com flag).
- `server/routes/devLogs.ts`: usa `requireDevAccess` em vez de `requireRole(ADMIN, DEV)`.
- `server/routes/auth.ts`: `/me` e login devolvem `devAccess`.
- `server/routes/users.ts`: lista devolve `devAccess`; convite/edição aceitam a flag com travas (só quem tem pode conceder/revogar; ninguém muda a própria; ao deixar de ser ADMIN, vira `false`).
- `prisma/seed-auth.ts`: ADMIN principal (`tiago.h.zanardi@gmail.com`) recebe `devAccess: true`.
- `src/types/index.ts`: `AuthUser.devAccess` e `TeamUser.devAccess`.
- `src/auth/AuthContext.tsx`: `canDev = DEV || (ADMIN && devAccess)`.
- `src/services/api.ts`: `inviteTeamUser`/`updateTeamUser` aceitam `devAccess`.
- `src/views/TeamView.tsx`: badge **Logs Dev**, checkbox no convite/edição (só para quem tem a flag), avisos.
- `docs/features/20-acesso-dev-por-usuario.md` (**novo**), `docs/features/17-autenticacao-google.md`, `docs/features/18-gestao-de-usuarios-e-convites.md`, dicionário e `HANDOFF.md`.

### 3. Decisões técnicas tomadas
- **Flag em vez de papel novo**: evita mais um valor no enum `Role` e mantém `ADMIN` como “acesso administrativo”. A flag só é considerada para `ADMIN`; `DEV` tem acesso por definição e `SELLER` nunca.
- **Default `false`**: todo ADMIN criado sem a flag (ex.: convite pela dona) já nasce sem logs. O seed do dono técnico liga explicitamente.
- **Travas**:
  - só ADMIN com `devAccess` pode **conceder ou revogar** a flag (dono da loja não mexe nela);
  - ninguém altera a **própria** flag (`CANNOT_CHANGE_OWN_DEV_ACCESS`);
  - ao rebaixar de ADMIN para SELLER/DEV, a flag é zerada;
  - `requireDevAccess` devolve `FORBIDDEN_ROLE` para SELLER e `FORBIDDEN_DEV_ACCESS` para ADMIN sem flag.
- **Defesa em profundidade**: o backend nega; o frontend esconde o botão Dev, o item de menu, a rota e não carrega `/api/dev-logs` para quem não tem (`CRMContext` usa `canDev`).
- **UI**: o checkbox “Acesso aos logs de desenvolvedor” só aparece para quem tem a flag e para convidados com papel `ADMIN`; a lista mostra o selo **Logs Dev**.
- **Sem mudança de autenticação**: continua Google + cookie; a flag é recarregada do banco a cada request, então revogar vale na hora.

### 4. Como testar / validar
**API**
```powershell
npx tsx tmp/auth-test.ts   # 73 asserções (inclui ADMIN sem devAccess → 403)
npx tsx tmp/team-test.ts   # 49 asserções (inclui concessão/revogação e auto-bloqueio)
```

**UI (Chrome headless)**
```powershell
npx tsx tmp/auth-ui-tokens.ts
$env:CDP_BASE="http://127.0.0.1:9447"; node tmp/auth-ui-check.mjs   # 26 verificações
```
Cobre: ADMIN principal vê Dev; SELLER não vê; **ADMIN sem devAccess** vê Configurações/Equipe/Aprendizados, mas **não** vê “Área Dev” nem o botão “Dev”.

**Manual**
1. Entre como `tiago.h.zanardi@gmail.com` → **Equipe & Convites** → Editar a dona → desmarque “Acesso aos logs de desenvolvedor”.
2. Entre como a dona → confira Configurações/Equipe/WhatsApp/Playbook; confirme que **não** existe “Área Dev” nem botão “Dev”.
3. Tente `GET /api/dev-logs` com a sessão dela → **403 `FORBIDDEN_DEV_ACCESS`**.
4. Entre com o dono técnico → Área Dev normal.

**Produção (2026-12-02, deploy `2970e0d`)** — 11 asserções de API: dona `/auth/me` 200 `devAccess=false` e ADMIN; dono técnico `devAccess=true`; dona `/api/dev-logs` **403 `FORBIDDEN_DEV_ACCESS`**; dono 200; dona lê leads, gerencia equipe e configurações; dona não altera `devAccess` (403). UI: 6 verificações com a dona em `https://crm-facil-ia.vercel.app` (Configurações/Equipe/Aprendizados visíveis; Área Dev e botão Dev ocultos; 0 erros de console) — screenshot `tmp/prod-owner.png`.

### 5. Pendências ou Próximos Passos
1. **Auditoria** de quem concedeu/revogou `devAccess` (DevLog ou tabela de eventos).
2. Avaliar renomear o papel `DEV` para “Suporte técnico” na UI, se necessário.
3. Se a loja tiver mais de um ADMIN técnico, usar a própria tela para ligar a flag em cada um.
4. Rate limit/revoção de sessão por dispositivo continuam na Onda 3.
