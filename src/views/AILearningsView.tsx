import React, { useEffect, useMemo, useState } from 'react';
import { useCRM } from '../context/CRMContext';
import { apiService } from '../services/api';
import { LearningImportModal } from '../components/LearningImportModal';
import {
  AILearning,
  LearningConflict,
  ResolvedLearningConflict,
  LearningKind,
  LearningStatus,
} from '../types';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  FileUp,
  GraduationCap,
  Lightbulb,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  Sparkles,
  Target,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';

/**
 * Ordem de exibição = ordem de prioridade no prompt (ver `server/services/learning.ts`).
 * O lojista vê primeiro o que mais pesa no comportamento da IA.
 */
const KIND_ORDER: LearningKind[] = [
  'correction',
  'rule',
  'objection',
  'cta',
  'faq',
  'style',
];

const KIND_META: Record<
  LearningKind,
  { label: string; description: string; icon: React.ElementType; accent: string }
> = {
  correction: {
    label: 'Correções',
    description: 'O que a IA não deve repetir (✏️ no chat)',
    icon: Pencil,
    accent: 'text-rose-600 bg-rose-50 border-rose-200',
  },
  rule: {
    label: 'Regras do negócio',
    description: 'Pix, entrega, retirada, troca, garantia...',
    icon: Scale,
    accent: 'text-brand-600 bg-brand-50 border-brand-200',
  },
  objection: {
    label: 'Objeções',
    description: 'Como responder "está caro" e "vou pensar"',
    icon: Lightbulb,
    accent: 'text-amber-600 bg-amber-50 border-amber-200',
  },
  cta: {
    label: 'Chamadas para ação',
    description: 'Como convidar o cliente para fechar',
    icon: Target,
    accent: 'text-emerald-600 bg-emerald-50 border-emerald-200',
  },
  faq: {
    label: 'Perguntas frequentes',
    description: 'Respostas aprovadas pela loja (👍 no chat)',
    icon: BookOpen,
    accent: 'text-sky-600 bg-sky-50 border-sky-200',
  },
  style: {
    label: 'Jeito de falar',
    description: 'Tom, gírias e cumprimentos',
    icon: Sparkles,
    accent: 'text-purple-600 bg-purple-50 border-purple-200',
  },
};

const SOURCE_LABELS: Record<AILearning['source'], string> = {
  feedback: 'Feedback no chat',
  manual: 'Cadastro manual',
  upload: 'Conversa importada',
};

const STATUS_META: Record<
  LearningStatus,
  { label: string; className: string }
