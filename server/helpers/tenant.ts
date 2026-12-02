import type { Request } from 'express';
import type { Store } from '@prisma/client';
import { prisma } from '../db.js';

/**
 * Loja do usuário autenticado (Fase 17). É a **única** fonte de tenant na API:
 * toda rota protegida usa `getRequestStore(req)` em vez de "primeira loja do banco".
 */
export function getRequestStore(req: Request): Store {
  const store = req.auth?.store;
  if (!store) {
    throw Object.assign(new Error('Requisição sem loja associada à sessão.'), {
      statusCode: 401,
    });
  }
  return store;
}

/**
 * Resolve a loja piloto. Uso restrito a **seeds/scripts** e ao webhook (que resolve a loja
 * pela instância/lead). Nunca use em rotas autenticadas: isso vazaria dados entre lojas.
 */
export async function getDefaultStore() {
  const store = await prisma.store.findFirst({
    where: { slug: 'malas-slz' },
  });
  if (store) return store;

  const fallback = await prisma.store.findFirst();
  if (!fallback) {
    throw new Error('Nenhuma loja encontrada no banco de dados. Execute o seed.');
  }
  return fallback;
}
