# Teste de comunicação da IA — harness

Runner reutilizável para rodar os roteiros de atendimento da IA no WhatsApp e validar o ciclo de feedback do CRM.

## Requisitos

- `.env` na raiz com `DATABASE_URL`, `AUTH_SESSION_SECRET`, `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET`.
- Sessão ADMIN em `tmp/auth-ui-tokens.json` (o runner assina o cookie se precisar).
- Modo Teste ligado para o número de teste e loja `CONNECTED` na Evolution.
- **Não rode com clientes reais**: o Modo Teste descarta contatos fora da allowlist.

## Comandos

```powershell
# pré-voo (não envia nada)
node --env-file=.env scripts/communication-test/run.mjs --preflight-only

# rodada completa — modo simulado (recomendado; não precisa parear o 2º celular)
node --env-file=.env scripts/communication-test/run.mjs --simulate

# subconjunto
node --env-file=.env scripts/communication-test/run.mjs --simulate --only=B3,B4,B5,C3

# modo driver real (se a 2ª instância estiver conectada)
node --env-file=.env scripts/communication-test/run.mjs --no-driver

# modo REAL pelo WhatsApp Web (Chrome de depuração + conversa da loja aberta)
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat

# emergência: real + fixture no CRM (duplica mensagens do cliente)
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web-hybrid --no-open-chat

# feedback em lote (edite RUN_DIR/messageId antes)
node --env-file=.env scripts/communication-test/apply-feedback.mjs

# poda do playbook (arquiva CORRECTIONs longas, mantém RULEs)
node --env-file=.env scripts/communication-test/prune-playbook.mjs
```

## Modos

- `--whatsapp-web --no-open-chat`: **caminho real**. Exige Chrome com `--remote-debugging-port=9448` logado no número de teste e a conversa com a loja aberta manualmente. As mensagens do cliente saem de verdade; a conversa no celular fica completa.
- `--whatsapp-web-hybrid --no-open-chat`: envia a mensagem real **e** injeta a mesma no webhook. Use só se o inbound da Evolution estiver surdo; **duplica** as mensagens do cliente no CRM.
- `--simulate`: injeta as mensagens do cliente no webhook. A IA responde de verdade e o envio pelo WhatsApp da loja é real. O único trecho simulado é a saída do cliente.
- `--no-driver`: usa a instância `test-driver-...` já conectada para enviar de verdade.
- `--preflight-only`: só checa health, WhatsApp, Modo Teste, config, playbook e lead.
- `--only=A1,A2`: roda um subconjunto.

## Saída

`tmp/testes-comunicacao/<timestamp>/`:

- `report.md`, `summary.json`, `preflight.json`;
- `scenario-<ID>.json` / `.md` (conversa, respostas, DevLogs);
- `archive-<lead>.json` (backup do lead antes de arquivar).

## Como atualizar

1. Leia `/api/products` e use o catálogo atual.
2. Edite `scenarios.mjs` (`id`, `block`, `title`, `level`, `expect`, `messages`, opcional `burst`/`pushName`).
3. Rode o pré-voo e depois a rodada.
4. Analise P0/P1/P2, aplique feedback e repita um subconjunto.

## Armadilhas

- Catálogo muda: preço/estoque antigos geram falso positivo.
- Instância `open` mas surda: mensagem entregue, CRM sem `MESSAGES_UPSERT`. `logout/connect` não resolve; **delete + create** + webhook + QR no número da loja.
- “Eu Pessoal” pode ser o contato da loja (`5773`) salvo com esse nome, não self-chat; confirme o telefone no perfil.
- Playbook ~800 tokens: CORRECTION longa ocupa o espaço de várias RULEs; confira `playbookOmitted`.
- Regra no prompt não garante fato: na rodada real, 10 itens/720 tokens/0 omitidos estavam no prompt e a IA ainda inventou link VIP/cupons/garantia. Para preço/estoque/cor/Pix/link, use guardrail determinístico.
- CTA base manda convidar em toda resposta; um STYLE não sobrepõe. Mude o CTA na configuração/prompt.
- Handoff: a IA diz que transfere, mas o CRM não pausa sozinho.
- WhatsApp Business pode recusar QR/pairing da Evolution; use WhatsApp Web real ou `--simulate`.

Mais detalhes: [`.dsh/skills/comunicacao-testes/SKILL.md`](../../.dsh/skills/comunicacao-testes/SKILL.md) e [`docs/features/21-testes-comunicacao-ia-resultados.md`](../../docs/features/21-testes-comunicacao-ia-resultados.md).
