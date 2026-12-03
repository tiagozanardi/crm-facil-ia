/**
 * Rotas de autenticação (Fase 17) — públicas, montadas antes do `requireAuth` global.
 *
 * | Método | Rota                | Função                                          |
 * |--------|---------------------|-------------------------------------------------|
 * | POST   | `/api/auth/google`  | Valida o ID token do Google e grava o cookie     |
 * | GET    | `/api/auth/me`      | Usuário + loja da sessão (401 sem sessão)        |
 * | POST   | `/api/auth/logout`  | Apaga o cookie de sessão                         |
 *
 * Login **por convite**: o e-mail precisa existir em `users` e estar ativo.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { Store, User } from '@prisma/client';
import { prisma } from '../db.js';
import {
  GoogleAuthError,
  findInvitedUserByEmail,
  isGoogleLoginConfigured,
  verifyGoogleIdToken,
} from '../auth/google.js';
import { getAuth, requireAuth } from '../auth/middleware.js';
import {
  buildExpiredSessionCookie,
  buildSessionCookie,
  isSessionConfigured,
  SessionConfigError,
  signSession,
} from '../auth/session.js';

export const authRouter = Router();

type AuthUserRow = Pick<User, 'id' | 'name' | 'email' | 'role' | 'avatarUrl' | 'devAccess'>;

function serializeAuth(user: AuthUserRow | User, store: Pick<Store, 'id' | 'name' | 'slug'>) {
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      avatarUrl: user.avatarUrl ?? null,
      devAccess: user.devAccess,
    },
    store: {
      id: store.id,
      name: store.name,
      slug: store.slug,
    },
  };
}

function authNotConfigured(res: Response): void {
  res.status(503).json({
    error:
      'Login com Google ainda não configurado no servidor. Defina GOOGLE_CLIENT_ID e AUTH_SESSION_SECRET.',
    code: 'GOOGLE_NOT_CONFIGURED',
  });
}

/** POST /api/auth/google — troca o ID token do GIS por uma sessão em cookie. */
authRouter.post('/google', async (req: Request, res: Response) => {
  const credential = req.body?.credential;

  if (!credential || typeof credential !== 'string') {
    res.status(400).json({
      error: 'Campo "credential" é obrigatório.',
      code: 'INVALID_BODY',
    });
    return;
  }

  if (!isGoogleLoginConfigured() || !isSessionConfigured()) {
    authNotConfigured(res);
    return;
  }

  try {
    const profile = await verifyGoogleIdToken(credential);
    const invited = await findInvitedUserByEmail(profile.email);

    if (!invited) {
      res.status(403).json({
        error:
          'Este e-mail não foi convidado. O acesso ao CRM é por convite — fale com o administrador da loja.',
        code: 'NOT_INVITED',
      });
      return;
    }

    if (!invited.active) {
      res.status(403).json({
        error: 'Seu acesso está desativado. Fale com o administrador da loja.',
        code: 'USER_INACTIVE',
      });
      return;
    }

    const updated = await prisma.user.update({
      where: { id: invited.id },
      data: {
        googleId: profile.subject,
        avatarUrl: profile.picture ?? invited.avatarUrl,
        lastLoginAt: new Date(),
        ...(profile.name && invited.name.trim() === '' ? { name: profile.name } : {}),
      },
      include: { store: true },
    });

    const token = await signSession(updated.id);
    res.setHeader('Set-Cookie', buildSessionCookie(token));
    res.json(serializeAuth(updated, updated.store));
  } catch (error: unknown) {
    if (error instanceof GoogleAuthError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    if (error instanceof SessionConfigError) {
      authNotConfigured(res);
      return;
    }
    if ((error as { code?: string })?.code === 'P2002') {
      res.status(409).json({
        error: 'Esta conta Google já está vinculada a outro usuário do CRM.',
        code: 'GOOGLE_ACCOUNT_CONFLICT',
      });
      return;
    }
    console.error('Falha no login com Google:', error);
    res.status(500).json({ error: 'Falha ao concluir o login com Google.' });
  }
});

/** GET /api/auth/me — devolve usuário + loja da sessão. */
authRouter.get('/me', requireAuth, (req: Request, res: Response) => {
  const { user, store } = getAuth(req);
  res.json(serializeAuth(user, store));
});

/** POST /api/auth/logout — apaga o cookie (idempotente). */
authRouter.post('/logout', (_req: Request, res: Response) => {
  res.setHeader('Set-Cookie', buildExpiredSessionCookie());
  res.json({ success: true });
});
