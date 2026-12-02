import { Router } from 'express';
import type { Response } from 'express';
import type { AILearning } from '@prisma/client';
import { getDefaultStore } from '../helpers/tenant.js';
import { APP_TIME_ZONE } from '../helpers/mappers.js';
import {
  LearningValidationError,
  archiveLearning,
  createManualLearning,
  deleteLearning,
  listLearnings,
  recordMessageFeedback,
  toApiKind,
  toApiSource,
  toApiStatus,
  updateLearning,
} from '../services/learning.js';

export const learningsRouter = Router();

function formatDate(date: Date): string {
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: APP_TIME_ZONE,
  });
}

/** Serializa um aprendizado para o frontend (enums em minúsculo, como no resto da API). */
function formatLearning(row: AILearning) {
  return {
    id: row.id,
    kind: toApiKind(row.kind),
    title: row.title,
    content: row.content,
    example: row.example ?? null,
    source: toApiSource(row.source),
    status: toApiStatus(row.status),
    useCount: row.useCount,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    sourceLeadId: row.sourceLeadId ?? null,
    sourceMessageId: row.sourceMessageId ?? null,
    createdAt: formatDate(row.createdAt),
    updatedAt: formatDate(row.updatedAt),
  };
}

/** Converte erros de validação/serviço em respostas HTTP amigáveis. */
function handleError(
  res: Response,
  error: any,
  fallback: string,
): void {
  if (error instanceof LearningValidationError || error?.statusCode === 400) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (error?.statusCode === 404) {
    res.status(404).json({ error: error.message });
    return;
  }
  if (error?.statusCode === 409 || error?.code === 'P2002') {
    res.status(409).json({ error: error.message || 'Conflito ao salvar o aprendizado.' });
    return;
  }
  console.error(fallback, error);
  res.status(500).json({ error: error?.message || fallback });
}

// GET /api/learnings?status=active&kind=rule - Lista o playbook da loja
learningsRouter.get('/', async (req, res) => {
  try {
    const store = await getDefaultStore();
    const rows = await listLearnings(store.id, {
      status: req.query.status,
      kind: req.query.kind,
    });
    res.json(rows.map(formatLearning));
  } catch (error: any) {
    handleError(res, error, 'Falha ao listar os aprendizados da IA');
  }
});

// POST /api/learnings - Cria um aprendizado manual (entra ACTIVE na hora)
learningsRouter.post('/', async (req, res) => {
  try {
    const store = await getDefaultStore();
    const { kind, title, content, example } = req.body ?? {};
    const row = await createManualLearning(store.id, { kind, title, content, example });
    res.status(201).json(formatLearning(row));
  } catch (error: any) {
    handleError(res, error, 'Falha ao criar o aprendizado');
  }
});

// POST /api/learnings/feedback - 👍/✏️ em uma resposta da IA no chat
learningsRouter.post('/feedback', async (req, res) => {
  try {
    const store = await getDefaultStore();
    const { messageId, leadId, rating, correctedText, rule, note } = req.body ?? {};

    if (!messageId || typeof messageId !== 'string') {
      return res.status(400).json({ error: 'Campo "messageId" é obrigatório.' });
    }

    const result = await recordMessageFeedback({
      storeId: store.id,
      messageId,
      leadId: typeof leadId === 'string' ? leadId : undefined,
      rating,
      correctedText,
      rule,
      note,
    });

    res.status(201).json({
      messageId: result.messageId,
      rating: result.rating,
      question: result.question,
      isLearned: true,
      learnings: result.learnings.map(formatLearning),
      created: result.created,
    });
  } catch (error: any) {
    handleError(res, error, 'Falha ao registrar o feedback da IA');
  }
});

// PATCH /api/learnings/:id - Edita texto ou muda o status (ativar/arquivar)
learningsRouter.patch('/:id', async (req, res) => {
  try {
    const store = await getDefaultStore();
    const { kind, title, content, example, status } = req.body ?? {};
    const row = await updateLearning(store.id, req.params.id, {
      kind,
      title,
      content,
      example,
      status,
    });
    res.json(formatLearning(row));
  } catch (error: any) {
    handleError(res, error, 'Falha ao atualizar o aprendizado');
  }
});

// DELETE /api/learnings/:id - Arquiva por padrão (mantém auditoria); ?hard=1 remove de vez.
learningsRouter.delete('/:id', async (req, res) => {
  try {
    const store = await getDefaultStore();
    const hard = String(req.query.hard ?? '') === '1' || req.query.hard === 'true';

    if (hard) {
      await deleteLearning(store.id, req.params.id);
      return res.json({ success: true, id: req.params.id, deleted: true });
    }

    const row = await archiveLearning(store.id, req.params.id);
    return res.json({ success: true, learning: formatLearning(row) });
  } catch (error: any) {
    handleError(res, error, 'Falha ao remover o aprendizado');
  }
});
