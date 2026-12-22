import { Router } from 'express';
import { MessageSender, MessageStatus, type Product } from '@prisma/client';
import { prisma } from '../db.js';
import { getRequestStore } from '../helpers/tenant.js';
import {
  formatMessage,
  formatPausedUntil,
  formatTime,
  toClientAiStatus,
  toClientSender,
  toClientStage,
  toPrismaSender,
} from '../helpers/mappers.js';
import {
  ensureConversationForLead,
  pauseAIForLead,
  resumeExpiredPauses,
} from '../services/leadState.js';
import { isEvolutionEnabled } from '../services/evolution.js';
import { deliverOutboundMessage, type OutboundDelivery } from '../services/whatsappFlow.js';
import { getProductMedia, MAX_PROPOSAL_PHOTOS } from '../services/productMedia.js';
import { sendProductPhotoBatch } from '../services/productPhotoBatch.js';
import { findQuotedProductsForPhotos } from '../services/quotePhotos.js';
import { splitHumanMessages } from '../services/humanize.js';
import { clientAskedForPhoto, filterUnsentQuotedProducts } from '../services/photoDedupe.js';
import {
  assertApiKeyConfigured,
  generateAIReply,
  MissingApiKeyError,
} from '../services/ai.js';

export const conversationsRouter = Router();

type ConversationWithMessages = {
  id: string;
  leadId: string;
  phone: string;
  leadName: string;
  stage: Parameters<typeof toClientStage>[0];
  aiStatus: Parameters<typeof toClientAiStatus>[0];
  pausedUntil: Date | null;
  lastMessage: string | null;
  lastMessageAt: Date;
  messages: Array<{
    id: string;
    sender: MessageSender;
    text: string;
    status: MessageStatus;
    createdAt: Date;
    read: boolean;
    isLearned: boolean;
    mediaUrl: string | null;
    mediaType: string | null;
    externalId: string | null;
    error: string | null;
  }>;
};

function formatConversation(conversation: ConversationWithMessages) {
  return {
    id: conversation.id,
    leadId: conversation.leadId,
    phone: conversation.phone,
    leadName: conversation.leadName,
    stage: toClientStage(conversation.stage),
    aiStatus: toClientAiStatus(conversation.aiStatus) === 'active' ? 'active' : 'paused',
    pausedUntil: formatPausedUntil(conversation.pausedUntil),
    lastMessage: conversation.lastMessage || '',
    lastTime: formatTime(conversation.lastMessageAt),
    messages: conversation.messages.map(formatMessage),
  };
}

// GET /api/conversations - Lista todas as conversas da loja com o histórico
conversationsRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);

    // Pausas de 24h vencidas devolvem o atendimento para a IA automaticamente.
    await resumeExpiredPauses(store.id);

    // Garante que todo lead tenha uma conversa (o seed só cria para alguns).
    const leadsWithoutConversation = await prisma.lead.findMany({
      where: { storeId: store.id, conversation: null },
      select: { id: true },
    });
    for (const lead of leadsWithoutConversation) {
      await ensureConversationForLead(store.id, lead.id);
    }

    const conversations = await prisma.conversation.findMany({
      where: { storeId: store.id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
      orderBy: { lastMessageAt: 'desc' },
    });

    res.json(conversations.map(formatConversation));
  } catch (error: any) {
    console.error('Erro ao buscar conversas:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar conversas' });
  }
});

// GET /api/conversations/:leadId - Conversa de um lead específico
conversationsRouter.get('/:leadId', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const conversation = await ensureConversationForLead(store.id, req.params.leadId);
    const withMessages = await prisma.conversation.findFirst({
      where: { id: conversation.id, storeId: store.id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!withMessages) {
      return res.status(404).json({ error: 'Conversa não encontrada.' });
    }

    res.json(formatConversation(withMessages));
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ error: error.message });
    }
    console.error('Erro ao buscar conversa:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar conversa' });
  }
});

