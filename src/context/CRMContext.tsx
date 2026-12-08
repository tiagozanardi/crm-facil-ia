import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { 
  Lead, 
  LeadStage, 
  ChatConversation, 
  ChatMessage, 
  QuickReply, 
  AIConfig, 
  StoreSettings, 
  FollowUpCampaign, 
  DevLogItem, 
  AIKnowledgeItem,
  DevLogSummary,
  Product 
} from '../types';
import { 
  initialLeads, 
  initialConversations, 
  initialQuickReplies, 
  initialAIConfig, 
  initialStoreSettings, 
  initialCampaigns, 
  initialDevLogs,
  initialKnowledge,
  initialProducts 
} from '../mock/initialData';
import { apiService, FORBIDDEN_EVENT } from '../services/api';
import { mergeConversations, mergeLeads } from './conversationMerge';
import { useAuth } from '../auth/AuthContext';
import type {
  ConnectWhatsAppInstanceResult,
  CreateWhatsAppInstanceResult,
  DevLogsResponse,
  OutboundDelivery,
  TestModeConfig,
  WhatsAppInstance,
} from '../services/api';

/** QR da Evolution expira em ~40s; preparar um novo com folga aos 30s. */
const WHATSAPP_QR_RENEW_MS = 30_000;

/**
 * Avisa o lojista quando a mensagem foi registrada mas não saiu pelo WhatsApp (S4).
 * Sem `EVOLUTION_ENABLED`, o envio é "SKIPPED: sending-disabled" e isso é o comportamento
 * normal de demonstração — não vira alerta.
 */
function notifyOutboundDelivery(
  delivery: OutboundDelivery | undefined,
  notify: (message: string) => void,
): void {
  if (!delivery) return;

  if (delivery.status === 'FAILED') {
    notify(
      `⚠️ O WhatsApp não enviou a mensagem${delivery.error ? `: ${delivery.error}` : '.'}`,
    );
    return;
  }

  if (delivery.status !== 'SKIPPED' || !delivery.reason || delivery.reason === 'sending-disabled') {
    return;
  }

  const reasons: Record<string, string> = {
    'no-phone': 'o lead não tem número E.164 cadastrado',
    'whatsapp-disconnected': 'o WhatsApp está desconectado',
    'whatsapp-connecting': 'o WhatsApp ainda está conectando',
    'whatsapp-error': 'a conexão do WhatsApp está com erro',
    'whatsapp-missing': 'não há conexão de WhatsApp criada',
    'evolution-unreachable': 'a Evolution API não respondeu',
    'evolution-close': 'a sessão do WhatsApp caiu',
    'evolution-connecting': 'o WhatsApp está reconectando',
    'evolution-unknown': 'o estado do WhatsApp é desconhecido',
  };

  const label = reasons[delivery.reason];
  if (label) notify(`⚠️ Mensagem registrada, mas não enviada — ${label}.`);
}

export type ViewType = 
  | 'dashboard' 
  | 'funnel' 
  | 'kanban' 
  | 'chats' 
  | 'products'
  | 'ai_config' 
  | 'ai_learnings'
  | 'team'
  | 'follow_up' 
  | 'post_sale' 
  | 'settings' 
  | 'dev_admin';

interface CRMContextType {
  currentView: ViewType;
  setCurrentView: (view: ViewType) => void;
  leads: Lead[];
  updateLeadStage: (id: string, stage: LeadStage) => void;
  toggleLeadUrgency: (id: string) => void;
  products: Product[];
  addProduct: (product: Omit<Product, 'id'>) => void;
  updateProduct: (id: string, product: Partial<Product>) => void;
  deleteProduct: (id: string) => void;
  updateProductStock: (id: string, delta: number) => void;
  conversations: Record<string, ChatConversation>;
  selectedChatLeadId: string | null;
  setSelectedChatLeadId: (id: string | null) => void;
  sendMessage: (
    leadId: string,
    text: string,
    sender: 'client' | 'ai' | 'agent',
    productIds?: string[],
  ) => void;
  /**
   * Reconsulta `GET /api/conversations` e mescla no estado (S5b). Usado pelo polling de 5 s do
   * chat, que só roda com a aba visível. `silent` evita toast em falha de background.
   */
  refreshConversations: (options?: { silent?: boolean }) => Promise<ChatConversation[] | null>;
  generateAIReplyForLead: (
    leadId: string,
    options?: { persist?: boolean },
  ) => Promise<{
    response: string;
    persisted: boolean;
    tokensUsed: number;
    latencyMs: number;
    model: string;
  }>;
  /** Marca localmente que a mensagem virou aprendizado (👍/✏️) para exibir o selo "Aprendida". */
  markMessageLearned: (leadId: string, messageId: string) => void;
  pauseAIForLead: (leadId: string, hours?: number) => void;
  resumeAIForLead: (leadId: string) => void;
  teachAIFromMessage: (text: string, referenceQuestion?: string) => void;
  quickReplies: QuickReply[];
  addQuickReply: (reply: Omit<QuickReply, 'id'>) => void;
  removeQuickReply: (id: string) => void;
  aiConfig: AIConfig;
  updateAIConfig: (config: Partial<AIConfig>) => void;
  aiKnowledge: AIKnowledgeItem[];
  removeKnowledge: (id: string) => void;
  storeSettings: StoreSettings;
  updateStoreSettings: (settings: Partial<StoreSettings>) => void;
  campaigns: FollowUpCampaign[];
  toggleCampaign: (id: string) => void;
  devLogs: DevLogItem[];
  devLogSummary: DevLogSummary | null;
  refreshDevLogs: (filters?: {
    level?: string;
    service?: string;
    search?: string;
    limit?: number;
  }) => Promise<DevLogsResponse | null>;
  devMode: boolean;
  setDevMode: (active: boolean) => void;
  addNotification: (msg: string) => void;
  notification: string | null;

