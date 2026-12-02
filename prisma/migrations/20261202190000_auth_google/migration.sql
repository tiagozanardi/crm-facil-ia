-- Autenticacao com Google (Fase 17)
--
-- Adiciona os dados do perfil Google ao usuario convidado:
--  - googleId:    `sub` do ID token (unique; NULL permitido para varios usuarios ainda nao logados)
--  - avatarUrl:   foto do perfil Google
--  - lastLoginAt: ultimo login bem-sucedido
--
-- Migration aditiva: nenhuma coluna existente e alterada nem apagada.
-- `passwordHash` permanece para o futuro (login local/MFA).
ALTER TABLE "users"
  ADD COLUMN "googleId" TEXT,
  ADD COLUMN "avatarUrl" TEXT,
  ADD COLUMN "lastLoginAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "users_googleId_key" ON "users"("googleId");
