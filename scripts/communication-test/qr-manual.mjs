/**
 * Página de QR com atualização MANUAL (sem auto-refresh e sem auto-run).
 * Evita o QR mudar no meio da leitura — causa comum de "não foi possível conectar".
 *
 * Uso:
 *   $env:CRM_DRIVER_INSTANCE="test-driver-554896535640-v2"
 *   node --env-file=.env scripts/communication-test/qr-manual.mjs
 *
 * Abra http://127.0.0.1:6192. Escaneie com o celular de TESTE (554896535640),
 * nunca com o número da loja. Se o celular recusar, clique em "Gerar novo QR".
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.QR_PORT || 6192);
const INSTANCE = process.env.CRM_DRIVER_INSTANCE || 'test-driver-554896535640-v2';
const TEST_PHONE = process.env.CRM_TEST_PHONE || '554896535640';
const STORE_PHONE = process.env.CRM_STORE_PHONE || '554898205773';
const EVO_URL = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';
const OUT_DIR = path.resolve('tmp', 'testes-comunicacao', 'live');

fs.mkdirSync(OUT_DIR, { recursive: true });

let qr = null;
let connected = false;
let ownerJid = null;
let error = null;
let generating = false;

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

async function generateQr() {
  if (generating) return;
  generating = true;
  try {
    const result = await evo('GET', `/instance/connect/${encodeURIComponent(INSTANCE)}`);
    const base64 = String(result?.base64 || '').replace(/^data:image\/[a-z]+;base64,/, '');
    if (base64) {
      qr = Buffer.from(base64, 'base64');
      fs.writeFileSync(path.join(OUT_DIR, 'qr-manual.png'), qr);
      log(`QR gerado (${qr.length} bytes)`);
      error = null;
    } else {
      error = 'A Evolution não retornou QR.';
    }
  } catch (err) {
    error = err.message;
    log('erro ao gerar QR:', err.message);
  } finally {
    generating = false;
  }
}

async function checkConnection() {
  try {
    const state = await evo('GET', `/instance/connectionState/${encodeURIComponent(INSTANCE)}`);
    if (state?.instance?.state === 'open') {
      const list = await evo('GET', '/instance/fetchInstances');
      const fresh = (Array.isArray(list) ? list : []).find((i) => (i.name || i.instanceName) === INSTANCE);
      ownerJid = fresh?.ownerJid || null;
      if (ownerJid && !String(ownerJid).includes(TEST_PHONE)) {
        error = `Conectou ${ownerJid}, esperado ${TEST_PHONE}.`;
      } else {
        connected = true;
        error = null;
        log(`CONECTADO (${ownerJid || 'owner desconhecido'})`);
      }
    }
  } catch (err) {
    error = err.message;
  }
}

const page = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QR — celular de teste</title>
<style>
  body { font-family:-apple-system,Segoe UI,Roboto,sans-serif; background:#0f172a; color:#e2e8f0;
         display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0; }
  .card { background:#fff; color:#0f172a; border-radius:24px; padding:28px; max-width:440px;
          box-shadow:0 30px 80px rgba(0,0,0,.35); text-align:center; }
  h1 { font-size:20px; margin:0 0 6px; }
  p { color:#475569; font-size:14px; line-height:1.55; margin:8px 0; }
  .num { font-size:22px; font-weight:800; color:#b45309; }
  .warn { background:#fef3c7; color:#92400e; border-radius:10px; padding:10px; font-size:13px; }
  img { width:300px; height:300px; border-radius:16px; background:#fff; }
  button { margin-top:12px; border:0; background:#0f172a; color:#fff; font-weight:700;
           padding:12px 18px; border-radius:12px; cursor:pointer; font-size:15px; }
  .ok { color:#047857; font-weight:700; font-size:16px; }
  .err { color:#b91c1c; font-size:12px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Conectar celular de TESTE</h1>
    <p class="num">${TEST_PHONE}</p>
    <div class="warn">Escaneie com o celular <strong>${TEST_PHONE}</strong>.<br/>NÃO use o número da loja (${STORE_PHONE}).</div>
    <img id="qr" src="/qr.png?t=0" alt="QR code" />
    <p id="status">Carregando QR...</p>
    <button onclick="newQr()">Gerar novo QR</button>
    <p class="err" id="err"></p>
  </div>
<script>
  const img = document.getElementById('qr');
  const statusEl = document.getElementById('status');
  const errEl = document.getElementById('err');
  async function newQr() {
    statusEl.textContent = 'Gerando novo QR...';
    await fetch('/refresh', { method: 'POST' });
    img.src = '/qr.png?t=' + Date.now();
  }
  async function tick() {
    try {
      const r = await fetch('/status?t=' + Date.now(), { cache: 'no-store' });
      const s = await r.json();
      if (s.connected) {
        statusEl.innerHTML = '<span class="ok">Conectado! Me avise que eu rodo o roteiro.</span>';
        img.style.display = 'none';
        return;
      }
      statusEl.textContent = s.hasQr ? 'Escaneie o QR acima. Ele NÃO muda sozinho.' : 'Gerando QR...';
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ connected, ownerJid, hasQr: Boolean(qr), error }));
    return;
  }
  if (url.pathname === '/refresh' && req.method === 'POST') {
    await generateQr();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, hasQr: Boolean(qr), error }));
    return;
  }
  if (url.pathname === '/qr.png') {
    if (!qr) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('QR ainda não gerado');
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    res.end(qr);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(page);
});

async function main() {
  const list = await evo('GET', '/instance/fetchInstances');
  const inst = (Array.isArray(list) ? list : []).find((i) => (i.name || i.instanceName) === INSTANCE);
  if (!inst) throw new Error(`Instância ${INSTANCE} não existe.`);
  if (inst.connectionStatus === 'open') {
    connected = true;
    ownerJid = inst.ownerJid || null;
    log(`Já conectado (${ownerJid})`);
  } else {
    await generateQr();
  }
  server.listen(PORT, '127.0.0.1', () => log(`Página do QR: http://127.0.0.1:${PORT}`));
  setInterval(() => { checkConnection().catch(() => {}); }, 4_000);
}

main().catch((err) => {
  console.error('FALHOU:', err?.stack || err);
  process.exit(1);
});
