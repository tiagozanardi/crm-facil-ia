export type ProductCategory = 
  | 'bordo' 
  | 'media_grande' 
  | 'frasqueira' 
  | 'mochila' 
  | 'acessorios';

export interface Product {
  id: string;
  name: string;
  category: ProductCategory;
  price: number;
  pixPrice?: number;
  stock: number;
  minStock?: number;
  dimensions?: string; // Ex: "55 x 35 x 25 cm (Padrão ANAC)"
  colors: string[];
  imageUrl: string;
  active: boolean;
  sku?: string;
  description?: string;
}

export type LeadStage = 
  | 'novo'
  | 'atendimento_ia'
  | 'intervencao_humana'
  | 'em_negociacao'
  | 'fechado'
  | 'perdido';

export interface Lead {
  id: string;
  name: string;
  phone: string;
  avatar?: string;
  interest: string; // Ex: "Mala de Bordo Rose Gold 10kg"
  estimatedValue: number;
  stage: LeadStage;
  aiStatus: 'active' | 'paused' | 'disabled';
  pausedUntil?: string;
  lastInteraction: string;
  urgent: boolean;
  urgentReason?: string;
  unreadCount?: number;
  tags: string[];
}

export interface ChatMessage {
  id: string;
  sender: 'client' | 'ai' | 'agent';
  text: string;
  /** Status de entrega real (S4): PENDING → SENT → DELIVERED → READ, ou FAILED. */
  status?: 'PENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  timestamp: string;
  delivered?: boolean;
  read?: boolean;
  isLearned?: boolean; // Se foi adicionado ao conhecimento da IA
  /** Foto enviada no WhatsApp: URL curta (`/api/products/:id/image`). Nunca base64. */
  mediaUrl?: string | null;
  /** `image` quando a mensagem é uma foto de produto. */
  mediaType?: string | null;
  /** `key.id` do WhatsApp para correlação dos ticks (diagnóstico). */
  externalId?: string | null;
  /** Motivo da falha de envio (quando `status = FAILED`). */
  error?: string | null;
}

export interface ChatConversation {
  id: string;
  leadId: string;
  phone: string;
  leadName: string;
  stage: LeadStage;
  aiStatus: 'active' | 'paused';
  pausedUntil?: string;
  lastMessage: string;
  lastTime: string;
  messages: ChatMessage[];
}

export interface QuickReply {
  id: string;
  title: string;
  shortcut: string;
  content: string;
  category: 'medidas' | 'precos' | 'envio' | 'garantia' | 'pagamento' | 'geral';
}

export interface AIKnowledgeItem {
  id: string;
  question: string;
  answer: string;
  createdAt: string;
  source: 'humano_chat' | 'manual';
}

// ----------------------------------------------------------------
// Aprendizado da IA (playbook da loja) — Fase 16 / fatias A + B
// ----------------------------------------------------------------
export type LearningKind = 'rule' | 'style' | 'cta' | 'faq' | 'correction' | 'objection';
export type LearningSource = 'upload' | 'feedback' | 'manual';
export type LearningStatus = 'pending' | 'active' | 'archived';