// POST /api/conversations/:leadId/messages - Grava mensagem (cliente, IA ou atendente)
// S4: com EVOLUTION_ENABLED=true e número disponível, a mensagem do atendente/IA é enviada
// pelo WhatsApp. A `Message` nasce PENDING e vira SENT (+ externalId) ou FAILED (+ error).
// Fotos (MVP): `productIds` (até 3, mesma loja) envia o texto e depois uma foto por produto,
// com legenda curta. Falha de uma foto vira FAILED + error + DevLog e NÃO derruba o texto.
conversationsRouter.post('/:leadId/messages', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { leadId } = req.params;
    const { text, sender = 'agent', productIds } = req.body ?? {};

    if (!text || typeof text !== 'string' || text.trim() === '') {
      return res.status(400).json({ error: 'Campo "text" é obrigatório.' });
    }

    const prismaSender = toPrismaSender(sender);
    const cleanText = text.trim();
    const now = new Date();

    // Valida a proposta de fotos ANTES de gravar qualquer coisa (evita texto órfão em erro 400).
    let proposalProducts: Product[] = [];
    if (prismaSender !== MessageSender.CLIENT && productIds !== undefined) {
      if (!Array.isArray(productIds) || productIds.some((id) => typeof id !== 'string')) {
        return res.status(400).json({ error: 'Campo "productIds" deve ser uma lista de IDs.' });
      }

      const requested = [
        ...new Set(
          (productIds as string[]).map((id) => id.trim()).filter((id) => id.length > 0),
        ),
      ];
      if (requested.length > MAX_PROPOSAL_PHOTOS) {
        return res.status(400).json({
          error: `Uma proposta pode ter no máximo ${MAX_PROPOSAL_PHOTOS} fotos de produtos.`,
        });
      }

      if (requested.length > 0) {
        const found = await prisma.product.findMany({
          where: { id: { in: requested }, storeId: store.id },
        });
        const byId = new Map(found.map((product) => [product.id, product]));
        if (requested.some((id) => !byId.has(id))) {
          return res.status(400).json({ error: 'Produto não encontrado no catálogo desta loja.' });
        }
        // Produto sem foto continua na proposta (só texto), sem erro.
        proposalProducts = requested
          .map((id) => byId.get(id))
          .filter((product): product is Product => Boolean(product))
          .filter((product) => getProductMedia(product) !== null);
      }
    }

    const conversation = await ensureConversationForLead(store.id, leadId);

    const [lead, instance] = await Promise.all([
      prisma.lead.findFirst({ where: { id: leadId, storeId: store.id }, select: { phoneE164: true } }),
      prisma.whatsAppInstance.findUnique({ where: { storeId: store.id } }),
    ]);

    // Mensagem de cliente é registro interno (o cliente não fala pelo CRM): nunca envia.
    const willTrySend =
      prismaSender !== MessageSender.CLIENT && isEvolutionEnabled() && Boolean(lead?.phoneE164);

    const created = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        sender: prismaSender,
        text: cleanText,
        read: prismaSender !== MessageSender.CLIENT,
        delivered: !willTrySend,
        ...(willTrySend ? { status: MessageStatus.PENDING } : {}),
      },
    });

    await prisma.conversation.update({
      where: { id: conversation.id, storeId: store.id },
      data: { lastMessage: cleanText, lastMessageAt: now },
    });

    if (prismaSender === MessageSender.CLIENT) {
      await prisma.lead.update({
        where: { id: leadId, storeId: store.id },
        data: { lastInteraction: now, unreadCount: { increment: 1 } },
      });
    } else {
      await prisma.lead.update({
        where: { id: leadId, storeId: store.id },
        data: { lastInteraction: now },
      });
    }

    // Regra de ouro do produto: humano respondeu → IA pausa automaticamente.
    let aiPaused = false;
    if (prismaSender === MessageSender.AGENT) {
      await pauseAIForLead(store.id, leadId, store.interventionPauseHours);
      aiPaused = true;

      // Registro técnico para a Área Dev (intervenção humana detectada).
      prisma.devLog
        .create({
          data: {
            storeId: store.id,
            level: 'INFO',
            service: 'CRM_WEBHOOK',
            message: `Intervenção humana: atendente respondeu ${conversation.leadName}. IA pausada por ${store.interventionPauseHours}h.`,
            metadata: { leadId, conversationId: conversation.id },
          },
        })
        .catch(() => {});
    }

    // Envio real (S4). Sem a flag, nada muda no comportamento de demonstração.
    let delivery: OutboundDelivery | undefined;
    if (willTrySend) {
      delivery = await deliverOutboundMessage({
        storeId: store.id,
        instance,
        messageId: created.id,
        phoneE164: lead?.phoneE164 ?? null,
        text: cleanText,
        source: prismaSender === MessageSender.AI ? 'Chat do lead (IA)' : 'Chat do lead',
      });
    } else if (isEvolutionEnabled() && prismaSender !== MessageSender.CLIENT) {
      // Flag ligada, mas sem número E.164 no lead: registra o motivo em vez de "fingir" envio.
      delivery = { attempted: false, status: 'SKIPPED', reason: 'no-phone' };
    }

    // Fotos da proposta, na ordem escolhida, depois do texto. Cada uma é independente: o que
    // falhar fica FAILED com `error`, mas as seguintes e o texto continuam válidos.
    const photoBatch = await sendProductPhotoBatch({
      storeId: store.id,
      conversationId: conversation.id,
      leadId,
      phoneE164: lead?.phoneE164 ?? null,
      instance,
      products: proposalProducts,
      sender: prismaSender,
      source:
        prismaSender === MessageSender.AI
          ? 'Chat do lead (IA) · foto do produto'
          : 'Chat do lead · foto do produto',
      maxPhotos: MAX_PROPOSAL_PHOTOS,
      // Se o texto já confirmou a conexão ao vivo, não repetimos a checagem em cada foto.
      verifiedConnection: delivery?.attempted === true,
    });
    const mediaMessages = photoBatch.messages.map(formatMessage);
    const mediaDeliveries = photoBatch.deliveries;

    const stored = await prisma.message.findUnique({ where: { id: created.id } });

    res.status(201).json({
      message: formatMessage(stored ?? created),
      mediaMessages,
      aiPaused,
      sender: toClientSender((stored ?? created).sender),
      ...(delivery ? { delivery } : {}),
      ...(mediaDeliveries.length > 0 ? { mediaDeliveries } : {}),
    });
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ error: error.message });
    }
    console.error('Erro ao gravar mensagem:', error);
    res.status(500).json({ error: error?.message || 'Falha ao gravar mensagem' });
  }
});

