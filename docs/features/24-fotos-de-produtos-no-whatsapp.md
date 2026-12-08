# Feature Handoff: Fotos de Produtos no WhatsApp
- **Data**: 2026-12-08
- **Agente / Plataforma**: DeepSeek Harness (root/lead)
- **Status**: ✅ **MVP + Fase 2 concluídos, validados localmente e em produção** (deploy `de9f2df`)

---

### 1. Objetivo da Feature

Quando o atendente monta uma proposta no chat (ou a IA passa um orçamento), o CRM envia
**o texto e a foto do produto pelo WhatsApp**. A foto também aparece no chat do CRM com o status
de entrega. Produto sem foto continua funcionando como antes: só texto.

Regras entregues:

- texto **primeiro**; fotos depois, na ordem dos produtos selecionados;
- no máximo **3 fotos** por orçamento;
- legenda curta: `Nome — R$ preço (Pix R$ preço)`;
- falha de uma foto vira `FAILED` + `error` + `DevLog`, **sem derrubar o texto** nem as fotos seguintes;
- produto sem foto: nenhuma mensagem de mídia e nenhum erro;
- os ticks do WhatsApp (`MESSAGES_UPDATE`) casam com a mídia pelo mesmo `Message.externalId`;
- o eco `fromMe` de `imageMessage` continua sendo ignorado pelo webhook (não cria `AGENT` duplicado
  nem pausa a IA).

---

### 2. Arquivos Criados ou Modificados

- `server/services/evolution.ts`: `sendMedia()` tipado para a v2.3.7, com timeout de 30 s, validação
  de data URI/base64/URL, limite de 8 MB, legenda de até 1024 caracteres, `DevLog EVOLUTION_API`
  (INFO/ERROR + latência, sem base64) e retorno de `externalId`.
- `server/services/productMedia.ts` (novo): caminho estável `/api/products/:id/image`, legenda curta,
  resolução do data URI/URL e limite `MAX_PROPOSAL_PHOTOS = 3`.
- `server/services/productPhotoBatch.ts` (novo): cria as `Message` de mídia, envia cada uma, atualiza
  conversa/lead no fim e devolve mensagens + deliveries. Reutilizado pelo chat e pela IA.
- `server/services/quotePhotos.ts` (novo): detecção **determinística** de cotação na resposta da IA
  (produto + `R$`), com preferência pelo SKU da cor citada e guarda contra cor inexistente.
- `server/services/whatsappFlow.ts`: `deliverOutboundMedia()` (nunca lança), `responseText` no
  `AutoReplyOutcome` e `tryAdoptOutboundEcho` inalterado.
- `server/routes/conversations.ts`: `POST /:leadId/messages` aceita `productIds` (até 3, só da loja da
  sessão, dedupe e ordem preservadas) e devolve `message` + `mediaMessages`; `POST /:leadId/ai-reply`
  anexa as fotos da cotação (até 3).
- `server/routes/products.ts`: `GET /api/products/:id/image` autenticado e escopado por `storeId`,
  servindo o JPEG do data URI com cache de 1 h.
- `server/routes/webhooks.ts`: no Modo Teste, depois da auto-resposta, anexa **1** foto quando a IA
  passa orçamento; campos `photosSent` no resumo/metadata/JSON.
- `server/helpers/mappers.ts`: `formatMessage` devolve `mediaUrl`, `mediaType`, `externalId` e `error`.
- `prisma/schema.prisma` + `prisma/migrations/20261208225000_media_mensagens/migration.sql`:
  `Message.mediaType String?` (aditiva; `mediaUrl` já existia).
- `src/types/index.ts`, `src/services/api.ts`, `src/context/CRMContext.tsx`: tipos e fluxo de envio
  com `productIds`, `mediaMessages` e `mediaDeliveries`, com append sem duplicar o que o polling trouxe.
- `src/views/ChatView.tsx`: modal multi-seleção (até 3), chip com as fotos que serão enviadas, bolha
  com imagem + legenda + ticks/erro, fallback `/logo-malas-slz.jpg` e `min-w-0` no painel direito
  (corrige o esticamento horizontal do chat).

---

### 3. Decisões Técnicas Tomadas

1. **Contrato real do `sendMedia` conferido antes de integrar** (instância `crm-malas-slz`, 2026-12-08):
   ```http
   POST /message/sendMedia/crm-malas-slz
   apikey: <EVOLUTION_API_KEY>

   { "number": "554896535640", "mediatype": "image", "mimetype": "image/jpeg",
     "caption": "...", "media": "<base64 puro, sem data:>" }
   ```
   Resposta **201** com `key.id` (`3EB0…`) e `messageType: "imageMessage"`. Latência medida: **~5,4 s**
   para uma foto de 16 KB. A documentação da v2.3.7 não deixa claro o campo `media`, então isso foi
   validado na API real antes de qualquer código de produção.
2. **Sem base64 no banco.** `Message.mediaUrl` guarda apenas `/api/products/:id/image`. O catálogo
   atual tem fotos de **21–353 KB em base64**; duplicar isso por mensagem faria o `GET /conversations`
   (polling de 5 s) baixar megabytes. O endpoint de imagem exige sessão e valida `storeId`, então não
   vaza foto de outra loja.
3. **Texto primeiro, fotos depois.** Mantém o comportamento atual e a leitura da proposta antes das
   imagens. No banco, as fotos ganham `createdAt` incremental para preservar a ordem.
