/**
 * Middlewares de autenticação e autorização (Fase 17).
 *
 * `requireAuth` valida o cookie de sessão, recarrega o usuário (e a loja) do banco a cada
 * request e anexa `req.auth`. `requireRole` aplica a matriz de papéis nas rotas.
 */

import type { NextFunction, Request, Response } from 'express';
import { Role, type Store } from '@prisma/client';
import { prisma } from '../db.js';
import { readSessionCookie, SessionConfigError, verifySession } from './session.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatarUrl: string | null;
  storeId: string;
  /** ADMIN com acesso a logs/diagnóstico de desenvolvedor. O papel DEV sempre tem. */
  devAccess: boolean;
}

export interface AuthContext {
  user: AuthUser;
  store: Store;
}

const DATABASE_UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1017', 'P2024']);

function isDatabaseUnavailable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && DATABASE_UNAVAILABLE_CODES.has(code);
}

function unauthenticated(res: Response, message: string, code: string): void {
  res.status(401).json({ error: message, code });
}

/** Exige sessão válida; 401 sem cookie/inválida, 403 para usuário inativo. */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = readSessionCookie(req.headers.cookie);
    if (!token) {
      unauthenticated(res, 'Não autenticado. Entre com sua conta Google.', 'AUTH_REQUIRED');
      return;
    }

    const payload = await verifySession(token);
    if (!payload) {
      unauthenticated(res, 'Sessão expirada ou inválida. Entre novamente.', 'SESSION_INVALID');
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        avatarUrl: true,
        active: true,
        storeId: true,
        devAccess: true,
        store: true,
      },
    });

    if (!user) {
      unauthenticated(res, 'Sessão expirada ou inválida. Entre novamente.', 'SESSION_INVALID');
      return;
    }

    if (!user.active) {
      res.status(403).json({
        error: 'Seu acesso foi desativado. Fale com o administrador da loja.',
        code: 'USER_INACTIVE',
      });
      return;
    }

    req.auth = {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatarUrl: user.avatarUrl ?? null,
        storeId: user.storeId,
        devAccess: user.devAccess,
      },
      store: user.store,
    };

    next();
  } catch (error) {
    if (error instanceof SessionConfigError) {
      res.status(503).json({
        error: 'Autenticação não configurada no servidor (AUTH_SESSION_SECRET).',
        code: 'AUTH_NOT_CONFIGURED',
      });
      return;
    }
    if (isDatabaseUnavailable(error)) {
      res.status(503).json({
        error: 'Banco de dados indisponível no momento. Tente novamente em instantes.',
        code: 'DATABASE_UNAVAILABLE',
      });
      return;
    }
    console.error('Falha ao validar a sessão:', error);
    res.status(500).json({ error: 'Falha ao validar a sessão.' });
  }
}

/** Exige um dos papéis; assume que `requireAuth` rodou antes. */
export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = req.auth;
    if (!auth) {
      unauthenticated(res, 'Não autenticado. Entre com sua conta Google.', 'AUTH_REQUIRED');
      return;
    }

    if (!roles.includes(auth.user.role)) {
      res.status(403).json({
        error: 'Seu perfil não tem permissão para esta ação.',
        code: 'FORBIDDEN_ROLE',
      });
      return;
    }

    next();
  };
}

/** Contexto autenticado (lança se usado fora de uma rota protegida). */
export function getAuth(req: Request): AuthContext {
  if (!req.auth) {
    throw Object.assign(new Error('Requisição sem contexto de autenticação.'), {
      statusCode: 401,
    });
  }
  return req.auth;
}

/**
 * Exige acesso à Área Dev (logs/diagnóstico).
 * - `DEV` sempre pode.
 * - `ADMIN` só pode com `devAccess = true` (o dono da loja fica sem os logs técnicos).
 * - Demais papéis: 403 `FORBIDDEN_ROLE`.
 */
export function requireDevAccess(req: Request, res: Response, next: NextFunction): void {
  const auth = req.auth;
  if (!auth) {
    unauthenticated(res, 'Não autenticado. Entre com sua conta Google.', 'AUTH_REQUIRED');
    return;
  }

  const { role, devAccess } = auth.user;

  if (role !== Role.ADMIN && role !== Role.DEV) {
    res.status(403).json({
      error: 'Seu perfil não tem permissão para esta ação.',
      code: 'FORBIDDEN_ROLE',
    });
    return;
  }

  if (role === Role.ADMIN && !devAccess) {
    res.status(403).json({
      error: 'Seu perfil não tem acesso aos logs de desenvolvedor.',
      code: 'FORBIDDEN_DEV_ACCESS',
    });
    return;
  }

  next();
}
