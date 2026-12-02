-- Aprendizado da IA (fatias A e B do plano `16-aprendizado-com-feedback`)
--
-- 1) `ai_learnings`: playbook global da loja (regras, estilo, CTA, FAQ, correção e objeção).
--    Cada item carrega origem (`source`), status de revisão (`status`), `dedupeKey` para nunca
--    duplicar o mesmo ensinamento, métricas de uso e vínculo opcional com lead/mensagem/lote.
--    ON DELETE CASCADE na loja: apagar a loja apaga o playbook (LGPD).
--    ON DELETE SET NULL no lead: o aprendizado continua válido se o lead for apagado.
-- 2) `knowledge_imports`: lote de importação de conversa `.txt` (fatia C). A conversa bruta
--    NÃO é retida: apenas o hash do texto, as contagens e os aprendizados extraídos.
--
-- Migration aditiva: nenhuma coluna existente é alterada e nada é apagado.
CREATE TYPE "LearningKind" AS ENUM ('RULE', 'STYLE', 'CTA', 'FAQ', 'CORRECTION', 'OBJECTION');
CREATE TYPE "LearningSource" AS ENUM ('UPLOAD', 'FEEDBACK', 'MANUAL');
CREATE TYPE "LearningStatus" AS ENUM ('PENDING', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "ImportStatus" AS ENUM ('PARSING', 'REVIEW', 'APPLIED', 'FAILED');

CREATE TABLE "ai_learnings" (
  "id" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "kind" "LearningKind" NOT NULL,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "example" TEXT,
  "source" "LearningSource" NOT NULL,
  "status" "LearningStatus" NOT NULL DEFAULT 'PENDING',
  "dedupeKey" TEXT,
  "useCount" INTEGER NOT NULL DEFAULT 0,
  "lastUsedAt" TIMESTAMP(3),
  "sourceLeadId" TEXT,
  "sourceMessageId" TEXT,
  "importId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_learnings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_learnings_storeId_dedupeKey_key" ON "ai_learnings"("storeId", "dedupeKey");
CREATE INDEX "ai_learnings_storeId_status_kind_idx" ON "ai_learnings"("storeId", "status", "kind");
CREATE INDEX "ai_learnings_storeId_createdAt_idx" ON "ai_learnings"("storeId", "createdAt");

ALTER TABLE "ai_learnings"
  ADD CONSTRAINT "ai_learnings_storeId_fkey" FOREIGN KEY ("storeId")
  REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_learnings"
  ADD CONSTRAINT "ai_learnings_sourceLeadId_fkey" FOREIGN KEY ("sourceLeadId")
  REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "knowledge_imports" (
  "id" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "fileName" TEXT,
  "rawTextHash" TEXT,
  "ownerName" TEXT,
  "messagesParsed" INTEGER NOT NULL DEFAULT 0,
  "learningsCreated" INTEGER NOT NULL DEFAULT 0,
  "status" "ImportStatus" NOT NULL DEFAULT 'PARSING',
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "knowledge_imports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "knowledge_imports_storeId_createdAt_idx" ON "knowledge_imports"("storeId", "createdAt");

ALTER TABLE "knowledge_imports"
  ADD CONSTRAINT "knowledge_imports_storeId_fkey" FOREIGN KEY ("storeId")
  REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_learnings"
  ADD CONSTRAINT "ai_learnings_importId_fkey" FOREIGN KEY ("importId")
  REFERENCES "knowledge_imports"("id") ON DELETE SET NULL ON UPDATE CASCADE;
