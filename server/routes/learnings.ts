import { Router } from 'express';
import type { Response } from 'express';
import { Role, type AILearning, type KnowledgeImport } from '@prisma/client';
import { getRequestStore } from '../helpers/tenant.js';
import { requireRole } from '../auth/middleware.js';
import { APP_TIME_ZONE } from '../helpers/mappers.js';
import { assertApiKeyConfigured, MissingApiKeyError } from '../services/ai.js';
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
import {
  detectLearningConflicts,
  reopenLearningConflict,
  resolveLearningConflict,
} from '../services/learningConflicts.js';
import {
  applyLearningImport,
  createLearningImport,
  getLearningImport,
  previewImport,
  type ImportFileInput,
} from '../services/learningImport.js';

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

/** Serializa um lote de importação para o frontend. */
function formatImportBatch(batch: KnowledgeImport) {
  return {
    id: batch.id,
    status: batch.status.toLowerCase(),
    fileName: batch.fileName ?? null,
    fileNames: batch.fileNames,
    ownerName: batch.ownerName ?? null,
    ownerNames: batch.ownerNames,
    conversationsParsed: batch.conversationsParsed,
    messagesParsed: batch.messagesParsed,
    messagesIgnored: batch.messagesIgnored,
    learningsCreated: batch.learningsCreated,
    error: batch.error ?? null,
    createdAt: formatDate(batch.createdAt),
    updatedAt: formatDate(batch.updatedAt),
  };
}

/** Lê `ownerNames` do corpo (string ou array) e devolve nomes limpos. */
function readOwnerNames(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 20);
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
  // Erros do SDK da OpenAI (401/429/5xx) não são culpa da requisição: devolve 502 amigável.
  if (typeof error?.status === 'number' && error.status >= 400) {
    res.status(502).json({
      error: `A IA não conseguiu processar as conversas agora. Tente novamente em instantes. (${error.message})`,
    });
    return;
  }
  console.error(fallback, error);
  res.status(500).json({ error: error?.message || fallback });
}

// GET /api/learnings?status=active&kind=rule - Lista o playbook da loja
learningsRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rows = await listLearnings(store.id, {
      status: req.query.status,
      kind: req.query.kind,
    });
    res.json(rows.map(formatLearning));
  } catch (error: any) {
    handleError(res, error, 'Falha ao listar os aprendizados da IA');
  }
});

// GET /api/learnings/conflicts - conflitos ativos + resoluções (ADMIN)
learningsRouter.get('/conflicts', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const result = await detectLearningConflicts(store.id);
    res.json({ ...result, checkedAt: new Date().toISOString() });
  } catch (error: any) {
    handleError(res, error, 'Falha ao verificar conflitos da base de conhecimento');
  }
});

// POST /api/learnings/conflicts/:key/resolve - registra a exceção e esconde o alerta (ADMIN)
learningsRouter.post('/conflicts/:key/resolve', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { resolution, status } = req.body ?? {};
    const saved = await resolveLearningConflict(store.id, String(req.params.key), resolution, status);
    res.status(201).json({ resolution: saved });
  } catch (error: any) {
    handleError(res, error, 'Falha ao resolver o conflito');
  }
});

// DELETE /api/learnings/conflicts/:key/resolve - reabre o conflito (ADMIN)
learningsRouter.delete('/conflicts/:key/resolve', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const reopened = await reopenLearningConflict(store.id, String(req.params.key));
    res.json({ ok: true, reopened });
  } catch (error: any) {
    handleError(res, error, 'Falha ao reabrir o conflito');
  }
});

// POST /api/learnings - Cria um aprendizado manual (entra ACTIVE na hora) (ADMIN)
learningsRouter.post('/', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { kind, title, content, example } = req.body ?? {};
    const row = await createManualLearning(store.id, { kind, title, content, example });
    res.status(201).json(formatLearning(row));
  } catch (error: any) {
    handleError(res, error, 'Falha ao criar o aprendizado');
  }
});

