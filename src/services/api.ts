import {
  Product,
  StoreSettings,
  Lead,
  ChatConversation,
  ChatMessage,
  LeadStage,
  AIConfig,
  AIKnowledgeItem,
  AILearning,
  LearningConflict,
  ResolvedLearningConflict,
  LearningFeedbackResult,
  LearningKind,
  LearningSource,
  LearningStatus,
  ProcessRule,
  ProcessRuleTemplate,
  ProcessRuleType,
  ProcessSimulation,
  ImportFileInput,
  ImportParseResult,
  LearningImportApplyResult,
  LearningImportCreateResult,
  KnowledgeImportBatch,
  QuickReply,
  DevLogItem,
  DevLogSummary,
  AuthMe,
  TeamUser,
  UserRole,
} from '../types';

const API_BASE = '/api';

/** Disparado quando a API responde 401 (sessão expirada): o AuthContext volta ao login. */
export const SESSION_EXPIRED_EVENT = 'crm:session-expired';
/** Disparado quando a API responde 403: o CRM mostra um aviso amigável de permissão. */
export const FORBIDDEN_EVENT = 'crm:forbidden';

function emitSessionExpired(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

function emitForbidden(message: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(FORBIDDEN_EVENT, { detail: { message } }));
}

/**
 * `fetch` da API com o cookie de sessão (`credentials: 'include'`).
 * 401 → avisa o AuthContext para voltar ao login; 403 → aviso de permissão.
 * O `/api/auth/*` fica de fora do 401 global (o próprio login trata o erro).
 */
async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { credentials: 'include', ...init });
  const isAuthRoute = input.includes('/auth/');

  if (res.status === 401 && !isAuthRoute) {
    emitSessionExpired();
  }

  if (res.status === 403) {
    // Lê uma cópia para não consumir o corpo que o chamador ainda vai tratar.
    void res
      .clone()
      .json()
      .then((body) => emitForbidden(body?.error || 'Seu perfil não tem permissão para esta ação.'))
      .catch(() => emitForbidden('Seu perfil não tem permissão para esta ação.'));
  }

  return res;
}

export interface ChatHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

export interface AIGenerateResult {
  response: string;
  model: string;
  tokensUsed: number;
  latencyMs: number;
}

export interface AIReplyResult {
  response: string;
  persisted: boolean;
  message?: ChatMessage;
  /** Fotos anexadas automaticamente quando a resposta passa um orçamento (Fase 2). */
  mediaMessages?: ChatMessage[];
  mediaDeliveries?: Array<{ productId: string } & OutboundDelivery>;
  model: string;
  tokensUsed: number;
  latencyMs: number;
  delivery?: OutboundDelivery;
}

/** Resultado do envio real pela Evolution API (Fase 11 / S4). */
export interface OutboundDelivery {
  /** `false` quando o envio nem foi tentado (flag desligada, sem número, sem conexão...). */
  attempted: boolean;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  /** Motivo do SKIPPED (ex.: `sending-disabled`, `whatsapp-connecting`, `no-phone`). */
  reason?: string;
  externalId?: string | null;
  error?: string;
}

export interface SendMessageResult {
  message: ChatMessage;
  /** Fotos criadas e enviadas na mesma proposta (ordem preservada). */
  mediaMessages?: ChatMessage[];
  aiPaused: boolean;
  sender: 'client' | 'ai' | 'agent';
  delivery?: OutboundDelivery;
  mediaDeliveries?: Array<{ productId: string } & OutboundDelivery>;
}

/** Configuração do Modo Teste por loja (Onda 1.5). */
export interface TestModeConfig {
  enabled: boolean;
  /** Números em E.164 só com dígitos (ex.: "5598988451290"). */
  numbers: string[];
  maxNumbers: number;
}

/** Status da instância da loja na Evolution API (contrato do S2). */
export type WhatsAppInstanceStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';

/** Diagnóstico sem segredo devolvido pela API (nunca inclui a API key). */
export interface WhatsAppEvolutionInfo {
  /** `EVOLUTION_ENABLED`: flag do ENVIO real. Não bloqueia conectar/exibir QR. */
  enabled: boolean;
  url: string | null;
  instancePrefix: string;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  appPublicUrl: string | null;
}