> = {
  active: { label: 'Ativo', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  pending: { label: 'Pendente', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  archived: { label: 'Arquivado', className: 'bg-gray-100 text-gray-500 border-gray-200' },
};

const EMPTY_FORM = { kind: 'rule' as LearningKind, title: '', content: '', example: '' };

function humanKind(kind: LearningKind): string {
  return KIND_META[kind].label;
}

export const AILearningsView: React.FC = () => {
  const { addNotification, setCurrentView } = useCRM();

  const [learnings, setLearnings] = useState<AILearning[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    correction: true,
    rule: true,
    objection: true,
    cta: true,
    faq: true,
    style: true,
  });

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<AILearning | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  const [editStatus, setEditStatus] = useState<LearningStatus>('active');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleting, setDeleting] = useState<AILearning | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [conflicts, setConflicts] = useState<LearningConflict[]>([]);
  const [resolvedConflicts, setResolvedConflicts] = useState<ResolvedLearningConflict[]>([]);
  const [conflictsLoading, setConflictsLoading] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState<LearningConflict | null>(null);
  const [resolutionText, setResolutionText] = useState('');
  const [resolutionBusy, setResolutionBusy] = useState(false);

  const load = async (notifyOnError = false) => {
    setLoading(true);
    const [data, conflictState] = await Promise.all([
      apiService.getLearnings(),
      apiService.getLearningConflicts(),
    ]);
    setConflicts(conflictState.conflicts);
    setResolvedConflicts(conflictState.resolved);
    if (data) {
      setLearnings(data);
      setError(null);
    } else {
      setError('Não foi possível carregar os aprendizados. Verifique se o backend está online.');
      if (notifyOnError) addNotification('⚠️ Não foi possível carregar os aprendizados da IA.');
    }
    setLoading(false);
  };

  const refreshConflicts = async () => {
    setConflictsLoading(true);
    try {
      const state = await apiService.getLearningConflicts();
      setConflicts(state.conflicts);
      setResolvedConflicts(state.resolved);
    } finally {
      setConflictsLoading(false);
    }
  };

  const openResolveConflict = (conflict: LearningConflict) => {
    setResolvingConflict(conflict);
    setResolutionText('');
  };

  const handleResolveConflict = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resolvingConflict || resolutionBusy) return;
    if (resolutionText.trim().length < 10) {
      addNotification('⚠️ Explique o motivo com pelo menos 10 caracteres.');
      return;
    }

    setResolutionBusy(true);
    try {
      await apiService.resolveLearningConflict(resolvingConflict.id, resolutionText.trim());
      addNotification('✅ Conflito resolvido. A explicação ficou registrada.');
      setResolvingConflict(null);
      setResolutionText('');
      await refreshConflicts();
    } catch (err: any) {
      addNotification(`⚠️ ${err?.message || 'Não foi possível resolver o conflito.'}`);
    } finally {
      setResolutionBusy(false);
    }
  };

  const handleReopenConflict = async (conflictKey: string) => {
    const ok = await apiService.reopenLearningConflict(conflictKey);
    if (!ok) {
      addNotification('⚠️ Não foi possível reabrir o conflito.');
      return;
    }
    addNotification('Conflito reaberto: ele volta a aparecer na lista.');
    await refreshConflicts();
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = useMemo(
    () => learnings.filter((item) => showArchived || item.status !== 'archived'),
    [learnings, showArchived],
  );

  const activeCount = learnings.filter((item) => item.status === 'active').length;
  const archivedCount = learnings.filter((item) => item.status === 'archived').length;
  const pendingCount = learnings.filter((item) => item.status === 'pending').length;

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form.title.trim() || !form.content.trim() || saving) return;

    setSaving(true);
    try {
      const created = await apiService.createLearning({
        kind: form.kind,
        title: form.title,
        content: form.content,
        ...(form.example.trim() ? { example: form.example } : {}),
      });
      setLearnings((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setForm(EMPTY_FORM);
      setFormOpen(false);
      setExpanded((prev) => ({ ...prev, [created.kind]: true }));
      addNotification('✨ Aprendizado salvo! A IA já usa nas próximas respostas.');
      void refreshConflicts();
    } catch (err: any) {
      addNotification(`⚠️ ${err?.message || 'Não foi possível salvar o aprendizado.'}`);
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (item: AILearning) => {
    setEditing(item);
    setEditForm({
      kind: item.kind,
      title: item.title,
      content: item.content,
      example: item.example ?? '',
    });
    setEditStatus(item.status);
  };

  const handleEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || savingEdit) return;

    setSavingEdit(true);
    try {
      const updated = await apiService.updateLearning(editing.id, {
        kind: editForm.kind,
        title: editForm.title,
        content: editForm.content,
        example: editForm.example.trim() ? editForm.example : null,
        status: editStatus,
      });
      setLearnings((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setEditing(null);
      addNotification('Aprendizado atualizado.');
      void refreshConflicts();
    } catch (err: any) {
      addNotification(`⚠️ ${err?.message || 'Não foi possível atualizar o aprendizado.'}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleStatus = async (item: AILearning, status: LearningStatus) => {
    try {
      const updated = await apiService.updateLearning(item.id, { status });
      setLearnings((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
      addNotification(
        status === 'active' ? 'Aprendizado reativado: já vale no prompt.' : 'Aprendizado arquivado.',
      );
      void refreshConflicts();
    } catch (err: any) {
      addNotification(`⚠️ ${err?.message || 'Não foi possível alterar o status.'}`);
    }
  };

  const handleDelete = async () => {
    if (!deleting || deletingBusy) return;
    setDeletingBusy(true);
    try {
      const ok = await apiService.removeLearning(deleting.id);
      if (!ok) {
        addNotification('⚠️ Não foi possível excluir o aprendizado.');
        return;
      }
      setLearnings((prev) => prev.filter((item) => item.id !== deleting.id));
      addNotification('Aprendizado excluído de vez.');
      setDeleting(null);
      void refreshConflicts();
    } finally {
      setDeletingBusy(false);
    }
  };

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl p-5 border border-gray-100 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-graphite-900 flex items-center gap-2">
            <Brain className="w-5 h-5 text-brand-500" />
            Aprendizados da IA
          </h2>
          <p className="text-xs text-gray-500 mt-1">
            O que a IA aprendeu com você. Tudo aqui entra no prompt de todas as conversas —
            regras primeiro, estilo depois.
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-2.5">
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              {activeCount} ativo{activeCount === 1 ? '' : 's'}
            </span>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                {pendingCount} pendente{pendingCount === 1 ? '' : 's'}
              </span>
            )}
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-gray-100 text-gray-600 border border-gray-200">
              {archivedCount} arquivado{archivedCount === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCurrentView('ai_config')}
            className="px-3 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 flex items-center gap-1.5 transition-colors"
            title="Ajustar tom, emojis, gírias e CTA da IA"
          >
            <Sparkles className="w-3.5 h-3.5 text-purple-500" />
            Linguagem da IA
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <FileUp className="w-4 h-4" />
            Importar conversas
          </button>

          <button
            type="button"
            onClick={() => setFormOpen((prev) => !prev)}
            className="px-3 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Novo aprendizado
          </button>

          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="p-2 rounded-xl bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            title="Recarregar os aprendizados do banco"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Conflitos detectados na base (loja física, pagamento, garantia, CTA...) */}
      {conflicts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-amber-900">
                    {conflicts.length} conflito{conflicts.length === 1 ? '' : 's'} na base
                  </h3>
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    A IA pode misturar estas informações. Resolva na base antes de testar.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshConflicts()}
                  disabled={conflictsLoading}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-amber-800 text-[11px] font-semibold hover:bg-amber-100 disabled:opacity-50 flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${conflictsLoading ? 'animate-spin' : ''}`} />
                  Verificar de novo
                </button>
              </div>

              <div className="mt-3 space-y-2">
                {conflicts.map((conflict) => (
                  <div key={conflict.id} className="bg-white rounded-xl border border-amber-200 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          conflict.severity === 'high'
                            ? 'bg-rose-100 text-rose-700'
                            : conflict.severity === 'medium'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {conflict.severity === 'high'
                          ? 'Alta'
                          : conflict.severity === 'medium'
                            ? 'Média'
                            : 'Baixa'}
                      </span>
                      <span className="text-xs font-bold text-graphite-900">{conflict.topic}</span>
                    </div>
                    <p className="text-[11px] text-gray-700 mt-1">{conflict.explanation}</p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {conflict.items.map((item) => (
                        <span
                          key={`${item.source}-${item.id}`}
                          title={item.excerpt}
                          className="text-[10px] bg-gray-50 border border-gray-200 rounded-md px-2 py-1 text-gray-600"
                        >
                          {item.source === 'learning'
                            ? 'Aprendizado'
                            : item.source === 'product'
                              ? 'Produto'
                              : item.source === 'store'
                                ? 'Loja'
                                : item.source === 'quick_reply'
                                  ? 'Resposta rápida'
                                  : item.source === 'knowledge'
                                    ? 'Base legada'
                                    : 'Configuração'}
                          : {item.title}
                        </span>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                      <p className="text-[10px] text-amber-800">{conflict.suggestion}</p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(() => {
                          const learningItem = conflict.items.find((item) => item.source === 'learning');
                          if (!learningItem) return null;
                          const target = learnings.find((row) => row.id === learningItem.id);
                          if (!target) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => openEdit(target)}
                              className="px-2 py-1 rounded-md bg-brand-50 text-brand-700 text-[10px] font-bold hover:bg-brand-100 flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" />
                              Editar aprendizado
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => openResolveConflict(conflict)}
                          className="px-2 py-1 rounded-md bg-emerald-50 text-emerald-700 text-[10px] font-bold hover:bg-emerald-100 flex items-center gap-1"
                        >
                          <Check className="w-3 h-3" />
                          Resolver com explicação
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {resolvedConflicts.length > 0 && (
        <details open className="bg-white rounded-2xl border border-gray-200 p-4">
          <summary className="cursor-pointer text-xs font-bold text-gray-700 flex items-center gap-2">
            <Check className="w-3.5 h-3.5 text-emerald-600" />
            Conflitos resolvidos ({resolvedConflicts.length})
          </summary>
          <div className="mt-3 space-y-2">
            {resolvedConflicts.map((item) => (
              <div key={item.conflictKey} className="rounded-xl border border-gray-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Resolvido
                    </span>
                    <span className="text-xs font-bold text-graphite-900">{item.topic}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleReopenConflict(item.conflictKey)}
                    className="px-2 py-1 rounded-md bg-gray-100 text-gray-700 text-[10px] font-bold hover:bg-gray-200 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reabrir
                  </button>
                </div>
                <p className="text-[11px] text-gray-600 mt-1.5 whitespace-pre-wrap">{item.resolution}</p>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Dica: importação de conversas + feedback no chat */}
      <div className="flex items-start gap-2 text-[11px] text-sky-800 bg-sky-50 border border-sky-200 rounded-xl p-3">
        <GraduationCap className="w-4 h-4 mt-0.5 shrink-0 text-sky-600" />
        <span>
          <strong>Duas formas de ensinar:</strong> importe várias conversas que deram certo em
          <strong> Importar conversas</strong> (a IA extrai os padrões e você aprova), ou use{' '}
          <strong>👍 Usar sempre</strong> / <strong>✏️ Corrigir</strong> em qualquer resposta da IA
          no chat — o aprendizado entra na hora.
        </span>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void load(true)}
              className="mt-1 font-bold underline hover:opacity-80"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      )}

      {/* Formulário de cadastro manual (fatia A) */}
      {formOpen && (
        <form
          onSubmit={handleCreate}
          className="bg-white rounded-2xl p-5 border border-brand-200 shadow-xs space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-graphite-900 flex items-center gap-2">
              <Plus className="w-4 h-4 text-brand-500" />
              Ensinar a IA manualmente
            </h3>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-4">
              <label className="text-[11px] font-semibold text-gray-700">Tipo</label>
              <select
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as LearningKind })}
                className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs text-gray-800"
              >
                {KIND_ORDER.map((kind) => (
                  <option key={kind} value={kind}>
                    {humanKind(kind)}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-8">
              <label className="text-[11px] font-semibold text-gray-700">Título curto</label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                maxLength={120}
                placeholder="Ex.: Pix com 7% de desconto"
                className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-gray-700">
              O que a IA deve fazer (instrução clara)
            </label>
            <textarea
              value={form.content}
              onChange={(e) => setForm({ ...form, content: e.target.value })}
              rows={3}
              maxLength={2000}
              placeholder="Ex.: Sempre informar que o Pix tem 7% de desconto e oferecer o link de pagamento."
              className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
            />
          </div>

          <div>
            <label className="text-[11px] font-semibold text-gray-700">
              Exemplo real (opcional)
            </label>
            <textarea
              value={form.example}
              onChange={(e) => setForm({ ...form, example: e.target.value })}
              rows={2}
              maxLength={1200}
              placeholder="Ex.: Cliente: tem desconto no Pix? / Loja: sim, 7%!"
              className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || !form.title.trim() || !form.content.trim()}
              className="px-4 py-2 rounded-lg bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-40 flex items-center gap-1.5"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {saving ? 'Salvando...' : 'Salvar e ensinar'}
            </button>
          </div>
        </form>
      )}

      {/* Filtro de arquivados */}
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-[11px] font-medium text-gray-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
            className="accent-brand-500"
          />
          Mostrar aprendizados arquivados
        </label>
        <span className="text-[10px] text-gray-400">
          {visible.length} de {learnings.length} itens
        </span>
      </div>

      {/* Estado vazio */}
      {!loading && learnings.length === 0 && !error && (
        <div className="bg-white rounded-2xl p-8 border border-gray-200 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto">
            <Brain className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-graphite-900">A IA ainda não aprendeu nada</h3>
          <p className="text-xs text-gray-500 max-w-md mx-auto">
            Importe conversas que deram certo (a IA extrai os padrões e você aprova), dê{' '}
            <strong>👍 Usar sempre</strong> ou <strong>✏️ Corrigir</strong> numa resposta da IA no
            chat, ou cadastre uma regra manualmente.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="px-4 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 inline-flex items-center gap-1.5"
            >
              <FileUp className="w-4 h-4" />
              Importar conversas
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(true)}
              className="px-4 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Cadastrar manualmente
            </button>
          </div>
        </div>
      )}

      {loading && learnings.length === 0 && (
        <div className="bg-white rounded-2xl p-8 border border-gray-200 flex items-center justify-center gap-2 text-xs text-gray-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          Carregando aprendizados...
        </div>
      )}

      {/* Grupos por tipo */}
      <div className="space-y-4">
        {KIND_ORDER.map((kind) => {
          const items = visible.filter((item) => item.kind === kind);
          if (items.length === 0) return null;

          const meta = KIND_META[kind];
          const Icon = meta.icon;
          const isOpen = expanded[kind] !== false;

          return (
            <section
              key={kind}
              className="bg-white rounded-2xl border border-gray-200/80 shadow-xs overflow-hidden"
            >
              <button
                type="button"
                onClick={() => setExpanded((prev) => ({ ...prev, [kind]: !isOpen }))}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-gray-50/70 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${meta.accent}`}>
                    <Icon className="w-4 h-4" />
                  </span>
                  <div className="text-left min-w-0">
                    <div className="text-xs font-bold text-graphite-900 flex items-center gap-2">
                      {meta.label}
                      <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[10px] font-bold">
                        {items.length}
                      </span>
                    </div>
                    <div className="text-[10px] text-gray-400 truncate">{meta.description}</div>
                  </div>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {isOpen && (
                <div className="px-4 pb-4 space-y-2.5 border-t border-gray-100 pt-3">
                  {items.map((item) => {
                    const status = STATUS_META[item.status];
                    return (
                      <article
                        key={item.id}
                        className="p-3 rounded-xl border border-gray-200 bg-gray-50/40 hover:bg-white hover:border-gray-300 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h4 className="text-xs font-bold text-gray-900 leading-snug">{item.title}</h4>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold ${status.className}`}>
                              {status.label}
                            </span>
                          </div>
                        </div>

                        <p className="text-[11px] text-gray-600 mt-1 leading-relaxed whitespace-pre-wrap">
                          {item.content}
                        </p>

                        {item.example && (
                          <details className="mt-1.5">
                            <summary className="text-[10px] font-semibold text-brand-600 cursor-pointer hover:underline">
                              Ver exemplo real
                            </summary>
                            <p className="mt-1 text-[10px] text-gray-500 bg-white border border-gray-100 rounded-lg p-2 whitespace-pre-wrap">
                              {item.example}
                            </p>
                          </details>
                        )}

                        <div className="mt-2 pt-2 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[9px] text-gray-400">
                            <span className="px-1.5 py-0.5 rounded bg-white border border-gray-200 font-semibold text-gray-500">
                              {SOURCE_LABELS[item.source]}
                            </span>
                            <span>{item.createdAt}</span>
                            <span className="text-gray-300">•</span>
                            <span title="Quantas vezes este item entrou no prompt">
                              {item.useCount > 0 ? `usado ${item.useCount}x` : 'ainda não usado'}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            {item.status !== 'active' && (
                              <button
                                type="button"
                                onClick={() => void handleStatus(item, 'active')}
                                className="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold hover:bg-emerald-100 flex items-center gap-1"
                                title="Reativar este aprendizado no prompt"
                              >
                                <Check className="w-3 h-3" />
                                Ativar
                              </button>
                            )}

                            {item.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => void handleStatus(item, 'archived')}
                                className="px-2 py-1 rounded-lg bg-white text-gray-600 border border-gray-200 text-[10px] font-semibold hover:bg-gray-100 flex items-center gap-1"
                                title="Desativar sem apagar (mantém para auditoria)"
                              >
                                <Archive className="w-3 h-3" />
                                Arquivar
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => openEdit(item)}
                              className="px-2 py-1 rounded-lg bg-white text-gray-600 border border-gray-200 text-[10px] font-semibold hover:bg-gray-100 flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" />
                              Editar
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeleting(item)}
                              className="p-1 rounded-lg text-gray-300 hover:text-rose-600 hover:bg-rose-50"
                              title="Excluir de vez"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Modal de edição */}
      {editing && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleEdit}
            className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl border border-gray-200 max-h-[88vh] overflow-y-auto space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-gray-100">
              <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <Pencil className="w-4 h-4 text-brand-500" />
                Editar aprendizado
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-gray-700">Tipo</label>
                <select
                  value={editForm.kind}
                  onChange={(e) =>
                    setEditForm({ ...editForm, kind: e.target.value as LearningKind })
                  }
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
                >
                  {KIND_ORDER.map((kind) => (
                    <option key={kind} value={kind}>
                      {humanKind(kind)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-gray-700">Status</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as LearningStatus)}
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
                >
                  <option value="active">Ativo (vale no prompt)</option>
                  <option value="archived">Arquivado</option>
                  <option value="pending">Pendente (revisão)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-gray-700">Título</label>
              <input
                type="text"
                value={editForm.title}
                onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                maxLength={120}
                className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-gray-700">Instrução</label>
              <textarea
                value={editForm.content}
                onChange={(e) => setEditForm({ ...editForm, content: e.target.value })}
                rows={4}
                maxLength={2000}
                className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-gray-700">Exemplo real (opcional)</label>
              <textarea
                value={editForm.example}
                onChange={(e) => setEditForm({ ...editForm, example: e.target.value })}
                rows={2}
                maxLength={1200}
                className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingEdit || !editForm.title.trim() || !editForm.content.trim()}
                className="px-4 py-2 rounded-lg bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-40 flex items-center gap-1.5"
              >
                {savingEdit ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {savingEdit ? 'Salvando...' : 'Salvar alterações'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmação de exclusão */}
      {resolvingConflict && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleResolveConflict}
            className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl border border-gray-200 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Check className="w-5 h-5 text-emerald-600" />
                <div>
                  <h3 className="text-sm font-bold text-gray-900">Resolver conflito</h3>
                  <p className="text-[10px] text-gray-500">{resolvingConflict.topic}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResolvingConflict(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11px] text-gray-600">{resolvingConflict.explanation}</p>

            <div>
              <label className="text-[11px] font-bold text-gray-700">
                Exceção / explicação detalhada
              </label>
              <textarea
                value={resolutionText}
                onChange={(event) => setResolutionText(event.target.value)}
                rows={4}
                autoFocus
                placeholder="Ex.: o endereço é apenas ponto de retirada; a loja é online. Não é uma loja física."
                className="mt-1 w-full rounded-xl border border-gray-200 p-3 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-200 resize-y"
              />
              <p className="text-[10px] text-gray-500 mt-1">
                O alerta deixa de aparecer e a explicação fica registrada aqui. Use “Reabrir” se
                quiser vê-lo de novo. Para a IA usar a explicação, inclua o texto no aprendizado
                correspondente.
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setResolvingConflict(null)}
                className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={resolutionBusy}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {resolutionBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {resolutionBusy ? 'Salvando...' : 'Salvar resolução'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleting && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-gray-200 space-y-3">
            <div className="flex items-center gap-2 text-rose-600">
              <Trash2 className="w-5 h-5" />
              <h3 className="text-sm font-bold">Excluir aprendizado?</h3>
            </div>
            <p className="text-xs text-gray-600">
              "{deleting.title}" será removido de vez. A IA deixa de usar este ensinamento
              imediatamente. Se quiser apenas desativar, use <strong>Arquivar</strong>.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleting(null)}
                className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={deletingBusy}
                className="px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {deletingBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Excluir de vez
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Resumo de como o playbook entra no prompt */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200/80 shadow-xs">
        <h3 className="text-[11px] font-bold text-gray-700 flex items-center gap-2 mb-1.5">
          <ThumbsUp className="w-3.5 h-3.5 text-emerald-600" />
          Como a IA usa isso
        </h3>
        <p className="text-[11px] text-gray-500 leading-relaxed">
          Os itens ativos entram no prompt em ordem de prioridade: correções, regras do negócio,
          objeções, CTAs, perguntas frequentes e, por último, jeito de falar.
          <span className="text-gray-400"> Limite de ~3.000 tokens por conversa; o excedente fica de fora até você arquivar algo.</span>
        </p>
        <p className="text-[10px] text-gray-400 mt-1.5 flex items-center gap-1">
          <ThumbsDown className="w-3 h-3" />
          Correções e regras vencem o estilo quando houver conflito.
        </p>
      </div>

      {/* Wizard de importação de conversas (fatia C) */}
      <LearningImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(approved) => {
          addNotification(
            approved > 0
              ? `✨ ${approved} padrão(ões) importado(s)! A IA já usa nas próximas respostas.`
              : 'Importação descartada: nenhum padrão entrou no playbook.',
          );
          void load(true);
        }}
      />
    </div>
  );
};