// POST /api/learnings/feedback - feedback em uma resposta da IA no chat
learningsRouter.post('/feedback', async (req, res) => {
  try {
    const store = getRequestStore(req);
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

// POST /api/learnings/import/parse - Analisa N conversas e devolve autores/contagens (sem IA) (ADMIN)
learningsRouter.post('/import/parse', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { files, ownerNames } = req.body ?? {};

    const preview = previewImport(files, {
      ownerNames: readOwnerNames(ownerNames),
      storePhone: store.whatsappNumber,
    });

    res.json(preview);
  } catch (error: any) {
    handleError(res, error, 'Falha ao analisar as conversas');
  }
});

// POST /api/learnings/import - Importa N conversas e extrai padrões (candidatos PENDING) (ADMIN)
learningsRouter.post('/import', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { files, ownerNames } = req.body ?? {};

    assertApiKeyConfigured();

    const result = await createLearningImport({
      storeId: store.id,
      storeName: store.name,
      storePhone: store.whatsappNumber,
      files: files as ImportFileInput[],
      ownerNames: readOwnerNames(ownerNames),
    });

    res.status(201).json({
      batch: formatImportBatch(result.batch),
      candidates: result.candidates.map(formatLearning),
      duplicates: result.duplicates.map((item) => ({
        title: item.title,
        kind: toApiKind(item.kind),
      })),
    });
  } catch (error: any) {
    if (error instanceof MissingApiKeyError) {
      return res.status(503).json({ error: error.message });
    }
    handleError(res, error, 'Falha ao importar as conversas');
  }
});

// GET /api/learnings/import/:id - Detalhe do lote + candidatos pendentes
learningsRouter.get('/import/:id', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const result = await getLearningImport(store.id, req.params.id);

    res.json({
      batch: formatImportBatch(result.batch),
      candidates: result.candidates.map(formatLearning),
    });
  } catch (error: any) {
    handleError(res, error, 'Falha ao buscar a importação');
  }
});

// POST /api/learnings/import/:id/apply - Aprova/arquiva os candidatos e marca o lote (ADMIN)
learningsRouter.post('/import/:id/apply', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { approvedIds, edited } = req.body ?? {};

    if (!Array.isArray(approvedIds)) {
      return res.status(400).json({ error: 'Campo "approvedIds" deve ser uma lista.' });
    }

    const result = await applyLearningImport({
      storeId: store.id,
      importId: String(req.params.id),
      approvedIds: approvedIds.filter((id): id is string => typeof id === 'string'),
      edited:
        edited && typeof edited === 'object'
          ? (edited as Record<string, { title?: unknown; content?: unknown; example?: unknown }>)
          : undefined,
    });

    res.json({
      batch: formatImportBatch(result.batch),
      approved: result.approved,
      archived: result.archived,
    });
  } catch (error: any) {
    handleError(res, error, 'Falha ao aplicar a importação');
  }
});

// PATCH /api/learnings/:id - Edita texto ou muda o status (ativar/arquivar) (ADMIN)
learningsRouter.patch('/:id', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const { kind, title, content, example, status } = req.body ?? {};
    const row = await updateLearning(store.id, String(req.params.id), {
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

// DELETE /api/learnings/:id - Arquiva por padrão (mantém auditoria); ?hard=1 remove de vez. (ADMIN)
learningsRouter.delete('/:id', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const hard = String(req.query.hard ?? '') === '1' || req.query.hard === 'true';

    if (hard) {
      await deleteLearning(store.id, String(req.params.id));
      return res.json({ success: true, id: req.params.id, deleted: true });
    }

    const row = await archiveLearning(store.id, String(req.params.id));
    return res.json({ success: true, learning: formatLearning(row) });
  } catch (error: any) {
    handleError(res, error, 'Falha ao remover o aprendizado');
  }
});

