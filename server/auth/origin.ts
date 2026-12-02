/**
 * CORS e proteção de CSRF (Fase 17).
 *
 * O cookie de sessão é `SameSite=Lax`; além disso as escritas conferem o `Origin`.
 * CORS restrito (com `credentials`) — nunca `origin: true`.
 */

import type { NextFunction, Request, Response } from 'express';
import type { CorsOptions } from 'cors';

const LOCALHOST_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/** Origens explícitas: `APP_PUBLIC_URL`, localhost e `CORS_ALLOWED_ORIGINS` (lista por vírgula). */
export function allowedOrigins(): Set<string> {
  const origins = new Set<string>(LOCALHOST_ORIGINS);

  const appUrl = normalizeOrigin(process.env.APP_PUBLIC_URL ?? '');
  if (appUrl) origins.add(appUrl);

  for (const extra of (process.env.CORS_ALLOWED_ORIGINS ?? '').split(',')) {
    const origin = normalizeOrigin(extra);
    if (origin) origins.add(origin);
  }

  return origins;
}

function isPrivateLanHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

/** Em desenvolvimento, aceita o app aberto pelo celular na rede local (porta 3000). */
function isDevLanOrigin(origin: string): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  try {
    const url = new URL(origin);
    return url.port === '3000' && isPrivateLanHost(url.hostname);
  } catch {
    return false;
  }
}

export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin (curl/SSR) e navegação direta
  const normalized = normalizeOrigin(origin);
  return allowedOrigins().has(normalized) || isDevLanOrigin(normalized);
}

/** Opções do `cors` com `credentials: true` e lista fechada de origens. */
export function createCorsOptions(): CorsOptions {
  return {
    credentials: true,
    origin(origin, callback) {
      if (isAllowedOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
  };
}

/**
 * Bloqueia escritas de origens não permitidas (defesa extra de CSRF).
 * Requisições sem `Origin` (curl, testes, integrações) seguem — o cookie `SameSite=Lax`
 * já impede o navegador de enviá-lo em um POST cross-site.
 */
export function requireAllowedOrigin(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (isAllowedOrigin(origin)) {
    next();
    return;
  }

  res.status(403).json({
    error: 'Origem da requisição não permitida.',
    code: 'ORIGIN_NOT_ALLOWED',
  });
}
