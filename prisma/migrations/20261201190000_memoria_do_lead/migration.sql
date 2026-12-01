-- Memória do lead (fatias 1 + 2 do plano de memória)
--
-- 1) `ai_configs.historyTokenBudget`: orçamento de tokens do histórico literal enviado ao
--    modelo. Substitui o corte fixo de 10 mensagens por um limite proporcional ao tamanho
--    (padrão 1800 tokens ≈ 7.200 caracteres).
-- 2) `ai_configs.memoryEnabled`: liga/desliga o resumo rolante + fatos no prompt (rollback
--    imediato sem deploy de código).
-- 3) `lead_memories`: uma linha por lead com `summary` (parágrafo rolante), `facts` (JSONB
--    com slots estruturados), `lastSummarizedMessageId`/`lastSummarizedAt` (idempotência).
--    ON DELETE CASCADE em loja e lead: apagar o lead apaga a memória (LGPD).
ALTER TABLE "ai_configs"
  ADD COLUMN "historyTokenBudget" INTEGER NOT NULL DEFAULT 1800,
  ADD COLUMN "memoryEnabled" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "lead_memories" (
  "id" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "leadId" TEXT NOT NULL,
  "summary" TEXT,
  "facts" JSONB NOT NULL DEFAULT '{}',
  "lastSummarizedMessageId" TEXT,
  "lastSummarizedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "lead_memories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "lead_memories_leadId_key" ON "lead_memories"("leadId");
CREATE INDEX "lead_memories_storeId_idx" ON "lead_memories"("storeId");

ALTER TABLE "lead_memories"
  ADD CONSTRAINT "lead_memories_storeId_fkey" FOREIGN KEY ("storeId")
  REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "lead_memories"
  ADD CONSTRAINT "lead_memories_leadId_fkey" FOREIGN KEY ("leadId")
  REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