export interface AILearning {
  id: string;
  kind: LearningKind;
  title: string;
  content: string;
  example: string | null;
  source: LearningSource;
  status: LearningStatus;
  /** Quantas vezes o item entrou no prompt da IA. */
  useCount: number;
  lastUsedAt: string | null;
  sourceLeadId?: string | null;
  sourceMessageId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Retorno de `POST /api/learnings/feedback` (👍/✏️ no chat). */
export interface LearningFeedbackResult {
  messageId: string;
  rating: 'positive' | 'negative';
  question: string | null;
  isLearned: boolean;
  learnings: AILearning[];
  created: boolean[];
}

// ----------------------------------------------------------------
// Regras de processo de atendimento (Opção B — aba "Regras de atendimento")
// ----------------------------------------------------------------
export type ProcessRuleType = 'STOCK_ALTERNATIVES' | 'DISCOUNT_POLICY' | 'CAMPAIGN';
export type ProcessRuleCategory =
  | 'BORDO'
  | 'MEDIA_GRANDE'
  | 'FRASQUEIRA'
  | 'MOCHILA'
  | 'ACESSORIOS'
  | 'ANY';
export type StockAlternativePriority =
  | 'same_model_other_color'
  | 'same_color_other_model'
  | 'similar_price';

export interface StockAlternativesConfig {
  maxAlternatives: number;
  priority: StockAlternativePriority[];
  maxPriceDeltaPercent: number;
  showQuantity: boolean;
  askPreference: boolean;
}

export interface DiscountPolicyConfig {
  maxExtraDiscountPercent: number;
  paymentMethods: string[];
  routeToConsultant: boolean;
}

export interface CampaignConfig {
  minQuantity: number;
  triggerCategory: ProcessRuleCategory;
  offerProductId: string;
  offerPrice: number;
  isFree: boolean;
  validUntil: string | null;
}

export interface ProcessRule {
  id: string;
  type: ProcessRuleType;
  name: string;
  description: string;
  enabled: boolean;
  priority: number;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessRuleTemplate {
  type: ProcessRuleType;
  label: string;
  description: string;
  defaultName: string;
  defaultConfig: Record<string, unknown>;
}

export interface ProcessSimulationRequest {
  groupName: string;
  quantity: number;
  colorFamily: string | null;
  colorLabel: string | null;
  category: string;
}

export interface ProcessSimulationAlternative {
  groupName: string;
  colorLabel: string;
  stock: number;
  suggestedQuantity: number;
  kind: string;
}

export interface ProcessSimulationStockPlan {
  request: ProcessSimulationRequest;
  availableStock: number;
  reason: 'unavailable_color' | 'insufficient_quantity';
  alternatives: ProcessSimulationAlternative[];
}

export interface ProcessSimulation {
  message: string;
  activeRules: Array<{ id: string; type: ProcessRuleType; name: string; priority: number }>;
  requests: ProcessSimulationRequest[];
  categoryRequests: Array<{ category: string; quantity: number }>;
  stockPlans: ProcessSimulationStockPlan[];
  campaign: {
    offerProductName: string;
    priceLabel: string;
    minQuantity: number;
    triggerCategory: string;
    validUntil: string | null;
  } | null;
  discount: { config: DiscountPolicyConfig } | null;
  promptBlock: string | null;
}

// ----------------------------------------------------------------
// Importação de conversas (Fase 16 / fatia C)
// ----------------------------------------------------------------
export type LearningConflictSeverity = 'high' | 'medium' | 'low';
export type LearningConflictSource =
  | 'learning'
  | 'knowledge'
  | 'product'
  | 'store'
  | 'quick_reply'
  | 'ai_config';

export interface LearningConflictItem {
  source: LearningConflictSource;
  id: string;
  title: string;
  excerpt: string;
}

export interface LearningConflict {
  id: string;
  severity: LearningConflictSeverity;
  topic: string;
  explanation: string;
  suggestion: string;
  items: LearningConflictItem[];
}

export interface ResolvedLearningConflict {
  conflictKey: string;
  topic: string;
  status: 'resolved' | 'ignored' | string;
  resolution: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImportFileInput {
  name: string;
  text: string;
}

export interface ImportPreviewConversation {
  fileName: string;
  messages: number;
  participants: Array<{ name: string; count: number }>;
  detectedOwner: string | null;
  /** `provided` = nome informado; `phone` = número da loja; `auto` = heurística. */
  ownerSource: 'provided' | 'phone' | 'auto';
}

export interface ImportParseResult {
  conversations: ImportPreviewConversation[];
  authors: Array<{ name: string; count: number; files: string[] }>;
  totals: {
    files: number;
    messages: number;
    participants: number;
    owners: string[];
    ignoredMessages: number;
  };
  warnings: string[];
}

export interface KnowledgeImportBatch {
  id: string;
  status: 'parsing' | 'review' | 'applied' | 'failed';
  fileName: string | null;
  fileNames: string[];
  ownerName: string | null;
  ownerNames: string[];
  conversationsParsed: number;
  messagesParsed: number;
  messagesIgnored: number;
  learningsCreated: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LearningImportCreateResult {
  batch: KnowledgeImportBatch;
  candidates: AILearning[];
  duplicates: Array<{ title: string; kind: LearningKind }>;
}

export interface LearningImportApplyResult {
  batch: KnowledgeImportBatch;
  approved: number;
  archived: number;
}

export interface AIConfig {
  tone: 'consultivo' | 'vendedor' | 'direto' | 'afetuoso';
  emojiIntensity: 'none' | 'moderate' | 'expressive';
  slangType: 'neutro' | 'regional_slz' | 'descontraido' | 'formal';
  ctaStrategy: 'link_pagamento' | 'direcionar_loja_fisica' | 'grupo_vip_whatsapp' | 'consultor_humano';
  maxWordsPerReply: number;
  activeHours: {
    start: string;
    end: string;
    respondOffHours: boolean;
  };
}

export interface StoreSettings {
  name: string;
  segment: string;
  whatsappNumber: string;
  address: string;
  logoUrl: string;
  interventionPauseHours: number; // Padrão: 24h
  vipGroupLink: string;
  theme: {
    primaryColor: string;
    accentColor: string;
    surfaceColor: string;
  };
}

export interface FollowUpCampaign {
  id: string;
  title: string;
  triggerHours: number;
  targetStage: LeadStage;
  messageTemplate: string;
  active: boolean;
  conversionsCount: number;
}

export interface DevLogItem {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'ai_call';
  service: 'Evolution_API' | 'OpenAI' | 'Gemini' | 'CRM_Webhook' | 'Token_Billing';
  message: string;
  details?: Record<string, any>;
  storeId: string;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
}

export interface DevLogSummary {
  windowDays: number;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  estimatedCostUsd: number;
  aiCalls: number;
  errors: number;
  warnings: number;
  events: number;
  avgLatencyMs: number;
  byService: Record<string, number>;
  firstLogAt: string | null;
}

// ----------------------------------------------------------------
// Autenticação com Google (Fase 17)
// ----------------------------------------------------------------
export type UserRole = 'ADMIN' | 'SELLER' | 'DEV';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarUrl: string | null;
  /** ADMIN com acesso à Área Dev (logs/diagnóstico). O papel DEV sempre tem. */
  devAccess: boolean;
}

export interface AuthStore {
  id: string;
  name: string;
  slug: string;
}

/** Resposta de `GET /api/auth/me` e `POST /api/auth/google`. */
export interface AuthMe {
  user: AuthUser;
  store: AuthStore;
}

/** Usuário na tela "Equipe & Convites" (Fase 18). */
export interface TeamUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  avatarUrl: string | null;
  /** `true` depois do primeiro login com Google. */
  googleConnected: boolean;
  /** ADMIN com acesso aos logs de desenvolvedor (DEV tem por papel). */
  devAccess: boolean;
  lastLoginAt: string | null;
  createdAt: string | null;
}
