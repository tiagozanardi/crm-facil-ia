import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { ensureDefaultProcessRules } from '../server/services/processRules.js';

async function main() {
  const prisma = new PrismaClient();
  try {
    const store = await prisma.store.findFirst({ orderBy: { createdAt: 'asc' } });
    if (!store) {
      console.error('Nenhuma loja encontrada para criar as regras padrão.');
      process.exitCode = 1;
      return;
    }
    const rules = await ensureDefaultProcessRules(store.id);
    console.log(
      `Loja ${store.name}: ${rules.length} regra(s) de atendimento —`,
      rules.map((rule) => `${rule.type}(${rule.enabled ? 'ativa' : 'pausada'})`).join(', '),
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
