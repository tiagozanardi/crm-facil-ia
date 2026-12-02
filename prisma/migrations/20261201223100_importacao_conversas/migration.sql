-- Importação de conversas (fatia C do plano `16-aprendizado-com-feedback`)
--
-- O lote de importação passa a aceitar **vários arquivos** (N conversas), com a lista de
-- arquivos e os nomes tratados como "loja" em cada um. Também registra quantas conversas
-- entraram e quantas mensagens foram ignoradas pelo limite de segurança.
--
-- A conversa bruta continua NÃO sendo retida (LGPD): apenas hash, contagens e os
-- aprendizados extraídos em `ai_learnings`.
--
-- Migration aditiva: nenhuma coluna existente é alterada nem apagada.
ALTER TABLE "knowledge_imports"
  ADD COLUMN "fileNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "ownerNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "conversationsParsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "messagesIgnored" INTEGER NOT NULL DEFAULT 0;
