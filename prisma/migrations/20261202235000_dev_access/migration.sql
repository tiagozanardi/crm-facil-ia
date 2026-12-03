-- Flag de acesso a logs de desenvolvedor (Fase 19)
--
-- ADMIN com devAccess = true: acesso total, incluindo /api/dev-logs e o diagnóstico por IA.
-- ADMIN com devAccess = false: acesso total, exceto a Área Dev (uso típico: dono da loja).
-- O papel DEV continua com acesso por definição de papel.
--
-- Migration aditiva: coluna nova com default false; nenhum dado existente é alterado.
ALTER TABLE "users" ADD COLUMN "devAccess" BOOLEAN NOT NULL DEFAULT false;
