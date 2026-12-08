/**
 * Driver do WhatsApp Web via CDP (Chrome com --remote-debugging-port=9448).
 *
 * Use quando a Evolution/Baileys não pareia o número de teste (ex.: WhatsApp Business).
 * O Chrome abre web.whatsapp.com, o usuário escaneia o QR uma vez e o runner envia
 * as mensagens como se fossem digitadas no WhatsApp Web.
 */
const CDP_BASE = process.env.CDP_BASE || 'http://127.0.0.1:9448';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function createWhatsAppWeb() {
  const pages = await fetch(`${CDP_BASE}/json`).then((r) => r.json());
  const page = pages.find((p) => p.type === 'page' && String(p.url).includes('web.whatsapp.com'));
  if (!page) throw new Error('Nenhuma aba do WhatsApp Web encontrada no Chrome de depuração.');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  });

  function send(method, params = {}) {
    const id = ++nextId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Erro no Runtime.evaluate');
    }
    return result.result?.value;
  }

  async function waitFor(expression, timeoutMs = 60_000, label = 'condição') {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch {
        /* página ainda carregando */
      }
      await sleep(1_000);
    }
    throw new Error(`Timeout esperando ${label}`);
  }

  async function isLoggedIn() {
    return Boolean(
      await evaluate(
        `Boolean(document.querySelector('#pane-side') || document.querySelector('[data-testid="chat-list"]') || document.querySelector('header'))`,
      ),
    );
  }

  async function waitForLogin(timeoutMs = 180_000) {
    await waitFor(
      `Boolean(document.querySelector('#pane-side') || document.querySelector('[data-testid="chat-list"]'))`,
      timeoutMs,
      'o WhatsApp Web logar (escaneie o QR)',
    );
  }

  async function openChat(phone) {
    await send('Page.navigate', { url: `https://web.whatsapp.com/send?phone=${phone}` });
    await sleep(3_000);
    await waitFor(
      `Boolean(document.querySelector('footer div[contenteditable="true"]'))`,
      60_000,
      'a caixa de mensagem do chat',
    );
    // Se o WhatsApp reclamar de número inválido, a caixa pode existir mesmo assim.
    const invalid = await evaluate(
      `Boolean([...document.querySelectorAll('div')].find((d) => /invalid|inválido|não é válido/i.test(d.innerText || '')))`,
    );
    if (invalid) throw new Error(`WhatsApp Web não abriu o chat de ${phone}`);
  }

  async function sendMessage(text) {
    const inserted = await evaluate(`(() => {
      const box = document.querySelector('footer div[contenteditable="true"]');
      if (!box) return { ok: false, reason: 'sem caixa de mensagem' };
      box.focus();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(box);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('insertText', false, ${JSON.stringify(text)});
      return { ok: true, text: box.innerText || box.textContent || '' };
    })()`);
    if (!inserted?.ok) throw new Error(inserted?.reason || 'não consegui inserir o texto');

    await sleep(250);

    const sent = await evaluate(`(() => {
      const button =
        document.querySelector('button[aria-label="Enviar"]') ||
        document.querySelector('button[aria-label="Send"]') ||
        document.querySelector('span[data-icon="send"]')?.closest('button');
      if (button) { button.click(); return true; }
      return false;
    })()`);

    if (!sent) {
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
    }

    await sleep(500);
    return { ok: true };
  }

  async function currentChat() {
    return evaluate(`(() => {
      const header = document.querySelector('#main header')?.innerText || '';
      const box = document.querySelector('footer div[contenteditable="true"]');
      return { header, aria: box?.getAttribute('aria-label') || '' };
    })()`);
  }

  async function screenshot(filePath) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const fs = await import('node:fs');
    fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
  }

  return { send, evaluate, waitFor, isLoggedIn, waitForLogin, openChat, currentChat, sendMessage, screenshot, close: () => ws.close() };
}
