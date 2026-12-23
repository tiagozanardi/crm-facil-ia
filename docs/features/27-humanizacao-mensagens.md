# Feature Handoff: Mensagens humanizadas (quebra por frase/emoji)

- **Data**: 2026-12-22
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Implementado e deployado; ⏳ rodada real de validação após o deploy pendente.

---

## 1. Objetivo

Deixar as respostas da IA no WhatsApp menos “bloco único” e mais humanas: cada frase/emoji
vira um **balão separado**. O ponto final de frase quebra a mensagem, mas **ponto decimal**
(`R$ 286.20`, `1.000`), **lista numerada** (`1.`, `2.`), **abreviação** (`Av.`, `Sra.`,
`etc.`), **URL** e **CNPJ/IP** não podem ser quebrados.

## 2. Regras do divisor (`server/services/humanize.ts`)

- `.`, `!` e `?` encerram a frase quando seguidos de espaço + início de frase (maiúscula/aspas);
- o **ponto final de frase é removido** do balão (“… consultora.” → “… consultora”), inclusive antes
  de emoji (“… consultora. 💳” → “… consultora 💳”); `!` e `?` permanecem;
- protege:
  - decimais e milhares (`286.20`, `1.000`), IP/CNPJ;
  - listas numeradas (`1.`, `2.`, inclusive dentro de texto);
  - abreviações (`Av.`, `Sra.`, `Sr.`, `Dr.`, `Dra.`, `Prof.`, `etc.`, `Ex.`, `Obs.`, `Tel.`…);
  - URLs e domínios;
  - reticências (quebra só no último ponto);
- **emoji** encerra o balão e o que vem depois vira outra mensagem; o emoji fica no fim do
  balão anterior. Emojis consecutivos ficam juntos;
- máximo **6 balões** por resposta; o restante fica no último;
- partes vazias são descartadas.

## 3. Onde é aplicado

- `server/services/whatsappFlow.ts` (`maybeAutoReplyToTestNumber`): cria uma `Message` por
  balão, envia cada uma em sequência (250 ms entre elas), atualiza a conversa com o último
  texto e devolve o texto **completo** para a Fase 2 detectar produto/preço e anexar foto.
- `server/routes/conversations.ts` (`POST /:leadId/ai-reply`): mesma quebra no botão
  “Responder com IA”; retorna `message` (primeiro balão), `messages` (todos) e mantém a
  detecção de foto pelo texto completo.
- Mensagens manuais do atendente **não** são quebradas — só respostas da IA.
- Fotos: a dedupe (`photoDedupe.ts`) e a detecção de cotação continuam usando o texto
  completo, então a quebra não faz a foto ser repetida nem “sumir”.

## 4. Decisões

- Ponto no **fim** do número não quebra; `286.20` continua `286.20`.
- Lista numerada fica junta para não transformar `1.`, `2.` em balões soltos.
- O emoji pertence ao balão anterior, não vira balão próprio (exceto quando está no início).
- Cap de 6 balões e intervalo de 250 ms para não floodar; ajustável se necessário.
- **Não** é prompt: a quebra é determinística no envio, então o modelo não precisa acertar
  formatação de bolha.

## 5. Validação

- Teste unitário com 13 casos: decimais, milhar, lista, `Av.`, `Sra.`, URL, CNPJ/telefone,
  reticências, emoji no meio/fim/início — todos passaram.
- Ponto final removido nos testes: “R$ 286.20 no Pix.” → “R$ 286.20 no Pix”; “Sra. Ana chegou.” →
  “Sra. Ana chegou”; `Av.` e reticências preservados; “R$ 286,20. 😊” → “R$ 286,20 😊”.
- Respostas reais do EX5 quebradas corretamente, por exemplo:
  - “Perfeito!” / “Qual modelo você gostaria de ver: GrandBag, Bogotá, Holanda ou Canadá? 😊”
  - “Sim!” / “A GrandBag é de bordo, padrão 10kg…” / “Ela é linda e feita em polipropileno. ✈️”
  - preço com `R$ 286,20` e `R$ 317.28` preservado.
- `tsc --noEmit -p tsconfig.server.json` e `npm run build` verdes.
- Commit: `3d8008b` (quebra) e `6096d7e` (remoção do ponto final).

## 6. Pendências

- Rodar uma conversa real após o deploy para confirmar os balões no WhatsApp (não foi
  enviada nenhuma mensagem depois do deploy ainda).
- Avaliar se 6 balões/250 ms é o ritmo ideal; ajustar se ficar picado ou lento.
- O `/api/conversations/:leadId/ai-reply` agora devolve `messages`; o frontend ainda usa
  `message` + polling. Se quiser render instantâneo dos demais balões, atualizar o
  `ChatView` para usar `messages`.
- Reavaliar com o modelo/guardrail atual (`gpt-6-luna` + guardrail de estoque).