4. **Falha isolada.** `deliverOutboundMessage` e `deliverOutboundMedia` nunca lançam. A foto que falhar
   fica `FAILED` + `error` + `DevLog` (`CRM_WEBHOOK` e `EVOLUTION_API`); o texto e as demais fotos seguem.
5. **Fase 2 determinística.** Não mudamos o formato da resposta do modelo. O backend procura
   produtos citados **e** um valor `R$`; menção sem preço não anexa foto. Nomes repetidos por cor são
   agrupados e a cor citada perto do produto escolhe o SKU; se a cor não existe naquele modelo
   (ex.: “Holanda azul”), nenhuma foto errada é enviada. Limite: **3 no chat manual, 1 no auto-reply**.
6. **Latência/Vercel.** `maxDuration: 60` já existia. Texto + 3 fotos levou **~40 s** no teste local;
   IA + texto + 1 foto no auto-reply levou **~41 s**. Por isso a auto-resposta fica limitada a 1 foto.

---

### 4. Como Testar / Validar

**Pré-requisitos**: `.env` com Evolution e `EVOLUTION_ENABLED=true`, backend em 3001 e Vite em 3000.

1. Abra o chat e clique em **Enviar Produto / Estoque**.
2. Marque de 1 a 3 produtos e clique em **Inserir proposta (N)**. O texto é preenchido e os chips
   “N foto(s) serão enviadas” aparecem acima do campo.
3. Clique em enviar. O texto sai primeiro; depois as fotos, na ordem. No celular do cliente devem
   chegar o texto e as imagens com a legenda curta.
4. No CRM, a bolha da foto mostra a imagem, a legenda e o tick (`SENT`/`DELIVERED`/`READ`). Em falha,
   aparece `FAILED` com o motivo.
5. Produto sem foto (ou com imagem inválida) deve gerar **só texto**, sem mensagem de mídia.
6. Para a Fase 2, peça um orçamento de um produto com preço (“Quanto custa a GrandBag no Pix?”). A
   resposta da IA deve vir seguida de **uma foto** no auto-reply (ou até 3 no botão “Responder com IA”).

**Testes executados (2026-12-08)**

- `tmp/fotos-e2e.ts`: **26/26** — 3 fotos reais (SENT + externalId, ordem e legenda), produto sem foto,
  falha isolada de mídia (FAILED + error + DevLog), endpoint de imagem (200 com sessão, 401 sem),
  hidratação no GET e nenhum `AGENT` duplicado pelo eco da mídia.
- `tmp/fase2-e2e.ts`: **10/10** — IA real gerou cotação de GrandBag + Holanda laranja e anexou 2 fotos.
- `tmp/fase2-webhook-e2e.ts`: **11/11** — webhook do Modo Teste → IA → texto → **1** foto
  (`photosSent: 1`), sem pausa indevida.
- `tmp/quote-photos-test.ts`: **5/5** — produto + preço, menção sem preço, preço sem produto, cor
  existente, cor inexistente e 3 modelos.
- `tmp/fotos-ui-check.ts`: **13/13** no Chrome headless — bolha com imagem, ticks, modal 3/3, chips,
  envio pela UI e hidratação; screenshots `tmp/fotos-chat-desktop.png`, `tmp/fotos-modal-desktop.png`,
  `tmp/fotos-proposta-desktop.png` e `tmp/fotos-chat-mobile.png`.
- `tsc -b`, `tsc -p tsconfig.server.json` e `npm run build` verdes (bundle `index-BHTA59PM.js`).
- Migration `20261208225000_media_mensagens` aplicada com backup lógico prévio
  `tmp/backup-pre-fotos-whatsapp-2026-12-08T22-48-44-782Z.json` (50 leads, 447 mensagens, 15 produtos).
- Banco restaurado após cada teste (mensagens/produtos/DevLogs de fixture removidos).
- **Produção (Vercel, deploy `de9f2df`)**: `tmp/prod-fotos-check.ts` **10/10** — `/api/health` 200,
  imagem 200 com sessão/401 sem, texto + 1 foto reais em **9,3 s** (`SENT` + `externalId`) e limpeza do
  banco de produção confirmada.

---

### 5. Pendências ou Próximos Passos

- **Deploy/validação na Vercel concluídos** (deploy `de9f2df`): rota de imagem 200/401, envio real
  10/10 e banco limpo.
- O cabeçalho global ainda tem um overflow horizontal pré-existente em 390 px (badge de urgência +
  avatar + sair). O chat em si já não estica; corrigir o Header é uma frente separada.
- 3 fotos + texto ficaram em ~40 s no teste local (1 foto + texto em produção levou 9,3 s). Se a Vercel
  estourar em cold start com 3 fotos, o próximo passo é mover o envio para uma fila/background ou
  reduzir o limite para 2 no chat manual.
- As fotos usam a imagem **atual** do produto (não um snapshot): trocar a foto no catálogo muda o
  histórico; excluir o produto faz o chat cair no fallback `/logo-malas-slz.jpg`.
- A detecção da Fase 2 é heurística: nomes muito genéricos ou cores não cadastradas podem não anexar
  foto (comportamento seguro: não manda foto errada). Não cobre áudio/vídeo/documento.
- O `fromMe` de mídia continua caindo em `unsupported:imageMessage` antes de `recordAgentMessage`;
  se um dia o webhook passar a gravar mídia inbound, essa regra precisa ser revisitada.
