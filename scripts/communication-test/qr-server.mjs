/**
 * Página local que mantém o QR do celular de teste sempre atualizado e,
 * quando o WhatsApp conecta, inicia o runner dos roteiros automaticamente.
 *
 * Uso:
 *   node --env-file=.env scripts/communication-test/qr-server.mjs
 *
 * Abra http://127.0.0.1:6190 no navegador desta máquina e escaneie o QR com o
 * celular de teste (WhatsApp → Dispositivos conectados). A página se atualiza
 * sozinha; não precisa recarregar.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.QR_PORT || 6190);
const DRIVER_INSTANCE = process.env.CRM_DRIVER_INSTANCE || 'test-driver-554896535640';
const TEST_PHONE = process.env.CRM_TEST_PHONE || '554896535640';
const EVO_URL = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';
const OUT_DIR = path.resolve('tmp', 'testes-comunicacao', 'live');
const QR_TTL_MS = 35_000;
const NO_RUN = process.env.QR_NO_RUN === '1';

fs.mkdirSync(OUT_DIR, { recursive: true });

let latestQr = null;
let lastQrAt = 0;
let connected = false;
let ownerJid = null;
let runnerStarted = false;
let lastError = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);

async function evo(method, pathname, body) {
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
  if (!res.ok) throw new Error(`Evolution ${method} ${pathname} → ${res.status}: ${raw.slice(0, 300)}`);
  return json;
}

function stripDataUri(value) {
  return String(value || '').replace(/^data:image\/[a-z]+;base64,/, '');
}

async function refresh() {
  if (connected) return;
  try {
    const state = await evo('GET', `/instance/connectionState/${encodeURIComponent(DRIVER_INSTANCE)}`);
    const current = state?.instance?.state;
    if (current === 'open') {
      const list = await evo('GET', '/instance/fetchInstances');
      const fresh = (Array.isArray(list) ? list : []).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
      ownerJid = fresh?.ownerJid || null;
      if (ownerJid && !String(ownerJid).includes(TEST_PHONE)) {
        lastError = `Conectou ${ownerJid}, esperado ${TEST_PHONE}. Vou desconectar; escaneie com o número certo.`;
        log(lastError);
        await evo('DELETE', `/instance/logout/${encodeURIComponent(DRIVER_INSTANCE)}`).catch(() => {});
        connected = false;
        lastQrAt = 0;
        return;
      }
      connected = true;
      log(`CONECTADO (${ownerJid || 'owner desconhecido'})`);
      startRunner();
      return;
    }

    if (Date.now() - lastQrAt > QR_TTL_MS) {
      const qr = await evo('GET', `/instance/connect/${encodeURIComponent(DRIVER_INSTANCE)}`);
      const base64 = stripDataUri(qr?.base64);
      if (base64) {
        latestQr = Buffer.from(base64, 'base64');
        lastQrAt = Date.now();
        fs.writeFileSync(path.join(OUT_DIR, 'qr-live.png'), latestQr);
        log(`QR atualizado (${latestQr.length} bytes)`);
      }
    }
    lastError = null;
  } catch (error) {
    lastError = error.message;
    log('refresh falhou:', error.message);
  }
}

function startRunner() {
  if (runnerStarted) return;
  runnerStarted = true;
  if (NO_RUN) {
    log('Conectado; runner NÃO iniciado (QR_NO_RUN=1). Rode o roteiro manualmente quando quiser.');
    return;
  }
  log('Iniciando runner dos roteiros...');
  const child = spawn(
    process.execPath,
    ['--env-file=.env', 'scripts/communication-test/run.mjs', '--no-driver'],
    { cwd: process.cwd(), env: process.env, stdio: 'inherit' },
  );
  child.on('exit', (code) => {
    log(`Runner terminou com código ${code}`);
    setTimeout(() => {
      server.close(() => process.exit(code ?? 0));
    }, 2_000);
  });
}

const connectedText = NO_RUN
  ? 'Conectado! Me avise que eu rodo o roteiro.'
  : 'Conectado! O teste começou e roda sozinho.';

const page = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Conectar celular de teste — Malas SLZ</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, sans-serif; background:#0f172a; color:#e2e8f0;
         display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0; }
  .card { background:#fff; color:#0f172a; border-radius:24px; padding:28px; max-width:420px;
          box-shadow:0 30px 80px rgba(0,0,0,.35); text-align:center; }
  h1 { font-size:20px; margin:0 0 6px; }
  p { color:#475569; font-size:14px; line-height:1.5; margin:8px 0; }
  img { width:300px; height:300px; image-rendering:pixelated; border-radius:16px; background:#fff; }
  .ok { color:#047857; font-weight:700; }
  .err { color:#b91c1c; font-size:12px; }
  code { background:#f1f5f9; padding:2px 6px; border-radius:6px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Conectar celular de teste</h1>
    <p><strong>${TEST_PHONE}</strong> · WhatsApp → Dispositivos conectados → Conectar dispositivo</p>
    <img id="qr" src="/qr.png?t=0" alt="QR code" />
    <p id="status">Aguardando o QR...</p>
    <p class="err" id="err"></p>
  </div>
<script>
  const img = document.getElementById('qr');
  const status = document.getElementById('status');
  const err = document.getElementById('err');
  let started = false;
  async function tick() {
    try {
      const r = await fetch('/status?t=' + Date.now(), { cache: 'no-store' });
      const s = await r.json();
      if (s.connected) {
        status.innerHTML = '<span class="ok">${connectedText}</span>';
        status.className = 'ok';
        img.style.display = 'none';
        return;
      }
      status.textContent = s.hasQr ? 'Aguardando leitura do QR...' : 'Gerando QR...';
      if (s.hasQr) img.src = '/qr.png?t=' + Date.now();
      err.textContent = s.error || '';
    } catch (e) {
      err.textContent = String(e);
    }
    setTimeout(tick, 2000);
  }
  tick();
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ connected, ownerJid, hasQr: Boolean(latestQr), qrAt: lastQrAt, error: lastError }));
    return;
  }
  if (url.pathname === '/qr.png') {
    if (!latestQr) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('QR ainda não gerado');
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    res.end(latestQr);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(page);
});

async function main() {
  const instances = await evo('GET', '/instance/fetchInstances');
  const driver = (Array.isArray(instances) ? instances : []).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
  if (!driver) {
    throw new Error(`Instância ${DRIVER_INSTANCE} não existe. Rode o runner uma vez para criá-la.`);
  }
  if (driver.connectionStatus === 'open') {
    connected = true;
    ownerJid = driver.ownerJid || null;
    log(`Já conectado (${ownerJid}); iniciando runner...`);
    startRunner();
  }

  server.listen(PORT, '127.0.0.1', () => {
    log(`Página do QR: http://127.0.0.1:${PORT}`);
    log(`Arquivo do QR: ${path.join(OUT_DIR, 'qr-live.png')}`);
  });

  if (!connected) await refresh();
  setInterval(() => { refresh().catch(() => {}); }, 5_000);
}

main().catch((error) => {
  console.error('FALHOU:', error?.stack || error);
  process.exit(1);
});
