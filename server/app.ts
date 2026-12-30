import express from 'express';
import cors from 'cors';
import { createCorsOptions, requireAllowedOrigin } from './auth/origin.js';
import { requireAuth } from './auth/middleware.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { productsRouter } from './routes/products.js';
import { storeRouter } from './routes/store.js';
import { aiRouter } from './routes/ai.js';
import { leadsRouter } from './routes/leads.js';
import { conversationsRouter } from './routes/conversations.js';
import { aiConfigRouter } from './routes/aiConfig.js';
import { knowledgeRouter } from './routes/knowledge.js';
import { learningsRouter } from './routes/learnings.js';
import { processRulesRouter } from './routes/processRules.js';
import { quickRepliesRouter } from './routes/quickReplies.js';
import { devLogsRouter } from './routes/devLogs.js';
import { whatsappRouter } from './routes/whatsapp.js';
import { testModeRouter } from './routes/testMode.js';
import { webhooksRouter } from './routes/webhooks.js';
import { usersRouter } from './routes/users.js';

export const app = express();

// Middlewares
// CORS fechado (lista de origens) com cookies: nunca `origin: true` (Fase 17).
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '10mb' }));

// CSRF: escritas de origem desconhecida são recusadas antes de qualquer rota (inclusive /auth).
// Requisições sem `Origin` (Evolution, curl, testes) seguem; o cookie é `SameSite=Lax`.
app.use('/api', requireAllowedOrigin);

// ------------------------------------------------------------
// Rotas públicas: health, auth e o webhook da Evolution (segredo próprio)
// ------------------------------------------------------------
app.use('/api/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/webhooks', webhooksRouter);

// ------------------------------------------------------------
// Daqui para baixo TUDO exige sessão (Fase 17).
// ------------------------------------------------------------
app.use('/api', requireAuth);

app.use('/api/products', productsRouter);
app.use('/api/users', usersRouter);
app.use('/api/store', storeRouter);
app.use('/api/ai', aiRouter);
app.use('/api/leads', leadsRouter);
app.use('/api/conversations', conversationsRouter);
app.use('/api/ai-config', aiConfigRouter);
app.use('/api/knowledge', knowledgeRouter);
app.use('/api/learnings', learningsRouter);
app.use('/api/process-rules', processRulesRouter);
app.use('/api/quick-replies', quickRepliesRouter);
app.use('/api/dev-logs', devLogsRouter);
app.use('/api/whatsapp', whatsappRouter);
app.use('/api/test-mode', testModeRouter);

// Fallback para rota não encontrada
app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint da API não encontrado' });
});
