/**
 * Login com Google via Google Identity Services (Fase 17).
 *
 * O frontend recebe um **ID token** (`credential`) do GIS e o envia para `POST /api/auth/google`.
 * O backend valida assinatura, `aud`, `iss`, `exp` e `email_verified` com `google-auth-library`.
 * Só Client ID (público): sem Client Secret, sem redirect OAuth, sem servidor de auth.
 *
 * Login é **por convite**: o e-mail precisa existir em `users` e estar `active = true`.
 */

import { OAuth2Client } from 'google-auth-library';
import type { Store, User } from '@prisma/client';
import { prisma } from '../db.js';

const MIN_SECRET_HINT = 'apps.googleusercontent.com';

/** Erro de login com status HTTP e código estável para o frontend. */
export class GoogleAuthError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'GoogleAuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface GoogleProfile {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

export type InvitedUser = User & { store: Store };

let cachedClient: { clientId: string; client: OAuth2Client } | null = null;

export function getGoogleClientId(): string {
  return (process.env.GOOGLE_CLIENT_ID ?? '').trim();
}

/** `true` quando o Client ID (Web) foi configurado. */
export function isGoogleLoginConfigured(): boolean {
  const clientId = getGoogleClientId();
  return clientId.length > 0 && clientId.includes(MIN_SECRET_HINT);
}

function getClient(clientId: string): OAuth2Client {
  if (cachedClient?.clientId === clientId) return cachedClient.client;
  const client = new OAuth2Client(clientId);
  cachedClient = { clientId, client };
  return client;
}

/** Valida o ID token do Google e normaliza o perfil. */
export async function verifyGoogleIdToken(credential: string): Promise<GoogleProfile> {
  const clientId = getGoogleClientId();
  if (!isGoogleLoginConfigured()) {
    throw new GoogleAuthError(
      'Login com Google ainda não configurado no servidor (GOOGLE_CLIENT_ID ausente).',
      503,
      'GOOGLE_NOT_CONFIGURED',
    );
  }

  let ticket;
  try {
    ticket = await getClient(clientId).verifyIdToken({
      idToken: credential,
      audience: clientId,
    });
  } catch {
    throw new GoogleAuthError(
      'Não foi possível validar o login do Google. Tente novamente.',
      401,
      'INVALID_GOOGLE_TOKEN',
    );
  }

  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email) {
    throw new GoogleAuthError(
      'O Google não devolveu um e-mail válido para esta conta.',
      401,
      'INVALID_GOOGLE_TOKEN',
    );
  }

  if (payload.email_verified !== true) {
    throw new GoogleAuthError(
      'O e-mail da sua conta Google ainda não foi verificado.',
      403,
      'EMAIL_NOT_VERIFIED',
    );
  }

  return {
    subject: payload.sub,
    email: payload.email.trim().toLowerCase(),
    emailVerified: true,
    name: payload.name?.trim() || null,
    picture: payload.picture ?? null,
  };
}

/**
 * Busca o usuário convidado pelo e-mail (case-insensitive).
 * `null` quando o e-mail não foi convidado. A checagem de `active` fica com o chamador.
 */
export async function findInvitedUserByEmail(email: string): Promise<InvitedUser | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  return prisma.user.findFirst({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    include: { store: true },
    orderBy: { createdAt: 'asc' },
  });
}
