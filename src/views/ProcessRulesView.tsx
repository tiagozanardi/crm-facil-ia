import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Gift,
  Loader2,
  Package,
  Pencil,
  Percent,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useCRM } from '../context/CRMContext';
import { apiService } from '../services/api';
import {
  ProcessRule,
  ProcessRuleCategory,
  ProcessRuleTemplate,
  ProcessRuleType,
  ProcessSimulation,
  Product,
  StockAlternativePriority,
} from '../types';

const TEMPLATES: ProcessRuleTemplate[] = [
  {
    type: 'STOCK_ALTERNATIVES',
    label: 'Estoque curto → alternativas',
    description:
      'Quando faltar cor ou quantidade, informa o que existe e oferece até 2 alternativas próximas com estoque.',
    defaultName: 'Estoque curto → alternativas',
    defaultConfig: {
      maxAlternatives: 2,
      priority: ['same_model_other_color', 'same_color_other_model', 'similar_price'],
      maxPriceDeltaPercent: 20,
      showQuantity: true,
      askPreference: true,
    },
  },
  {
    type: 'DISCOUNT_POLICY',
    label: 'Desconto fora da política',
    description:
      'Define o teto de desconto adicional e orienta a IA a não prometer além dele, encaminhando para a consultora.',
    defaultName: 'Desconto fora da política',
    defaultConfig: {
      maxExtraDiscountPercent: 0,
      paymentMethods: ['Pix', 'Cartão'],
      routeToConsultant: true,
    },
  },
  {
    type: 'CAMPAIGN',
    label: 'Campanha / combo',
    description:
      'Oferece um produto de campanha quando o cliente pede a quantidade/categoria configurada.',
    defaultName: 'Campanha / combo',
    defaultConfig: {
      minQuantity: 2,
      triggerCategory: 'BORDO',
      offerProductId: null,
      offerPrice: 0,
      isFree: false,
      validUntil: null,
    },
  },
];

const TYPE_META: Record<
  ProcessRuleType,
  { label: string; icon: React.ElementType; accent: string }
