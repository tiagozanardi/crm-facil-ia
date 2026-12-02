import type { AuthContext } from '../auth/middleware.js';

declare global {
  namespace Express {
    interface Request {
      /** Preenchido por `requireAuth` (Fase 17). */
      auth?: AuthContext;
    }
  }
}

export {};
