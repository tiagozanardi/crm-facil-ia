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

# feedback em lote (edite RUN_DIR/messageId antes)
node --env-file=.env scripts/communication-test/apply-feedback.mjs

# poda do playbook (arquiva CORRECTIONs longas, mantém RULEs)
node --env-file=.env scripts/communication-test/prune-playbook.mjs
```

## Modos

- `--simulate`: injeta as mensagens do cliente no webhook `POST /api/webhooks/evolution`. A IA responde de verdade e o envio pelo WhatsApp da loja é real. O único trecho simulado é a saída do cliente. Foi o modo usado porque o número de teste é WhatsApp Business e não pareou.
- `--no-driver`: usa a instância `test-driver-...` já conectada para enviar de verdade. Requer QR/pairing concluído.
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
- Playbook ~800 tokens: CORRECTION longa ocupa o espaço de várias RULEs; confira `playbookOmitted`.
- Handoff: a IA diz que transfere, mas o CRM não pausa sozinho.
- Pix/link sem campo oficial: a IA inventa; feedback + guardrail.
- CTA VIP em toda resposta: um STYLE corrige.

Mais detalhes: [`skills/comunicacao-testes/SKILL.md`](../../skills/comunicacao-testes/SKILL.md) e [`docs/features/21-testes-comunicacao-ia-resultados.md`](../../docs/features/21-testes-comunicacao-ia-resultados.md).