> = {
  STOCK_ALTERNATIVES: {
    label: 'Estoque / alternativas',
    icon: Package,
    accent: 'bg-brand-50 text-brand-700 border-brand-200',
  },
  DISCOUNT_POLICY: {
    label: 'Desconto / política',
    icon: Percent,
    accent: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  CAMPAIGN: {
    label: 'Campanha / combo',
    icon: Gift,
    accent: 'bg-violet-50 text-violet-700 border-violet-200',
  },
};

const PRIORITY_LABELS: Record<StockAlternativePriority, string> = {
  same_model_other_color: 'Outras cores do mesmo modelo',
  same_color_other_model: 'Mesma cor em outro modelo',
  similar_price: 'Modelo similar por preço',
};

const CATEGORY_LABELS: Record<ProcessRuleCategory, string> = {
  BORDO: 'Malas de bordo',
  MEDIA_GRANDE: 'Malas grandes',
  FRASQUEIRA: 'Frasqueiras',
  MOCHILA: 'Bolsas',
  ACESSORIOS: 'Acessórios',
  ANY: 'Qualquer categoria',
};

interface RuleForm {
  name: string;
  description: string;
  enabled: boolean;
  priority: number;
  config: Record<string, any>;
}

type EditorState =
  | { mode: 'create'; type: ProcessRuleType }
  | { mode: 'edit'; rule: ProcessRule; type: ProcessRuleType };

function formatBRL(value: number): string {
  return Number(value).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function toDateInput(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function cloneConfig(value: unknown): Record<string, any> {
  return JSON.parse(JSON.stringify(value ?? {})) as Record<string, any>;
}

function summaryFor(rule: ProcessRule, products: Product[]): string {
  const config = rule.config as Record<string, any>;
  if (rule.type === 'STOCK_ALTERNATIVES') {
    const priority = Array.isArray(config.priority)
      ? config.priority.map((item) => PRIORITY_LABELS[item as StockAlternativePriority] ?? item)
      : [];
    return `Até ${config.maxAlternatives ?? 2} alternativas · ${priority.join(' → ') || 'padrão'}`;
  }
  if (rule.type === 'DISCOUNT_POLICY') {
    const methods = Array.isArray(config.paymentMethods) ? config.paymentMethods.join(', ') : '';
    return `Teto adicional: ${config.maxExtraDiscountPercent ?? 0}% · ${methods || 'Pix, Cartão'}`;
  }
  const product = products.find((item) => item.id === config.offerProductId);
  const productName = product?.name ?? 'produto não encontrado';
  const price = config.isFree ? 'grátis' : formatBRL(Number(config.offerPrice ?? 0));
  return `${config.minQuantity ?? 2}+ ${CATEGORY_LABELS[config.triggerCategory as ProcessRuleCategory] ?? config.triggerCategory} → ${productName} (${price})`;
}

export const ProcessRulesView: React.FC = () => {
  const { addNotification } = useCRM();
  const [rules, setRules] = useState<ProcessRule[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [form, setForm] = useState<RuleForm | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [simMessage, setSimMessage] = useState('quero 3 Bogotá pretas e 2 Holanda azuis; tem?');
  const [simulation, setSimulation] = useState<ProcessSimulation | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const load = async (notify = false) => {
    setLoading(true);
    setError(null);
    try {
      const [rulesResult, productsResult] = await Promise.all([
        apiService.getProcessRules(),
        apiService.getProducts(),
      ]);
      if (rulesResult === null) {
        setError('Não foi possível carregar as regras. Verifique se o backend está online.');
      } else {
        setRules(rulesResult);
      }
      if (productsResult) setProducts(productsResult);
      if (notify) addNotification('Regras de atendimento atualizadas.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openCreate = (type: ProcessRuleType) => {
    const template = TEMPLATES.find((item) => item.type === type);
    if (!template) return;
    const config = cloneConfig(template.defaultConfig);
    if (type === 'CAMPAIGN') {
      const kit =
        products.find((product) => /kit organizadores/i.test(product.name)) ?? products[0];
      config.offerProductId = kit?.id ?? '';
      config.offerPrice = kit ? Number(kit.pixPrice ?? kit.price) : 0;
      config.triggerCategory = 'BORDO';
    }
    setEditor({ mode: 'create', type });
    setForm({
      name: template.defaultName,
      description: template.description,
      enabled: true,
      priority: 100,
      config,
    });
    setPickerOpen(false);
  };

  const openEdit = (rule: ProcessRule) => {
    const config = cloneConfig(rule.config);
    if (rule.type === 'DISCOUNT_POLICY' && Array.isArray(config.paymentMethods)) {
      config.paymentMethods = (config.paymentMethods as string[]).join(', ');
    }
    setEditor({ mode: 'edit', rule, type: rule.type });
    setForm({
      name: rule.name,
      description: rule.description,
      enabled: rule.enabled,
      priority: rule.priority,
      config,
    });
  };

  const closeEditor = () => {
    if (saving) return;
    setEditor(null);
    setForm(null);
  };

  const save = async () => {
    if (!editor || !form) return;
    if (!form.name.trim()) {
      addNotification('Dê um nome para a regra.');
      return;
    }
    const config = cloneConfig(form.config);
    if (editor.type === 'DISCOUNT_POLICY') {
      config.paymentMethods = String(config.paymentMethods ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (editor.type === 'CAMPAIGN' && !config.offerProductId) {
      addNotification('Escolha o produto oferecido na campanha.');
      return;
    }
    setSaving(true);
    try {
      if (editor.mode === 'create') {
        await apiService.createProcessRule({
          type: editor.type,
          name: form.name.trim(),
          description: form.description.trim(),
          enabled: form.enabled,
          priority: form.priority,
          config,
        });
        addNotification('Regra de atendimento criada.');
      } else {
        await apiService.updateProcessRule(editor.rule.id, {
          name: form.name.trim(),
          description: form.description.trim(),
          enabled: form.enabled,
          priority: form.priority,
          config,
        });
        addNotification('Regra de atendimento salva.');
      }
      closeEditor();
      setEditor(null);
      setForm(null);
      await load();
    } catch (err: any) {
      addNotification(`❌ ${err?.message || 'Não foi possível salvar a regra.'}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleRule = async (rule: ProcessRule) => {
    try {
      await apiService.updateProcessRule(rule.id, { enabled: !rule.enabled });
      setRules((prev) =>
        prev.map((item) => (item.id === rule.id ? { ...item, enabled: !item.enabled } : item)),
      );
      addNotification(rule.enabled ? 'Regra pausada.' : 'Regra ativada.');
    } catch (err: any) {
      addNotification(`❌ ${err?.message || 'Não foi possível alterar a regra.'}`);
    }
  };

  const removeRule = async (rule: ProcessRule) => {
    if (!window.confirm(`Excluir a regra "${rule.name}"?`)) return;
    try {
      const ok = await apiService.deleteProcessRule(rule.id);
      if (!ok) throw new Error('A exclusão não foi confirmada.');
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
      addNotification('Regra excluída.');
    } catch (err: any) {
      addNotification(`❌ ${err?.message || 'Não foi possível excluir a regra.'}`);
    }
  };

  const createDefaults = async () => {
    setLoading(true);
    try {
      const created = await apiService.seedDefaultProcessRules();
      if (!created) throw new Error('Não foi possível criar as regras recomendadas.');
      addNotification('Regras recomendadas criadas.');
      await load();
    } catch (err: any) {
      addNotification(`❌ ${err?.message || 'Não foi possível criar as regras recomendadas.'}`);
    } finally {
      setLoading(false);
    }
  };

  const simulate = async () => {
    const message = simMessage.trim();
    if (!message) return;
    setSimLoading(true);
    setSimError(null);
    try {
      setSimulation(await apiService.simulateProcessRule(message));
    } catch (err: any) {
      setSimError(err?.message || 'Não foi possível simular.');
      setSimulation(null);
    } finally {
      setSimLoading(false);
    }
  };

  const movePriority = (index: number, direction: -1 | 1) => {
    if (!form) return;
    const priority = Array.isArray(form.config.priority) ? [...form.config.priority] : [];
    const target = index + direction;
    if (target < 0 || target >= priority.length) return;
    [priority[index], priority[target]] = [priority[target], priority[index]];
    setForm({ ...form, config: { ...form.config, priority } });
  };

  const campaignCategory = (rule: ProcessRule) =>
    String((rule.config as Record<string, any>).triggerCategory ?? 'BORDO') as ProcessRuleCategory;

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      <div className="bg-white rounded-2xl p-5 border border-gray-100 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-graphite-900 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-brand-500" />
            Regras de atendimento
          </h2>
          <p className="text-xs text-gray-500 mt-1 max-w-2xl">
            Aqui é <strong>processo</strong>, não conversa: quando faltar estoque, como agir com desconto ou
            quando oferecer uma campanha. A IA só redige; o motor decide os fatos.
          </p>
          <div className="flex flex-wrap gap-2 mt-2.5">
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              {rules.filter((rule) => rule.enabled).length} ativa(s)
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-gray-100 text-gray-600 border border-gray-200">
              {rules.length} regra(s)
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="p-2 rounded-xl bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            title="Recarregar regras"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            Nova regra
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
        <div className="bg-white rounded-2xl border border-gray-200 p-4">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div>
              <h3 className="text-sm font-bold text-graphite-900 flex items-center gap-2">
                <Play className="w-4 h-4 text-brand-500" />
                Testar o motor
              </h3>
              <p className="text-[11px] text-gray-500 mt-0.5">
                Veja o que o backend entendeu do pedido. Não envia mensagem nem chama a IA.
              </p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={simMessage}
              onChange={(event) => setSimMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void simulate();
              }}
              placeholder="Ex.: quero 3 Bogotá pretas e 2 Holanda azuis; tem?"
              className="flex-1 rounded-xl border border-gray-200 px-3 py-2 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
            />
            <button
              type="button"
              onClick={() => void simulate()}
              disabled={simLoading || !simMessage.trim()}
              className="px-3 py-2 rounded-xl bg-graphite-900 text-white text-xs font-bold hover:bg-graphite-800 disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {simLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              Simular
            </button>
          </div>
          {simError && (
            <p className="mt-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2">
              {simError}
            </p>
          )}
          {simulation && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {simulation.activeRules.length === 0 && (
                  <span className="text-[11px] text-gray-500">Nenhuma regra ativa para simular.</span>
                )}
                {simulation.activeRules.map((rule) => (
                  <span
                    key={rule.id}
                    className="text-[10px] font-bold px-2 py-1 rounded-full bg-gray-100 text-gray-600"
                  >
                    {rule.name}
                  </span>
                ))}
              </div>
              {simulation.requests.length === 0 && simulation.categoryRequests.length === 0 ? (
                <p className="text-xs text-gray-500">
                  Nenhum pedido de produto com quantidade foi reconhecido nesta frase. A IA seguirá o
                  catálogo e os aprendizados.
                </p>
              ) : (
                <div className="space-y-2">
                  {simulation.stockPlans.map((plan, index) => (
                    <div
                      key={`${plan.request.groupName}-${index}`}
                      className="rounded-xl border border-amber-200 bg-amber-50/60 p-3"
                    >
                      <p className="text-xs font-bold text-graphite-900">
                        {plan.request.quantity}x {plan.request.groupName}
                        {plan.request.colorLabel ? ` (${plan.request.colorLabel})` : ''}
                      </p>
                      <p className="text-[11px] text-amber-900 mt-0.5">
                        {plan.reason === 'unavailable_color'
                          ? 'Cor não existe no catálogo.'
                          : `Só há ${plan.availableStock} disponível(is).`}
                      </p>
                      {plan.alternatives.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {plan.alternatives.map((alternative, altIndex) => (
                            <span
                              key={`${alternative.groupName}-${altIndex}`}
                              className="text-[10px] bg-white border border-emerald-200 text-emerald-800 rounded-md px-2 py-1"
                            >
                              {alternative.suggestedQuantity}x {alternative.groupName} em{' '}
                              {alternative.colorLabel}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-gray-600 mt-1">Sem alternativa próxima.</p>
                      )}
                    </div>
                  ))}
                  {simulation.campaign && (
                    <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-[11px] text-violet-900">
                      Campanha: {simulation.campaign.offerProductName} por {simulation.campaign.priceLabel}
                      {' '}para {simulation.campaign.minQuantity}+ itens.
                    </div>
                  )}
                </div>
              )}
              {simulation.promptBlock && (
                <details className="rounded-xl border border-gray-200 bg-gray-50 p-2.5">
                  <summary className="cursor-pointer text-[11px] font-bold text-gray-600">
                    O que a IA recebe (bloco de processo)
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap text-[10.5px] leading-relaxed text-gray-600 font-sans">
                    {simulation.promptBlock}
                  </pre>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 p-4">
          <h3 className="text-sm font-bold text-graphite-900">O que fica separado</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            <div className="rounded-xl bg-brand-50 border border-brand-200 p-3">
              <p className="text-[11px] font-bold text-brand-800">Aqui: processo</p>
              <p className="text-[11px] text-brand-800/80 mt-1">
                Estoque, prioridade, alternativas, desconto, campanha.
              </p>
            </div>
            <div className="rounded-xl bg-purple-50 border border-purple-200 p-3">
              <p className="text-[11px] font-bold text-purple-800">Aprendizados: comunicação</p>
              <p className="text-[11px] text-purple-800/80 mt-1">
                Tom, emoji, como falar, correções de resposta.
              </p>
            </div>
          </div>
          <p className="text-[11px] text-gray-500 mt-3">
            Regras ativas entram no prompt em todas as gerações (WhatsApp, chat manual e Playground). O
            guardrail de estoque continua validando os fatos. Para cada tipo, vale a regra ativa de menor
            prioridade.
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          {error}
        </div>
      )}

      {loading && rules.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin mr-2" />
          Carregando regras...
        </div>
      ) : rules.length === 0 ? (
        <div className="bg-white rounded-2xl border border-gray-200 p-8 text-center">
          <Sparkles className="w-8 h-8 text-brand-400 mx-auto mb-3" />
          <h3 className="text-sm font-bold text-graphite-900">Nenhuma regra configurada</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-lg mx-auto">
            Comece com as três regras recomendadas (estoque curto, desconto e campanha) ou crie uma do
            zero. Elas podem ficar pausadas e ser ativadas quando quiser.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
            <button
              type="button"
              onClick={() => void createDefaults()}
              className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600"
            >
              Criar regras recomendadas
            </button>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-xs font-bold hover:bg-gray-50"
            >
              Nova regra
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map((rule) => {
            const meta = TYPE_META[rule.type];
            const Icon = meta.icon;
            return (
              <div
                key={rule.id}
                className={`bg-white rounded-2xl border p-4 ${
                  rule.enabled ? 'border-gray-200' : 'border-gray-100 opacity-75'
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className={`p-2.5 rounded-xl border ${meta.accent}`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-graphite-900">{rule.name}</h3>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            rule.enabled
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-gray-100 text-gray-500 border-gray-200'
                          }`}
                        >
                          {rule.enabled ? 'Ativa' : 'Pausada'}
                        </span>
                        <span className="text-[10px] text-gray-400">{meta.label}</span>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">{rule.description}</p>
                      <p className="text-[11px] text-gray-600 mt-1.5">{summaryFor(rule, products)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 self-end md:self-center">
                    {rule.type === 'CAMPAIGN' && (
                      <span className="text-[10px] text-gray-400 mr-1">
                        {CATEGORY_LABELS[campaignCategory(rule)] ?? campaignCategory(rule)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void toggleRule(rule)}
                      className="p-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                      title={rule.enabled ? 'Pausar regra' : 'Ativar regra'}
                    >
                      {rule.enabled ? <Check className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(rule)}
                      className="p-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                      title="Editar regra"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeRule(rule)}
                      className="p-2 rounded-lg border border-rose-200 text-rose-500 hover:bg-rose-50"
                      title="Excluir regra"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pickerOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-3xl mx-auto p-5">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-graphite-900">Escolha um modelo de regra</h3>
                <p className="text-xs text-gray-500">
                  O processo é o mesmo; você só preenche os campos.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="p-2 rounded-lg text-gray-500 hover:bg-gray-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {TEMPLATES.map((template) => {
                const meta = TYPE_META[template.type];
                const Icon = meta.icon;
                return (
                  <button
                    key={template.type}
                    type="button"
                    onClick={() => openCreate(template.type)}
                    className="text-left rounded-2xl border border-gray-200 p-4 hover:border-brand-400 hover:bg-brand-50/40 transition-colors"
                  >
                    <div className={`inline-flex p-2 rounded-xl border ${meta.accent}`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <h4 className="text-sm font-bold text-graphite-900 mt-2">{template.label}</h4>
                    <p className="text-xs text-gray-500 mt-1">{template.description}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {editor && form && (
        <div className="fixed inset-0 z-50 bg-black/40 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl mx-auto p-5 my-6">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-graphite-900">
                  {editor.mode === 'create' ? 'Nova regra de atendimento' : 'Editar regra de atendimento'}
                </h3>
                <p className="text-xs text-gray-500">
                  O lojista não escreve prompt: preenche a regra e testa.
                </p>
              </div>
              <button
                type="button"
                onClick={closeEditor}
                disabled={saving}
                className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_90px] gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 mb-1">Nome da regra</label>
                  <input
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 mb-1">Prioridade</label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={form.priority}
                    onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })}
                    className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-gray-600 mb-1">
                  Descrição para a equipe
                </label>
                <textarea
                  value={form.description}
                  onChange={(event) => setForm({ ...form, description: event.target.value })}
                  rows={2}
                  className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs resize-none"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-gray-700">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                />
                Regra ativa (entra no atendimento)
              </label>

              {editor.type === 'STOCK_ALTERNATIVES' && (
                <div className="rounded-xl border border-gray-200 p-3 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Máximo de alternativas
                      </label>
                      <select
                        value={Number(form.config.maxAlternatives ?? 2)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, maxAlternatives: Number(event.target.value) },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      >
                        {[1, 2, 3, 4, 5].map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Faixa de preço para “similar” (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={Number(form.config.maxPriceDeltaPercent ?? 20)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: {
                              ...form.config,
                              maxPriceDeltaPercent: Number(event.target.value),
                            },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-gray-600 mb-1.5">Ordem das alternativas</p>
                    <div className="space-y-1.5">
                      {(Array.isArray(form.config.priority)
                        ? (form.config.priority as StockAlternativePriority[])
                        : []
                      ).map((priority, index, list) => (
                        <div
                          key={priority}
                          className="flex items-center justify-between gap-2 rounded-xl bg-gray-50 border border-gray-200 px-3 py-2"
                        >
                          <span className="text-xs text-gray-700">
                            {index + 1}. {PRIORITY_LABELS[priority] ?? priority}
                          </span>
                          <span className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => movePriority(index, -1)}
                              className="p-1.5 rounded-lg text-gray-500 hover:bg-white disabled:opacity-30"
                              title="Subir"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={index === list.length - 1}
                              onClick={() => movePriority(index, 1)}
                              className="p-1.5 rounded-lg text-gray-500 hover:bg-white disabled:opacity-30"
                              title="Descer"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                      <input
                        type="checkbox"
                        checked={form.config.showQuantity !== false}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, showQuantity: event.target.checked },
                          })
                        }
                      />
                      Mostrar quantidade
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                      <input
                        type="checkbox"
                        checked={form.config.askPreference !== false}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, askPreference: event.target.checked },
                          })
                        }
                      />
                      Perguntar qual prefere
                    </label>
                  </div>
                </div>
              )}

              {editor.type === 'DISCOUNT_POLICY' && (
                <div className="rounded-xl border border-gray-200 p-3 space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">
                      Teto de desconto adicional (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={Number(form.config.maxExtraDiscountPercent ?? 0)}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          config: {
                            ...form.config,
                            maxExtraDiscountPercent: Number(event.target.value),
                          },
                        })
                      }
                      className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                    />
                    <p className="text-[10px] text-gray-500 mt-1">
                      0 = não conceder desconto além do preço cadastrado. O Pix já vem com desconto; não
                      aplique 7% de novo.
                    </p>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">
                      Formas de pagamento válidas (separadas por vírgula)
                    </label>
                    <input
                      value={
                        Array.isArray(form.config.paymentMethods)
                          ? form.config.paymentMethods.join(', ')
                          : String(form.config.paymentMethods ?? '')
                      }
                      onChange={(event) =>
                        setForm({
                          ...form,
                          config: { ...form.config, paymentMethods: event.target.value },
                        })
                      }
                      placeholder="Pix, Cartão"
                      className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      checked={form.config.routeToConsultant !== false}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          config: { ...form.config, routeToConsultant: event.target.checked },
                        })
                      }
                    />
                    Encaminhar pedidos fora da política para a consultora
                  </label>
                </div>
              )}

              {editor.type === 'CAMPAIGN' && (
                <div className="rounded-xl border border-gray-200 p-3 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Quantidade mínima
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={Number(form.config.minQuantity ?? 2)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, minQuantity: Number(event.target.value) },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Categoria do pedido
                      </label>
                      <select
                        value={String(form.config.triggerCategory ?? 'BORDO')}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, triggerCategory: event.target.value },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      >
                        {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">
                      Produto oferecido
                    </label>
                    <select
                      value={String(form.config.offerProductId ?? '')}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          config: { ...form.config, offerProductId: event.target.value },
                        })
                      }
                      className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                    >
                      <option value="">Selecione...</option>
                      {products.map((product) => (
                        <option key={product.id} value={product.id}>
                          {product.name} — {formatBRL(Number(product.price))}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Preço da oferta
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={Boolean(form.config.isFree)}
                        value={Number(form.config.offerPrice ?? 0)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, offerPrice: Number(event.target.value) },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs disabled:bg-gray-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        Válida até (opcional)
                      </label>
                      <input
                        type="date"
                        value={toDateInput(form.config.validUntil)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            config: { ...form.config, validUntil: event.target.value || null },
                          })
                        }
                        className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      checked={Boolean(form.config.isFree)}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          config: { ...form.config, isFree: event.target.checked },
                        })
                      }
                    />
                    É brinde (sem cobrança)
                  </label>
                </div>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={closeEditor}
                disabled={saving}
                className="px-3.5 py-2 rounded-xl border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving}
                className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-50 flex items-center gap-1.5"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Salvar regra
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