  // Conexão WhatsApp (Fase 11 / Onda 1 / S5a) — estado compartilhado entre Header e Settings
  /** `null` enquanto a primeira consulta não terminou. */
  whatsapp: WhatsAppInstance | null;
  whatsappLoading: boolean;
  whatsappError: string | null;
  /** `true` enquanto a instância/QR está sendo preparado em background (sem clique). */
  whatsappProvisioning: boolean;
  /**
   * Consulta o status da instância. `refresh: true` só na abertura da tela/botão
   * "Atualizar" (nunca no polling de 5s). `silent` evita toast em falha de background.
   */
  refreshWhatsApp: (options?: {
    refresh?: boolean;
    silent?: boolean;
  }) => Promise<WhatsAppInstance | null>;
  createWhatsApp: () => Promise<CreateWhatsAppInstanceResult>;
  connectWhatsApp: () => Promise<ConnectWhatsAppInstanceResult>;
  logoutWhatsApp: () => Promise<WhatsAppInstance>;
  restartWhatsApp: () => Promise<WhatsAppInstance>;
  /**
   * Cria a instância (idempotente) e garante um QR fresco. É o mesmo caminho usado
   * pelo pré-provisionamento automático e pelo botão "Criar conexão".
   */
  provisionWhatsApp: () => Promise<WhatsAppInstance>;

  // Modo Teste (Fase 11 / Onda 1.5) — allowlist de números por loja
  /** `null` enquanto a primeira consulta não terminou. */
  testMode: TestModeConfig | null;
  testModeLoading: boolean;
  refreshTestMode: () => Promise<TestModeConfig | null>;
  /** Salva a allowlist; lança erro com mensagem amigável quando o servidor recusa. */
  saveTestMode: (input: { enabled: boolean; numbers: string[] }) => Promise<TestModeConfig>;
}

const CRMContext = createContext<CRMContextType | undefined>(undefined);

