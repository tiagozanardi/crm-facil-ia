/**
 * Gestão da equipe / convites (Fase 18).
 *
 * Login é por convite: criar uma linha em `users` com `active = true` libera o acesso.
 * Não há envio de e-mail — a pessoa entra com o Google usando o e-mail cadastrado.
 *
 * Todas as rotas exigem ADMIN e são limitadas à loja da sessão. Não existe DELETE:
 * desativar (`active = false`) revoga o acesso na hora e preserva o histórico.
 */

import { Router } from 'express';
import { Role } from '@prisma/client';
import type { User } from '@prisma/client';
import { prisma } from '../db.js';
import { getAuth, requireRole } from '../auth/middleware.js';
import { APP_TIME_ZONE } from '../helpers/mappers.js';

export const usersRouter = Router();

usersRouter.use(requireRole(Role.ADMIN));

const ROLES = new Set<string>(Object.values(Role));
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME_LENGTH = 80;
const MAX_EMAIL_LENGTH = 254;

function formatDateTime(date: Date | null): string | null {
  if (!date) return null;
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: APP_TIME_ZONE,
  });
}

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

/** Serializa sem expor `googleId`, `passwordHash` ou qualquer segredo. */
function formatUser(user: User) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    active: user.active,
    avatarUrl: user.avatarUrl ?? null,
    /** `true` depois do primeiro login com Google (googleId preenchido). */
    googleConnected: Boolean(user.googleId),
    /** ADMIN com acesso aos logs de desenvolvedor (DEV tem por papel). */
    devAccess: user.devAccess,
    lastLoginAt: formatDateTime(user.lastLoginAt),
    createdAt: formatDateTime(user.createdAt),
  };
}

function normalizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
  return value || null;
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(value)) return null;
  return value;
}

function normalizeRole(raw: unknown): Role | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  return ROLES.has(value) ? (value as Role) : null;
}

// GET /api/users - lista a equipe da loja (inclui inativos)
usersRouter.get('/', async (req, res) => {
  try {
    const { store } = getAuth(req);

    const users = await prisma.user.findMany({
      where: { storeId: store.id },
      orderBy: [{ active: 'desc' }, { role: 'asc' }, { name: 'asc' }],
      take: 200,
    });

    res.json(users.map(formatUser));
  } catch (error) {
    console.error('Erro ao listar a equipe:', error);
    res.status(500).json({ error: 'Falha ao listar a equipe.' });
  }
});

// POST /api/users - convida (cria usuário ativo) por e-mail + nome + papel
usersRouter.post('/', async (req, res) => {
  try {
    const { user: actor, store } = getAuth(req);
    const email = normalizeEmail(req.body?.email);
    const role = req.body?.role === undefined ? Role.SELLER : normalizeRole(req.body?.role);
    const name = normalizeName(req.body?.name) ?? (email ? displayNameFromEmail(email) : null);

    if (!email) {
      return res.status(400).json({
        error: 'Informe um e-mail válido para convidar.',
        code: 'INVALID_EMAIL',
      });
    }
    if (!role) {
      return res.status(400).json({
        error: 'Papel inválido. Use ADMIN, SELLER ou DEV.',
        code: 'INVALID_ROLE',
      });
    }

    let devAccess = false;
    if (req.body?.devAccess !== undefined) {
      if (typeof req.body.devAccess !== 'boolean') {
        return res.status(400).json({
          error: 'Campo "devAccess" deve ser booleano.',
          code: 'INVALID_BODY',
        });
      }
      if (!actor.devAccess) {
        return res.status(403).json({
          error: 'Só quem tem acesso aos logs de desenvolvedor pode alterar esse acesso.',
          code: 'FORBIDDEN_DEV_ACCESS',
        });
      }
      devAccess = req.body.devAccess;
    }

    const existing = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, active: true },
    });

    if (existing) {
      return res.status(409).json({
        error: existing.active
          ? 'Este e-mail já faz parte da equipe.'
          : 'Este e-mail já existe, mas está desativado. Ative-o na lista abaixo.',
        code: existing.active ? 'EMAIL_EXISTS' : 'EMAIL_EXISTS_INACTIVE',
      });
    }

    const created = await prisma.user.create({
      data: {
        storeId: store.id,
        name: name ?? displayNameFromEmail(email),
        email,
        role,
        active: true,
        devAccess: role === Role.ADMIN ? devAccess : false,
      },
    });

    return res.status(201).json(formatUser(created));
  } catch (error: any) {
    if (error?.code === 'P2002') {
      return res.status(409).json({
        error: 'Este e-mail já faz parte da equipe.',
        code: 'EMAIL_EXISTS',
      });
    }
    console.error('Erro ao convidar usuário:', error);
    return res.status(500).json({ error: 'Falha ao criar o convite.' });
  }
});

