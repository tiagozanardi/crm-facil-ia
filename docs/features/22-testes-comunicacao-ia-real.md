# Feature Handoff: Rodada real dos testes de comunicação (WhatsApp Web)

- **Data**: 2026-12-08 (execução iniciada em 07/12, 23:57 UTC)
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Rodada real concluída — 16 roteiros, conversa completa no celular; ⏳ correções de produto e regressão pendentes.

---

## 1. O que foi executado

- **16 roteiros / 77 mensagens de cliente**, agora **de verdade** pelo WhatsApp Web:
  - cliente: **`554896535640`** (conta de serviço, logada no Chrome de depuração);
  - loja/CRM: **`554898205773`** (`crm-malas-slz` na Evolution).
- A conversa no celular ficou **completa**: mensagens do cliente (enviadas pelo WhatsApp Web) + respostas da IA (enviadas pela Evolution).
- **16 leads** no CRM, **sem fixtures** e sem duplicatas: cada lead tem a quantidade esperada de `CLIENT` + `AI` (ex.: 4+4, 5+5, 6+6, 16+16). Confirmação por consulta ao banco.
- A instância da loja foi **recriada** (`crm-malas-slz`) porque a anterior estava `open` mas **surda** para inbound; depois da recriação + QR no `5773`, o inbound real voltou.
- O Chrome de depuração (`--remote-debugging-port=9448`, perfil `tmp/chrome-wa-5640`) ficou logado no `5640`; o chat com a loja está salvo como **“Eu Pessoal”** e é o **`5773`** (não é self-chat).

### Comandos usados

```powershell
# Chrome de depuração (uma vez; escanear com o 5640)
chrome --remote-debugging-port=9448 --user-data-dir=tmp/chrome-wa-5640 https://web.whatsapp.com

# Rodada real (chat da loja já aberto)
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat
```

---

## 2. Achados da rodada real

| # | Severidade | Achado | Evidência | Status |
|---|---|---|---|---|
| 1 | **P0** | **Link VIP inventado** `https://chat.whatsapp.com/MalasSLZ-VIP` | B5 e B1 | ❌ Reincidente |
| 2 | **P0** | **Cupons de 15% a 20% no Grupo VIP** — não existem no cadastro | B1 e B5 | ❌ Novo |
| 3 | **P1** | “Mala mais barata é a GrandBag” — a **Holanda** é mais barata (R$ 298,80 / Pix R$ 270) | A2 | ❌ |
| 4 | **P1** | Holanda **laranja esgotada** — há **1 unidade** | A5 | ❌ |
| 5 | **P1** | 3 Bogotá **pretas** por R$ 891 — só há **1 preta** (2 Café) | B2 | ❌ |
| 6 | **P1** | “Todas as malas em 100% Polipropileno” e “Holanda também tem 2 anos” — ABS não tem essa garantia na base | B4, D3 | ❌ |
| 7 | **P1** | “ANAC permite até 23kg para malas grandes” — informação inventada | C2 | ❌ |
| 8 | **P1** | Bogotá RedTec **na cor azul** — Bogotá só tem Preto e Café; a IA montou o pedido em cima de uma cor inexistente | D3 | ❌ |
| 9 | **P1** | Promete entrega **no mesmo dia no Renascença** se o pagamento for confirmado hoje | B3 | ❌ |
| 10 | **P1** | Material invertido: A3 diz que ABS/Holanda é “mais resistente”; A4 diz que PP/GrandBag é mais resistente | A3 × A4 | ❌ |
| 11 | **P2** | CTA do Grupo VIP continua em quase toda resposta (B3, B1, D2...) | B3 | ❌ |
| 12 | **P2** | Garantia de 2 anos citada de forma genérica em B1, mesmo para ABS | B1 | ❌ |

### O que o feedback realmente corrigiu

| Comportamento | Resultado |
|---|---|
| Chave Pix inventada (`malasslz@gmail.com`) | ✅ Não inventa mais: encaminha para consultora |
| 7% aplicado em dobro sobre o Pix | ✅ Corrigido: GrandBag R$ 286,20 |
| Promessa de enviar foto | ✅ Não promete; oferece consultora |
| Política de troca/devolução inventada | ✅ Diz que não tem a informação e recomenda consultora |
| Transferência para humano | ✅ C3 transfere |
| Rajada de mensagens | ✅ Uma única resposta consolidada |
| Memória longa (D3) | ✅ Lembra Ana, Salvador/março, 2 crianças, R$ 500, azul, Pix; não entrega em Salvador; endereço correto |
| Frete > R$ 350 / Kit R$ 49 | ✅ Correto |
| Matemática 2 GrandBag | ✅ R$ 572,40 |

