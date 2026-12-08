-- Resoluções manuais de conflitos da base de conhecimento.
CREATE TABLE "learning_conflict_resolutions" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "conflictKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'resolved',
    "resolution" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learning_conflict_resolutions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "learning_conflict_resolutions_storeId_conflictKey_key"
    ON "learning_conflict_resolutions"("storeId", "conflictKey");

CREATE INDEX "learning_conflict_resolutions_storeId_status_idx"
    ON "learning_conflict_resolutions"("storeId", "status");

ALTER TABLE "learning_conflict_resolutions"
    ADD CONSTRAINT "learning_conflict_resolutions_storeId_fkey"
    FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