/** Instância de WhatsApp da loja — `id === null` = nenhuma instância criada ainda. */
export interface WhatsAppInstance {
  id: string | null;
  storeId: string;
  storeSlug: string;
  instanceName: string;
  status: WhatsAppInstanceStatus;
  connected: boolean;
  /** Só dígitos com DDI (ex.: "5598988451290"). */
  phoneNumber: string | null;
  /** Data URI (`data:image/png;base64,...`) pronto para `<img src>`. */
  qrCode: string | null;
  qrUpdatedAt: string | null;
  lastSeenAt: string | null;
  webhookUrl: string | null;
  webhookWarning: string | null;
  evolution: WhatsAppEvolutionInfo;
  /** `true` quando a última consulta com `?refresh=1` não alcançou a Evolution. */
  stale?: boolean;
  refreshError?: string;
}

/** Resposta de `POST /api/whatsapp/instance` (idempotente). */
export interface CreateWhatsAppInstanceResult extends WhatsAppInstance {
  action: 'created' | 'existing';
  webhookConfigured: boolean;
  webhookError?: string;
}

/** Resposta de `POST /api/whatsapp/instance/connect` (QR novo por proxy). */
export interface ConnectWhatsAppInstanceResult extends WhatsAppInstance {
  /** Alternativa ao QR Code, quando a Evolution devolve. */
  pairingCode: string | null;
}

