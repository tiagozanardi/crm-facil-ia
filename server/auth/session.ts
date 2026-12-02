/**
 * Sessão do CRM em cookie `httpOnly` (Fase 17).
 *
 * - JWT HS256 assinado com `AUTH_SESSION_SECRET` (`jose`).
 * - Cookie `crm_session`: `httpOnly`, `SameSite=Lax`, `Path=/`, 7 dias e `Secure` em produção.
 * - Sem refresh token: expirou, o usuário entra de novo com o Google.
 * - O token carrega só o `id` do usuário; papel/loja/`active` são recarregados do banco a cada
 *   request (desativar um usuário revoga o acesso imediatamente).
 */

import { SignJWT, jwtVerify } from 'jose';

export const SESSION_COOKIE_NAME = 'crm_session';
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const SESSION_ISSUER = 'crm-facil-ia';
const SESSION_AUDIENCE = 'crm-web';
const MIN_SECRET_LENGTH = 32;

/** Erro de configuração: sem segredo o servidor não assina nem valida sessão (fail-closed). */
export class SessionConfigError extends Error {
  readonly code = 'AUTH_NOT_CONFIGURED';

  constructor(message = 'Autenticação não configurada: defina AUTH_SESSION_SECRET (32+ caracteres).') {
    super(message);
    this.name = 'SessionConfigError';
  }
}

export interface SessionPayload {
  userId: string;
}

function getSecret(): Uint8Array {
  const secret = (process.env.AUTH_SESSION_SECRET ?? '').trim();
  if (secret.length < MIN_SECRET_LENGTH) throw new SessionConfigError();
  return new TextEncoder().encode(secret);
}

/** `true` quando o segredo está presente e tem tamanho mínimo. */
export function isSessionConfigured(): boolean {
  return (process.env.AUTH_SESSION_SECRET ?? '').trim().length >= MIN_SECRET_LENGTH;
}

/** Assina a sessão de um usuário. `expiresInSeconds` é usado nos testes (token expirado). */
export async function signSession(
  userId: string,
  options: { expiresInSeconds?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const expiresIn = options.expiresInSeconds ?? SESSION_MAX_AGE_SECONDS;

  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + expiresIn)
    .sign(getSecret());
}

/**
 * Valida assinatura, emissor, audiência e expiração.
 * Devolve `null` para token inválido/expirado; propaga `SessionConfigError` quando falta segredo.
 */
export async function verifySession(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret(), {
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
      algorithms: ['HS256'],
      clockTolerance: 5,
    });
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    return { userId: payload.sub };
  } catch (error) {
    if (error instanceof SessionConfigError) throw error;
    return null;
  }
}

/** `Secure` em produção; `AUTH_COOKIE_SECURE` permite forçar em testes locais. */
export function isSecureCookie(): boolean {
  const override = (process.env.AUTH_COOKIE_SECURE ?? '').trim().toLowerCase();
  if (override === 'true') return true;
  if (override === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

function cookieAttributes(maxAgeSeconds: number): string[] {
  const parts = [
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureCookie()) parts.push('Secure');
  return parts;
}

/** Cabeçalho `Set-Cookie` de login. */
export function buildSessionCookie(
  token: string,
  maxAgeSeconds: number = SESSION_MAX_AGE_SECONDS,
): string {
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    ...cookieAttributes(maxAgeSeconds),
  ].join('; ');
}

/** Cabeçalho `Set-Cookie` de logout (apaga o cookie). */
export function buildExpiredSessionCookie(): string {
  return [`${SESSION_COOKIE_NAME}=`, ...cookieAttributes(0)].join('; ');
}

/** Lê um cookie do header `Cookie` sem dependência externa. */
export function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const raw = part.slice(separator + 1).trim();
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  return null;
}

/** Token de sessão do request (ou `null` quando não há cookie). */
export function readSessionCookie(cookieHeader: string | undefined): string | null {
  return readCookie(cookieHeader, SESSION_COOKIE_NAME);
}
