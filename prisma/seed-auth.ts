/**
 * Seed IDEMPOTENTE dos usuários convidados (Fase 17 — login por convite).
 *
 * O login com Google só entra se o e-mail existir em `users` com `active = true`.
 * Este script garante o ADMIN informado pelo lojista na loja `malas-slz` e desativa os
 * e-mails antigos do piloto que ainda não foram confirmados como contas Google.
 *
 * Uso:
 *   npm run seed:auth
 *   INVITE_EMAILS="fulano@gmail.com:SELLER,dev@gmail.com:DEV" npm run seed:auth
 *
 * Formato de `INVITE_EMAILS`: `email:ROLE` (ou `email=ROLE`), separado por vírgula.
 * ROLE ∈ ADMIN | SELLER | DEV. O nome do convidado é o início do e-mail.
 */

import 'dotenv/config';
import { PrismaClient, Role } from '@prisma/client';

const prisma = new PrismaClient();

const DEFAULT_ADMIN_EMAIL = 'tiago.h.zanardi@gmail.com';
const DEFAULT_ADMIN_NAME = 'Tiago Zanardi';

/** E-mails criados pelo seed antigo (@malasslz.com.br) que ainda não foram confirmados. */
const LEGACY_EMAILS = ['tiago@malasslz.com.br', 'mariana@malasslz.com.br'];

interface Invite {
  email: string;
  name: string;
  role: Role;
}

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

function parseRole(raw: string): Role | null {
  const value = raw.trim().toUpperCase();
  if (value === 'ADMIN') return Role.ADMIN;
  if (value === 'SELLER') return Role.SELLER;
  if (value === 'DEV') return Role.DEV;
  return null;
}

function parseInvites(raw: string): Invite[] {
  const invites: Invite[] = [];

  for (const entry of raw.split(',')) {
    const item = entry.trim();
    if (!item) continue;

    const separator = item.includes('=') ? '=' : ':';
    const [emailPart, rolePart] = item.split(separator);
    const email = (emailPart ?? '').trim().toLowerCase();
    const role = parseRole(rolePart ?? 'SELLER');

    if (!email.includes('@') || !role) {
      console.warn(`⚠️  Convite ignorado (use email:ROLE): ${item}`);
      continue;
    }

    invites.push({ email, name: displayNameFromEmail(email), role });
  }

  return invites;
}

async function main() {
  const store =
    (await prisma.store.findFirst({ where: { slug: 'malas-slz' } })) ??
    (await prisma.store.findFirst());

  if (!store) {
    throw new Error('Nenhuma loja encontrada. Rode o seed principal antes (npx prisma db seed).');
  }

  const adminEmail = (process.env.INVITE_ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const adminName = (process.env.INVITE_ADMIN_NAME ?? DEFAULT_ADMIN_NAME).trim();

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      storeId: store.id,
      role: Role.ADMIN,
      active: true,
      // O ADMIN principal (dono técnico) mantém a Área Dev.
      devAccess: true,
    },
    create: {
      storeId: store.id,
      name: adminName,
      email: adminEmail,
      role: Role.ADMIN,
      active: true,
      devAccess: true,
    },
  });

  console.log(`✅ ADMIN ativo: ${admin.email} (${admin.role}) na loja ${store.slug}`);

  const invites = parseInvites(process.env.INVITE_EMAILS ?? '');
  for (const invite of invites) {
    const user = await prisma.user.upsert({
      where: { email: invite.email },
      update: { storeId: store.id, role: invite.role, active: true },
      create: {
        storeId: store.id,
        name: invite.name || displayNameFromEmail(invite.email),
        email: invite.email,
        role: invite.role,
        active: true,
      },
    });
    console.log(`✅ Convidado ativo: ${user.email} (${user.role})`);
  }

  // E-mails antigos do piloto: mantidos (histórico/leads atribuídos), mas sem login
  // até serem confirmados como contas Google. Reative com INVITE_EMAILS.
  for (const email of LEGACY_EMAILS) {
    const legacy = await prisma.user.findUnique({ where: { email } });
    if (!legacy || !legacy.active) continue;
    await prisma.user.update({ where: { email }, data: { active: false } });
    console.log(`🔒 Desativado (convite pendente): ${email}`);
  }

  const users = await prisma.user.findMany({
    where: { storeId: store.id },
    select: { email: true, role: true, active: true },
    orderBy: { createdAt: 'asc' },
  });

  console.log('\nUsuários da loja (login por convite):');
  for (const user of users) {
    console.log(` - ${user.email} · ${user.role} · ${user.active ? 'ATIVO' : 'inativo'}`);
  }
  console.log('\nPara convidar: adicione o e-mail na tabela users (ativo) ou use INVITE_EMAILS.');
}

main()
  .catch((error) => {
    console.error('❌ Falha no seed de convites:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
