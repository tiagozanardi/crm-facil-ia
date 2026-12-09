# Feature Handoff: Skill de testes de comunicação real

- **Data**: 2026-12-08
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Entregue e descoberta pelo DSH.

---

## 1. Objetivo

Transformar o processo que **funcionou de verdade** na rodada de 16 conversas (WhatsApp Web + Evolution) em uma **skill reutilizável**, para que os próximos chats não redescubram os mesmos problemas (pareamento do WhatsApp Business, `send?phone`, instância surda, “Eu Pessoal”, Uazapi, fixtures etc.).

## 2. Onde fica

- **Skill**: `C:\Users\tiago\Documents\Projetos\.dsh\skills\comunicacao-testes\SKILL.md`
- O DSH descobre automaticamente skills do projeto em `<raiz-do-repo>/.dsh/skills/` (e `.agents/skills/`) via `skill-filesystem`; não precisa instalar bundle nem configurar perfil.
- Para valer em **todos os projetos**, copie a pasta para `C:\Users\tiago\.dsh\skills\comunicacao-testes\`.

## 3. Como acionar

Em um chat novo, basta dizer algo como:

- “Use a skill `comunicacao-testes` e rode o teste real de comunicação da IA.”
- “Rode o teste de comunicação de 16 roteiros pelo processo que já funcionou.”
- “Carregue a skill `comunicacao-testes`.”

O agente vê a skill no catálogo e chama a ferramenta `skill` com o nome exato. Se o seu cliente expõe comandos de skill, `/comunicacao-testes` também deve funcionar (a skill é `user-invocable` por padrão). Não é preciso colar o runbook no chat.

## 4. O que a skill contém

- **Caminho de ouro**: pré-voo → escolha do driver → WhatsApp Web com Chrome de depuração (`--whatsapp-web --no-open-chat`) → verificação de 16 leads → feedback/regressão → limpeza.
- **O que NÃO funciona**: QR/pairing da Evolution para o `5640` (WhatsApp Business), `send?phone`, reusar instância surda, perfil logado no 5773, Uazapi no número de teste, fixtures.
- **Instância surda**: delete + create + webhook + QR no `554898205773`.
- **Verificação de conta** (`last-wid-md` = `554896535640`; “Eu Pessoal” é o contato da loja `5773`).
- **Playbook 3.000 tokens** (16 itens ≈ 1.489), `playbookItems`/`playbookOmitted`/`learningsUsed`.
- **Conflitos**: `GET /api/learnings/conflicts` + “Resolver com explicação”/“Reabrir”.
- **Arquivos e docs** relacionados.

## 5. Validação

- O catálogo de skills deste sessão mudou em tempo real para incluir `comunicacao-testes` após criar o arquivo.
- A ferramenta `skill` carregou o conteúdo com `Base directory: C:\Users\tiago\Documents\Projetos\.dsh\skills\comunicacao-testes`.
- A skill está commitada em `3328123`; o caminho antigo `skills/comunicacao-testes/SKILL.md` foi removido e as referências em HANDOFF/docs/README foram atualizadas.

## 6. Pendências

- Manter a skill atualizada quando o runner, o processo ou os números mudarem (editar o `SKILL.md` já basta; o DSH relê o arquivo).
- Se o projeto ganhar outro número/instância, revisar a seção 1 e 4.
- O deploy da Vercel da tela de conflitos ainda depende de um redeploy limpo (frente separada); a skill não depende disso.