export const CRMProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Fase 17: papel do usuário logado decide o que carregar e o que pode ser provisionado.
  const { user, store: authStore, canAdmin, canDev } = useAuth();

  const [currentView, setCurrentView] = useState<ViewType>('dashboard');
  const [leads, setLeads] = useState<Lead[]>(initialLeads);
  const [conversations, setConversations] = useState<Record<string, ChatConversation>>(initialConversations);
  const [selectedChatLeadId, setSelectedChatLeadId] = useState<string | null>('lead-1');
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>(initialQuickReplies);
  const [aiConfig, setAIConfig] = useState<AIConfig>(initialAIConfig);
  const [aiKnowledge, setAiKnowledge] = useState<AIKnowledgeItem[]>(initialKnowledge);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(initialStoreSettings);
  const [campaigns, setCampaigns] = useState<FollowUpCampaign[]>(initialCampaigns);
  const [devLogs, setDevLogs] = useState<DevLogItem[]>(initialDevLogs);
  const [devLogSummary, setDevLogSummary] = useState<DevLogSummary | null>(null);
  const [devMode, setDevMode] = useState<boolean>(false);
  const [notification, setNotification] = useState<string | null>(null);

  // Conexão WhatsApp: estado compartilhado (Header + card de Configurações).
  const [whatsapp, setWhatsapp] = useState<WhatsAppInstance | null>(null);
  const [whatsappLoading, setWhatsappLoading] = useState(true);
  const [whatsappError, setWhatsappError] = useState<string | null>(null);
  const [whatsappProvisioning, setWhatsappProvisioning] = useState(false);

  // Modo Teste (Onda 1.5): allowlist de números por loja.
  const [testMode, setTestMode] = useState<TestModeConfig | null>(null);
  const [testModeLoading, setTestModeLoading] = useState(true);
  const whatsappProvisionRef = useRef<Promise<WhatsAppInstance> | null>(null);
  const autoProvisionStartedRef = useRef(false);
  /** Evita dois GETs simultâneos do status (polling + abertura da tela/botão). */
  const whatsappRequestRef = useRef<{
    refresh: boolean;
    promise: Promise<WhatsAppInstance>;
  } | null>(null);
  /** Invalida respostas antigas depois de uma ação (create/connect/logout/restart). */
  const whatsappRequestIdRef = useRef(0);
  const notificationTimerRef = useRef<number | null>(null);
  /** Evita dois GETs de conversas concorrentes (polling de 5 s + refresh ao focar). */
  const conversationsRequestRef = useRef<Promise<ChatConversation[] | null> | null>(null);

  // Apply dynamic CSS brand variables when storeSettings.theme changes
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--color-brand-500', storeSettings.theme.primaryColor);
    root.style.setProperty('--color-accent', storeSettings.theme.accentColor);
  }, [storeSettings.theme]);

  // Carregar dados reais do backend (PostgreSQL) com fallback resiliente
  useEffect(() => {
    let isMounted = true;

    async function loadBackendData() {
      try {
        // Área Dev só existe para ADMIN/DEV: não gera 403 desnecessário ao logar como SELLER.
        const devLogsPromise = canDev
          ? apiService.getDevLogs({ limit: 50 })
          : Promise.resolve(null);

        const [
          backendProducts,
          backendStore,
          backendLeads,
          backendConversations,
          backendAIConfig,
          backendKnowledge,
          backendQuickReplies,
          backendDevLogs,
        ] = await Promise.all([
          apiService.getProducts(),
          apiService.getStoreSettings(),
          apiService.getLeads(),
          apiService.getConversations(),
          apiService.getAIConfig(),
          apiService.getKnowledge(),
          apiService.getQuickReplies(),
          devLogsPromise,
        ]);

        if (!isMounted) return;

        if (backendProducts && backendProducts.length > 0) {
          setProducts(backendProducts);
        }
        if (backendStore) {
          setStoreSettings(backendStore);
        }
        if (backendLeads && backendLeads.length > 0) {
          setLeads(backendLeads);
          setSelectedChatLeadId((prev) =>
            prev && backendLeads.some((l) => l.id === prev) ? prev : backendLeads[0].id,
          );
        }
        if (backendConversations && backendConversations.length > 0) {
          const byLead: Record<string, ChatConversation> = {};
          for (const conv of backendConversations) {
            byLead[conv.leadId] = conv;
          }
          setConversations(byLead);
        }
        if (backendAIConfig) {
          setAIConfig(backendAIConfig);
        }
        if (backendKnowledge) {
          setAiKnowledge(backendKnowledge);
        }
        if (backendQuickReplies && backendQuickReplies.length > 0) {
          setQuickReplies(backendQuickReplies);
        }
        if (backendDevLogs) {
          setDevLogs(backendDevLogs.logs);
          setDevLogSummary(backendDevLogs.summary);
        }
      } catch (err) {
        console.warn('Backend offline ou inacessível. Usando mock inicial:', err);
      }
    }

    loadBackendData();
    return () => {
      isMounted = false;
    };
  }, [canDev]);

  const addNotification = useCallback((msg: string) => {
    setNotification(msg);
    if (notificationTimerRef.current !== null) {
      window.clearTimeout(notificationTimerRef.current);
    }
    notificationTimerRef.current = window.setTimeout(() => {
      setNotification(null);
      notificationTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => () => {
    if (notificationTimerRef.current !== null) {
      window.clearTimeout(notificationTimerRef.current);
    }
  }, []);

  // Fase 17: DEV entra com a Área Dev habilitada; SELLER nunca a vê.
  useEffect(() => {
    if (user?.role === 'DEV') setDevMode(true);
    if (!canDev) setDevMode(false);
  }, [user?.role, canDev]);

  // 403 da API (ex.: SELLER tentando uma ação de ADMIN) vira aviso amigável.
  useEffect(() => {
    const handleForbidden = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      addNotification(`⚠️ ${message || 'Seu perfil não tem permissão para esta ação.'}`);
    };

    window.addEventListener(FORBIDDEN_EVENT, handleForbidden);
    return () => window.removeEventListener(FORBIDDEN_EVENT, handleForbidden);
  }, [addNotification]);

  // ----------------------------------------------------------------
  // Conexão WhatsApp — funções compartilhadas
  // ----------------------------------------------------------------

  const refreshWhatsApp = useCallback(async (options: {
    refresh?: boolean;
    silent?: boolean;
  } = {}): Promise<WhatsAppInstance | null> => {
    const { refresh = false, silent = false } = options;
    setWhatsappLoading(true);

    // Reaproveita uma consulta em andamento: o polling e a abertura da tela não disparam
    // dois GETs concorrentes. Uma consulta simples nunca "engole" um refresh explícito.
    const current = whatsappRequestRef.current;
    const entry =
      current && (current.refresh || !refresh)
        ? current
        : { refresh, promise: apiService.getWhatsAppInstance({ refresh }) };
    whatsappRequestRef.current = entry;
    const pending = entry.promise;
    const requestId = ++whatsappRequestIdRef.current;

    try {
      const data = await pending;
      // Uma ação (create/connect/...) pode ter chegado antes: não sobrescreve o estado novo.
      if (requestId === whatsappRequestIdRef.current) {
        setWhatsapp(data);
        setWhatsappError(null);
      }
      return data;
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Não foi possível consultar a conexão do WhatsApp.';
      if (requestId === whatsappRequestIdRef.current) {
        setWhatsappError(message);
        if (!silent) addNotification(`⚠️ ${message}`);
      }
      return null;
    } finally {
      if (whatsappRequestRef.current?.promise === pending) {
        whatsappRequestRef.current = null;
      }
      setWhatsappLoading(false);
    }
  }, [addNotification]);

  /** Aplica o retorno de uma ação e invalida qualquer GET que tenha saído antes dela. */
  const applyWhatsAppAction = useCallback((data: WhatsAppInstance) => {
    whatsappRequestIdRef.current += 1;
    whatsappRequestRef.current = null;
    setWhatsapp(data);
    setWhatsappError(null);
  }, []);

  const createWhatsApp = useCallback(async (): Promise<CreateWhatsAppInstanceResult> => {
    const data = await apiService.createWhatsAppInstance();
    applyWhatsAppAction(data);
    return data;
  }, [applyWhatsAppAction]);

  const connectWhatsApp = useCallback(async (): Promise<ConnectWhatsAppInstanceResult> => {
    const data = await apiService.connectWhatsAppInstance();
    applyWhatsAppAction(data);
    return data;
  }, [applyWhatsAppAction]);

  const logoutWhatsApp = useCallback(async (): Promise<WhatsAppInstance> => {
    const data = await apiService.logoutWhatsAppInstance();
    applyWhatsAppAction(data);
    return data;
  }, [applyWhatsAppAction]);

  const restartWhatsApp = useCallback(async (): Promise<WhatsAppInstance> => {
    const data = await apiService.restartWhatsAppInstance();
    applyWhatsAppAction(data);
    return data;
  }, [applyWhatsAppAction]);

  /**
   * Cria a instância e garante um QR utilizável. O `POST /instance` já devolve o QR
   * de uma instância recém-criada; só pedimos `/connect` quando ele falta ou venceu.
   * Chamadas concorrentes compartilham a mesma promise (o botão e o auto-preparo).
   */
  const provisionWhatsApp = useCallback(async (): Promise<WhatsAppInstance> => {
    if (whatsappProvisionRef.current) return whatsappProvisionRef.current;

    const promise = (async () => {
      setWhatsappError(null);
      setWhatsappProvisioning(true);
      try {
        const created = await createWhatsApp();

        const updatedAt = created.qrUpdatedAt ? new Date(created.qrUpdatedAt).getTime() : 0;
        const age = updatedAt ? Date.now() - updatedAt : Number.POSITIVE_INFINITY;
        if (
          created.status !== 'CONNECTED' &&
          (!created.qrCode || age > WHATSAPP_QR_RENEW_MS)
        ) {
          return await connectWhatsApp();
        }

        return created;
      } finally {
        setWhatsappProvisioning(false);
      }
    })();

    whatsappProvisionRef.current = promise;
    try {
      return await promise;
    } finally {
      if (whatsappProvisionRef.current === promise) {
        whatsappProvisionRef.current = null;
      }
    }
  }, [connectWhatsApp, createWhatsApp]);

  // Status inicial para o Header (consulta barata, sem `?refresh=1`).
  useEffect(() => {
    void refreshWhatsApp({ silent: true });
  }, [refreshWhatsApp]);

  // Modo Teste: consulta única no carregamento; o card de Configurações reaproveita o estado.
  const refreshTestMode = useCallback(async (): Promise<TestModeConfig | null> => {
    setTestModeLoading(true);
    try {
      const data = await apiService.getTestMode();
      setTestMode(data);
      return data;
    } catch (error) {
      console.warn('Falha ao consultar o modo teste:', error);
      return null;
    } finally {
      setTestModeLoading(false);
    }
  }, []);

  const saveTestMode = useCallback(
    async (input: { enabled: boolean; numbers: string[] }): Promise<TestModeConfig> => {
      const data = await apiService.updateTestMode(input);
      setTestMode(data);
      return data;
    },
    [],
  );

  useEffect(() => {
    void refreshTestMode();
  }, [refreshTestMode]);

  // Ao voltar para a aba, confere o status de novo: o Header não fica congelado
  // enquanto a tela de Configurações (que tem o polling de 5s) está fechada.
  useEffect(() => {
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') {
        void refreshWhatsApp({ silent: true });
      }
    };
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [refreshWhatsApp]);

  // Pré-provisionamento: se a loja ainda não tem instância, cria + prepara o QR em
  // background assim que o app carrega. A tela de Configurações abre com o QR pronto
  // (ou com "Preparando conexão...") em vez de esperar o clique.
  useEffect(() => {
    if (!canAdmin) return;
    if (whatsappLoading || !whatsapp || whatsapp.id !== null) return;
    if (autoProvisionStartedRef.current) return;

    autoProvisionStartedRef.current = true;
    void provisionWhatsApp().catch(() => {
      // O card de Configurações exibe o erro e oferece "Tentar novamente".
    });
  }, [whatsapp, whatsappLoading, provisionWhatsApp, canAdmin]);

  const updateLeadStage = (id: string, stage: LeadStage) => {
    setLeads(prev => prev.map(l => l.id === id ? { ...l, stage } : l));
    apiService.updateLeadStage(id, stage).catch(err => {
      console.warn('Falha ao persistir estágio do lead:', err);
    });
    // If closed or moved to human intervention, sync conversation state
    if (stage === 'fechado') {
      addNotification(`🎉 Parabéns! Venda fechada com sucesso!`);
    } else if (stage === 'intervencao_humana') {
      pauseAIForLead(id, storeSettings.interventionPauseHours);
    }
  };

  const toggleLeadUrgency = (id: string) => {
    const lead = leads.find(l => l.id === id);
    const nextUrgent = !lead?.urgent;
    setLeads(prev => prev.map(l => l.id === id ? { ...l, urgent: nextUrgent } : l));
    apiService.setLeadUrgency(id, nextUrgent, lead?.urgentReason).catch(err => {
      console.warn('Falha ao persistir urgência do lead:', err);
    });
  };

  const appendMessage = (leadId: string, newMsg: ChatMessage) => {
    setConversations(prev => {
      const lead = leads.find(l => l.id === leadId);
      const existing = prev[leadId] || {
        id: `conv-${leadId}`,
        leadId,
        phone: lead?.phone || '',
        leadName: lead?.name || 'Cliente',
        stage: 'atendimento_ia',
        aiStatus: 'active',
        lastMessage: '',
        lastTime: '',
        messages: []
      };

      return {
        ...prev,
        [leadId]: {
          ...existing,
          lastMessage: newMsg.text,
          lastTime: newMsg.timestamp,
          messages: [...existing.messages, newMsg]
        }
      };
    });

    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, lastInteraction: 'agora' } : l));
  };

  /**
   * Troca a mensagem otimista (id `msg-*`) pela versão persistida devolvida pela API.
   * Se o polling já tiver trazido a mensagem real, só remove a otimista (sem duplicar).
   */
  const replaceMessage = (leadId: string, tempId: string, message: ChatMessage) => {
    setConversations(prev => {
      const conversation = prev[leadId];
      if (!conversation) return prev;

      const alreadyStored = conversation.messages.some(item => item.id === message.id);
      const hasTemp = conversation.messages.some(item => item.id === tempId);
      const withoutTemp = conversation.messages.filter(item => item.id !== tempId);

      if (alreadyStored && !hasTemp) return prev;

      // Troca no lugar quando a otimista ainda está na lista (preserva a ordem de envios rápidos).
      const messages = alreadyStored
        ? withoutTemp
        : hasTemp
          ? conversation.messages.map(item => (item.id === tempId ? message : item))
          : [...conversation.messages, message];
      const last = messages[messages.length - 1];

      return {
        ...prev,
        [leadId]: {
          ...conversation,
          messages,
          lastMessage: last?.text ?? conversation.lastMessage,
          lastTime: last?.timestamp ?? conversation.lastTime
        }
      };
    });
  };

  /** Acrescenta mensagens de mídia devolvidas pela API sem duplicar o que o polling já trouxe. */
  const appendPersistedMessages = (leadId: string, messages: ChatMessage[]) => {
    if (messages.length === 0) return;

    setConversations(prev => {
      const conversation = prev[leadId];
      if (!conversation) return prev;

      const storedIds = new Set(conversation.messages.map(item => item.id));
      const fresh = messages.filter(item => !storedIds.has(item.id));
      if (fresh.length === 0) return prev;

      const merged = [...conversation.messages, ...fresh];
      const last = merged[merged.length - 1];

      return {
        ...prev,
        [leadId]: {
          ...conversation,
          messages: merged,
          lastMessage: last?.text ?? conversation.lastMessage,
          lastTime: last?.timestamp ?? conversation.lastTime
        }
      };
    });
  };

  const sendMessage = (
    leadId: string,
    text: string,
    sender: 'client' | 'ai' | 'agent',
    productIds?: string[],
  ) => {
    // Sufixo aleatório evita colisão quando duas mensagens saem no mesmo milissegundo.
    const tempId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newMsg: ChatMessage = {
      id: tempId,
      sender,
      text,
      status: 'SENT',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      delivered: true,
      read: true
    };

    appendMessage(leadId, newMsg);

    // Persiste no PostgreSQL (se o backend estiver offline, a UI continua funcionando)
    apiService
      .sendLeadMessage(leadId, text, sender, productIds)
      .then((result) => {
        replaceMessage(leadId, tempId, result.message);
        appendPersistedMessages(leadId, result.mediaMessages ?? []);
        notifyOutboundDelivery(result.delivery, addNotification);

        const failedMedia = (result.mediaDeliveries ?? []).filter(item => item.status === 'FAILED');
        if (failedMedia.length > 0) {
          addNotification(
            `⚠️ ${failedMedia.length} foto(s) do orçamento não chegaram pelo WhatsApp; o texto foi enviado.`,
          );
        }
      })
      .catch(err => {
        console.warn('Falha ao persistir mensagem na API:', err);
      });

    // Se quem respondeu foi o lojista/atendente humano:
    if (sender === 'agent') {
      pauseAIForLead(leadId, storeSettings.interventionPauseHours);
      addNotification(`Atendimento assumido por humano. IA pausada por ${storeSettings.interventionPauseHours}h.`);
      
      // Registrar log dev
      setDevLogs(prev => [
        {
          id: `log-${Date.now()}`,
          timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
          level: 'info',
          service: 'CRM_Webhook',
          message: `Atendente humano respondeu lead ${leadId}. IA pausada por ${storeSettings.interventionPauseHours}h.`,
          storeId: authStore?.id ?? ''
        },
        ...prev
      ]);
    }
  };

  /**
   * S5b: reconsulta as conversas e mescla no estado. Chamado pelo polling do `ChatView`
   * (5 s, só com a aba visível) e ao voltar o foco para a aba.
   */
  const refreshConversations = useCallback(
    async (options: { silent?: boolean } = {}): Promise<ChatConversation[] | null> => {
      const { silent = true } = options;

      // Reaproveita uma requisição em andamento: polling e foco não disparam dois GETs.
      if (conversationsRequestRef.current) return conversationsRequestRef.current;

      const request = apiService.getConversations();
      conversationsRequestRef.current = request;

      try {
        const incoming = await request;
        if (!incoming) {
          if (!silent) addNotification('⚠️ Não foi possível atualizar as conversas.');
          return null;
        }

        setConversations(prev => mergeConversations(prev, incoming));
        setLeads(prev => mergeLeads(prev, incoming));
        return incoming;
      } catch (error) {
        console.warn('Falha ao atualizar as conversas:', error);
        if (!silent) addNotification('⚠️ Não foi possível atualizar as conversas.');
        return null;
      } finally {
        if (conversationsRequestRef.current === request) {
          conversationsRequestRef.current = null;
        }
      }
    },
    [addNotification],
  );

  /**
   * Chama a IA com o histórico real da conversa (persistida no banco) e
   * adiciona a resposta como mensagem do chat. Com persist=false devolve
   * apenas uma sugestão de texto (usada quando a IA está pausada).
   * Lança erro com mensagem amigável quando backend/chave não estão disponíveis.
   */
  const generateAIReplyForLead = async (
    leadId: string,
    options: { persist?: boolean } = {},
  ) => {
    const persist = options.persist ?? true;
    const result = await apiService.generateAIReplyForLead(leadId, { persist });

    if (result.persisted && result.message) {
      appendMessage(leadId, result.message);
      appendPersistedMessages(leadId, result.mediaMessages ?? []);
    }

    // Envio real (S4): avisa quando a mensagem ficou registrada mas não saiu pelo WhatsApp.
    notifyOutboundDelivery(result.delivery, addNotification);
    const failedPhotos = (result.mediaDeliveries ?? []).filter(item => item.status === 'FAILED');
    if (failedPhotos.length > 0) {
      addNotification(
        `⚠️ ${failedPhotos.length} foto(s) da cotação não chegaram pelo WhatsApp; o texto foi enviado.`,
      );
    }

    setDevLogs(prev => [
      {
        id: `log-${Date.now()}`,
        timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
        level: 'ai_call',
        service: 'OpenAI',
        message: `IA gerou resposta no chat do lead ${leadId}${persist ? '' : ' (sugestão)'}. Modelo: ${result.model} • ${result.tokensUsed} tokens • ${result.latencyMs}ms.`,
        details: { model: result.model, tokensUsed: result.tokensUsed, latencyMs: result.latencyMs },
        storeId: authStore?.id ?? ''
      },
      ...prev
    ]);

    return {
      response: result.response,
      persisted: result.persisted,
      tokensUsed: result.tokensUsed,
      latencyMs: result.latencyMs,
      model: result.model,
    };
  };

  const pauseAIForLead = (leadId: string, hours = storeSettings.interventionPauseHours) => {
    const until = new Date(Date.now() + hours * 3600 * 1000).toLocaleString();
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, aiStatus: 'paused', pausedUntil: until, stage: 'intervencao_humana' } : l));
    setConversations(prev => {
      if (!prev[leadId]) return prev;
      return {
        ...prev,
        [leadId]: {
          ...prev[leadId],
          aiStatus: 'paused',
          pausedUntil: until,
          stage: 'intervencao_humana'
        }
      };
    });
    apiService.setLeadAIStatus(leadId, 'paused', hours).catch(err => {
      console.warn('Falha ao persistir pausa da IA:', err);
    });
  };

  const resumeAIForLead = (leadId: string) => {
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, aiStatus: 'active', pausedUntil: undefined, stage: 'atendimento_ia' } : l));
    setConversations(prev => {
      if (!prev[leadId]) return prev;
      return {
        ...prev,
        [leadId]: {
          ...prev[leadId],
          aiStatus: 'active',
          pausedUntil: undefined,
          stage: 'atendimento_ia'
        }
      };
    });
    apiService.setLeadAIStatus(leadId, 'active').catch(err => {
      console.warn('Falha ao persistir retomada da IA:', err);
    });
    addNotification('IA reativada com sucesso para este chat!');
  };

  /** Selo "Aprendida" no chat depois de 👍/✏️ (o banco marca `messages.isLearned`). */
  const markMessageLearned = (leadId: string, messageId: string) => {
    setConversations(prev => {
      const conversation = prev[leadId];
      if (!conversation) return prev;
      return {
        ...prev,
        [leadId]: {
          ...conversation,
          messages: conversation.messages.map(message =>
            message.id === messageId ? { ...message, isLearned: true } : message,
          ),
        },
      };
    });
  };

  const teachAIFromMessage = (text: string, referenceQuestion = 'Dúvida do cliente no atendimento') => {    const tempId = `k-${Date.now()}`;
    const newItem: AIKnowledgeItem = {
      id: tempId,
      question: referenceQuestion,
      answer: text,
      createdAt: new Date().toLocaleString(),
      source: 'humano_chat'
    };
    setAiKnowledge(prev => [newItem, ...prev]);
    addNotification('✨ Conhecimento absorvido! A IA aprenderá com esta resposta para os próximos clientes.');

    // Persiste no PostgreSQL: o RAG da IA passa a usar este ensinamento.
    apiService.addKnowledge({
      question: referenceQuestion,
      answer: text,
      source: 'humano_chat',
    }).then(saved => {
      if (saved) {
        setAiKnowledge(prev => prev.map(item => item.id === tempId ? saved : item));
      } else {
        addNotification('⚠️ Não foi possível salvar o conhecimento no banco. Tente novamente.');
      }
    }).catch(() => {
      addNotification('⚠️ Não foi possível salvar o conhecimento no banco. Tente novamente.');
    });

    // Adiciona log
    setDevLogs(prev => [
      {
        id: `log-${Date.now()}`,
        timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
        level: 'info',
        service: 'Gemini',
        message: `Novo chunk de conhecimento incorporado ao RAG da loja malas-slz. Pergunta: "${referenceQuestion.substring(0, 30)}..."`,
        storeId: authStore?.id ?? ''
      },
      ...prev
    ]);
  };

  const removeKnowledge = (id: string) => {
    setAiKnowledge(prev => prev.filter(item => item.id !== id));
    apiService.deleteKnowledge(id).then(ok => {
      if (!ok) {
        addNotification('⚠️ Não foi possível remover o conhecimento do banco.');
      }
    }).catch(() => {
      addNotification('⚠️ Não foi possível remover o conhecimento do banco.');
    });
  };

  const addQuickReply = (reply: Omit<QuickReply, 'id'>) => {
    const tempId = `qr-${Date.now()}`;
    setQuickReplies(prev => [...prev, { ...reply, id: tempId }]);
    addNotification('Resposta rápida cadastrada com sucesso!');

    apiService.createQuickReply(reply).then(saved => {
      setQuickReplies(prev => prev.map(qr => qr.id === tempId ? saved : qr));
    }).catch((err: any) => {
      // Falhou (ex.: atalho duplicado): desfaz o item otimista e avisa o lojista.
      setQuickReplies(prev => prev.filter(qr => qr.id !== tempId));
      addNotification(`⚠️ ${err?.message || 'Não foi possível salvar a resposta rápida no banco.'}`);
    });
  };

  const removeQuickReply = (id: string) => {
    setQuickReplies(prev => prev.filter(qr => qr.id !== id));
    apiService.deleteQuickReply(id).then(ok => {
      if (!ok) {
        addNotification('⚠️ Não foi possível remover a resposta rápida do banco.');
      }
    }).catch(() => {
      addNotification('⚠️ Não foi possível remover a resposta rápida do banco.');
    });
  };

  const updateAIConfig = (newCfg: Partial<AIConfig>) => {
    setAIConfig(prev => ({ ...prev, ...newCfg }));
    apiService.updateAIConfig(newCfg).then(saved => {
      if (!saved) {
        addNotification('⚠️ Configuração aplicada na tela, mas não foi salva no banco.');
      }
    }).catch(() => {
      addNotification('⚠️ Configuração aplicada na tela, mas não foi salva no banco.');
    });
    addNotification('Configurações da IA atualizadas!');
  };

  const updateStoreSettings = (newSettings: Partial<StoreSettings>) => {
    setStoreSettings(prev => ({ ...prev, ...newSettings }));
    apiService.updateStoreSettings(newSettings).catch(err => {
      console.warn('Falha ao sincronizar configurações da loja com a API:', err);
    });
    addNotification('Dados da loja e personalização salvos!');
  };

  const [products, setProducts] = useState<Product[]>(initialProducts);

  const addProduct = (prod: Omit<Product, 'id'>) => {
    const tempId = `prod-${Date.now()}`;
    const optimisticProd: Product = { ...prod, id: tempId };
    setProducts(prev => [optimisticProd, ...prev]);
    addNotification(`Produto "${optimisticProd.name}" cadastrado com sucesso!`);

    apiService.createProduct(prod).then(persisted => {
      if (persisted) {
        setProducts(prev => prev.map(p => p.id === tempId ? persisted : p));
      }
    }).catch(err => {
      console.warn('Falha ao persistir produto na API:', err);
    });
  };

  const updateProduct = (id: string, updated: Partial<Product>) => {
    setProducts(prev => prev.map(p => p.id === id ? { ...p, ...updated } : p));
    apiService.updateProduct(id, updated).catch(err => {
      console.warn('Falha ao atualizar produto na API:', err);
    });
    addNotification('Produto atualizado!');
  };

  const deleteProduct = (id: string) => {
    setProducts(prev => prev.filter(p => p.id !== id));
    apiService.deleteProduct(id).catch(err => {
      console.warn('Falha ao excluir produto na API:', err);
    });
    addNotification('Produto removido do catálogo.');
  };

  const updateProductStock = (id: string, delta: number) => {
    setProducts(prev => prev.map(p => {
      if (p.id === id) {
        const nextStock = Math.max(0, p.stock + delta);
        return { ...p, stock: nextStock };
      }
      return p;
    }));
    apiService.updateStock(id, delta).catch(err => {
      console.warn('Falha ao sincronizar alteração de estoque com a API:', err);
    });
  };

  const toggleCampaign = (id: string) => {
    setCampaigns(prev => prev.map(c => c.id === id ? { ...c, active: !c.active } : c));
  };

  /**
   * Recarrega os logs técnicos do backend (Área Dev), opcionalmente filtrando
   * por nível/serviço/busca. Também atualiza o resumo de tokens e erros.
   */
  const refreshDevLogs = async (filters: {
    level?: string;
    service?: string;
    search?: string;
    limit?: number;
  } = {}): Promise<DevLogsResponse | null> => {
    const data = await apiService.getDevLogs(filters);

    if (!data) {
      addNotification('⚠️ Não foi possível carregar os logs técnicos do backend.');
      return null;
    }

    setDevLogs(data.logs);
    setDevLogSummary(data.summary);
    return data;
  };

  return (
    <CRMContext.Provider value={{
      currentView,
      setCurrentView,
      leads,
      updateLeadStage,
      toggleLeadUrgency,
      products,
      addProduct,
      updateProduct,
      deleteProduct,
      updateProductStock,
      conversations,
      selectedChatLeadId,
      setSelectedChatLeadId,
      sendMessage,
      refreshConversations,
      generateAIReplyForLead,
      pauseAIForLead,
      resumeAIForLead,
      markMessageLearned,
      teachAIFromMessage,
      quickReplies,
      addQuickReply,
      removeQuickReply,
      aiConfig,
      updateAIConfig,
      aiKnowledge,
      removeKnowledge,
      storeSettings,
      updateStoreSettings,
      campaigns,
      toggleCampaign,
      devLogs,
      devLogSummary,
      refreshDevLogs,
      devMode,
      setDevMode,
      addNotification,
      notification,
      whatsapp,
      whatsappLoading,
      whatsappError,
      whatsappProvisioning,
      refreshWhatsApp,
      createWhatsApp,
      connectWhatsApp,
      logoutWhatsApp,
      restartWhatsApp,
      provisionWhatsApp,
      testMode,
      testModeLoading,
      refreshTestMode,
      saveTestMode
    }}>
      {children}
    </CRMContext.Provider>
  );
};

export const useCRM = () => {
  const context = useContext(CRMContext);
  if (!context) {
    throw new Error('useCRM deve ser usado dentro de um CRMProvider');
  }
  return context;
};
