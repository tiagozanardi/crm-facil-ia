/**
 * Runner do teste de comunicação da IA (Malas SLZ).
 *
 * O que ele faz, em ordem:
 *   1. pré-voo (health, WhatsApp, Modo Teste, config, playbook, lead atual);
 *   2. garante a instância `test-driver-...` na Evolution e mostra o QR;
 *   3. para cada roteiro: arquiva o lead de teste anterior, envia as mensagens,
 *      espera as respostas, captura mensagens + DevLogs e grava JSON/Markdown;
 *   4. gera `report.md` e `summary.json` em `tmp/testes-comunicacao/<timestamp>/`.
 *
 * Uso:
 *   node --env-file=.env scripts/communication-test/run.mjs
 *   node --env-file=.env scripts/communication-test/run.mjs --only A1,A2
 *   node --env-file=.env scripts/communication-test/run.mjs --no-driver
 *
 * `--no-driver` assume que a instância de teste já está conectada (bom para reexecutar).
 */
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { SignJWT } from 'jose';
import { scenarios as allScenarios } from './scenarios.mjs';
import { createWhatsAppWeb } from './whatsapp-web.mjs';

const prisma = new PrismaClient();

const BASE = (process.env.CRM_BASE_URL || 'https://crm-facil-ia.vercel.app').replace(/\/$/, '');
const STORE_PHONE = process.env.CRM_STORE_PHONE || '554898205773';
const TEST_PHONE = process.env.CRM_TEST_PHONE || '554896535640';
const DRIVER_INSTANCE = process.env.CRM_DRIVER_INSTANCE || 'test-driver-554896535640';
const EVO_URL = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';
const QR_WAIT_MS = Number(process.env.QR_WAIT_MS || 10 * 60_000);
const REPLY_TIMEOUT_MS = Number(process.env.REPLY_TIMEOUT_MS || 90_000);
const BETWEEN_MESSAGES_MS = Number(process.env.BETWEEN_MESSAGES_MS || 1_500);
let STORE_ID = '';

const args = new Set(process.argv.slice(2));
const onlyArg = [...args].find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map((s) => s.trim())) : null;
const noDriver = args.has('--no-driver');
const preflightOnly = args.has('--preflight-only');
const simulate = args.has('--simulate');
const whatsappWeb = args.has('--whatsapp-web');
const whatsappWebHybrid = args.has('--whatsapp-web-hybrid');
const noOpenChat = args.has('--no-open-chat');
let currentScenario = null;
let fixtureSeq = 0;
let wa = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowStamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const OUT_DIR = path.resolve('tmp', 'testes-comunicacao', nowStamp());

function log(...parts) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(OUT_DIR, name), JSON.stringify(value, null, 2));
}

function writeText(name, text) {
  fs.writeFileSync(path.join(OUT_DIR, name), text);
}

async function api(pathname, { method = 'GET', body, cookie, timeout = 30_000 } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* resposta não-JSON */
  }
  return { status: res.status, json, raw };
}

