/**
 * Detector de conflitos da base de conhecimento da IA.
 *
 * Roda no servidor, sem migration: lê o playbook ativo, a base legada, os produtos,
 * as respostas rápidas e o cadastro da loja, e devolve conflitos para a tela
 * "Aprendizados da IA" avisar o lojista.
 *
 * Heurístico de propósito: é rápido, barato e determinístico. Ele aponta "possível
 * conflito" para o lojista revisar - não altera nada sozinho.
 */
import { CTAStrategy, LearningKind, LearningStatus, ProductCategory, type AILearning } from '@prisma/client';
import { prisma } from '../db.js';

export type ConflictSeverity = 'high' | 'medium' | 'low';
export type ConflictSource = 'learning' | 'knowledge' | 'product' | 'store' | 'quick_reply' | 'ai_config';

export interface ConflictItem {
  source: ConflictSource;
  id: string;
  title: string;
  excerpt: string;
}

export interface LearningConflict {
  id: string;
  severity: ConflictSeverity;
  topic: string;
  explanation: string;
  suggestion: string;
  items: ConflictItem[];
}

export interface ResolvedLearningConflict {
  conflictKey: string;
  topic: string;
  status: string;
  resolution: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConflictDetectionResult {
  conflicts: LearningConflict[];
  resolved: ResolvedLearningConflict[];
}

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const learningText = (item: AILearning) =>
  normalize(`${item.title}\n${item.content}\n${item.example ?? ''}`);

const learningItem = (item: AILearning): ConflictItem => ({
  source: 'learning',
  id: item.id,
  title: item.title,
  excerpt: item.content.replace(/\s+/g, ' ').slice(0, 180),
});

const excerpt = (value: string | null | undefined, size = 180) =>
  String(value ?? '').replace(/\s+/g, ' ').slice(0, size);

const severityWeight: Record<ConflictSeverity, number> = { high: 0, medium: 1, low: 2 };

export async function detectLearningConflicts(storeId: string): Promise<ConflictDetectionResult> {
  const [store, learnings, products, quickReplies, knowledge, aiConfig] = await Promise.all([
    prisma.store.findUnique({ where: { id: storeId } }),
    prisma.aILearning.findMany({
      where: { storeId, status: LearningStatus.ACTIVE },
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.product.findMany({ where: { storeId, active: true }, orderBy: { name: 'asc' } }),
    prisma.quickReply.findMany({ where: { storeId }, orderBy: { createdAt: 'asc' } }),
    prisma.aIKnowledge.findMany({ where: { storeId }, take: 20 }),
    prisma.aIConfig.findFirst({ where: { storeId } }),
  ]);

  const conflicts: LearningConflict[] = [];
  const add = (conflict: LearningConflict) => {
    if (!conflicts.some((item) => item.id === conflict.id)) conflicts.push(conflict);
  };

  const learningsWith = (pattern: RegExp) => learnings.filter((item) => pattern.test(learningText(item)));

  // ------------------------------------------------------------
  // 1) Loja física x endereço / retirada
  // ------------------------------------------------------------
  const noStore = learningsWith(
    /nao temos loja fisica|somos apenas loja on-?line|nao possuimos loja fisica|apenas loja on-?line/,
  );

  if (noStore.length > 0 && store?.address) {
    add({
      id: 'store-address',
      severity: 'high',
      topic: 'Loja física x endereço',
      explanation:
        'A base diz que não há loja física, mas o cadastro da loja tem endereço. A IA mistura "sem loja" com retirada/endereço.',
      suggestion:
        'Defina: loja física, ponto de retirada ou apenas online. Depois alinhe o endereço no cadastro da loja e no aprendizado.',
      items: [
        learningItem(noStore[0]),
        { source: 'store', id: store.id, title: 'Cadastro da loja', excerpt: excerpt(store.address) },
      ],
    });
  }

  const addressTokens = ['franceses', 'holandes', 'calhau', 'ivar saldanha', 'cohatrac', 'renascenca'];
  const storeAddressText = normalize(`${store?.address ?? ''} ${store?.name ?? ''}`);
  const mentionedAddress = addressTokens.filter((token) =>
    noStore.some((item) => learningText(item).includes(token)),
  );
  const divergentAddress = mentionedAddress.filter((token) => !storeAddressText.includes(token));

  if (noStore.length > 0 && divergentAddress.length > 0 && store) {
    add({
      id: 'store-pickup-address',
      severity: 'high',
      topic: 'Endereço de retirada diferente',
      explanation: `O aprendizado cita ${divergentAddress.join(', ')}, mas o cadastro da loja aponta outro endereço.`,
      suggestion: 'Escolha um endereço oficial e use o mesmo no cadastro, no aprendizado e na resposta ao cliente.',
      items: [
        learningItem(noStore[0]),
        { source: 'store', id: store.id, title: 'Cadastro da loja', excerpt: excerpt(store.address) },
      ],
    });
  }

  const pickup = learningsWith(/(retirada|retirar) (na|da|em) loja|retirada no local/).filter(
    (item) => !noStore.some((other) => other.id === item.id) && !/(pagamento|pix|cartao)/.test(learningText(item)),
  );
  if (noStore.length > 0 && pickup.length > 0) {
    add({
      id: 'store-pickup-policy',
      severity: 'high',
      topic: 'Loja física x retirada',
      explanation: 'Uma regra diz que não há loja física; outra fala em retirada na loja.',
      suggestion: 'Deixe uma única política de retirada e informe o local exato.',
      items: [learningItem(noStore[0]), learningItem(pickup[0])],
    });
  }

  // ------------------------------------------------------------
  // 2) Formas de pagamento
  // ------------------------------------------------------------
  const quickReplyText = (item: { title: string; content: string }) =>
    normalize(`${item.title}\n${item.content}`);

  const installments = [
    ...learnings.filter((item) => /10x|10 vezes|parcel/.test(learningText(item))),
    ...quickReplies.filter((item) => /10x|10 vezes|parcel/.test(quickReplyText(item))),
  ];

  const onlyPixCard = learningsWith(
    /pix ou cartao|somente pix|apenas pix|pix e cartao|cartao por link|pix ou cartao de credito/,
  );
  const noInstallments = learningsWith(/nao parcelamos|sem parcelamento|nao trabalhamos com parcel/);

  if (installments.length > 0 && (onlyPixCard.length > 0 || noInstallments.length > 0)) {
    add({
      id: 'payment-installments',
      severity: 'high',
      topic: 'Pix/cartão x parcelamento',
      explanation:
        'Uma fonte fala em 10x/parcelado; outra diz que o pagamento é só Pix ou cartão por link. A IA pode responder as duas coisas.',
      suggestion: 'Defina a política real (Pix, cartão à vista, 10x sem juros...) e atualize o aprendizado e a resposta rápida /pagamento.',
      items: [
        ...(onlyPixCard.length > 0 ? [learningItem(onlyPixCard[0])] : []),
        ...(noInstallments.length > 0 ? [learningItem(noInstallments[0])] : []),
        ...(quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))
          ? [
              {
                source: 'quick_reply' as const,
                id: quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))!.id,
                title: 'Resposta rápida /pagamento',
                excerpt: excerpt(quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))!.content),
              },
            ]
          : []),
      ].slice(0, 3),
    });
  }

  // ------------------------------------------------------------
  // 3) Frete grátis x taxa / prazo
  // ------------------------------------------------------------
  const fee = learningsWith(/(taxa|frete cobrado|cobrado)/).filter((item) =>
    /(maiobao|paco|grande ilha|entrega|bairro)/.test(learningText(item)),
  );
  const freeShipping = [
    ...learnings.filter((item) => /frete gratis|gratis acima|acima de r\$?\s*350|350.*gratis/.test(learningText(item))),
    ...quickReplies.filter((item) => /frete gratis|gratis acima|acima de r\$?\s*350|350.*gratis/.test(quickReplyText(item))),
  ];

  if (fee.length > 0 && freeShipping.length > 0) {
    add({
      id: 'delivery-fee',
      severity: 'medium',
      topic: 'Frete grátis x taxa',
      explanation:
        'Há uma regra de taxa para uma região e uma promessa de frete grátis acima de R$ 350 na Grande Ilha. A IA pode prometer o que a outra regra cobra.',
      suggestion: 'Defina por bairro/região: frete grátis, taxa ou retirada. Atualize /envio e o aprendizado.',
      items: [
        learningItem(fee[0]),
        freeShipping[0].content
          ? {
              source: quickReplies.some((item) => item.id === freeShipping[0].id)
                ? ('quick_reply' as const)
                : ('learning' as const),
              id: freeShipping[0].id,
              title: 'Frete grátis',
              excerpt: excerpt(freeShipping[0].content),
            }
          : learningItem(fee[0]),
      ].slice(0, 3),
    });
  }

  const sameDay = learningsWith(/mesmo dia|entrega hoje|chega hoje/);
  const noPromise = learningsWith(/nao prometa prazo|confirmar prazo|equipe confirma/);
  if (sameDay.length > 0 && noPromise.length > 0) {
    add({
      id: 'delivery-promise',
      severity: 'medium',
      topic: 'Prazo de entrega',
      explanation: 'Uma regra promete mesmo dia/hoje; outra manda confirmar o prazo com a equipe.',
      suggestion: 'Escolha uma política: prazo garantido ou confirmação da equipe. Remova a promessa da regra antiga.',
      items: [learningItem(sameDay[0]), learningItem(noPromise[0])],
    });
  }

  // ------------------------------------------------------------
  // 4) Garantia / material
  // ------------------------------------------------------------
  const allWarranty = learningsWith(/todas as malas/).filter((item) =>
    /(2 anos|garantia)/.test(learningText(item)),
  );
  const onlyGrandBag = learningsWith(/(so a grandbag|apenas a grandbag|somente a grandbag)/).filter((item) =>
    /(2 anos|garantia)/.test(learningText(item)),
  );
  if (allWarranty.length > 0 && onlyGrandBag.length > 0) {
    add({
      id: 'warranty-generalization',
      severity: 'high',
      topic: 'Garantia de 2 anos',
      explanation: 'Uma regra diz que todas as malas têm 2 anos; outra diz que só a GrandBag tem.',
      suggestion: 'Mantenha uma regra única e cite a garantia por modelo/material.',
      items: [learningItem(allWarranty[0]), learningItem(onlyGrandBag[0])],
    });
  }

  const allPolypropylene = learningsWith(/todas as malas/).filter((item) =>
    /(polipropileno|\bpp\b)/.test(learningText(item)),
  );
  const absProducts = products.filter((product) =>
    /abs|bogot|holanda|canada/i.test(`${product.name} ${product.description ?? ''}`),
  );
  if (allPolypropylene.length > 0 && absProducts.length > 0) {
    add({
      id: 'material-generalization',
      severity: 'high',
      topic: 'Material das malas',
      explanation: 'A base diz que todas são polipropileno, mas o catálogo tem modelos ABS.',
      suggestion: 'Corrija a regra para "GrandBag é PP; Bogotá/Holanda/Canadá são ABS".',
      items: [
        learningItem(allPolypropylene[0]),
        ...absProducts.slice(0, 2).map((product) => ({
          source: 'product' as const,
          id: product.id,
          title: product.name,
          excerpt: excerpt(product.description || product.name),
        })),
      ],
    });
  }

  // ------------------------------------------------------------
  // 5) Cadeado/TSA
  // ------------------------------------------------------------
  const allTsa = learningsWith(/todas as malas/).filter((item) => /(cadeado|tsa)/.test(learningText(item)));
  const noTsa = learningsWith(/(nao vem com cadeado|nao possui cadeado|sem cadeado|nao tem cadeado)/);
  if (allTsa.length > 0 && noTsa.length > 0) {
    add({
      id: 'tsa-conflict',
      severity: 'high',
      topic: 'Cadeado TSA',
      explanation: 'Uma regra diz que todas as malas têm TSA; outra diz que não vem cadeado.',
      suggestion: 'Defina por modelo se o cadeado é integrado ou vendido separado.',
      items: [learningItem(allTsa[0]), learningItem(noTsa[0])],
    });
  }

  // ------------------------------------------------------------
  // 6) Tamanho / mala grande
  // ------------------------------------------------------------
  const onlyBordo = learningsWith(
    /(apenas|so) (as )?malas? de bordo|trabalhamos apenas com malas de bordo/,
  );
  const largeProducts = products.filter(
    (product) => product.category === ProductCategory.MEDIA_GRANDE || /mala grande|28kg/i.test(product.name),
  );
  if (onlyBordo.length > 0 && largeProducts.length > 0) {
    add({
      id: 'size-conflict',
      severity: 'medium',
      topic: 'Tamanho das malas',
      explanation: 'A base diz que só trabalha com malas de bordo, mas há mala grande no catálogo.',
      suggestion: 'Alinhe o catálogo e a regra: ou existe mala grande, ou remova do catálogo.',
      items: [
        learningItem(onlyBordo[0]),
        ...largeProducts.slice(0, 2).map((product) => ({
          source: 'product' as const,
          id: product.id,
          title: product.name,
          excerpt: excerpt(product.description || product.name),
        })),
      ],
    });
  }

  // ------------------------------------------------------------
  // 7) Link VIP / cupons / CTA
  // ------------------------------------------------------------
  const noLinkInvention = learningsWith(/nunca invente link|nao invente link|nao invente links/);
  const activeLinkCta = learnings.filter(
    (item) => item.kind === LearningKind.CTA && /https?:\/\//.test(item.content) && !/exemplo/i.test(item.content),
  );
  if (
    noLinkInvention.length > 0 &&
    activeLinkCta.length === 0 &&
    (!store?.vipGroupLink || /exemplo/i.test(store.vipGroupLink))
  ) {
    add({
      id: 'vip-link-missing',
      severity: 'medium',
      topic: 'Link do Grupo VIP',
      explanation:
        'Existe uma regra para não inventar link, mas não há CTA ativo com link válido e o cadastro ainda está com link de exemplo. A IA tende a inventar.',
      suggestion: 'Cadastre o link real e crie um CTA ativo com ele; ou oriente a IA a encaminhar para a consultora.',
      items: [
        learningItem(noLinkInvention[0]),
        {
          source: 'store',
          id: store?.id ?? 'store',
          title: 'Link VIP no cadastro',
          excerpt: excerpt(store?.vipGroupLink || '(vazio)'),
        },
      ],
    });
  }

  const coupon = learningsWith(/cupom|15%|20%/);
  const noDiscount = learningsWith(/nao ofereca desconto|nao prometa desconto|nunca ofereca desconto|nao de desconto/);
  if (coupon.length > 0 && noDiscount.length > 0) {
    add({
      id: 'discount-conflict',
      severity: 'high',
      topic: 'Desconto/cupom',
      explanation: 'Uma regra promete cupom/15-20%; outra proíbe prometer desconto.',
      suggestion: 'Defina a política real de cupons e remova a regra contraditória.',
      items: [learningItem(coupon[0]), learningItem(noDiscount[0])],
    });
  }

  const styleNoCta = learnings.filter(
    (item) =>
      item.kind === LearningKind.STYLE &&
      /(cta|grupo vip)/.test(learningText(item)) &&
      /(fechamento|nao convide|toda resposta)/.test(learningText(item)),
  );
  if (aiConfig?.ctaStrategy === CTAStrategy.GRUPO_VIP_WHATSAPP && styleNoCta.length > 0) {
    add({
      id: 'cta-config-style',
      severity: 'medium',
      topic: 'CTA do Grupo VIP',
      explanation:
        'A configuração base manda convidar para o Grupo VIP em toda resposta; o aprendizado de estilo diz para convidar só no fechamento.',
      suggestion:
        'Ajuste a estratégia de CTA na configuração da IA ou remova o STYLE; o texto base tem mais peso que o aprendizado.',
      items: [
        {
          source: 'ai_config',
          id: aiConfig.id,
          title: 'Configuração de CTA',
          excerpt: 'Estratégia atual: Grupo VIP em toda resposta.',
        },
        learningItem(styleNoCta[0]),
      ],
    });
  }

  // ------------------------------------------------------------
  // 8) Duplicatas de transferência humana
  // ------------------------------------------------------------
  const handoff = learnings.filter((item) => {
    const title = normalize(item.title);
    return /humano|transfer|handoff/.test(title) && /humano|transfer|handoff/.test(learningText(item));
  });
  if (handoff.length > 1) {
    add({
      id: 'handoff-duplicate',
      severity: 'low',
      topic: 'Transferência para humano',
      explanation: 'Há mais de uma regra sobre transferir para humano; isso pode soar repetitivo ou contraditório.',
      suggestion: 'Mantenha uma regra só e arquive as demais.',
      items: handoff.slice(0, 4).map(learningItem),
    });
  }

  // ------------------------------------------------------------
  // 9) Base legada x playbook (mesmo tema, textos opostos)
  // ------------------------------------------------------------
  const knowledgeText = (question: string, answer: string) => normalize(`${question}\n${answer}`);
  const legacyPayment = knowledge.filter((item) =>
    /pix|cartao|parcel|10x/.test(knowledgeText(item.question, item.answer)),
  );
  if (legacyPayment.length > 0 && (onlyPixCard.length > 0 || noInstallments.length > 0)) {
    add({
      id: 'knowledge-payment',
      severity: 'medium',
      topic: 'Base legada x playbook (pagamento)',
      explanation: 'A base legada e o playbook falam de pagamento; confira se as condições batem.',
      suggestion: 'Alinhe a base legada e o playbook ou remova a informação duplicada.',
      items: [
        {
          source: 'knowledge',
          id: legacyPayment[0].id,
          title: legacyPayment[0].question,
          excerpt: excerpt(legacyPayment[0].answer),
        },
        learningItem((onlyPixCard[0] ?? noInstallments[0])!),
      ],
    });
  }

  const sorted = conflicts.sort((a, b) => severityWeight[a.severity] - severityWeight[b.severity]);

  const resolutions = await prisma.learningConflictResolution.findMany({
    where: { storeId },
    orderBy: { updatedAt: 'desc' },
  });
  const resolvedKeys = new Set(resolutions.map((row) => row.conflictKey));

  return {
    conflicts: sorted.filter((conflict) => !resolvedKeys.has(conflict.id)),
    resolved: resolutions.map((row) => {
      const conflict = sorted.find((item) => item.id === row.conflictKey);
      return {
        conflictKey: row.conflictKey,
        topic: conflict?.topic ?? row.conflictKey,
        status: row.status,
        resolution: row.resolution,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    }),
  };
}

