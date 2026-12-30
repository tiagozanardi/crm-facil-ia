-- Regras de processo de atendimento (Opção B: aba "Regras de atendimento")
-- Diferente de AILearning (comunicação): gatilhos/ações de negócio avaliados pelo backend.

CREATE TYPE "ProcessRuleType" AS ENUM ('STOCK_ALTERNATIVES', 'DISCOUNT_POLICY', 'CAMPAIGN');

CREATE TABLE "ai_process_rules" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "type" "ProcessRuleType" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_process_rules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_process_rules_storeId_enabled_priority_idx"
    ON "ai_process_rules"("storeId", "enabled", "priority");

ALTER TABLE "ai_process_rules"
    ADD CONSTRAINT "ai_process_rules_storeId_fkey"
    FOREIGN KEY ("storeId") REFERENCES "stores"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
