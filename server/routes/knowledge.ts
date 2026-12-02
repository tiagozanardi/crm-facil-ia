import { Router } from 'express';
import { KnowledgeSource, Role } from '@prisma/client';
import { prisma } from '../db.js';
import { getRequestStore } from '../helpers/tenant.js';
import { requireRole } from '../auth/middleware.js';
import { APP_TIME_ZONE } from '../helpers/mappers.js';

export const knowledgeRouter = Router();

function formatKnowledge(item: {
  id: string;
  question: string;
  answer: string;
  source: KnowledgeSource;
  createdAt: Date;
}) {
  return {
    id: item.id,
    question: item.question,
    answer: item.answer,
    source: item.source === KnowledgeSource.MANUAL ? 'manual' : 'humano_chat',
    createdAt: item.createdAt.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: APP_TIME_ZONE,
    }),
  };
}

// GET /api/knowledge - Base de conhecimento (RAG) da loja
knowledgeRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const items = await prisma.aIKnowledge.findMany({
      where: { storeId: store.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    res.json(items.map(formatKnowledge));
  } catch (error: any) {
    console.error('Erro ao buscar base de conhecimento:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar base de conhecimento' });
  }
});

// POST /api/knowledge - Ensina a IA com uma pergunta/resposta (ADMIN)
knowledgeRouter.post('/', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { question, answer, source } = req.body ?? {};

    if (!question || typeof question !== 'string' || question.trim() === '') {
      return res.status(400).json({ error: 'Campo "question" é obrigatório.' });
    }
    if (!answer || typeof answer !== 'string' || answer.trim() === '') {
      return res.status(400).json({ error: 'Campo "answer" é obrigatório.' });
    }

    const created = await prisma.aIKnowledge.create({
      data: {
        storeId: store.id,
        question: question.trim().slice(0, 500),
        answer: answer.trim(),
        source: source === 'manual' ? KnowledgeSource.MANUAL : KnowledgeSource.HUMANO_CHAT,
      },
    });

    res.status(201).json(formatKnowledge(created));
  } catch (error: any) {
    console.error('Erro ao ensinar a IA:', error);
    res.status(500).json({ error: error?.message || 'Falha ao salvar conhecimento' });
  }
});

// DELETE /api/knowledge/:id - Remove um conhecimento da base (ADMIN)
knowledgeRouter.delete('/:id', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    await prisma.aIKnowledge.delete({
      where: { id: String(req.params.id), storeId: store.id },
    });
    res.json({ success: true, id: req.params.id });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Conhecimento não encontrado.' });
    }
    console.error('Erro ao remover conhecimento:', error);
    res.status(500).json({ error: error?.message || 'Falha ao remover conhecimento' });
  }
});
