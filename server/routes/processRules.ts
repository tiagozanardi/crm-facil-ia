import { Router } from 'express';
import { ProcessRuleType, Role, type AIProcessRule } from '@prisma/client';
import { getRequestStore } from '../helpers/tenant.js';
import { requireRole } from '../auth/middleware.js';
import {
  PROCESS_RULE_TEMPLATES,
  ProcessRuleValidationError,
  createProcessRule,
  deleteProcessRule,
  ensureDefaultProcessRules,
  listProcessRules,
  simulateProcessRules,
  updateProcessRule,
} from '../services/processRules.js';

export const processRulesRouter = Router();

processRulesRouter.use(requireRole(Role.ADMIN));

function formatRule(rule: AIProcessRule) {
  return {
    id: rule.id,
    type: rule.type,
    name: rule.name,
    description: rule.description ?? '',
    enabled: rule.enabled,
    priority: rule.priority,
    config: rule.config,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

processRulesRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rules = await listProcessRules(store.id);
    res.json({ rules: rules.map(formatRule) });
  } catch (error) {
    console.error('Erro ao listar regras de atendimento:', error);
    res.status(500).json({ error: 'Não foi possível carregar as regras de atendimento.' });
  }
});

processRulesRouter.get('/templates', (_req, res) => {
  res.json({ templates: PROCESS_RULE_TEMPLATES });
});

processRulesRouter.post('/defaults', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rules = await ensureDefaultProcessRules(store.id);
    res.status(201).json({ rules: rules.map(formatRule) });
  } catch (error) {
    handleError(res, error);
  }
});

processRulesRouter.post('/simulate', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const message = String(req.body?.message ?? '').trim().slice(0, 2_000);
    if (!message) return res.status(400).json({ error: 'Escreva uma mensagem para testar.' });
    const context = await simulateProcessRules({ storeId: store.id, userMessage: message });
    res.json({
      message,
      activeRules: context.activeRules,
      requests: context.requests,
      categoryRequests: context.categoryRequests,
      stockPlans: context.stockPlans,
      campaign: context.campaign,
      discount: context.discount,
      promptBlock: context.promptBlock,
    });
  } catch (error) {
    handleError(res, error);
  }
});

processRulesRouter.post('/', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rule = await createProcessRule(store.id, req.body ?? {});
    res.status(201).json({ rule: formatRule(rule) });
  } catch (error) {
    handleError(res, error);
  }
});

processRulesRouter.patch('/:id', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rule = await updateProcessRule(store.id, req.params.id, req.body ?? {});
    res.json({ rule: formatRule(rule) });
  } catch (error) {
    handleError(res, error);
  }
});

processRulesRouter.delete('/:id', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const rule = await deleteProcessRule(store.id, req.params.id);
    res.json({ rule: formatRule(rule) });
  } catch (error) {
    handleError(res, error);
  }
});

function handleError(res: import('express').Response, error: unknown): void {
  if (error instanceof ProcessRuleValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  console.error('Erro em regras de atendimento:', error);
  res.status(500).json({ error: 'Não foi possível salvar a regra de atendimento.' });
}

// Mantém o enum tipado no contrato deste módulo (evita drift silencioso no frontend).
export const PROCESS_RULE_TYPES = Object.values(ProcessRuleType);
