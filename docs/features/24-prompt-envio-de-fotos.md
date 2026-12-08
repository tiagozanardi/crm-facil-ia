# Prompt — Feature: envio de fotos ao passar orçamentos

> Copie o bloco abaixo e cole em um **chat novo** (de preferência um chat limpo, sem o contexto dos testes).

```text
Você é o agente de implementação do CRM Fácil IA (cliente piloto Malas SLZ), no repositório:
C:\Users\tiago\Documents\Projetos

Antes de qualquer coisa:
1. Leia AGENTS.md e HANDOFF.md.
2. Confirme o estado do git (main = origin/main) e o commit atual.
3. Leia docs/features/02-catalogo-de-produtos-e-estoque.md, docs/features/11-integracao-evolution-api.md e docs/database/dicionario-do-banco-de-dados.md.

# Objetivo
Implementar o envio de FOTOS de produtos no WhatsApp quando um orçamento/proposta é enviado.
Regra de negócio: se o produto tiver foto (Product.imageUrl), a foto deve ser enviada junto com o orçamento. Se não tiver foto, envia somente o texto (comportamento atual).

# Contexto atual (já validado)
- Catálogo: 15 produtos, todos com imageUrl em data URI base64 (JPEG) e estoque preenchido; a tela Catálogo já exibe as fotos.
- Chat: o modal "Selecionar Produto do Estoque" chama handleInsertProduct (src/views/ChatView.tsx) e apenas preenche o input com um texto formatado (nome, medidas, cores, preço/Pix). Não há envio de imagem.
- Evolution API v2.3.7, instância crm-malas-slz conectada ao 554898205773. O cliente atual (server/services/evolution.ts) só tem sendText.
- O webhook ignora mídia inbound (unsupported:imageMessage), mas MESSAGES_UPDATE casa status por externalId.
- Message (Prisma) tem text/status/externalId/error; NÃO tem campos de mídia.
- Produção na Vercel; Modo Teste ligado para 554896535640; maxDuration 60.
- Já existem: deliverOutboundMessage/markSent/markFailed (whatsappFlow.ts), rotas de conversas (conversations.ts), auto-resposta do Modo Teste e o chat.

# Escopo mínimo (MVP)
1. No chat, ao montar uma proposta de 1 produto e enviar:
   - enviar a mensagem de texto atual; e
   - enviar a foto do produto (Product.imageUrl) no WhatsApp, com legenda curta (nome + preço/Pix).
2. A foto deve aparecer no chat do CRM e chegar no WhatsApp do cliente.
3. Produto sem foto: enviar somente o texto, sem erro.
4. Se a proposta tiver mais de um produto (se o fluxo permitir), enviar uma foto por produto, na ordem, com limite de 3.
5. Falha no envio da foto NÃO pode derrubar o texto: marcar a mensagem de mídia como FAILED, gravar error e DevLog.
6. Status SENT/FAILED + externalId da mídia; ticks via MESSAGES_UPDATE quando possível.

# Fase 2 (só depois do MVP verde)
Quando a IA gerar uma resposta que esteja "passando orçamento" (produto + preço), anexar a foto do produto correspondente. Prefira uma solução determinística (detectar produto/preço no texto ou o backend saber o productId) a mudar o formato da resposta do modelo. Limitar a 1–3 fotos e não enviar em toda menção.

# O que inspecionar antes de codar
- server/services/evolution.ts (contrato sendText; criar sendMedia conforme v2.3.7)
- server/services/whatsappFlow.ts (deliverOutboundMessage, markSent/markFailed, echo, maybeAutoReplyToTestNumber)
- server/routes/conversations.ts (POST messages/ai-reply, payload, delivery)
- prisma/schema.prisma (Message) e docs/database/dicionario-do-banco-de-dados.md
- src/views/ChatView.tsx (handleInsertProduct, modal, bolhas, sendMessage)
- src/services/api.ts (sendMessage) e src/types/index.ts (ChatMessage)
- server/routes/products.ts (imageUrl)

# Requisitos técnicos
- Adicionar sendMedia no cliente Evolution com timeout, tratamento de erro, DevLog EVOLUTION_API e retorno de externalId.
- Verificar o contrato real da v2.3.7 (POST /message/sendMedia/{instance}) com uma imagem pequena ANTES de integrar; documentar o payload validado (campo media/base64/URL, mimetype, caption, mediatype).
- Persistir mídia: prefira uma migration aditiva em Message (ex.: mediaUrl String?, mediaType String?, ou attachment Json?) OU uma tabela MessageMedia; decida com o usuário. NÃO guardar base64 em text.
- A rota de envio deve aceitar productId(s) e devolver as mensagens criadas (texto + mídia) com status.
- A UI deve renderizar a imagem na bolha (com fallback /logo-malas-slz.jpg) e mostrar o status.
- Multi-tenant: storeId da sessão em todas as queries; não vazar imagem de outra loja.
- Limites: máx. 3 imagens por orçamento; validar tamanho; não bloquear o texto se a mídia falhar.
- Vercel: maxDuration 60; o envio de mídia extra soma latência. Evite N chamadas grandes no auto-reply; controle o número de imagens.

# Critérios de aceite
- [ ] No chat, selecionar um produto com foto e enviar a proposta: o cliente 5640 recebe o texto + a foto no WhatsApp.
- [ ] A foto aparece no chat do CRM com status (SENT/FAILED).
- [ ] Produto sem foto: só texto, sem erro.
- [ ] Falha de mídia: texto continua, mídia FAILED + error + DevLog.
- [ ] Proposta com 2–3 produtos: uma foto por produto, na ordem, sem duplicar.
- [ ] Nenhum AGENT duplicado/pausa indevida da IA por causa do fromMe da mídia.
- [ ] Teste E2E com Modo Teste (5640); produção validada após deploy.
- [ ] tsc -b, tsc -p tsconfig.server.json e npm run build verdes; migration aplicada com backup.

# Processo
1. Inspecione e escreva um plano curto (arquivos, migration, contrato sendMedia, UI) — NÃO implemente antes de eu aprovar.
2. Tire dúvidas: ordem texto/foto, legenda, limite, múltiplos produtos, auto-reply.
3. Implemente o MVP, teste com uma imagem pequena e com o Modo Teste.
4. Faça a fase 2 se o MVP estiver verde.
5. Atualize HANDOFF.md e docs/features; commit/push; valide a Vercel.

# Dúvidas para confirmar comigo
- A foto deve ir antes ou depois do texto? (sugestão: texto primeiro, depois a foto)
- Legenda: nome + preço/Pix? (sugestão: sim, curta)
- Limite de fotos por orçamento? (sugestão: 3)
- Quando o orçamento é da IA (não do humano), enviar foto em toda cotação ou só quando o cliente pedir? (sugestão: toda cotação de produto com foto, máx. 3)
- Se o produto tiver várias cores/SKUs, qual foto? (sugestão: a imagem do SKU selecionado)

# Cuidados
- O número de teste 554896535640 é o número de serviço com Uazapi; a Uazapi pode responder junto. Para testar o envio de mídia do CRM, valide o recebimento no aparelho e não confunda com respostas da Uazapi.
- O Modo Teste descarta contatos fora da allowlist; mantenha-o ligado durante o desenvolvimento.
- Não mexa no CTA/link VIP nem no orçamento do playbook nesta feature; são frentes separadas.
```