const CONFLICT_KEY_PATTERN = /^[a-z0-9-]+$/;

/** Marca um conflito como resolvido com a explicação/exceção do lojista. */
export async function resolveLearningConflict(
  storeId: string,
  conflictKey: string,
  resolution: string,
  status: string = 'resolved',
): Promise<ResolvedLearningConflict> {
  const key = String(conflictKey ?? '').trim();
  if (!CONFLICT_KEY_PATTERN.test(key)) {
    const error = new Error('Chave de conflito inválida.');
    (error as { statusCode?: number }).statusCode = 400;
    throw error;
  }

  const text = String(resolution ?? '').trim().slice(0, 2000);
  if (text.length < 10) {
    const error = new Error('Explique o motivo com pelo menos 10 caracteres.');
    (error as { statusCode?: number }).statusCode = 400;
    throw error;
  }

  const safeStatus = status === 'ignored' ? 'ignored' : 'resolved';
  const row = await prisma.learningConflictResolution.upsert({
    where: { storeId_conflictKey: { storeId, conflictKey: key } },
    create: { storeId, conflictKey: key, resolution: text, status: safeStatus },
    update: { resolution: text, status: safeStatus },
  });

  const conflict = (await detectLearningConflicts(storeId)).resolved.find(
    (item) => item.conflictKey === key,
  );
  return {
    conflictKey: row.conflictKey,
    topic: conflict?.topic ?? row.conflictKey,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Remove a resolução: o conflito volta a aparecer. */
export async function reopenLearningConflict(storeId: string, conflictKey: string): Promise<number> {
  const key = String(conflictKey ?? '').trim();
  if (!CONFLICT_KEY_PATTERN.test(key)) {
    const error = new Error('Chave de conflito inválida.');
    (error as { statusCode?: number }).statusCode = 400;
    throw error;
  }
  const result = await prisma.learningConflictResolution.deleteMany({
    where: { storeId, conflictKey: key },
  });
  return result.count;
}


