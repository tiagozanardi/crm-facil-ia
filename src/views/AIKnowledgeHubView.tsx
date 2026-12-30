import React, { useState } from 'react';
import { Brain, Settings2 } from 'lucide-react';
import { AILearningsView } from './AILearningsView';
import { ProcessRulesView } from './ProcessRulesView';

type KnowledgeTab = 'learnings' | 'rules';

/**
 * Hub "Aprendizados da IA": comunicaÃ§Ã£o (playbook/feedback) em uma aba e
 * processo (regras de atendimento configurÃ¡veis) na outra. A OpÃ§Ã£o B do
 * desenho de produto separa explicitamente essas duas camadas.
 */
export const AIKnowledgeHubView: React.FC = () => {
  const [tab, setTab] = useState<KnowledgeTab>('learnings');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5 bg-white rounded-2xl border border-gray-100 shadow-xs p-1.5">
        <button
          type="button"
          onClick={() => setTab('learnings')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
            tab === 'learnings'
              ? 'bg-brand-50 text-brand-700 border border-brand-200'
              : 'text-gray-500 hover:bg-gray-50 border border-transparent'
          }`}
        >
          <Brain className="w-3.5 h-3.5" />
          Aprendizados da IA
        </button>
        <button
          type="button"
          onClick={() => setTab('rules')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
            tab === 'rules'
              ? 'bg-brand-50 text-brand-700 border border-brand-200'
              : 'text-gray-500 hover:bg-gray-50 border border-transparent'
          }`}
        >
          <Settings2 className="w-3.5 h-3.5" />
          Regras de atendimento
        </button>
      </div>
      {tab === 'rules' ? <ProcessRulesView /> : <AILearningsView />}
    </div>
  );
};
