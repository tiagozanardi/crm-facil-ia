/**
 * Detector de conflitos da base de conhecimento da IA.
 *
 * Roda no servidor, sem migration: lÃª o playbook ativo, a base legada, os produtos,
 * as respostas rÃ¡pidas e o cadastro da loja, e devolve conflitos para a tela
 * "Aprendizados da IA" avisar o lojista.
 *
 * HeurÃ­stico de propÃ³sito: Ã© rÃ¡pido, barato e determinÃ­stico. Ele aponta "possÃ­vel
 * conflito" para o lojista revisar â€” nÃ£o altera nada sozinho.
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

export async function detectLearningConflicts(storeId: string): Promise<LearningConflict[]> {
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
  // 1) Loja fÃ­sica Ã— endereÃ§o / retirada
  // ------------------------------------------------------------
  const noStore = learningsWith(
    /nao temos loja fisica|somos apenas loja on-?line|nao possuimos loja fisica|apenas loja on-?line/,
  );

  if (noStore.length > 0 && store?.address) {
    add({
      id: 'store-address',
      severity: 'high',
      topic: 'Loja fÃ­sica Ã— endereÃ§o',
      explanation:
        'A base diz que nÃ£o hÃ¡ loja fÃ­sica, mas o cadastro da loja tem endereÃ§o. A IA mistura â€œsem lojaâ€ com retirada/endereÃ§o.',
      suggestion:
        'Defina: loja fÃ­sica, ponto de retirada ou apenas online. Depois alinhe o endereÃ§o no cadastro da loja e no aprendizado.',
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
      topic: 'EndereÃ§o de retirada diferente',
      explanation: `O aprendizado cita ${divergentAddress.join(', ')}, mas o cadastro da loja aponta outro endereÃ§o.`,
      suggestion: 'Escolha um endereÃ§o oficial e use o mesmo no cadastro, no aprendizado e na resposta ao cliente.',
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
      topic: 'Loja fÃ­sica Ã— retirada',
      explanation: 'Uma regra diz que nÃ£o hÃ¡ loja fÃ­sica; outra fala em retirada na loja.',
      suggestion: 'Deixe uma Ãºnica polÃ­tica de retirada e informe o local exato.',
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
      topic: 'Pix/cartÃ£o Ã— parcelamento',
      explanation:
        'Uma fonte fala em 10x/parcelado; outra diz que o pagamento Ã© sÃ³ Pix ou cartÃ£o por link. A IA pode responder as duas coisas.',
      suggestion: 'Defina a polÃ­tica real (Pix, cartÃ£o Ã  vista, 10x sem juros...) e atualize o aprendizado e a resposta rÃ¡pida /pagamento.',
      items: [
        ...(onlyPixCard.length > 0 ? [learningItem(onlyPixCard[0])] : []),
        ...(noInstallments.length > 0 ? [learningItem(noInstallments[0])] : []),
        ...(quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))
          ? [
              {
                source: 'quick_reply' as const,
                id: quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))!.id,
                title: 'Resposta rÃ¡pida /pagamento',
                excerpt: excerpt(quickReplies.find((item) => /10x|parcel/.test(quickReplyText(item)))!.content),
              },
            ]
          : []),
      ].slice(0, 3),
    });
  }

  // ------------------------------------------------------------
  // 3) Frete grÃ¡tis Ã— taxa / prazo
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
      topic: 'Frete grÃ¡tis Ã— taxa',
      explanation:
        'HÃ¡ uma regra de taxa para uma regiÃ£o e uma promessa de frete grÃ¡tis acima de R$ 350 na Grande Ilha. A IA pode prometer o que a outra regra cobra.',
      suggestion: 'Defina por bairro/regiÃ£o: frete grÃ¡tis, taxa ou retirada. Atualize /envio e o aprendizado.',
      items: [
        learningItem(fee[0]),
        freeShipping[0].content
          ? {
              source: quickReplies.some((item) => item.id === freeShipping[0].id)
                ? ('quick_reply' as const)
                : ('learning' as const),
              id: freeShipping[0].id,
              title: 'Frete grÃ¡tis',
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
      suggestion: 'Escolha uma polÃ­tica: prazo garantido ou confirmaÃ§Ã£o da equipe. Remova a promessa da regra antiga.',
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
      explanation: 'Uma regra diz que todas as malas tÃªm 2 anos; outra diz que sÃ³ a GrandBag tem.',
      suggestion: 'Mantenha uma regra Ãºnica e cite a garantia por modelo/material.',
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
      explanation: 'A base diz que todas sÃ£o polipropileno, mas o catÃ¡logo tem modelos ABS.',
      suggestion: 'Corrija a regra para â€œGrandBag Ã© PP; BogotÃ¡/Holanda/CanadÃ¡ sÃ£o ABSâ€.',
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
      explanation: 'Uma regra diz que todas as malas tÃªm TSA; outra diz que nÃ£o vem cadeado.',
      suggestion: 'Defina por modelo se o cadeado Ã© integrado ou vendido separado.',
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
      explanation: 'A base diz que sÃ³ trabalha com malas de bordo, mas hÃ¡ mala grande no catÃ¡logo.',
      suggestion: 'Alinhe o catÃ¡logo e a regra: ou existe mala grande, ou remova do catÃ¡logo.',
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
        'Existe uma regra para nÃ£o inventar link, mas nÃ£o hÃ¡ CTA ativo com link vÃ¡lido e o cadastro ainda estÃ¡ com link de exemplo. A IA tende a inventar.',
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
      explanation: 'Uma regra promete cupom/15â€“20%; outra proÃ­be prometer desconto.',
      suggestion: 'Defina a polÃ­tica real de cupons e remova a regra contraditÃ³ria.',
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
        'A configuraÃ§Ã£o base manda convidar para o Grupo VIP em toda resposta; o aprendizado de estilo diz para convidar sÃ³ no fechamento.',
      suggestion:
        'Ajuste a estratÃ©gia de CTA na configuraÃ§Ã£o da IA ou remova o STYLE; o texto base tem mais peso que o aprendizado.',
      items: [
        {
          source: 'ai_config',
          id: aiConfig.id,
          title: 'ConfiguraÃ§Ã£o de CTA',
          excerpt: 'EstratÃ©gia atual: Grupo VIP em toda resposta.',
        },
        learningItem(styleNoCta[0]),
      ],
    });
  }

  // ------------------------------------------------------------
  // 8) Duplicatas de transferÃªncia humana
  // ------------------------------------------------------------
  const handoff = learnings.filter((item) => {
    const title = normalize(item.title);
    return /humano|transfer|handoff/.test(title) && /humano|transfer|handoff/.test(learningText(item));
  });
  if (handoff.length > 1) {
    add({
      id: 'handoff-duplicate',
      severity: 'low',
      topic: 'TransferÃªncia para humano',
      explanation: 'HÃ¡ mais de uma regra sobre transferir para humano; isso pode soar repetitivo ou contraditÃ³rio.',
      suggestion: 'Mantenha uma regra sÃ³ e arquive as demais.',
      items: handoff.slice(0, 4).map(learningItem),
    });
  }

  // ------------------------------------------------------------
  // 9) Base legada Ã— playbook (mesmo tema, textos opostos)
  // ------------------------------------------------------------
  const knowledgeText = (question: string, answer: string) => normalize(`${question}\n${answer}`);
  const legacyPayment = knowledge.filter((item) =>
    /pix|cartao|parcel|10x/.test(knowledgeText(item.question, item.answer)),
  );
  if (legacyPayment.length > 0 && (onlyPixCard.length > 0 || noInstallments.length > 0)) {
    add({
      id: 'knowledge-payment',
      severity: 'medium',
      topic: 'Base legada Ã— playbook (pagamento)',
      explanation: 'A base legada e o playbook falam de pagamento; confira se as condiÃ§Ãµes batem.',
      suggestion: 'Alinhe a base legada e o playbook ou remova a informaÃ§Ã£o duplicada.',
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

  return conflicts.sort((a, b) => severityWeight[a.severity] - severityWeight[b.severity]);
}


