# Feature Handoff: Conflitos da base de conhecimento + orçamento do playbook

- **Data**: 2026-12-08
- **Agente / Plataforma**: DeepSeek Harness
- **Status**: ✅ Entregue (backend + UI + API); ⏳ verificação em produção e melhorias semânticas pendentes.

---

## 1. Objetivo

1. Corrigir o **orçamento do playbook**: 16 regras ativas cabiam em apenas 6/800 tokens; as regras de segurança (Pix, link, 7%, prazo, garantia) ficavam de fora.
2. Avisar o lojista, **na tela Aprendizados da IA**, quando a base tiver **conflitos** (loja física × endereço, Pix × parcelamento, frete grátis × taxa, garantia/material, CTA, links, duplicatas), para ele resolver na própria base.

## 2. Arquivos

- `server/services/learning.ts`: `PLAYBOOK_TOKEN_BUDGET` passou de **800** para **3000** (configurável por `PLAYBOOK_TOKEN_BUDGET`).
- `server/services/learningConflicts.ts` **(novo)**: detector heurístico de conflitos (playbook ativo × loja × produtos × respostas rápidas × base legada × config de CTA).
- `server/routes/learnings.ts`: `GET /api/learnings/conflicts` (ADMIN) devolve `{ conflicts, checkedAt }`.
- `src/types/index.ts`: tipos `LearningConflict*`.
- `src/services/api.ts`: `getLearningConflicts()`.
- `src/views/AILearningsView.tsx`: banner de conflitos, botão “Verificar de novo”, chips das fontes e “Editar aprendizado”; recarrega conflitos após criar/editar/arquivar/excluir.
- `.env.example`: `PLAYBOOK_TOKEN_BUDGET="3000"`.

## 3. Decisões

- **Não trocar o modelo**: o gpt-4o-mini tem contexto de 128k; 16 regras somam ~1.489 tokens. O limite de 800 era o gargalo, não o modelo.
- **Detector heurístico** (sem migration, sem custo de LLM): rápido, determinístico e explica o conflito. Ele marca “possível conflito” e não altera nada.
- **Escopo por loja** e rota ADMIN.
- **Conflitos com fontes estruturadas**: cadastro da loja, produtos, respostas rápidas, base legada e `AIConfig`.
- **UI**: banner no topo de Aprendizados da IA; ações para editar o aprendizado; para loja/produto/resposta rápida, o card indica onde ajustar.

## 4. Como testar

```powershell
# API (com cookie ADMIN)
GET /api/learnings/conflicts
# → 7 conflitos na base atual (loja/endereço, Pix×10x, frete×taxa, link VIP, CTA, handoff duplicado)

# Playground: qualquer pergunta
# DevLog deve mostrar playbookItems=16, playbookTokensEstimate≈1489, playbookOmitted=0

# UI: Aprendizados da IA
# → banner "N conflitos na base"; editar/arquivar; "Verificar de novo"
```

## 5. Pendências

- Conflitos **semânticos** que fogem das heurísticas: avaliar uma segunda passada com LLM (JSON, baixo custo) ou ampliar os tópicos.
- Ações diretas para **loja/produto/resposta rápida** (hoje o card só aponta a fonte).
- Pinçar/priorizar itens críticos no playbook e mostrar o orçamento usado na UI.
- `PLAYBOOK_TOKEN_BUDGET` por loja em `AIConfig` (hoje é global por env).
- Verificar a produção após o deploy (16 itens/0 omitidos + banner).
