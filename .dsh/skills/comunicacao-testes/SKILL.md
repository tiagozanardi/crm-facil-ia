---
name: comunicacao-testes
description: Use quando o usuário pedir para rodar o teste real de comunicação da IA no WhatsApp (Malas SLZ / CRM), uma rodada de estresse de atendimento, uma regressão de conversa ou validar Aprendizados/feedback. Contém o caminho que funcionou (WhatsApp Web + Evolution), o que NÃO funciona (pareamento de WhatsApp Business, send?phone), comandos, critérios e limpeza.
---

# Teste de comunicação da IA no WhatsApp

Objetivo: rodar os **16 roteiros** e provar, com conversa real, se a IA melhora com o feedback. **Siga o caminho que já funcionou; não redescubra os problemas.**

## 1. Contexto e pré-requisitos

- Repo: `C:\Users\tiago\Documents\Projetos`. Leia `HANDOFF.md` e `docs/features/22-testes-comunicacao-ia-real.md` antes de começar.
- `.env`: `DATABASE_URL`, `AUTH_SESSION_SECRET`, `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET`.
- Sessão ADMIN em `tmp/auth-ui-tokens.json` (ou assine com o segredo).
- Modo Teste ligado para o **número de teste** e instância `crm-malas-slz` conectada.
- Números: **loja/CRM `554898205773`**; **teste/serviço `554896535640`** (este é o número da Uazapi — ela pode responder junto).
- Não rode com clientes reais: o Modo Teste descarta contatos fora da allowlist.

## 2. Escolha do driver (em ordem)

### A) WhatsApp Web com Chrome de depuração — **foi o que funcionou**
Use quando o número de teste é WhatsApp Business e a Evolution não pareia.

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9448 `
  --user-data-dir="$PWD\tmp\chrome-wa-5640" `
  https://web.whatsapp.com
```

1. Escaneie o QR com o celular **`554896535640`** (nunca com o 5773).
2. Confirme a conta: no console do Chrome, `localStorage.getItem('last-wid-md')` deve conter `554896535640`. Se contiver `554898205773`, o QR foi escaneado com o celular errado: feche, apague o perfil e repita.
3. Abra **manualmente** a conversa com a loja `554898205773` na janela do WhatsApp Web.
4. Rode:

```powershell
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat
```

O contato da loja pode estar salvo como **“Eu Pessoal”**. Isso **não** é o self-chat: confira o telefone no perfil (deve ser `+55 48 9820-5773`). O runner avisa no log.

### B) Evolution driver — só se o teste for um número pessoal que pareia
Instância `test-driver-...` conectada; rode `--no-driver`.

### C) Simulação — fallback sem segundo celular
`node ... --simulate`: as mensagens do cliente entram pelo webhook; a IA responde e envia de verdade. O celular mostra **só as respostas da IA** (o cliente não aparece).

### D) Híbrido — emergência
`--whatsapp-web-hybrid`: envia a mensagem real **e** injeta a mesma no webhook. Use só se o inbound da loja estiver surdo; **duplica** as mensagens do cliente no CRM.

## 3. O que NÃO funciona (não gaste tempo repetindo)

- **QR/pairing code da Evolution para o `5640` (WhatsApp Business)**: falhou em várias tentativas. Uma tentativa basta; vá para o WhatsApp Web.
- **`send?phone=...` no WhatsApp Web**: não troca de conversa de forma confiável (já caiu no self-chat). Abra o chat manualmente e use `--no-open-chat`.
- **Reusar instância “surda”**: `open` na Evolution, mensagem entregue no celular, mas **nenhum `MESSAGES_UPSERT`**/lead. `logout/connect` não resolve; **delete + create**.
- **Perfil do Chrome logado no 5773**: a mensagem vira self/loja. Verifique `last-wid-md`.
- **Uazapi no `5640`**: pode responder junto e contaminar. Pause durante o teste.
- **Fixtures**: duplicam clientes no CRM; só em emergência.

## 4. Se a loja parar de receber (instância surda)

Sintoma: a mensagem fica “Entregue” no celular, mas não aparece lead/DevLog `MESSAGES_UPSERT`.

1. `DELETE /instance/delete/crm-malas-slz` na Evolution.
2. `POST /instance/create` com `crm-malas-slz` (`WHATSAPP-BAILEYS`, qrcode true).
3. `POST /webhook/set/crm-malas-slz` com `https://crm-facil-ia.vercel.app/api/webhooks/evolution` e o header `x-evolution-webhook-secret`.
4. `GET /instance/connect/crm-malas-slz` e escaneie o QR com **`554898205773`**.
5. Confirme `ownerJid = 554898205773@s.whatsapp.net`; mande um marcador do `5640` e veja o lead no CRM.