// PATCH /api/users/:id - edita nome/papel ou ativa/desativa
usersRouter.patch('/:id', async (req, res) => {
  try {
    const { user: actor, store } = getAuth(req);
    const id = String(req.params.id);
    const body = req.body ?? {};

    const target = await prisma.user.findFirst({ where: { id, storeId: store.id } });
    if (!target) {
      return res.status(404).json({ error: 'Usuário não encontrado.', code: 'USER_NOT_FOUND' });
    }

    const data: { name?: string; role?: Role; active?: boolean; devAccess?: boolean } = {};

    if (body.name !== undefined) {
      const name = normalizeName(body.name);
      if (!name) {
        return res.status(400).json({ error: 'Informe um nome válido.', code: 'INVALID_NAME' });
      }
      data.name = name;
    }

    if (body.role !== undefined) {
      const role = normalizeRole(body.role);
      if (!role) {
        return res.status(400).json({
          error: 'Papel inválido. Use ADMIN, SELLER ou DEV.',
          code: 'INVALID_ROLE',
        });
      }
      data.role = role;
    }

    if (body.active !== undefined) {
      if (typeof body.active !== 'boolean') {
        return res.status(400).json({
          error: 'Campo "active" deve ser booleano.',
          code: 'INVALID_BODY',
        });
      }
      data.active = body.active;
    }

    if (body.devAccess !== undefined) {
      if (typeof body.devAccess !== 'boolean') {
        return res.status(400).json({
          error: 'Campo "devAccess" deve ser booleano.',
          code: 'INVALID_BODY',
        });
      }
      if (!actor.devAccess) {
        return res.status(403).json({
          error: 'Só quem tem acesso aos logs de desenvolvedor pode alterar esse acesso.',
          code: 'FORBIDDEN_DEV_ACCESS',
        });
      }
      data.devAccess = body.devAccess;
    }

    // Se deixar de ser ADMIN, perde a flag de logs (DEV continua com acesso por papel).
    const nextRole = data.role ?? target.role;
    if (nextRole !== Role.ADMIN) {
      data.devAccess = false;
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Nenhum campo válido informado.', code: 'INVALID_BODY' });
    }

    // Travas de segurança: ninguém se rebaixa/desativa e a loja não fica sem ADMIN.
    if (target.id === actor.id) {
      if (data.active === false) {
        return res.status(400).json({
          error: 'Você não pode desativar o seu próprio acesso.',
          code: 'CANNOT_DEACTIVATE_SELF',
        });
      }
      if (data.role !== undefined && data.role !== target.role) {
        return res.status(400).json({
          error: 'Você não pode alterar o seu próprio papel.',
          code: 'CANNOT_CHANGE_OWN_ROLE',
        });
      }
      if (data.devAccess !== undefined && data.devAccess !== target.devAccess) {
        return res.status(400).json({
          error: 'Você não pode alterar o seu próprio acesso aos logs de desenvolvedor.',
          code: 'CANNOT_CHANGE_OWN_DEV_ACCESS',
        });
      }
    }

    const removingAdmin =
      target.role === Role.ADMIN &&
      (data.active === false || (data.role !== undefined && data.role !== Role.ADMIN));

    if (removingAdmin) {
      const otherAdmins = await prisma.user.count({
        where: {
          storeId: store.id,
          role: Role.ADMIN,
          active: true,
          id: { not: target.id },
        },
      });
      if (otherAdmins === 0) {
        return res.status(400).json({
          error: 'A loja precisa de pelo menos um ADMIN ativo.',
          code: 'LAST_ADMIN',
        });
      }
    }

    const updated = await prisma.user.update({
      where: { id: target.id, storeId: store.id },
      data,
    });

    return res.json(formatUser(updated));
  } catch (error) {
    console.error('Erro ao atualizar usuário:', error);
    return res.status(500).json({ error: 'Falha ao atualizar o usuário.' });
  }
});
