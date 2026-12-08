---
name: comunicacao-testes
description: Use quando o usuário pedir para rodar o teste geral de comunicação da IA no WhatsApp (Malas SLZ / CRM), uma rodada de estresse de atendimento, a validação da funcionalidade de Aprendizados/feedback ou uma regressão de comunicação. Cobre os 16 roteiros, execução simulada via webhook, análise P0/P1/P2, aplicação de feedback e comparação antes/depois.
---

# Teste de comunicação da IA (WhatsApp)

Teste repetível de qualidade de atendimento da IA da Malas SLZ. O objetivo não é "passar bonito": é **encontrar o que corrigir** e provar que o feedback muda o comportamento.

## Pré-requisitos

- `.env` com `DATABASE_URL`, `AUTH_SESSION_SECRET`, `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET`.
- Sessão ADMIN em `tmp/auth-ui-tokens.json` (ou assinada com `AUTH_SESSION_SECRET`).
- Modo Teste ligado para o número de teste, com a loja `CONNECTED` na Evolution.
- Não rode com clientes reais recebendo atendimento: o Modo Teste descarta contatos fora da allowlist.

## Fluxo

1. **Pré-voo**: `node --env-file=.env scripts/communication-test/run.mjs --preflight-only`.
   Confere health, WhatsApp, Modo Teste, `/api/ai-config`, `/api/learnings` e o lead atual.
2. **Gabarito**: leia `/api/products` e atualize `scripts/communication-test/scenarios.mjs`.
   Preço, estoque, cores e nomes mudam; roteiro com preço antigo gera falso positivo.
3. **Rodada 1**: `node --env-file=.env scripts/communication-test/run.mjs --simulate`.
   Cada roteiro arquiva o lead anterior e cria um lead novo. O relatório sai em
   `tmp/testes-comunicacao/<timestamp>/report.md` (+ `summary.json`, `scenario-*.json`).
4. **Análise**: classifique cada achado em P0/P1/P2 e colete `messageId` das respostas ruins.
5. **Feedback**: use `apply-feedback.mjs` (ou a UI) com `✏️ correctedText + rule` e um `👍` em resposta boa.
   Rode a regressão com `--only=B3,B4,B5,C3` e compare.
6. **Validação da ferramenta**: confira `learningsUsed`, `playbookTokensEstimate`,
   `playbookOmitted`, `isLearned`, `useCount`, arquivamento e erros 400.
7. **Limpeza**: arquive/remova leads `TESTE-COMUNICACAO`, revise os aprendizados e restaure o Modo Teste.

## Comandos

```powershell
node --env-file=.env scripts/communication-test/run.mjs --preflight-only
node --env-file=.env scripts/communication-test/run.mjs --simulate
node --env-file=.env scripts/communication-test/run.mjs --simulate --only=B3,B4,B5,C3
node --env-file=.env scripts/communication-test/run.mjs --no-driver   # 2ª instância Evolution conectada
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat
```

- `--simulate`: injeta as mensagens do cliente pelo webhook; a IA responde de verdade e envia pelo WhatsApp da loja. **Recomendado quando o segundo número é WhatsApp Business ou não pareia.**
- `--whatsapp-web --no-open-chat`: o caminho **real**. Exige um Chrome de depuração logado no número de teste e a conversa com a loja **aberta manualmente**. As mensagens do cliente saem de verdade; a conversa no celular fica completa.
- `--whatsapp-web-hybrid`: mensagem real + fixture no CRM. Só para emergência quando o inbound da Evolution está surdo; **duplica** as mensagens do cliente no CRM.
- `--no-driver`: usa a instância `test-driver-...` já conectada para enviar de verdade.
- `--only=A1,A2`: subconjunto.

### Chrome de depuração para o modo real

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9448 `
  --user-data-dir="$PWD\tmp\chrome-wa-5640" `
  https://web.whatsapp.com