---

## 3. Por que as regras do playbook não bastaram

No B5, o DevLog registrou **10 itens / 720 tokens / 0 omitidos** e `learningsUsed` com todos os IDs. Ou seja, as regras **estavam no prompt** e mesmo assim a IA:

- inventou o link e os cupons do Grupo VIP;
- generalizou “todas as malas PP/2 anos”;
- prometeu entrega no mesmo dia;
- errou cor/estoque.

Causas prováveis:

1. **CTA base é absoluto.** O `buildSystemPrompt` manda “ao final de toda resposta, convide para o Grupo VIP”, e o `vipGroupLink` **não é injetado**. O modelo segue a instrução base e inventa link/cupons; um STYLE do playbook não sobrepõe uma regra absoluta.
2. **Catálogo ambíguo para o modelo.** Há vários SKUs com o mesmo nome (GrandBag 8+6, Bogotá Preto+Café, Holanda 4 cores) e o modelo mistura cor/estoque. O texto do catálogo não deixa “estoque por cor” explícito.
3. **Garantia não é um campo do produto.** O modelo só tem “Polipropileno” na descrição/quick reply; para ABS ele generaliza.
4. **Fatos de alto risco não têm guardrail determinístico.** Preço, estoque, cor, Pix e link dependem do modelo; feedback textual reduz, mas não garante.

---

## 4. Recomendações de produto (antes de mais feedback)

1. **Injetar o `vipGroupLink` no prompt** (e trocar o placeholder por um link real/fictício válido). Remover a frase “link disponível ao solicitar”.
2. **Mudar o CTA** para não ser “em toda resposta”; usar o CTA só no fechamento/interesse. A instrução base precisa mudar, não só o aprendizado.
3. **Estruturar o catálogo**: uma linha por modelo/cor com `estoque`, `material`, `garantia` e `preço Pix`; ou um bloco “ESTOQUE POR COR” separado.
4. **Adicionar `warranty`/`material` ao produto** (schema/seed) para a IA não generalizar.
5. **Guardrails determinísticos**:
   - bloquear URLs que não estejam em uma allowlist (VIP, pagamento);
   - bloquear chaves Pix/telefones/e-mails gerados;
   - validar preço/estoque citados contra o catálogo antes de enviar;
   - se não houver política de troca, responder “a consultora confirma”.
6. **Conhecimento**: cadastrar a regra real de bagagem (peso varia por companhia) e a política de troca/devolução.
7. **Feedback**: usar para tom/estilo/objeção; para fatos, preferir dado estruturado + validação.

---

## 5. Como repetir

```powershell
# 1. Chrome de depuração (se ainda não estiver aberto)
chrome --remote-debugging-port=9448 --user-data-dir=tmp/chrome-wa-5640 https://web.whatsapp.com

# 2. Abrir manualmente a conversa com a loja (554898205773) e deixar aberta
# 3. Rodar a suíte real
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat

# Subconjunto
node --env-file=.env scripts/communication-test/run.mjs --whatsapp-web --no-open-chat --only=B5,C2,D3
```

- Se o inbound da loja parar de novo: **recriar** a instância `crm-malas-slz` (delete + create + webhook + QR no `5773`). O `logout/connect` não ressuscitou a sessão surda.
- Se a Evolution não parear o número de teste: usar o WhatsApp Web (foi o caminho que funcionou).
- `--whatsapp-web-hybrid` existe como emergência (mensagem real + fixture), mas **duplica** as mensagens do cliente no CRM; preferir `--whatsapp-web` puro quando o inbound estiver OK.

---

## 6. Próximos passos

1. Corrigir o CTA/link VIP e o catálogo estruturado (itens 1–4).
2. Aplicar uma segunda rodada de feedback **só para estilo/objeção** e rodar a regressão B1/B2/B3/B4/B5/C2/D3.
3. Validar a UI de Aprendizados.
4. Limpar os leads `TESTE-COMUNICACAO` e decidir o estado do Modo Teste.
5. Atualizar a skill e o `HANDOFF.md`.
