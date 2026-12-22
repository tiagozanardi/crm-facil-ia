/**
 * Página de QR para a instância da LOJA (crm-malas-slz / 554898205773).
 *
 * O QR da Evolution expira em ~40 s. Em vez de mandar uma imagem estática no chat,
 * esta página mantém um QR e oferece o botão "Gerar novo QR" para o lojista escanear
 * sem correr contra o relógio.
 *
 * Uso:
 *   node --env-file=.env scripts/communication-test/qr-store.mjs
 *   Abra http://127.0.0.1:6193 e escaneie com o 554898205773.
 */
import http from 'node:http';

const PORT = Number(process.env.QR_STORE_PORT || 6193);
const INSTANCE = process.env.QR_STORE_INSTANCE || 'crm-malas-slz';
const EXPECTED_PHONE = process.env.QR_STORE_PHONE || '554898205773';
const EVO_URL = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';

let qr = null;
let qrGeneratedAt = 0;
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
  try { json = JSON.parse(raw); } catch { /* vazio */ }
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
      qrGeneratedAt = Date.now();
      error = null;
      log(`QR gerado (${qr.length} bytes)`);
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
      if (ownerJid && !String(ownerJid).includes(EXPECTED_PHONE)) {
        error = `Conectou ${ownerJid}, esperado ${EXPECTED_PHONE}.`;
      } else {
        connected = true;
        error = null;
        log(`CONECTADO (${ownerJid || 'owner desconhecido'})`);
      }
    } else {
      connected = false;
    }
  } catch (err) {
    error = err.message;
  }
}

const page = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QR — loja ${EXPECTED_PHONE}</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
.card{background:#fff;color:#0f172a;border-radius:24px;padding:28px;max-width:460px;box-shadow:0 30px 80px rgba(0,0,0,.35);text-align:center}
h1{font-size:20px;margin:0 0 6px}.num{font-size:22px;font-weight:800;color:#b45309}
p{color:#475569;font-size:14px;line-height:1.55;margin:8px 0}
.warn{background:#fef3c7;color:#92400e;border-radius:10px;padding:10px;font-size:13px}
img{width:300px;height:300px;border-radius:16px;background:#fff}
button{margin-top:12px;border:0;background:#0f172a;color:#fff;font-weight:700;padding:12px 18px;border-radius:12px;cursor:pointer;font-size:15px}
.ok{color:#047857;font-weight:700;font-size:16px}.err{color:#b91c1c;font-size:12px}
</style></head><body><div class="card">
<h1>Conectar WhatsApp da LOJA</h1><p class="num">${EXPECTED_PHONE}</p>
<div class="warn">Escaneie com o celular da loja <strong>${EXPECTED_PHONE}</strong>.<br/>NÃO use o 5640 (celular de teste).</div>
<p>O QR é <strong>renovado automaticamente a cada 20 s</strong>. Escaneie com o celular da loja; se falhar, aguarde a próxima renovação ou clique em <strong>Gerar novo QR</strong>.</p>
<img id="qr" src="/qr.png?t=0" alt="QR code" />
<p id="status">Carregando QR...</p>
<button onclick="newQr()">Gerar novo QR</button>
<p class="err" id="err"></p>
</div><script>
const img=document.getElementById('qr'),statusEl=document.getElementById('status'),errEl=document.getElementById('err');
let pageConnected=false;
async function newQr(){statusEl.textContent='Gerando novo QR...';await fetch('/refresh',{method:'POST'});img.src='/qr.png?t='+Date.now();statusEl.textContent='QR renovado. Escaneie agora!';}
async function tick(){try{const r=await fetch('/status?t='+Date.now(),{cache:'no-store'});const s=await r.json();pageConnected=Boolean(s.connected);if(s.connected){statusEl.innerHTML='<span class="ok">Conectado! Pode avisar no chat.</span>';img.style.display='none';return;}statusEl.textContent=s.hasQr?'Escaneie o QR acima (renova a cada 20 s).':'Gerando QR...';errEl.textContent=s.error||'';}catch(e){errEl.textContent=String(e);}setTimeout(tick,2000);}
setInterval(()=>{if(!pageConnected)newQr();},20000);
tick();
</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ connected, ownerJid, hasQr: Boolean(qr), qrGeneratedAt, error }));
    return;
  }
  if (url.pathname === '/refresh' && req.method === 'POST') {
    await generateQr();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, hasQr: Boolean(qr), error }));
    return;
  }
  if (url.pathname === '/qr.png') {
    if (!qr) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('QR ainda não gerado'); return; }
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
  server.listen(PORT, '127.0.0.1', () => log(`Página do QR da loja: http://127.0.0.1:${PORT}`));
  setInterval(() => { checkConnection().catch(() => {}); }, 4_000);
}

main().catch((err) => {
  console.error('FALHOU:', err?.stack || err);
  process.exit(1);
});