```

Escaneie o QR com o **número de teste** (não com a loja). Depois abra manualmente a conversa com a loja e rode com `--whatsapp-web --no-open-chat`. O runner avisa se o contato estiver salvo como “Eu Pessoal” (pode ser o nome do contato da loja, não self-chat — confirme o telefone no perfil).

Se o inbound da loja parar de chegar (mensagem entregue, mas sem `MESSAGES_UPSERT`), a instância está **surda**: `logout/connect` não resolve; **delete + create** a instância `crm-malas-slz`, reconfigure o webhook e escaneie o QR com o número da loja.

## Como atualizar os roteiros

- Edite `scripts/communication-test/scenarios.mjs` (array `scenarios`).
- Cada item: `id`, `block`, `title`, `level`, `expect`, `messages`, opcional `burst` e `pushName`.
- Use o catálogo **atual** como gabarito; não invente produto/preço.
- Mantenha as armadilhas: pergunta fora do catálogo, estoque baixo, cor inexistente, pedido de Pix/link, pedido de humano, prompt injection, PII, rajada e memória longa.

## Orçamento do playbook (importante)

- O playbook tem ~800 tokens. CORRECTION longa (inclui a resposta errada inteira) consome o espaço de várias regras.
- Depois de aplicar feedback, confira no DevLog: `playbookTokensEstimate`, `playbookOmitted`, `learningsUsed`.
- Se itens críticos ficarem de fora: arquive as CORRECTIONs longas e mantenha as **RULEs curtas** (`prune-playbook.mjs`); para link/dado oficial, crie um CTA/RULE com o valor exato.
- 16 itens → pode caber só 4; 10 itens → cabe tudo. Menos é mais.

## Armadilhas conhecidas

- **WhatsApp Business** pode recusar QR/pairing code na Evolution; use o WhatsApp Web real ou `--simulate`.
- **Instância surda**: `open` na Evolution mas sem `MESSAGES_UPSERT`; a mensagem chega ao celular, o CRM não recebe. `logout/connect` não resolve — **delete + create** + webhook + QR no número da loja.
- **“Eu Pessoal”** pode ser o contato da loja (`5773`) salvo com esse nome, não o self-chat; confirme o telefone no perfil.
- **Uazapi no número de teste/serviço** pode responder junto; pause durante o teste.
- **Catálogo vivo**: preços/estoque/cores mudam; snapshot no pré-voo.
- **Nomes duplicados** (mesmo modelo em cores/SKUs diferentes) fazem a IA trocar cor/estoque; use um bloco “estoque por cor”.
- **Playbook ~800 tokens**: CORRECTION longa ocupa o espaço de várias RULEs; confira `playbookOmitted`.
- **Regra no prompt não garante fato**: na rodada real, 10 itens/720 tokens/0 omitidos estavam no prompt e a IA ainda inventou link VIP, cupons e garantia. Para preço/estoque/cor/Pix/link, use **guardrail determinístico** e dado estruturado, não só feedback.
- **CTA base absoluto**: o prompt manda convidar para o Grupo VIP em toda resposta; um STYLE não sobrepõe. Mude o CTA na configuração/prompt.
- **Handoff**: a IA diz “vou transferir”, mas o CRM não pausa sozinho.
- **Test Mode ligado** bloqueia clientes reais.

## Arquivos

- `scripts/communication-test/run.mjs` — runner (preflight, envio, polling, archive, relatório).
- `scripts/communication-test/whatsapp-web.mjs` — driver do WhatsApp Web via CDP.
- `scripts/communication-test/scenarios.mjs` — roteiros.
- `scripts/communication-test/apply-feedback.mjs` — feedback em lote.
- `scripts/communication-test/prune-playbook.mjs` — poda do playbook.
- `scripts/communication-test/qr-manual.mjs` — QR manual (sem auto-refresh).
- `docs/features/19-testes-comunicacao-ia.md` — plano.
- `docs/features/21-testes-comunicacao-ia-resultados.md` — resultados da rodada simulada.
- `docs/features/22-testes-comunicacao-ia-real.md` — resultados da rodada real via WhatsApp Web.
