/**
 * Página local com CÓDIGO DE PAREAMENTO (8 dígitos) para o celular de teste.
 * Alternativa ao QR: no WhatsApp, use "Conectar com número de telefone".
 *
 * Uso:
 *   node --env-file=.env scripts/communication-test/pairing-server.mjs
 *
 * Abra http://127.0.0.1:6191, digite o código no celular e aguarde. Quando
 * conectar, o runner dos roteiros começa automaticamente.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PAIRING_PORT || 6191);
const DRIVER_INSTANCE = process.env.CRM_DRIVER_INSTANCE || 'test-driver-pair';
const TEST_PHONE = process.env.CRM_TEST_PHONE || '554896535640';
const EVO_URL = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';
const CODE_TTL_MS = 25_000;

let code = null;
let lastCodeAt = 0;
let connected = false;
let ownerJid = null;
let runnerStarted = false;
let lastError = null;

const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);

async function evo(method, pathname) {
  const res = await fetch(EVO_URL + pathname, {
    method,
    headers: { apikey: EVO_KEY },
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

function startRunner() {
  if (runnerStarted) return;
  runnerStarted = true;
  log('Iniciando runner dos roteiros...');
  const child = spawn(
    process.execPath,
    ['--env-file=.env', 'scripts/communication-test/run.mjs', '--no-driver'],
    {
      cwd: process.cwd(),
      env: { ...process.env, CRM_DRIVER_INSTANCE: DRIVER_INSTANCE },
      stdio: 'inherit',
    },
  );
  child.on('exit', (exitCode) => {
    log(`Runner terminou com código ${exitCode}`);
    setTimeout(() => server.close(() => process.exit(exitCode ?? 0)), 2_000);
  });
}

async function refresh() {
  if (connected) return;
  try {
    const state = await evo('GET', `/instance/connectionState/${encodeURIComponent(DRIVER_INSTANCE)}`);
    if (state?.instance?.state === 'open') {
      const list = await evo('GET', '/instance/fetchInstances');
      const fresh = (Array.isArray(list) ? list : []).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
      ownerJid = fresh?.ownerJid || null;
      if (ownerJid && !String(ownerJid).includes(TEST_PHONE)) {
        lastError = `Conectou ${ownerJid}, esperado ${TEST_PHONE}.`;
        log(lastError);
        return;
      }
      connected = true;
      log(`CONECTADO (${ownerJid || 'owner desconhecido'})`);
      startRunner();
      return;
    }

    if (Date.now() - lastCodeAt > CODE_TTL_MS) {
      const result = await evo(
        'GET',
        `/instance/connect/${encodeURIComponent(DRIVER_INSTANCE)}?number=${encodeURIComponent(TEST_PHONE)}`,
      );
      if (result?.pairingCode) {
        code = String(result.pairingCode);
        lastCodeAt = Date.now();
        log(`CÓDIGO ${code}`);
      } else {
        lastError = 'A Evolution não retornou pairingCode; use o QR.';
      }
    }
    lastError = null;
  } catch (error) {
    lastError = error.message;
    log('refresh falhou:', error.message);
  }
}

const page = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Parear celular de teste — Malas SLZ</title>
<style>
  body { font-family:-apple-system,Segoe UI,Roboto,sans-serif; background:#0f172a; color:#e2e8f0;
         display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0; }
  .card { background:#fff; color:#0f172a; border-radius:24px; padding:32px; max-width:460px;
          box-shadow:0 30px 80px rgba(0,0,0,.35); text-align:center; }
  h1 { font-size:21px; margin:0 0 8px; }
  p { color:#475569; font-size:14px; line-height:1.55; margin:8px 0; }
  .code { font-family:ui-monospace,Consolas,monospace; font-size:44px; letter-spacing:8px;
          font-weight:800; background:#f1f5f9; border:2px dashed #94a3b8; border-radius:16px;
          padding:18px 10px; margin:18px 0; user-select:all; }
  .ok { color:#047857; font-weight:700; font-size:16px; }
  .err { color:#b91c1c; font-size:12px; }
  ol { text-align:left; color:#334155; font-size:14px; line-height:1.7; padding-left:20px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Parear o celular de teste</h1>
    <p>Número <strong>${TEST_PHONE}</strong></p>
    <div class="code" id="code">------</div>
    <p id="status">Gerando código...</p>
    <ol>
      <li>WhatsApp → <strong>Configurações</strong></li>
      <li><strong>Dispositivos conectados</strong></li>
      <li><strong>Conectar com número de telefone</strong></li>
      <li>Digite o código acima</li>
    </ol>
    <p class="err" id="err"></p>
  </div>
<script>
  const codeEl = document.getElementById('code');
  const statusEl = document.getElementById('status');
  const errEl = document.getElementById('err');
  async function tick() {
    try {
      const r = await fetch('/status?t=' + Date.now(), { cache:'no-store' });
      const s = await r.json();
      if (s.connected) {
        statusEl.innerHTML = '<span class="ok">Conectado! O teste começou e roda sozinho.</span>';
        codeEl.textContent = 'OK';
        codeEl.style.fontSize = '36px';
        codeEl.style.letterSpacing = '2px';
        return;
      }
      if (s.code) codeEl.textContent = s.code;
      statusEl.textContent = s.code ? 'Digite este código no celular. Ele se renova sozinho.' : 'Gerando código...';
      errEl.textContent = s.error || '';
    } catch (e) {
      errEl.textContent = String(e);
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
    res.end(JSON.stringify({ connected, ownerJid, code, error: lastError }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(page);
});

async function main() {
  const instances = await evo('GET', '/instance/fetchInstances');
  const driver = (Array.isArray(instances) ? instances : []).find((i) => (i.name || i.instanceName) === DRIVER_INSTANCE);
  if (!driver) throw new Error(`Instância ${DRIVER_INSTANCE} não existe. Crie com qrcode:false e number primeiro.`);

  if (driver.connectionStatus === 'open') {
    connected = true;
    ownerJid = driver.ownerJid || null;
    log(`Já conectado (${ownerJid}); iniciando runner...`);
    startRunner();
  }

  server.listen(PORT, '127.0.0.1', () => {
    log(`Página do código: http://127.0.0.1:${PORT}`);
  });

  if (!connected) await refresh();
  setInterval(() => { refresh().catch(() => {}); }, 5_000);
}

main().catch((error) => {
  console.error('FALHOU:', error?.stack || error);
  process.exit(1);
});