// POST /api/conversations/:leadId/ai-reply - Gera e grava a resposta da IA
// Corpo opcional: { message } — se ausente, responde a última mensagem do cliente.
//                { persist: false } — só devolve o texto (sugestão), sem gravar.
conversationsRouter.post('/:leadId/ai-reply', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { leadId } = req.params;
    const { message: overrideMessage, persist = true } = req.body ?? {};

    assertApiKeyConfigured();

    const conversation = await ensureConversationForLead(store.id, leadId);
    const recentMessages = await prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'desc' },
      take: 14,
    });
    const ordered = recentMessages.reverse();

    const lastClientMessage = [...ordered]
      .reverse()
      .find((m) => m.sender === MessageSender.CLIENT);

    const userMessage =
      typeof overrideMessage === 'string' && overrideMessage.trim() !== ''
        ? overrideMessage.trim()
        : lastClientMessage?.text;

    if (!userMessage) {
      return res.status(400).json({
        error: 'Nenhuma mensagem do cliente para responder. Escreva a pergunta do cliente no campo "message".',
      });
    }

    // Histórico multi-turno: tudo, menos a mensagem que será enviada como "user".
    const historySource =
      typeof overrideMessage === 'string' && overrideMessage.trim() !== ''
        ? ordered
        : ordered.filter((m) => m.id !== lastClientMessage?.id);

    const history = historySource.map((m) => ({
      role: (m.sender === MessageSender.CLIENT ? 'user' : 'assistant') as
        | 'user'
        | 'assistant',
      content: m.text,
    }));

    const result = await generateAIReply({
      storeId: store.id,
      userMessage,
      history,
      source: 'Chat do lead',
      leadId,
      conversationId: conversation.id,
    });

    if (!result.response) {
      return res.status(502).json({ error: 'A IA não retornou nenhuma resposta.' });
    }

    // Modo sugestão: devolve o texto sem gravar (usado quando a IA está pausada
    // e o atendente quer apenas revisar uma sugestão antes de enviar).
    if (persist === false) {
      return res.json({
        response: result.response,
        persisted: false,
        model: result.model,
        tokensUsed: result.tokensUsed,
        latencyMs: result.latencyMs,
      });
    }

    // S4: a resposta da IA também é enviada pelo WhatsApp quando o envio está ligado.
    const [lead, instance] = await Promise.all([
      prisma.lead.findFirst({ where: { id: leadId, storeId: store.id }, select: { phoneE164: true } }),
      prisma.whatsAppInstance.findUnique({ where: { storeId: store.id } }),
    ]);
    const willTrySend = isEvolutionEnabled() && Boolean(lead?.phoneE164);

    const parts = splitHumanMessages(result.response);
    const now = new Date();
    const createdMessages = [];
    const deliveries: OutboundDelivery[] = [];

    for (const part of parts) {
      const created = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          sender: MessageSender.AI,
          text: part,
          read: true,
          delivered: !willTrySend,
          ...(willTrySend ? { status: MessageStatus.PENDING } : {}),
        },
      });
      createdMessages.push(created);

      if (willTrySend) {
        deliveries.push(
          await deliverOutboundMessage({
            storeId: store.id,
            instance,
            messageId: created.id,
            phoneE164: lead?.phoneE164 ?? null,
            text: part,
            source: 'Resposta da IA no chat',
          }),
        );
      }
    }

    const firstCreated = createdMessages[0];
    const lastPart = parts[parts.length - 1] ?? result.response;

    await prisma.conversation.update({
      where: { id: conversation.id, storeId: store.id },
      data: { lastMessage: lastPart, lastMessageAt: now },
    });
    await prisma.lead.update({
      where: { id: leadId, storeId: store.id },
      data: { lastInteraction: now },
    });

    let delivery: OutboundDelivery | undefined;
    if (willTrySend) {
      delivery = deliveries[0];
    } else if (isEvolutionEnabled()) {
      delivery = { attempted: false, status: 'SKIPPED', reason: 'no-phone' };
    }

    // Fase 2: se a resposta está passando orçamento (produto + R$), anexa a foto do SKU citado.
    // Determinístico e limitado a 3; menção sem preço não envia foto.
    const quotedProducts = await findQuotedProductsForPhotos(
      store.id,
      result.response,
      MAX_PROPOSAL_PHOTOS,
    );
    const quotedToSend = clientAskedForPhoto(userMessage)
      ? quotedProducts
      : await filterUnsentQuotedProducts(conversation.id, quotedProducts);
    const photoBatch =
      quotedToSend.length > 0
        ? await sendProductPhotoBatch({
            storeId: store.id,
            conversationId: conversation.id,
            leadId,
            phoneE164: lead?.phoneE164 ?? null,
            instance,
            products: quotedToSend,
            sender: MessageSender.AI,
            source: 'Resposta da IA no chat · cotação',
            maxPhotos: MAX_PROPOSAL_PHOTOS,
            verifiedConnection: delivery?.attempted === true,
          })
        : { messages: [], deliveries: [] };

    const stored = await prisma.message.findUnique({ where: { id: firstCreated.id } });

    res.status(201).json({
      response: result.response,
      persisted: true,
      message: formatMessage(stored ?? firstCreated),
      messages: createdMessages.map(formatMessage),
      mediaMessages: photoBatch.messages.map(formatMessage),
      model: result.model,
      tokensUsed: result.tokensUsed,
      latencyMs: result.latencyMs,
      ...(delivery ? { delivery } : {}),
      ...(photoBatch.deliveries.length > 0 ? { mediaDeliveries: photoBatch.deliveries } : {}),
    });
  } catch (error: any) {
    if (error instanceof MissingApiKeyError) {
      return res.status(503).json({ error: error.message });
    }
    if (error?.statusCode === 404) {
      return res.status(404).json({ error: error.message });
    }
    if (error?.message === 'Loja não encontrada no banco de dados.') {
      return res.status(503).json({ error: error.message });
    }

    console.error('Erro ao gerar resposta da IA para o chat:', error);
    return res.status(502).json({
      error: 'Falha ao gerar resposta da IA. Verifique a chave OPENAI_API_KEY no .env.',
      details: error?.message,
    });
  }
});