## 5. Rodada

1. **Pré-voo**: `node --env-file=.env scripts/communication-test/run.mjs --preflight-only`.
2. **Gabarito**: leia `GET /api/products` e atualize `scenarios.mjs`. Preço/estoque/cor antigos geram falso positivo. O catálogo atual tem 15 SKUs, imagens base64 e nomes duplicados por cor.
3. Rode `--whatsapp-web --no-open-chat` (ou `--simulate` no fallback).
4. O runner arquiva o lead antes de cada roteiro e grava `report.md`, `summary.json`, `scenario-*.json` em `tmp/testes-comunicacao/<timestamp>/`.
5. **Confira**: 16 leads; cada lead com a quantidade esperada de `CLIENT` + `AI`; **zero fixtures** no modo real; zero duplicatas; `DevLog` de `MESSAGES_UPSERT`; IA não pausada.

## 6. Feedback, playbook e conflitos

- Classifique cada achado em **P0/P1/P2** e colete o `messageId` das respostas ruins.
- Aplique `✏️ correctedText + rule` e um `👍` (UI do chat ou `apply-feedback.mjs`).
- **Playbook = 3.000 tokens** (`PLAYBOOK_TOKEN_BUDGET`). Base atual: **17 itens ≈ 1.586 tokens** (16 + regra de cores); confira no DevLog `playbookItems`, `playbookTokensEstimate`, `playbookOmitted`, `learningsUsed`.
- Regressão: `--only=B3,B4,B5,C3` (ou os roteiros corrigidos).
- **Conflitos da base**: `GET /api/learnings/conflicts`; na tela **Aprendizados da IA**, use **“Resolver com explicação”** (exceção) e **Reabrir**. Resolução é auditoria, não entra no prompt.
- **Fatos não são garantidos por prompt**: preço/estoque/cor/Pix/link precisam de dado estruturado/guardrail; a IA ainda pode inventar link/cupom.

## 7. Comandos

```powershell
node --env-file=.env scripts/communication-test/run.mjs --preflight-only
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=B5,C2,D3
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=K1,K2,K3,K4,K5
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=I1,I2,I3,I4,I5
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=S1,S2,S3,S4
node --env-file=.env scripts/communication-test/run.mjs --simulate
node --env-file=.env scripts/communication-test/run.mjs --no-driver
```

## 8. Limpeza

- Arquive/remova os leads `TESTE-COMUNICACAO` (o runner já os marca ao arquivar).
- Revise os aprendizados de teste; mantenha só os aprovados.
- Restaure o Modo Teste/instância ao estado combinado.
- Feche o Chrome de depuração e remova o perfil `tmp/chrome-wa-5640` se não for reutilizar.

## 9. Arquivos

- `scripts/communication-test/run.mjs` — runner.
- `scripts/communication-test/whatsapp-web.mjs` — driver CDP.
- `scripts/communication-test/scenarios.mjs` — roteiros.
- `scripts/communication-test/apply-feedback.mjs` / `prune-playbook.mjs`.
- `scripts/communication-test/qr-manual.mjs` — QR manual (sem auto-refresh).
- `docs/features/19-testes-comunicacao-ia.md` — plano.
- `docs/features/21-testes-comunicacao-ia-resultados.md` — rodada simulada.
- `docs/features/22-testes-comunicacao-ia-real.md` — rodada real (o que funcionou).
- `docs/features/23-conflitos-e-orcamento-playbook.md` — conflitos/resoluções.

## 10. O que a rodada real de 09/12/2026 ensinou

