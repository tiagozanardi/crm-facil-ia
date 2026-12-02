import { Router } from 'express';
import { prisma } from '../db.js';
import { getRequestStore } from '../helpers/tenant.js';
import { formatLead, toClientStage, toPrismaStage } from '../helpers/mappers.js';
import { pauseAIForLead, resumeAIForLead, resumeExpiredPauses } from '../services/leadState.js';
import { clearLeadMemory, getLeadMemory } from '../services/leadMemory.js';

export const leadsRouter = Router();

const LEAD_INCLUDE = {
  conversation: { select: { lastMessage: true, lastMessageAt: true } },
} as const;

// GET /api/leads - Lista o pipeline com estágio, IA e última mensagem
leadsRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);

    // Pausas de 24h vencidas devolvem o atendimento para a IA automaticamente.
    await resumeExpiredPauses(store.id);

    const leads = await prisma.lead.findMany({
      where: { storeId: store.id },
      include: LEAD_INCLUDE,
      orderBy: { lastInteraction: 'desc' },
    });

    res.json(leads.map(formatLead));
  } catch (error: any) {
    console.error('Erro ao buscar leads:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar leads' });
  }
});

// PATCH /api/leads/:id/stage - Move o lead no funil
leadsRouter.patch('/:id/stage', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { id } = req.params;
    const { stage } = req.body ?? {};

    if (!stage || typeof stage !== 'string') {
      return res.status(400).json({ error: 'Campo "stage" é obrigatório.' });
    }

    const prismaStage = toPrismaStage(stage);

    const updated = await prisma.lead.update({
      where: { id, storeId: store.id },
      data: {
        stage: prismaStage,
        lastInteraction: new Date(),
      },
      include: LEAD_INCLUDE,
    });

    // Mantém a conversa sincronizada com o funil (sempre dentro da mesma loja).
    await prisma.conversation.updateMany({
      where: { leadId: id, storeId: store.id },
      data: { stage: prismaStage },
    });

    res.json(formatLead(updated));
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Lead não encontrado.' });
    }
    console.error('Erro ao atualizar estágio do lead:', error);
    res.status(500).json({ error: error?.message || 'Falha ao atualizar estágio' });
  }
});

// PATCH /api/leads/:id/ai-status - Pausa (intervenção humana) ou retoma a IA
leadsRouter.patch('/:id/ai-status', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { id } = req.params;
    const { status, hours } = req.body ?? {};

    if (status !== 'active' && status !== 'paused') {
      return res.status(400).json({ error: 'Campo "status" deve ser "active" ou "paused".' });
    }

    if (status === 'paused') {
      const pauseHours = Number(hours) > 0 ? Number(hours) : store.interventionPauseHours;
      await pauseAIForLead(store.id, id, pauseHours);
    } else {
      await resumeAIForLead(store.id, id);
    }

    const lead = await prisma.lead.findFirst({
      where: { id, storeId: store.id },
      include: LEAD_INCLUDE,
    });
    if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });

    res.json(formatLead(lead));
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ error: error.message });
    }
    console.error('Erro ao alterar status da IA:', error);
    res.status(500).json({ error: error?.message || 'Falha ao alterar status da IA' });
  }
});

// PATCH /api/leads/:id/urgency - Marca/desmarca lead como urgente
leadsRouter.patch('/:id/urgency', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { id } = req.params;
    const { urgent, urgentReason } = req.body ?? {};

    if (typeof urgent !== 'boolean') {
      return res.status(400).json({ error: 'Campo "urgent" deve ser booleano.' });
    }

    const updated = await prisma.lead.update({
      where: { id, storeId: store.id },
      data: {
        urgent,
        urgentReason: urgent ? urgentReason || null : null,
      },
      include: LEAD_INCLUDE,
    });

    res.json(formatLead(updated));
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Lead não encontrado.' });
    }
    console.error('Erro ao atualizar urgência do lead:', error);
    res.status(500).json({ error: error?.message || 'Falha ao atualizar urgência' });
  }
});

// GET /api/leads/:id/memory - Memória do lead (resumo rolante + fatos estruturados)
leadsRouter.get('/:id/memory', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const lead = await prisma.lead.findFirst({
      where: { id: req.params.id, storeId: store.id },
      select: { id: true, storeId: true },
    });
    if (!lead) {
      return res.status(404).json({ error: 'Lead não encontrado.' });
    }

    const memory = await getLeadMemory(lead.id);
    res.json({
      leadId: lead.id,
      summary: memory?.summary ?? null,
      facts: memory?.facts ?? {},
      lastSummarizedAt: memory?.lastSummarizedAt ?? null,
      updatedAt: memory?.updatedAt ?? null,
    });
  } catch (error: any) {
    console.error('Erro ao buscar memória do lead:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar memória do lead' });
  }
});

// DELETE /api/leads/:id/memory - "Esquece" o lead (reset manual / direito ao esquecimento)
leadsRouter.delete('/:id/memory', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const lead = await prisma.lead.findFirst({
      where: { id: req.params.id, storeId: store.id },
      select: { id: true, storeId: true },
    });
    if (!lead) {
      return res.status(404).json({ error: 'Lead não encontrado.' });
    }

    const deleted = await clearLeadMemory(lead.id);
    res.json({ success: true, leadId: lead.id, cleared: deleted > 0 });
  } catch (error: any) {
    console.error('Erro ao limpar memória do lead:', error);
    res.status(500).json({ error: error?.message || 'Falha ao limpar memória do lead' });
  }
});

// PATCH /api/leads/:id - Atualiza dados básicos do lead (nome, interesse, valor)
leadsRouter.patch('/:id', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { id } = req.params;
    const { name, phone, interest, estimatedValue, tags } = req.body ?? {};

    const data: Record<string, unknown> = {};
    if (name !== undefined) data.name = name;
    if (phone !== undefined) data.phone = phone;
    if (interest !== undefined) data.interest = interest;
    if (estimatedValue !== undefined) data.estimatedValue = Number(estimatedValue);
    if (tags !== undefined && Array.isArray(tags)) data.tags = tags;

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Nenhum campo válido informado.' });
    }

    const updated = await prisma.lead.update({
      where: { id, storeId: store.id },
      data,
      include: LEAD_INCLUDE,
    });

    res.json({ ...formatLead(updated), stage: toClientStage(updated.stage) });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Lead não encontrado.' });
    }
    console.error('Erro ao atualizar lead:', error);
    res.status(500).json({ error: error?.message || 'Falha ao atualizar lead' });
  }
});
