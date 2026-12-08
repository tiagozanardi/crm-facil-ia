-- Feature: envio de fotos de produtos no WhatsApp (MVP)
-- Aditiva e reversível: nenhuma coluna existente muda de tipo ou nulidade.
ALTER TABLE "messages" ADD COLUMN "mediaType" TEXT;