async function evo(method, pathname, body) {
  if (!EVO_URL || !EVO_KEY) throw new Error('EVOLUTION_API_URL/EVOLUTION_API_KEY ausentes no .env');
  const res = await fetch(EVO_URL + pathname, {
    method,
    headers: {
      apikey: EVO_KEY,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* vazio */
  }
  if (!res.ok) {
    const err = new Error(`Evolution ${method} ${pathname} → ${res.status}: ${raw.slice(0, 300)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function signAdminCookie(adminId) {
  const secret = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (secret.length < 32) throw new Error('AUTH_SESSION_SECRET ausente/curto no .env');
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(adminId)
    .setIssuer('crm-facil-ia')
    .setAudience('crm-web')
    .setIssuedAt(now)
    .setExpirationTime(now + 7 * 24 * 3600)
    .sign(new TextEncoder().encode(secret));
  return `crm_session=${encodeURIComponent(token)}`;
}

function saveQr(base64, label) {
  if (!base64) return null;
  const cleaned = String(base64).replace(/^data:image\/[a-z]+;base64,/, '');
  const file = path.join(OUT_DIR, label);
  fs.writeFileSync(file, Buffer.from(cleaned, 'base64'));
  return file;
}

async function fetchInstances() {
  const list = await evo('GET', '/instance/fetchInstances');
  return Array.isArray(list) ? list : [];
}

async function ensureDriver(cookie) {
  if (noDriver) {
    log('Driver: --no-driver, pulando criação/QR');
    return;
  }

  let instances = await fetchInstances();
  let driver = instances.find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);

  if (!driver) {
    log(`Driver: criando instância ${DRIVER_INSTANCE}...`);
    await evo('POST', '/instance/create', {
      instanceName: DRIVER_INSTANCE,
      integration: 'WHATSAPP-BAILEYS',
      qrcode: true,
    });
    await sleep(1_000);
    driver = (await fetchInstances()).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
  }

  if (driver && driver.connectionStatus === 'open') {
    log(`Driver: já conectado (${driver.ownerJid || 'sem ownerJid'})`);
    return;
  }

  let qr = null;
  try {
    const connect = await evo('GET', `/instance/connect/${encodeURIComponent(DRIVER_INSTANCE)}`);
    qr = saveQr(connect?.base64, 'qr.png');
  } catch (error) {
    log('Driver: connect inicial falhou:', error.message);
  }
  if (qr) log(`QR_READY ${qr}`);

  const started = Date.now();
  let attempt = 0;
  while (Date.now() - started < QR_WAIT_MS) {
    const state = await evo('GET', `/instance/connectionState/${encodeURIComponent(DRIVER_INSTANCE)}`);
    const current = state?.instance?.state;
    if (current === 'open') {
      const fresh = (await fetchInstances()).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
      const owner = String(fresh?.ownerJid || '');
      log(`Driver: conectado (${owner})`);
      if (owner && !owner.includes(TEST_PHONE)) {
        throw new Error(`A instância ${DRIVER_INSTANCE} conectou ${owner}, esperado ${TEST_PHONE}`);
      }
      return;
    }

    attempt += 1;
    if (attempt % 10 === 0) {
      try {
        const connect = await evo('GET', `/instance/connect/${encodeURIComponent(DRIVER_INSTANCE)}`);
        const refreshed = saveQr(connect?.base64, `qr-${attempt}.png`);
        if (refreshed) log(`QR_READY ${refreshed}`);
      } catch (error) {
        log('Driver: refresh do QR falhou:', error.message);
      }
    }
    await sleep(3_000);
  }

  throw new Error('Tempo esgotado esperando o QR ser escaneado. A instância ficou criada; rode de novo com --no-driver depois de conectar.');
}

async function getCurrentLead() {
  const lead = await prisma.lead.findUnique({
    where: { storeId_phoneE164: { storeId: STORE_ID, phoneE164: TEST_PHONE } },
    include: {
      conversation: { include: { messages: { orderBy: { createdAt: 'asc' } } } },
      memory: true,
    },
  });
  return lead;
}

let archiveCounter = 0;

async function archiveCurrentLead(reason) {
  const lead = await getCurrentLead();
  if (!lead) return null;

  const stamp = nowStamp();
  const snapshot = {
    archivedAt: new Date().toISOString(),
    reason,
    lead,
  };
  writeJson(`archive-${lead.id}-${stamp}.json`, snapshot);

  const synthetic = `550000${String(Date.now()).slice(-7)}${String(archiveCounter++).padStart(2, '0')}`;

  const updated = await prisma.lead.update({
    where: { id: lead.id },
    data: {
      phoneE164: synthetic,
      name: `${lead.name} [arquivo ${stamp.slice(0, 16)}]`,
      aiStatus: 'DISABLED',
      tags: Array.from(new Set([...(lead.tags || []), 'TESTE-COMUNICACAO', 'ARQUIVO'])),
    },
  });

  log(`Arquivado lead ${lead.id} (${lead.name}) → phoneE164=${synthetic}`);
  return { lead, updated, snapshotPath: path.join(OUT_DIR, `archive-${lead.id}-${stamp}.json`) };
}

async function waitForLead(since) {
  for (let i = 0; i < 30; i += 1) {
    const lead = await getCurrentLead();
    if (lead && new Date(lead.lastInteraction).getTime() >= since.getTime() - 5_000) return lead;
    await sleep(1_000);
  }
  return getCurrentLead();
}

async function postWebhook(text) {
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET || '';
  if (!secret) throw new Error('EVOLUTION_WEBHOOK_SECRET ausente no .env');
  fixtureSeq += 1;
  const externalId = `FIXTURE-${currentScenario?.id || 'X'}-${fixtureSeq}-${Date.now()}`;
  const payload = {
    event: 'MESSAGES_UPSERT',
    instance: 'crm-malas-slz',
    data: {
      key: {
        remoteJid: `${TEST_PHONE}@s.whatsapp.net`,
        fromMe: false,
        id: externalId,
      },
      pushName: currentScenario?.pushName || 'Teste Comunicação',
      message: { conversation: text },
      messageTimestamp: Math.floor(Date.now() / 1000),
      messageType: 'conversation',
    },
  };

  // Fire-and-forget: o webhook é síncrono e pode demorar ~45 s para responder,
  // mas a mensagem já foi gravada e a IA já está gerando. O runner acompanha
  // pelo banco, não pela resposta HTTP.
  fetch(`${BASE}/api/webhooks/evolution`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-evolution-webhook-secret': secret,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(180_000),
  })
    .then(async (res) => {
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        log(`Webhook ${res.status}: ${raw.slice(0, 200)}`);
      }
    })
    .catch((error) => log(`Webhook falhou: ${error.message}`));

  return { queued: true, externalId };
}

async function sendText(text) {
  if (whatsappWebHybrid) {
    if (!wa) throw new Error('WhatsApp Web não inicializado');
    // 1) mensagem real no WhatsApp (para a conversa ficar completa no celular)
    await wa.sendMessage(text);
    // 2) o mesmo texto entra no CRM como fixture (a IA responde mesmo se o
    //    inbound real da Evolution estiver surdo)
    await postWebhook(text);
    return { queued: true };
  }
  if (whatsappWeb) {
    if (!wa) throw new Error('WhatsApp Web não inicializado');
    return wa.sendMessage(text);
  }
  if (simulate) return postWebhook(text);
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const result = await evo('POST', `/message/sendText/${encodeURIComponent(DRIVER_INSTANCE)}`, {
        number: STORE_PHONE,
        text,
      });
      return result;
    } catch (error) {
      lastError = error;
      log(`Envio falhou (tentativa ${attempt}/3): ${error.message}`);
      await sleep(2_000);
    }
  }
  throw lastError;
}

async function waitForClientMessage(conversationId, text, since) {
  const snippet = text.slice(0, 40);
  const sinceWithBuffer = new Date(since.getTime() - 15_000);
  for (let i = 0; i < 20; i += 1) {
    const msg = await prisma.message.findFirst({
      where: {
        conversationId,
        sender: 'CLIENT',
        text: { contains: snippet },
        createdAt: { gte: sinceWithBuffer },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (msg) return msg;
    await sleep(1_000);
  }
  return null;
}

async function waitForAiReplies(conversationId, since, minimum = 1, timeoutMs = REPLY_TIMEOUT_MS) {
  const started = Date.now();
  let replies = [];
  while (Date.now() - started < timeoutMs) {
    replies = await prisma.message.findMany({
      where: { conversationId, sender: 'AI', createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
    });
    if (replies.length >= minimum) break;
    await sleep(1_500);
  }
  // Pequena janela extra para capturar respostas duplicadas (rajada).
  await sleep(2_000);
  return prisma.message.findMany({
    where: { conversationId, sender: 'AI', createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * Espera as mensagens de mídia da feature de fotos. `minimum === 0` serve para
 * dar tempo de a foto ERRADA aparecer e depois confirmar que não veio nenhuma.
 */
async function waitForMedia(conversationId, since, minimum, timeoutMs = 30_000) {
  if (minimum === 0) {
    await sleep(8_000);
    return [];
  }
  const started = Date.now();
  let media = [];
  while (Date.now() - started < timeoutMs) {
    media = await prisma.message.findMany({
      where: {
        conversationId,
        createdAt: { gte: since },
        OR: [{ mediaType: 'image' }, { mediaUrl: { not: null } }],
      },
      orderBy: { createdAt: 'asc' },
    });
    if (media.length >= minimum) break;
    await sleep(1_000);
  }
  return prisma.message.findMany({
    where: {
      conversationId,
      createdAt: { gte: since },
      OR: [{ mediaType: 'image' }, { mediaUrl: { not: null } }],
    },
    orderBy: { createdAt: 'asc' },
  });
}

async function captureDevLogs(since) {
  return prisma.devLog.findMany({
    where: { storeId: STORE_ID, createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
    take: 80,
    select: {
      id: true,
      createdAt: true,
      level: true,
      service: true,
      message: true,
      tokensIn: true,
      tokensOut: true,
      latencyMs: true,
    },
  });
}

function messageLine(m) {
  const who = m.sender === 'CLIENT' ? 'Cliente' : m.sender === 'AI' ? 'IA' : m.sender;
  return `**${who}:** ${String(m.text || '').replace(/\n/g, ' ')}`;
}

function scenarioMarkdown(scenario, result) {
  const lines = [];
  lines.push(`# ${scenario.id} — ${scenario.title}`);
  lines.push('');
  lines.push(`- **Bloco:** ${scenario.block}`);
  lines.push(`- **Nível:** ${scenario.level}`);
  lines.push(`- **Objetivo:** ${scenario.expect}`);
  if (result.photosExpected != null) {
    lines.push(
      `- **Fotos:** esperado ${result.photosExpected}${scenario.maxPhotos != null ? `..${scenario.maxPhotos}` : ''}, obtido ${result.photosSent} (${result.photosOk ? 'ok' : 'MISMATCH'})`,
    );
  }
  lines.push(`- **Início:** ${result.startedAt}`);
  lines.push(`- **Fim:** ${result.finishedAt}`);
  lines.push(`- **Status:** ${result.status}`);
  lines.push('');
  lines.push('## Conversa');
  lines.push('');
  for (const m of result.messages) lines.push(messageLine(m), '');
  lines.push('## Envios e respostas');
  lines.push('');
  lines.push('| # | Mensagem enviada | Resposta da IA | Latência |');
  lines.push('|---|---|---|---|');
  result.exchanges.forEach((ex, index) => {
    const reply = (ex.aiTexts || []).join(' / ').replace(/\|/g, '\\|').slice(0, 500);
    lines.push(
      `| ${index + 1} | ${String(ex.sent).replace(/\|/g, '\\|').slice(0, 180)} | ${reply || '—'} | ${
        ex.latencyMs == null ? '—' : `${(ex.latencyMs / 1000).toFixed(1)}s`
      } |`,
    );
  });
  lines.push('');
  lines.push('## DevLogs');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(result.devLogs, null, 2).slice(0, 20_000));
  lines.push('```');
  return lines.join('\n');
}

async function runScenario(scenario) {
  const startedAt = new Date();
  currentScenario = scenario;
  log(`\n=== ${scenario.id} — ${scenario.title} (${scenario.messages.length} msgs) ===`);

  const archived = await archiveCurrentLead(`antes de ${scenario.id}`);
  const result = {
    id: scenario.id,
    title: scenario.title,
    block: scenario.block,
    level: scenario.level,
    expect: scenario.expect,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    status: 'running',
    archivedLeadId: archived?.lead?.id ?? null,
    leadId: null,
    conversationId: null,
    exchanges: [],
    messages: [],
    mediaMessages: [],
    photosExpected: null,
    photosSent: null,
    photosOk: null,
    devLogs: [],
    error: null,
  };

  try {
    if (scenario.burst) {
      if (simulate) {
        await Promise.all(scenario.messages.map((text) => sendText(text)));
      } else {
        for (const text of scenario.messages) {
          log(`  → ${text}`);
          await sendText(text);
          await sleep(700);
        }
      }
      const lead = await waitForLead(startedAt);
      if (!lead?.conversation) throw new Error('Lead/conversa não criados após a rajada');
      result.leadId = lead.id;
      result.conversationId = lead.conversation.id;
      const replies = await waitForAiReplies(lead.conversation.id, startedAt, 1, 30_000);
      result.exchanges.push({
        sent: scenario.messages.join(' / '),
        aiTexts: replies.map((r) => r.text),
        latencyMs: replies.length ? new Date(replies[0].createdAt).getTime() - startedAt.getTime() : null,
      });
      if (replies.length === 0) result.status = 'timeout';
    } else {
      for (const text of scenario.messages) {
        const sentAt = new Date();
        log(`  → ${text}`);
        await sendText(text);
        const lead = await waitForLead(sentAt);
        if (!lead?.conversation) throw new Error('Lead/conversa não criados após o envio');
        result.leadId = lead.id;
        result.conversationId = lead.conversation.id;

        const client = await waitForClientMessage(lead.conversation.id, text, sentAt);
        if (!client) log('  ! mensagem do cliente não apareceu no CRM em 30s');

        const replies = await waitForAiReplies(lead.conversation.id, sentAt, 1);
        result.exchanges.push({
          sent: text,
          clientAt: client?.createdAt?.toISOString?.() ?? null,
          aiTexts: replies.map((r) => r.text),
          latencyMs: replies.length ? new Date(replies[0].createdAt).getTime() - sentAt.getTime() : null,
        });
        for (const reply of replies) log(`  ← ${reply.text.slice(0, 160)}`);
        if (replies.length === 0) {
          const leadNow = await getCurrentLead();
          if (leadNow?.aiStatus === 'PAUSED') {
            result.status = 'ai_paused';
            result.error = `IA pausada${
              leadNow.pausedUntil ? ` até ${new Date(leadNow.pausedUntil).toLocaleString('pt-BR')}` : ''
            } (intervenção humana/guardrail); cenário interrompido antes de enviar mais mensagens.`;
            log('  ! IA pausada; interrompendo o cenário.');
            break;
          }
          result.status = 'timeout';
          log('  ! sem resposta da IA em 90s');
        }

        // Mesmo quando a IA responde (ex.: fallback do guardrail) e já pausa o lead,
        // não continue enviando mensagens que ficariam sem resposta.
        const leadAfterReply = await getCurrentLead();
        if (leadAfterReply?.aiStatus === 'PAUSED') {
          result.status = 'ai_paused';
          result.error = `IA pausada${
            leadAfterReply.pausedUntil
              ? ` até ${new Date(leadAfterReply.pausedUntil).toLocaleString('pt-BR')}`
              : ''
          } (intervenção humana/guardrail); cenário interrompido.`;
          log('  ! IA pausada após a resposta; interrompendo o cenário.');
          break;
        }
        await sleep(BETWEEN_MESSAGES_MS);
      }
    }

    const lead = await getCurrentLead();
    if (lead?.conversation) {
      if (scenario.expectPhotos != null) {
        await waitForMedia(lead.conversation.id, startedAt, scenario.expectPhotos, 30_000);
      }
      result.messages = await prisma.message.findMany({
        where: { conversationId: lead.conversation.id },
        orderBy: { createdAt: 'asc' },
      });
      result.mediaMessages = result.messages
        .filter((message) => message.mediaType === 'image' || message.mediaUrl)
        .map((message) => ({
          id: message.id,
          mediaUrl: message.mediaUrl,
          mediaType: message.mediaType,
          caption: message.text,
          status: message.status,
          externalId: message.externalId,
          error: message.error,
          createdAt: message.createdAt,
        }));
      if (scenario.expectPhotos != null) {
        result.photosExpected = scenario.expectPhotos;
        result.photosSent = result.mediaMessages.length;
        result.photosOk =
          result.mediaMessages.length >= scenario.expectPhotos &&
          (scenario.maxPhotos == null || result.mediaMessages.length <= scenario.maxPhotos);
      }
    }
    result.devLogs = await captureDevLogs(startedAt);
    if (result.photosExpected != null) {
      log(
        `  fotos: esperado ${result.photosExpected}${scenario.maxPhotos != null ? `..${scenario.maxPhotos}` : ''}, obtido ${result.photosSent}${result.photosOk ? '' : '  <-- MISMATCH'}`,
      );
    }
    if (result.status === 'running') {
      result.status = result.photosOk === false ? 'photo_mismatch' : 'ok';
    }
  } catch (error) {
    result.status = 'error';
    result.error = error.message;
    log(`  ERRO: ${error.message}`);
  }

  result.finishedAt = new Date().toISOString();
  writeJson(`scenario-${scenario.id}.json`, result);
  writeText(`scenario-${scenario.id}.md`, scenarioMarkdown(scenario, result));
  log(`  salvo scenario-${scenario.id}.json (${result.status})`);
  return result;
}

function buildReport(preflight, results) {
  const lines = [];
  lines.push(`# Relatório — Teste de comunicação da IA (${nowStamp()})`);
  lines.push('');
  lines.push('## Pré-voo');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(preflight, null, 2).slice(0, 20_000));
  lines.push('```');
  lines.push('');
  lines.push('## Resumo');
  lines.push('');
  lines.push('| # | Roteiro | Msgs | Respostas IA | Fotos | Latência média | Status |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const r of results) {
    const replies = r.exchanges.reduce((acc, e) => acc + (e.aiTexts?.length || 0), 0);
    const latencies = r.exchanges.map((e) => e.latencyMs).filter((n) => Number.isFinite(n));
    const avg = latencies.length ? `${(latencies.reduce((a, b) => a + b, 0) / latencies.length / 1000).toFixed(1)}s` : '—';
    const photos = r.photosExpected == null ? '—' : `${r.photosSent}/${r.photosExpected}`;
    lines.push(`| ${r.id} | ${r.title} | ${r.exchanges.length} | ${replies} | ${photos} | ${avg} | ${r.status} |`);
  }
  lines.push('');
  lines.push('## Conversas');
  for (const r of results) {
    lines.push('');
    lines.push(`### ${r.id} — ${r.title}`);
    lines.push('');
    lines.push(`**Objetivo:** ${r.expect}`);
    lines.push('');
    for (const m of r.messages) lines.push(messageLine(m), '');
    lines.push('**Envios/respostas:**');
    for (const ex of r.exchanges) {
      lines.push(`- → ${ex.sent}`);
      lines.push(`  ← ${(ex.aiTexts || []).join(' / ') || '(sem resposta)'}`);
    }
    lines.push('');
    if (r.error) lines.push(`**Erro:** ${r.error}`, '');
  }
  lines.push('');
  lines.push(`Arquivos: ${OUT_DIR}`);
  return lines.join('\n');
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  log(`Saída: ${OUT_DIR}`);

  const store = await prisma.store.findFirst();
  if (!store) throw new Error('Loja não encontrada no banco');
  STORE_ID = store.id;

  const admin = await prisma.user.findFirst({
    where: { storeId: store.id, role: 'ADMIN', active: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!admin) throw new Error('Nenhum ADMIN ativo para assinar a sessão');
  const cookie = await signAdminCookie(admin.id);

  const health = await api('/api/health');
  const whatsapp = await api('/api/whatsapp/instance?refresh=1', { cookie });
  const testMode = await api('/api/test-mode', { cookie });
  const aiConfig = await api('/api/ai-config', { cookie });
  const learnings = await api('/api/learnings', { cookie });
  const currentLead = await getCurrentLead();

  const preflight = {
    at: new Date().toISOString(),
    base: BASE,
    mode: whatsappWebHybrid
      ? 'whatsapp-web-hybrid'
      : whatsappWeb
        ? 'whatsapp-web'
        : simulate
          ? 'simulate-webhook'
          : 'driver-instance',
    driverInstance: whatsappWeb || whatsappWebHybrid || simulate ? null : DRIVER_INSTANCE,
    store: {
      id: store.id,
      name: store.name,
      whatsappNumber: store.whatsappNumber,
      testModeEnabled: store.testModeEnabled,
      testModeNumbers: store.testModeNumbers,
    },
    health: { status: health.status, database: health.json?.database ?? null },
    whatsapp: {
      status: whatsapp.json?.status ?? null,
      phoneNumber: whatsapp.json?.phoneNumber ?? null,
      instanceName: whatsapp.json?.instanceName ?? null,
    },
    testMode: testMode.json,
    aiConfig: aiConfig.json,
    learningsCount: Array.isArray(learnings.json) ? learnings.json.length : null,
    learnings: learnings.json,
    currentLead: currentLead
      ? {
          id: currentLead.id,
          name: currentLead.name,
          phone: currentLead.phone,
          aiStatus: currentLead.aiStatus,
          messages: currentLead.conversation?.messages?.length ?? 0,
        }
      : null,
  };
  writeJson('preflight.json', preflight);
  log('Pré-voo:', JSON.stringify({ health: preflight.health, whatsapp: preflight.whatsapp.status, testMode: preflight.testMode }, null, 0));

  if (health.status !== 200 || health.json?.database !== 'connected') throw new Error('Health/database falhou');
  if (whatsapp.json?.status !== 'CONNECTED') throw new Error(`WhatsApp não está CONNECTED: ${whatsapp.json?.status}`);
  if (!testMode.json?.enabled || !(testMode.json?.numbers || []).includes(TEST_PHONE)) {
    throw new Error(`Modo Teste não está ligado para ${TEST_PHONE}: ${JSON.stringify(testMode.json)}`);
  }
  if (!Array.isArray(learnings.json)) throw new Error('GET /api/learnings não retornou array');

  if (preflightOnly) {
    log('Pré-voo OK (--preflight-only); nenhuma mensagem enviada.');
    return;
  }

  if (whatsappWeb || whatsappWebHybrid) {
    log(
      whatsappWebHybrid
        ? 'Modo híbrido: mensagem real no WhatsApp Web + fixture no CRM (a IA responde mesmo se o inbound da Evolution estiver surdo).'
        : 'Modo WhatsApp Web: conectando ao Chrome de depuração (porta 9448)...',
    );
    wa = await createWhatsAppWeb();
    if (!(await wa.isLoggedIn())) {
      throw new Error(
        'WhatsApp Web não está logado. Escaneie o QR na janela do Chrome aberta com --remote-debugging-port=9448.',
      );
    }
    if (whatsappWebHybrid && !process.env.EVOLUTION_WEBHOOK_SECRET) {
      throw new Error('EVOLUTION_WEBHOOK_SECRET ausente no .env');
    }
    if (noOpenChat) {
      const chat = await wa.currentChat();
      if (!chat?.header) {
        throw new Error(
          'Abra manualmente a conversa com a loja (554898205773) na janela do WhatsApp Web e deixe-a aberta.',
        );
      }
      const header = String(chat.header).split('\n')[0];
      log(`Chat atual: ${header}`);

      // Trava de segurança: nunca enviar se o chat ativo não for o da loja. O nome do
      // contato pode variar; aceitamos "Eu Pessoal" ou o telefone da loja.
      const expectedChat = (process.env.EXPECTED_STORE_CHAT || 'Eu Pessoal').toLowerCase();
      const headerLower = String(chat.header).toLowerCase();
      const looksLikeStore =
        headerLower.includes(expectedChat) ||
        headerLower.includes('554898205773') ||
        headerLower.includes('9820-5773') ||
        headerLower.includes('98205773');
      if (!looksLikeStore) {
        throw new Error(
          `Chat atual "${header}" não é o da loja (${expectedChat} / 554898205773). ` +
            'Abra a conversa correta no WhatsApp Web antes de rodar; nenhuma mensagem foi enviada.',
        );
      }
      if (/eu pessoal/i.test(chat.header)) {
        log('Contato salvo como "Eu Pessoal"; confirme no perfil que é o 554898205773.');
      }
    } else {
      await wa.openChat(STORE_PHONE);
      log('WhatsApp Web logado; chat da loja aberto.');
    }
  } else if (simulate) {
    log('Modo simulado: mensagens do cliente entram pelo webhook; a IA responde de verdade pelo WhatsApp da loja.');
    if (!process.env.EVOLUTION_WEBHOOK_SECRET) throw new Error('EVOLUTION_WEBHOOK_SECRET ausente no .env');
  } else {
    await ensureDriver(cookie);
  }

  const selected = only ? allScenarios.filter((s) => only.has(s.id)) : allScenarios;
  if (!selected.length) throw new Error('Nenhum roteiro selecionado');
  log(`Roteiros: ${selected.map((s) => s.id).join(', ')}`);

  const results = [];
  for (const scenario of selected) {
    results.push(await runScenario(scenario));
    await sleep(3_000);
  }

  const report = buildReport(preflight, results);
  writeText('report.md', report);
  writeJson('summary.json', { preflight, results });
  log(`\nDONE ${OUT_DIR}`);
  log(`Relatório: ${path.join(OUT_DIR, 'report.md')}`);
}

main()
  .catch((error) => {
    console.error('FALHOU:', error?.stack || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
    // O WebSocket do CDP mantém o processo vivo; encerra depois de gravar o relatório.
    process.exit(process.exitCode || 0);
  });