/** Erro de API com mensagem já amigável para exibir no toast do lojista. */
export class ApiRequestError extends Error {
  status: number;
  /** Código estável do backend (ex.: `NOT_INVITED`, `FORBIDDEN_ROLE`). */
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorBody(res: Response): Promise<{ message: string; code?: string }> {
  try {
    const body = await res.json();
    return {
      message: body?.error || `Falha na requisição (HTTP ${res.status}).`,
      code: typeof body?.code === 'string' ? body.code : undefined,
    };
  } catch {
    return { message: `Falha na requisição (HTTP ${res.status}).` };
  }
}

async function parseError(res: Response): Promise<string> {
  return (await parseErrorBody(res)).message;
}

export const apiService = {
  // ----------------------------------------------------------------
  // Autenticação (Fase 17) — cookie httpOnly; nunca guardar token no browser
  // ----------------------------------------------------------------
  /** Usuário + loja da sessão atual. `null` quando não há sessão (401). */
  async getMe(): Promise<AuthMe | null> {
    try {
      const res = await apiFetch(`${API_BASE}/auth/me`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  /** Troca o ID token do Google por uma sessão em cookie. */
  async loginWithGoogle(credential: string): Promise<AuthMe> {
    const res = await apiFetch(`${API_BASE}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    if (!res.ok) {
      const { message, code } = await parseErrorBody(res);
      throw new ApiRequestError(message, res.status, code);
    }
    return await res.json();
  },

  /** Apaga o cookie de sessão (idempotente). */
  async logout(): Promise<void> {
    try {
      await apiFetch(`${API_BASE}/auth/logout`, { method: 'POST' });
    } catch {
      // Sem rede o cookie expira sozinho; o AuthContext limpa o estado local de qualquer forma.
    }
  },

  // ----------------------------------------------------------------
  // Equipe & Convites (Fase 18) — somente ADMIN
  // ----------------------------------------------------------------
  /** Lista os usuários da loja (inclui inativos). */
  async getTeamUsers(): Promise<TeamUser[]> {
    const res = await apiFetch(`${API_BASE}/users`);
    if (!res.ok) {
      const { message, code } = await parseErrorBody(res);
      throw new ApiRequestError(message, res.status, code);
    }
    return await res.json();
  },

  /** Cria um convite (usuário ativo) por e-mail + nome + papel. */
  async inviteTeamUser(input: {
    name?: string;
    email: string;
    role: UserRole;
    devAccess?: boolean;
  }): Promise<TeamUser> {
    const res = await apiFetch(`${API_BASE}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const { message, code } = await parseErrorBody(res);
      throw new ApiRequestError(message, res.status, code);
    }
    return await res.json();
  },

  /** Edita nome/papel ou ativa/desativa um usuário. */
  async updateTeamUser(
    id: string,
    changes: { name?: string; role?: UserRole; active?: boolean; devAccess?: boolean },
  ): Promise<TeamUser> {
    const res = await apiFetch(`${API_BASE}/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    if (!res.ok) {
      const { message, code } = await parseErrorBody(res);
      throw new ApiRequestError(message, res.status, code);
    }
    return await res.json();
  },

  // Health check
  async checkHealth(): Promise<{ status: string; database?: string } | null> {
    try {
      const res = await apiFetch(`${API_BASE}/health`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  // Produtos
  async getProducts(): Promise<Product[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/products`);
      if (!res.ok) return null;
      return await res.json();
    } catch (error) {
      console.warn('Backend offline ou inacessível. Usando fallback local:', error);
      return null;
    }
  },

  async createProduct(product: Omit<Product, 'id'>): Promise<Product | null> {
    try {
      const res = await apiFetch(`${API_BASE}/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(product),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async updateProduct(id: string, updates: Partial<Product>): Promise<Product | null> {
    try {
      const res = await apiFetch(`${API_BASE}/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async updateStock(id: string, delta: number): Promise<Product | null> {
    try {
      const res = await apiFetch(`${API_BASE}/products/${id}/stock`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delta }),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async deleteProduct(id: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/products/${id}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  // Loja & Configurações de Identidade
  async getStoreSettings(): Promise<StoreSettings | null> {
    try {
      const res = await apiFetch(`${API_BASE}/store`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async updateStoreSettings(settings: Partial<StoreSettings>): Promise<StoreSettings | null> {
    try {
      const res = await apiFetch(`${API_BASE}/store`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  // IA: Geração de resposta via OpenAI
  async generateAIResponse(
    message: string,
    conversationHistory: ChatHistoryEntry[] = [],
  ): Promise<AIGenerateResult | null> {
    try {
      const res = await apiFetch(`${API_BASE}/ai/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, conversationHistory }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error('Erro da API de IA:', err);
        return null;
      }
      return await res.json();
    } catch (error) {
      console.warn('Backend de IA offline ou inacessível:', error);
      return null;
    }
  },

  // ----------------------------------------------------------------
  // Leads & Pipeline
  // ----------------------------------------------------------------
  async getLeads(): Promise<Lead[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/leads`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async updateLeadStage(leadId: string, stage: LeadStage): Promise<Lead | null> {
    try {
      const res = await apiFetch(`${API_BASE}/leads/${leadId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage }),
      });
      if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
      return await res.json();
    } catch (error) {
      if (error instanceof ApiRequestError) throw error;
      console.warn('Falha ao sincronizar estágio do lead:', error);
      return null;
    }
  },

  async setLeadAIStatus(
    leadId: string,
    status: 'active' | 'paused',
    hours?: number,
  ): Promise<Lead | null> {
    try {
      const res = await apiFetch(`${API_BASE}/leads/${leadId}/ai-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, hours }),
      });
      if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
      return await res.json();
    } catch (error) {
      if (error instanceof ApiRequestError) throw error;
      console.warn('Falha ao sincronizar status da IA:', error);
      return null;
    }
  },

  async setLeadUrgency(
    leadId: string,
    urgent: boolean,
    urgentReason?: string,
  ): Promise<Lead | null> {
    try {
      const res = await apiFetch(`${API_BASE}/leads/${leadId}/urgency`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urgent, urgentReason }),
      });
      if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
      return await res.json();
    } catch (error) {
      if (error instanceof ApiRequestError) throw error;
      console.warn('Falha ao sincronizar urgência do lead:', error);
      return null;
    }
  },

  // ----------------------------------------------------------------
  // Conversas & Mensagens
  // ----------------------------------------------------------------
  async getConversations(): Promise<ChatConversation[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/conversations`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async sendLeadMessage(
    leadId: string,
    text: string,
    sender: 'client' | 'ai' | 'agent',
    productIds?: string[],
  ): Promise<SendMessageResult> {
    const res = await apiFetch(`${API_BASE}/conversations/${leadId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        sender,
        ...(productIds && productIds.length > 0 ? { productIds } : {}),
      }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // Gera a resposta da IA com o histórico real da conversa e persiste no banco.
  // Com persist=false devolve apenas o texto (sugestão), sem gravar mensagem.
  async generateAIReplyForLead(
    leadId: string,
    options: { message?: string; persist?: boolean } = {},
  ): Promise<AIReplyResult> {
    const { message, persist = true } = options;
    const res = await apiFetch(`${API_BASE}/conversations/${leadId}/ai-reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(message ? { message } : {}), persist }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // ----------------------------------------------------------------
  // Conexão WhatsApp (Evolution API) — Fase 11 / Onda 1 / S2
  // O frontend nunca fala com a Evolution: tudo passa por /api (QR por proxy).
  // ----------------------------------------------------------------
  /**
   * Status da instância da loja. Use `refresh: true` somente ao abrir a tela ou no
   * botão "Atualizar" — no polling de 5s a consulta deve ser a do cache (sem `?refresh=1`).
   */
  async getWhatsAppInstance(options: { refresh?: boolean } = {}): Promise<WhatsAppInstance> {
    const suffix = options.refresh ? '?refresh=1' : '';
    const res = await apiFetch(`${API_BASE}/whatsapp/instance${suffix}`);
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Cria a instância da loja de forma idempotente e configura o webhook. */
  async createWhatsAppInstance(): Promise<CreateWhatsAppInstanceResult> {
    const res = await apiFetch(`${API_BASE}/whatsapp/instance`, { method: 'POST' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Gera um QR Code novo (o QR de `/instance` pode estar em cache/expirado). */
  async connectWhatsAppInstance(): Promise<ConnectWhatsAppInstanceResult> {
    const res = await apiFetch(`${API_BASE}/whatsapp/instance/connect`, { method: 'POST' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Desconecta o celular e limpa QR/número (a instância continua existindo). */
  async logoutWhatsAppInstance(): Promise<WhatsAppInstance> {
    const res = await apiFetch(`${API_BASE}/whatsapp/instance/logout`, { method: 'POST' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Reinicia a sessão na Evolution (volta para `CONNECTING` e limpa o QR). */
  async restartWhatsAppInstance(): Promise<WhatsAppInstance> {
    const res = await apiFetch(`${API_BASE}/whatsapp/instance/restart`, { method: 'POST' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // ----------------------------------------------------------------
  // Modo Teste (Fase 11 / Onda 1.5) — allowlist de números por loja
  // ----------------------------------------------------------------
  /** Configuração atual do modo teste da loja. */
  async getTestMode(): Promise<TestModeConfig> {
    const res = await apiFetch(`${API_BASE}/test-mode`);
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Liga/desliga e substitui a lista de números de teste (o servidor normaliza em E.164). */
  async updateTestMode(input: {
    enabled: boolean;
    numbers: string[];
  }): Promise<TestModeConfig> {
    const res = await apiFetch(`${API_BASE}/test-mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // ----------------------------------------------------------------
  // Configuração da Linguagem da IA
  // ----------------------------------------------------------------
  async getAIConfig(): Promise<AIConfig | null> {
    try {
      const res = await apiFetch(`${API_BASE}/ai-config`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async updateAIConfig(config: Partial<AIConfig>): Promise<AIConfig | null> {
    try {
      const res = await apiFetch(`${API_BASE}/ai-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (error) {
      console.warn('Falha ao salvar configuração da IA:', error);
      return null;
    }
  },

  // ----------------------------------------------------------------
  // Base de Conhecimento (RAG / "Ensinar IA")
  // ----------------------------------------------------------------
  async getKnowledge(): Promise<AIKnowledgeItem[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/knowledge`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async addKnowledge(item: {
    question: string;
    answer: string;
    source?: 'humano_chat' | 'manual';
  }): Promise<AIKnowledgeItem | null> {
    try {
      const res = await apiFetch(`${API_BASE}/knowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (error) {
      console.warn('Falha ao salvar conhecimento da IA:', error);
      return null;
    }
  },

  async deleteKnowledge(id: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/knowledge/${id}`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  },

  // ----------------------------------------------------------------
  // Aprendizado da IA (playbook da loja) — Fase 16 / fatias A + B
  // ----------------------------------------------------------------
  /** Lista o playbook da loja (todos os status por padrão; a tela agrupa por tipo). */
  async getLearnings(
    filters: { status?: LearningStatus; kind?: LearningKind } = {},
  ): Promise<AILearning[] | null> {
    try {
      const query = new URLSearchParams();
      if (filters.status) query.set('status', filters.status);
      if (filters.kind) query.set('kind', filters.kind);
      const suffix = query.toString() ? `?${query.toString()}` : '';

      const res = await apiFetch(`${API_BASE}/learnings${suffix}`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  /** Cria um aprendizado manual — entra ativo no prompt na hora. */
  async getLearningConflicts(): Promise<{
    conflicts: LearningConflict[];
    resolved: ResolvedLearningConflict[];
  }> {
    try {
      const res = await apiFetch(`${API_BASE}/learnings/conflicts`);
      if (!res.ok) return { conflicts: [], resolved: [] };
      const body = await res.json();
      return {
        conflicts: Array.isArray(body?.conflicts) ? body.conflicts : [],
        resolved: Array.isArray(body?.resolved) ? body.resolved : [],
      };
    } catch {
      return { conflicts: [], resolved: [] };
    }
  },

  async resolveLearningConflict(
    conflictKey: string,
    resolution: string,
    status: 'resolved' | 'ignored' = 'resolved',
  ): Promise<ResolvedLearningConflict | null> {
    try {
      const res = await apiFetch(`${API_BASE}/learnings/conflicts/${conflictKey}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution, status }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new ApiRequestError(err?.error || 'Não foi possível resolver o conflito.', res.status);
      }
      const body = await res.json();
      return body?.resolution ?? null;
    } catch (error) {
      if (error instanceof ApiRequestError) throw error;
      return null;
    }
  },

  async reopenLearningConflict(conflictKey: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/learnings/conflicts/${conflictKey}/resolve`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async createLearning(input: {
    kind: LearningKind;
    title: string;
    content: string;
    example?: string;
  }): Promise<AILearning> {
    const res = await apiFetch(`${API_BASE}/learnings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Edita texto/tipo/status (ativar ou arquivar) de um aprendizado. */
  async updateLearning(
    id: string,
    changes: Partial<Pick<AILearning, 'kind' | 'title' | 'content' | 'example' | 'status'>>,
  ): Promise<AILearning> {
    const res = await apiFetch(`${API_BASE}/learnings/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Arquiva o aprendizado (mantém para auditoria). */
  async archiveLearning(id: string): Promise<AILearning> {
    const res = await apiFetch(`${API_BASE}/learnings/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    const body = await res.json();
    return body.learning as AILearning;
  },

  /** Remove de vez um aprendizado (usado em itens já arquivados). */
  async removeLearning(id: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/learnings/${id}?hard=1`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  },

  /** Lista as regras de processo configuráveis (Opção B). */
  async getProcessRules(): Promise<ProcessRule[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/process-rules`);
      if (!res.ok) return null;
      const body = await res.json();
      return Array.isArray(body?.rules) ? body.rules : null;
    } catch {
      return null;
    }
  },

  async getProcessRuleTemplates(): Promise<ProcessRuleTemplate[]> {
    try {
      const res = await apiFetch(`${API_BASE}/process-rules/templates`);
      if (!res.ok) return [];
      const body = await res.json();
      return Array.isArray(body?.templates) ? body.templates : [];
    } catch {
      return [];
    }
  },

  async createProcessRule(input: {
    type: ProcessRuleType;
    name: string;
    description?: string;
    enabled?: boolean;
    priority?: number;
    config: Record<string, unknown>;
  }): Promise<ProcessRule> {
    const res = await apiFetch(`${API_BASE}/process-rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    const body = await res.json();
    return body.rule as ProcessRule;
  },

  async updateProcessRule(
    id: string,
    changes: {
      name?: string;
      description?: string;
      enabled?: boolean;
      priority?: number;
      config?: Record<string, unknown>;
    },
  ): Promise<ProcessRule> {
    const res = await apiFetch(`${API_BASE}/process-rules/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    const body = await res.json();
    return body.rule as ProcessRule;
  },

  async deleteProcessRule(id: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/process-rules/${id}`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  },

  async seedDefaultProcessRules(): Promise<ProcessRule[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/process-rules/defaults`, { method: 'POST' });
      if (!res.ok) return null;
      const body = await res.json();
      return Array.isArray(body?.rules) ? body.rules : null;
    } catch {
      return null;
    }
  },

  async simulateProcessRule(message: string): Promise<ProcessSimulation> {
    const res = await apiFetch(`${API_BASE}/process-rules/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return (await res.json()) as ProcessSimulation;
  },

  /**
   * Feedback de uma resposta da IA no chat.
   * `positive` → 👍 "usar sempre" (cria FAQ); `negative` → ✏️ correção (exige `correctedText`).
   */
  async sendLearningFeedback(input: {
    messageId: string;
    leadId?: string;
    rating: 'positive' | 'negative';
    correctedText?: string;
    rule?: string;
    note?: string;
  }): Promise<LearningFeedbackResult> {
    const res = await apiFetch(`${API_BASE}/learnings/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // ----------------------------------------------------------------
  // Importação de conversas do WhatsApp (Fase 16 / fatia C)
  // ----------------------------------------------------------------
  /** Analisa N conversas sem chamar IA: autores, contagens e loja detectada por arquivo. */
  async parseLearningImport(files: ImportFileInput[]): Promise<ImportParseResult> {
    const res = await apiFetch(`${API_BASE}/learnings/import/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Envia N conversas e extrai padrões com IA (candidatos PENDING para revisão). */
  async createLearningImport(
    files: ImportFileInput[],
    ownerNames: string[] = [],
  ): Promise<LearningImportCreateResult> {
    const res = await apiFetch(`${API_BASE}/learnings/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files, ownerNames }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Detalhe de um lote (para reabrir a revisão ou diagnosticar). */
  async getLearningImport(
    id: string,
  ): Promise<{ batch: KnowledgeImportBatch; candidates: AILearning[] }> {
    const res = await apiFetch(`${API_BASE}/learnings/import/${id}`);
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  /** Aprova (ACTIVE) / arquiva o resto e marca o lote como aplicado. */
  async applyLearningImport(
    id: string,
    approvedIds: string[],
    edited?: Record<string, { title?: string; content?: string; example?: string | null }>,
  ): Promise<LearningImportApplyResult> {
    const res = await apiFetch(`${API_BASE}/learnings/import/${id}/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedIds, ...(edited ? { edited } : {}) }),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  // ----------------------------------------------------------------
  // Respostas Rápidas
  // ----------------------------------------------------------------
  async getQuickReplies(): Promise<QuickReply[] | null> {
    try {
      const res = await apiFetch(`${API_BASE}/quick-replies`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async createQuickReply(reply: Omit<QuickReply, 'id'>): Promise<QuickReply> {
    const res = await apiFetch(`${API_BASE}/quick-replies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reply),
    });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },

  async deleteQuickReply(id: string): Promise<boolean> {
    try {
      const res = await apiFetch(`${API_BASE}/quick-replies/${id}`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  },

  // ----------------------------------------------------------------
  // Área Dev: logs técnicos e diagnóstico por IA
  // ----------------------------------------------------------------
  async getDevLogs(params: {
    level?: string;
    service?: string;
    search?: string;
    limit?: number;
  } = {}): Promise<DevLogsResponse | null> {
    try {
      const query = new URLSearchParams();
      if (params.level) query.set('level', params.level);
      if (params.service) query.set('service', params.service);
      if (params.search) query.set('search', params.search);
      if (params.limit) query.set('limit', String(params.limit));

      const suffix = query.toString() ? `?${query.toString()}` : '';
      const res = await apiFetch(`${API_BASE}/dev-logs${suffix}`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async diagnoseDevLog(
    id: string,
  ): Promise<{ diagnosis: string; model: string; tokensUsed: number; latencyMs: number }> {
    const res = await apiFetch(`${API_BASE}/dev-logs/${id}/diagnose`, { method: 'POST' });
    if (!res.ok) throw new ApiRequestError(await parseError(res), res.status);
    return await res.json();
  },
};

export interface DevLogsResponse {
  logs: DevLogItem[];
  total: number;
  returned: number;
  summary: DevLogSummary;
}