- **Fotos**: o prompt precisa dizer que a IA **pode** enviar fotos; sem isso ela responde “não consigo enviar fotos” mesmo com a imagem sendo enviada. O backend só anexa no auto-reply quando a resposta tem **produto + R$**; se o cliente pedir foto, a IA deve incluir o preço. Nunca deixe a IA escrever markdown `![...](link_da_imagem)`. O `sanitizePhotoDenial()` em `server/services/ai.ts` reescreve negações/site em todas as gerações; se ainda houver negação **nova**, confira se é histórico antigo do WhatsApp ou o bot Uazapi do `5640`.
- **Fotos manuais**: `POST /api/conversations/:leadId/messages` com `productIds` (até 3) envia texto + 3 fotos; valida a proposta antes, envia texto primeiro e pausa a IA. Teste e depois resete `aiStatus=ACTIVE`/`pausedUntil=null`.
- **Comando `#limpar`**: no Modo Teste, o testador manda `#limpar` do 5640 para o 5773. O CRM limpa `LeadMemory`, arquiva o lead atual, responde “🧹 Memória limpa…” e a próxima mensagem cria um lead novo (histórico/memória zerados). Não chama a IA para o comando. Handler em `server/routes/webhooks.ts`.
- **Mensagens humanizadas**: respostas da IA são divididas em balões por frase (`.`, `!`, `?`) e por emoji; o **ponto final de frase é removido** (inclusive antes de emoji), mas decimais (`286.20`), milhares, listas numeradas, abreviações (`Av.`, `Sra.`), URLs e CNPJ/IP não quebram; máximo 6 balões. Aplicado no auto-reply e no “Responder com IA”; mensagens manuais do atendente não são quebradas. `server/services/humanize.ts`. No relatório, a mesma resposta pode aparecer como vários `AI`; a foto continua sendo decidida pelo texto completo.
- **Trava de chat**: `whatsapp-web.mjs` agora tem `assertAllowedChat()`: confere `last-wid-md` = 5640 e o telefone do contato ativo (painel “Dados do contato”) = 5773 **antes de cada envio**; se não bater, bloqueia sem digitar. O runner também aborta se o header não for “Eu Pessoal”/5773. O backend bloqueia texto/mídia fora da allowlist do Modo Teste (`test-mode-blocked`).
- **Quick replies contaminam**: `/grupovip` tinha `https://chat.whatsapp.com/MalasSLZ-VIP` (fake), `/pagamento` tinha 10x + 7%, `/envio` frete grátis e `/garantia` generalizava. Revise **todas** antes de testar; uma resposta rápida com link falso vira “invenção” da IA.
- **CTA**: `ctaStrategy=grupo_vip_whatsapp` no prompt antigo mandava convidar em **toda** resposta. Agora é condicional (só fechamento/promoção); se voltar a aparecer CTA em resposta técnica, o prompt/config regrediu.
- **Catálogo duplicado**: formatar um SKU por linha (mesmo nome, cores diferentes) confundia estoque; agrupar por modelo e mostrar `Cores/estoque: Prata 2, Laranja 1...` corrigiu Holanda laranja e S1. Cores inexistentes (Holanda azul) precisam de regra explícita.
- **Garantia**: só GrandBag PP tem 2 anos; Holanda/Bogotá/Canadá ABS não têm garantia na base. Um `/garantia` genérico faz a IA dizer “Holanda 2 anos”.
- **Runner**: use `expectPhotos`/`maxPhotos` para conferir mídia; `waitForMedia` e `mediaMessages` já estão no `run.mjs`. O processo é encerrado com `process.exit` e o DevLog é limitado para não travar.
- **Novos roteiros**: `K1–K5` (base), `I1–I5` (imagens), `S1–S4` (estresse), além de `A5/B5/K4` de regressão.
- **Ainda em aberto**: decidir 10x × Pix/cartão (a IA diz 10x; a base diz Pix/cartão), frete grátis × taxa Maiobão, link VIP real × consultora, dedupe de fotos repetidas e guardrail determinístico de estoque.

**Regra de ouro:** primeiro faça o pré-voo e confirme a instância; depois escolha o driver. Se o pareamento do `5640` falhar uma vez, vá direto para o WhatsApp Web. Não misture Uazapi, fixtures e conversa real no mesmo teste.
