import React, { useEffect, useMemo, useState } from 'react';
import {
  AILearning,
  ImportFileInput,
  ImportParseResult,
  KnowledgeImportBatch,
  LearningKind,
} from '../types';
import { apiService } from '../services/api';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  FileText,
  FileUp,
  ListChecks,
  Loader2,
  MessageSquare,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';

/**
 * Wizard de importação de conversas (Fase 16 / fatia C):
 * 1. escolher vários `.txt` do WhatsApp ou colar um texto;
 * 2. revisar autores e confirmar quem é a loja;
 * 3. revisar os padrões extraídos, marcar/editar e aplicar no playbook.
 */

const MAX_FILES = 30;
const MAX_FILE_CHARS = 1_000_000;
const MAX_TOTAL_CHARS = 3_000_000;

const KIND_ORDER: LearningKind[] = ['correction', 'rule', 'objection', 'cta', 'faq', 'style'];

const KIND_META: Record<LearningKind, { label: string; className: string }> = {
  correction: { label: 'Correção', className: 'bg-rose-50 text-rose-700 border-rose-200' },
  rule: { label: 'Regra do negócio', className: 'bg-brand-50 text-brand-700 border-brand-200' },
  objection: { label: 'Objeção', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  cta: { label: 'CTA', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  faq: { label: 'Pergunta frequente', className: 'bg-sky-50 text-sky-700 border-sky-200' },
  style: { label: 'Jeito de falar', className: 'bg-purple-50 text-purple-700 border-purple-200' },
};

interface PendingFile extends ImportFileInput {
  size: number;
}

interface LearningImportModalProps {
  open: boolean;
  onClose: () => void;
  /** Chamado depois de aplicar/descartar. `approved` = quantos entraram ativos. */
  onImported: (approved: number) => void;
}

type Step = 'files' | 'owners' | 'review';
type FileMode = 'files' | 'paste';

interface EditState {
  title: string;
  content: string;
  example: string;
}

export const LearningImportModal: React.FC<LearningImportModalProps> = ({
  open,
  onClose,
  onImported,
}) => {
  const [step, setStep] = useState<Step>('files');
  const [mode, setMode] = useState<FileMode>('files');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [pastedText, setPastedText] = useState('');
  const [preview, setPreview] = useState<ImportParseResult | null>(null);
  const [ownerInput, setOwnerInput] = useState('');
  const [parsing, setParsing] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [batch, setBatch] = useState<KnowledgeImportBatch | null>(null);
  const [candidates, setCandidates] = useState<AILearning[]>([]);
  const [duplicates, setDuplicates] = useState<Array<{ title: string; kind: LearningKind }>>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = parsing || extracting || applying;

  const reset = () => {
    setStep('files');
    setMode('files');
    setFiles([]);
    setPastedText('');
    setPreview(null);
    setOwnerInput('');
    setParsing(false);
    setExtracting(false);
    setBatch(null);
    setCandidates([]);
    setDuplicates([]);
    setSelected({});
    setEditingId(null);
    setEdits({});
    setApplying(false);
    setError(null);
  };

  useEffect(() => {
    if (!open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pendingFiles = useMemo(
    () =>
      mode === 'paste'
        ? pastedText.trim()
          ? [{ name: 'Conversa colada.txt', text: pastedText, size: pastedText.length }]
          : []
        : files,
    [mode, pastedText, files],
  );

  const totalChars = pendingFiles.reduce((total, file) => total + file.size, 0);

  const selectedIds = candidates.filter((candidate) => selected[candidate.id]).map((c) => c.id);

  const handleFileInput = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (list.length === 0) return;

    setError(null);
    const accepted: PendingFile[] = [];

    for (const file of list) {
      if (!/\.txt$/i.test(file.name) && file.type !== 'text/plain') {
        setError('Envie apenas arquivos .txt exportados do WhatsApp (ou use "Colar texto").');
        continue;
      }
      if (file.size > MAX_FILE_CHARS) {
        setError(`"${file.name}" passa de 1 MB. Divida a conversa em arquivos menores.`);
        continue;
      }
      const text = await file.text();
      if (!text.trim()) {
        setError(`"${file.name}" está vazio.`);
        continue;
      }
      accepted.push({ name: file.name, text, size: text.length });
    }

    if (accepted.length === 0) return;

    setFiles((prev) => {
      const next = [...prev, ...accepted];
      if (next.length > MAX_FILES) {
        setError(`Máximo de ${MAX_FILES} arquivos por importação.`);
        return next.slice(0, MAX_FILES);
      }
      const total = next.reduce((sum, file) => sum + file.size, 0);
      if (total > MAX_TOTAL_CHARS) {
        setError('O lote passa de 3 MB de texto. Envie em lotes menores.');
        return prev;
      }
      return next;
    });
  };

  const removeFile = (name: string) => {
    setFiles((prev) => prev.filter((file) => file.name !== name));
    setError(null);
  };

  const buildPayload = (): ImportFileInput[] | null => {
    if (mode === 'paste') {
      if (!pastedText.trim()) {
        setError('Cole o texto da conversa exportada do WhatsApp.');
        return null;
      }
      if (pastedText.length > MAX_FILE_CHARS) {
        setError('Texto grande demais (limite de 1 MB por conversa). Divida em partes.');
        return null;
      }
      return [{ name: 'Conversa colada.txt', text: pastedText }];
    }

    if (files.length === 0) {
      setError('Envie pelo menos um arquivo .txt exportado do WhatsApp.');
      return null;
    }
    return files.map(({ name, text }) => ({ name, text }));
  };

  const handleParse = async () => {
    const payload = buildPayload();
    if (!payload) return;

    setParsing(true);
    setError(null);
    try {
      const result = await apiService.parseLearningImport(payload);
      setPreview(result);
      setOwnerInput(result.totals.owners.join(', '));
      setStep('owners');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível analisar as conversas.');
    } finally {
      setParsing(false);
    }
  };

  const handleExtract = async () => {
    const payload = buildPayload();
    if (!payload) {
      setStep('files');
      return;
    }

    const owners = ownerInput
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);

    setExtracting(true);
    setError(null);
    try {
      const result = await apiService.createLearningImport(payload, owners);
      setBatch(result.batch);
      setCandidates(result.candidates);
      setDuplicates(result.duplicates);
      setSelected(Object.fromEntries(result.candidates.map((candidate) => [candidate.id, true])));
      setEdits({});
      setEditingId(null);
      setStep('review');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível extrair os padrões das conversas.');
    } finally {
      setExtracting(false);
    }
  };

  const toggleCandidate = (id: string) => {
    setSelected((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAll = (value: boolean) => {
    setSelected(Object.fromEntries(candidates.map((candidate) => [candidate.id, value])));
  };

  const startEdit = (candidate: AILearning) => {
    setEditingId(candidate.id);
    setEdits((prev) => ({
      ...prev,
      [candidate.id]: prev[candidate.id] ?? {
        title: candidate.title,
        content: candidate.content,
        example: candidate.example ?? '',
      },
    }));
  };

  const updateEdit = (id: string, field: keyof EditState, value: string) => {
    setEdits((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? { title: '', content: '', example: '' }), [field]: value },
    }));
  };

  const handleApply = async (approvedIds: string[]) => {
    if (!batch) return;

    const editedForApproved = Object.fromEntries(
      approvedIds
        .filter((id) => edits[id])
        .map((id) => [
          id,
          {
            title: edits[id].title,
            content: edits[id].content,
            example: edits[id].example.trim() ? edits[id].example : null,
          },
        ]),
    );

    setApplying(true);
    setError(null);
    try {
      const result = await apiService.applyLearningImport(
        batch.id,
        approvedIds,
        Object.keys(editedForApproved).length > 0 ? editedForApproved : undefined,
      );
      onImported(result.approved);
      reset();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível aplicar a importação.');
    } finally {
      setApplying(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/45 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-2xl w-full max-w-3xl shadow-2xl border border-gray-200 max-h-[92vh] flex flex-col">
        {/* Cabeçalho */}
        <div className="px-5 py-4 border-b border-gray-100 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-graphite-900 flex items-center gap-2">
              <FileUp className="w-5 h-5 text-brand-500" />
              Importar conversas do WhatsApp
            </h2>
            <p className="text-[11px] text-gray-500 mt-0.5">
              A IA lê várias conversas e sugere padrões de comunicação da loja. Nada entra no
              prompt antes da sua aprovação.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (busy) return;
              reset();
              onClose();
            }}
            disabled={busy}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 disabled:opacity-40"
            title={busy ? 'Aguarde a operação terminar' : 'Fechar'}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Passos */}
        <div className="px-5 py-2.5 bg-gray-50/70 border-b border-gray-100 flex items-center gap-2 text-[10px] font-bold">
          {[
            { id: 'files', label: '1. Conversas' },
            { id: 'owners', label: '2. Quem é a loja' },
            { id: 'review', label: '3. Aprovar padrões' },
          ].map((item, index) => {
            const active = step === item.id;
            const done =
              (item.id === 'files' && step !== 'files') ||
              (item.id === 'owners' && step === 'review');
            return (
              <React.Fragment key={item.id}>
                {index > 0 && <ChevronRight className="w-3 h-3 text-gray-300" />}
                <span
                  className={`px-2 py-1 rounded-full border ${
                    active
                      ? 'bg-brand-50 text-brand-700 border-brand-200'
                      : done
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-white text-gray-400 border-gray-200'
                  }`}
                >
                  {done ? '✓ ' : ''}
                  {item.label}
                </span>
              </React.Fragment>
            );
          })}
        </div>

        {/* Corpo com scroll */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="flex items-start gap-2 text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* PASSO 1 — arquivos */}
          {step === 'files' && (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMode('files')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    mode === 'files'
                      ? 'bg-brand-50 text-brand-700 border-brand-200'
                      : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Upload className="w-3.5 h-3.5" />
                    Enviar arquivos .txt
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('paste')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    mode === 'paste'
                      ? 'bg-brand-50 text-brand-700 border-brand-200'
                      : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5" />
                    Colar texto
                  </span>
                </button>
              </div>

              {mode === 'files' ? (
                <>
                  <label className="block border-2 border-dashed border-gray-200 hover:border-brand-300 rounded-2xl p-6 text-center cursor-pointer transition-colors bg-gray-50/40">
                    <input
                      type="file"
                      multiple
                      accept=".txt,text/plain"
                      onChange={handleFileInput}
                      className="hidden"
                      disabled={busy}
                    />
                    <FileUp className="w-8 h-8 text-brand-400 mx-auto" />
                    <div className="text-xs font-bold text-gray-800 mt-2">
                      Clique para escolher as conversas exportadas
                    </div>
                    <p className="text-[10px] text-gray-500 mt-1">
                      Vários arquivos de uma vez · exporte no WhatsApp em "Mais → Exportar conversa"
                      · máximo de {MAX_FILES} arquivos e 3 MB no total
                    </p>
                  </label>

                  {files.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-gray-500">
                        <span>
                          {files.length} arquivo(s) · {(totalChars / 1000).toFixed(1)} mil caracteres
                        </span>
                        <button
                          type="button"
                          onClick={() => setFiles([])}
                          className="font-semibold text-rose-600 hover:underline"
                        >
                          Limpar tudo
                        </button>
                      </div>
                      {files.map((file) => (
                        <div
                          key={file.name}
                          className="flex items-center gap-2 p-2 rounded-lg border border-gray-200 bg-white"
                        >
                          <FileText className="w-4 h-4 text-gray-400 shrink-0" />
                          <span className="text-[11px] font-semibold text-gray-800 truncate flex-1">
                            {file.name}
                          </span>
                          <span className="text-[10px] text-gray-400 shrink-0">
                            {(file.size / 1000).toFixed(0)} mil chars
                          </span>
                          <button
                            type="button"
                            onClick={() => removeFile(file.name)}
                            className="p-1 rounded text-gray-300 hover:text-rose-600 hover:bg-rose-50"
                            title="Remover arquivo"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <textarea
                    value={pastedText}
                    onChange={(event) => setPastedText(event.target.value)}
                    rows={10}
                    placeholder={'Cole aqui a conversa exportada do WhatsApp.\nEx.: [12/11/2026, 19:22:31] Cliente: Oi! ...'}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-[11px] font-mono focus:outline-none focus:border-brand-500"
                    disabled={busy}
                  />
                  <p className="text-[10px] text-gray-400 mt-1">
                    {pastedText.length.toLocaleString('pt-BR')} caracteres · aceita o formato do
                    iPhone ([data, hora] Nome: texto) e do Android (data, hora - Nome: texto)
                  </p>
                </div>
              )}

              <div className="text-[10px] text-gray-500 bg-sky-50 border border-sky-200 rounded-xl p-3">
                <strong>Privacidade:</strong> o texto das conversas é usado só para a extração. O
                sistema guarda apenas um hash, as contagens e os aprendizados que você aprovar.
              </div>
            </>
          )}

          {/* PASSO 2 — quem é a loja */}
          {step === 'owners' && preview && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: 'Conversas', value: preview.totals.files },
                  { label: 'Mensagens', value: preview.totals.messages },
                  { label: 'Participantes', value: preview.totals.participants },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="p-2.5 rounded-xl border border-gray-200 bg-gray-50/60 text-center"
                  >
                    <div className="text-sm font-bold text-graphite-900">{item.value}</div>
                    <div className="text-[9px] text-gray-500 uppercase tracking-wide">
                      {item.label}
                    </div>
                  </div>
                ))}
              </div>

              {preview.warnings.length > 0 && (
                <div className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-1">
                  {preview.warnings.map((warning) => (
                    <p key={warning} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      {warning}
                    </p>
                  ))}
                </div>
              )}

              <div>
                <h3 className="text-[11px] font-bold text-gray-700 flex items-center gap-1.5 mb-1.5">
                  <Users className="w-3.5 h-3.5 text-brand-500" />
                  Quem é a loja nestas conversas?
                </h3>
                <input
                  type="text"
                  value={ownerInput}
                  onChange={(event) => setOwnerInput(event.target.value)}
                  placeholder="Ex.: Thalita Zanardi|Arquiteta, Atendimento Malas SLZ"
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-brand-500"
                  disabled={busy}
                />
                <p className="text-[10px] text-gray-400 mt-1">
                  Separe por vírgula. Se ficar em branco, a IA detecta automaticamente (quem aparece
                  em mais conversas e usa mais vocabulário de atendimento).
                </p>
              </div>

              <div className="space-y-1.5">
                {preview.conversations.map((conversation) => (
                  <div
                    key={conversation.fileName}
                    className="p-2.5 rounded-xl border border-gray-200 bg-white"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-gray-800 truncate">
                        {conversation.fileName}
                      </span>
                      <span className="text-[9px] text-gray-400 shrink-0">
                        {conversation.messages} msgs
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {conversation.participants.map((participant) => {
                        const isOwner = participant.name === conversation.detectedOwner;
                        return (
                          <span
                            key={participant.name}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-semibold border ${
                              isOwner
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-gray-50 text-gray-600 border-gray-200'
                            }`}
                            title={isOwner ? 'Detectado como a loja' : 'Detectado como cliente'}
                          >
                            {isOwner ? 'LOJA · ' : ''}
                            {participant.name} ({participant.count})
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <p className="text-[10px] text-gray-500">
                A extração usa no máximo 1.200 mensagens por lote (as primeiras). As mensagens de
                mídia/avisos de sistema são ignoradas.
              </p>
            </>
          )}

          {/* PASSO 3 — revisão */}
          {step === 'review' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-gray-600">
                  <strong className="text-gray-900">{candidates.length}</strong> padrão(ões)
                  encontrado(s)
                  {duplicates.length > 0 && (
                    <span className="text-gray-400"> · {duplicates.length} já existia(m)</span>
                  )}
                  {batch && (
                    <span className="text-gray-400">
                      {' '}
                      · {batch.conversationsParsed} conversa(s), {batch.messagesParsed} mensagens
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => selectAll(true)}
                    className="px-2 py-1 rounded-lg bg-white border border-gray-200 text-[10px] font-semibold text-gray-600 hover:bg-gray-50"
                  >
                    Selecionar todos
                  </button>
                  <button
                    type="button"
                    onClick={() => selectAll(false)}
                    className="px-2 py-1 rounded-lg bg-white border border-gray-200 text-[10px] font-semibold text-gray-600 hover:bg-gray-50"
                  >
                    Nenhum
                  </button>
                </div>
              </div>

              {candidates.length === 0 && (
                <div className="text-center p-6 border border-gray-200 rounded-2xl bg-gray-50/60">
                  <Sparkles className="w-6 h-6 text-gray-300 mx-auto" />
                  <p className="text-xs font-semibold text-gray-700 mt-2">
                    Nenhum padrão novo encontrado
                  </p>
                  <p className="text-[10px] text-gray-500 mt-1">
                    A IA não encontrou padrões generalizáveis (ou todos já existiam no playbook).
                  </p>
                </div>
              )}

              <div className="space-y-4">
                {KIND_ORDER.map((kind) => {
                  const items = candidates.filter((candidate) => candidate.kind === kind);
                  if (items.length === 0) return null;
                  const meta = KIND_META[kind];

                  return (
                    <section key={kind}>
                      <h4 className="text-[10px] font-bold text-gray-500 uppercase tracking-wide mb-1.5">
                        {meta.label} ({items.length})
                      </h4>
                      <div className="space-y-2">
                        {items.map((candidate) => {
                          const isSelected = Boolean(selected[candidate.id]);
                          const isEditing = editingId === candidate.id;
                          const edit = edits[candidate.id] ?? {
                            title: candidate.title,
                            content: candidate.content,
                            example: candidate.example ?? '',
                          };

                          return (
                            <article
                              key={candidate.id}
                              className={`p-3 rounded-xl border transition-colors ${
                                isSelected
                                  ? 'border-brand-200 bg-brand-50/30'
                                  : 'border-gray-200 bg-white'
                              }`}
                            >
                              <div className="flex items-start gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => toggleCandidate(candidate.id)}
                                  className="mt-0.5 accent-brand-500 shrink-0"
                                  disabled={busy}
                                />

                                <div className="flex-1 min-w-0">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span
                                        className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${meta.className}`}
                                      >
                                        {meta.label}
                                      </span>
                                      {isEditing ? (
                                        <input
                                          type="text"
                                          value={edit.title}
                                          onChange={(event) =>
                                            updateEdit(candidate.id, 'title', event.target.value)
                                          }
                                          maxLength={120}
                                          className="px-2 py-0.5 bg-white border border-brand-200 rounded text-[11px] font-bold w-full"
                                        />
                                      ) : (
                                        <h5 className="text-[11px] font-bold text-gray-900">
                                          {candidate.title}
                                        </h5>
                                      )}
                                    </div>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        isEditing
                                          ? setEditingId(null)
                                          : startEdit(candidate)
                                      }
                                      className="p-1 rounded text-gray-400 hover:text-brand-600 hover:bg-brand-50 shrink-0"
                                      title={isEditing ? 'Concluir edição' : 'Editar sugestão'}
                                      disabled={busy}
                                    >
                                      {isEditing ? (
                                        <Check className="w-3.5 h-3.5" />
                                      ) : (
                                        <Pencil className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </div>

                                  {isEditing ? (
                                    <textarea
                                      value={edit.content}
                                      onChange={(event) =>
                                        updateEdit(candidate.id, 'content', event.target.value)
                                      }
                                      rows={2}
                                      maxLength={2000}
                                      className="w-full mt-1 px-2 py-1 bg-white border border-brand-200 rounded text-[11px]"
                                    />
                                  ) : (
                                    <p className="text-[11px] text-gray-600 mt-1 leading-relaxed">
                                      {candidate.content}
                                    </p>
                                  )}

                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={edit.example}
                                      onChange={(event) =>
                                        updateEdit(candidate.id, 'example', event.target.value)
                                      }
                                      placeholder="Exemplo real (opcional)"
                                      maxLength={1200}
                                      className="w-full mt-1 px-2 py-1 bg-white border border-brand-200 rounded text-[10px]"
                                    />
                                  ) : (
                                    candidate.example && (
                                      <p className="text-[10px] text-gray-400 mt-1 italic line-clamp-2">
                                        Ex.: {candidate.example}
                                      </p>
                                    )
                                  )}
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>

              {duplicates.length > 0 && (
                <details className="text-[10px] text-gray-500 bg-gray-50 border border-gray-200 rounded-xl p-3">
                  <summary className="cursor-pointer font-semibold text-gray-600">
                    {duplicates.length} sugestão(ões) já estavam no playbook (ignoradas)
                  </summary>
                  <ul className="mt-2 space-y-0.5">
                    {duplicates.map((item) => (
                      <li key={`${item.kind}-${item.title}`} className="truncate">
                        • {item.title}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}

          {/* Extração em andamento */}
          {extracting && (
            <div className="flex items-center gap-3 p-4 rounded-xl bg-brand-50 border border-brand-200 text-brand-800">
              <Loader2 className="w-5 h-5 animate-spin shrink-0" />
              <div>
                <div className="text-xs font-bold">A IA está lendo suas conversas...</div>
                <p className="text-[10px] text-brand-700/80">
                  Vamos analisar {pendingFiles.length} conversa(s) e sugerir padrões de
                  comunicação. Isso pode levar até 1 minuto.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Rodapé */}
        <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-between gap-2">
          {step === 'files' && (
            <>
              <span className="text-[10px] text-gray-400">
                {pendingFiles.length} conversa(s) selecionada(s)
              </span>
              <button
                type="button"
                onClick={() => void handleParse()}
                disabled={busy || pendingFiles.length === 0}
                className="px-4 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-40 flex items-center gap-1.5"
              >
                {parsing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
                {parsing ? 'Analisando...' : 'Analisar conversas'}
              </button>
            </>
          )}

          {step === 'owners' && (
            <>
              <button
                type="button"
                onClick={() => setStep('files')}
                disabled={extracting}
                className="px-3 py-2 rounded-xl bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200 disabled:opacity-40 flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Voltar
              </button>
              <button
                type="button"
                onClick={() => void handleExtract()}
                disabled={extracting}
                className="px-4 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-50 flex items-center gap-1.5"
              >
                {extracting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                {extracting ? 'Extraindo padrões...' : 'Extrair padrões com IA'}
              </button>
            </>
          )}

          {step === 'review' && (
            <>
              <button
                type="button"
                onClick={() => void handleApply([])}
                disabled={applying}
                className="px-3 py-2 rounded-xl bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200 disabled:opacity-40"
                title="Arquiva todas as sugestões (não entra nada no prompt)"
              >
                Descartar
              </button>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-gray-400">
                  {selectedIds.length} selecionado(s)
                </span>
                <button
                  type="button"
                  onClick={() => void handleApply(selectedIds)}
                  disabled={applying || selectedIds.length === 0}
                  className="px-4 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-40 flex items-center gap-1.5"
                >
                  {applying ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ListChecks className="w-4 h-4" />
                  )}
                  {applying
                    ? 'Aplicando...'
                    : `Aplicar ${selectedIds.length} aprendizado(s)`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
