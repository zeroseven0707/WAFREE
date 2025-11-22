// c:\IAM V2\wafree\services\waweb.js
const path = require('path');
const fs = require('fs');

let WWeb;
try { WWeb = require('whatsapp-web.js'); } catch { WWeb = null; }

const clients = {};
let webhookUrl = process.env.URL_WEBHOOK || '';

let _fetch = global.fetch;
try { if (!_fetch) { _fetch = require('node-fetch'); } } catch {}

const ACK_MAP = { 0: 'PENDING', 1: 'SENT', 2: 'DELIVERED', 3: 'READ', 4: 'PLAYED' };

async function sendWebhook(sessionId, event, payload = {}) {
  if (!webhookUrl || !_fetch) return;
  try {
    const body = { sessionId, event, ...payload };
    await _fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {}
}

function setWebhook(url) {
  webhookUrl = url || '';
}
function removeSessionDir(sessionId){
  const p = path.join(process.cwd(), 'sessions', sessionId);
  try{ if(fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }
  catch(e){ try{ fs.renameSync(p, p + '_pending_delete'); } catch{} }
}

function toChatId(number) {
  let n = String(number).replace(/\D/g, '');
  if (!n.endsWith('@c.us') && !n.endsWith('@g.us')) n = n + '@c.us';
  return n;
}

async function createClient(sessionId, force = false) {
  if (!WWeb) throw new Error('whatsapp-web.js not installed');
  if (clients[sessionId] && !force) return clients[sessionId];
  if (clients[sessionId] && force) {
    try { clearInterval(clients[sessionId].healthTimer); } catch {}
    try { clients[sessionId].client && clients[sessionId].client.destroy(); } catch {}
    delete clients[sessionId];
  }

  const { Client, LocalAuth, MessageMedia } = WWeb;
  const sessionPath = path.join(process.cwd(), 'sessions', sessionId);
  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: sessionPath }),
    puppeteer: {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-gpu',
        '--no-first-run',
        '--no-zygote',
        '--window-size=1366,768'
      ]
    }
  });

  const data = { client, connected: false, qr: null };
  function scheduleReinit(reason){
    if (data.reinitTimer) return;
    const base = Math.min(60000, ((data.retry || 0) + 1) * 2000);
    const jitter = Math.floor(Math.random() * 500);
    const delay = Math.max(2000, base + jitter);
    data.reconnecting = true;
    data.reinitTimer = setTimeout(async () => {
      data.reinitTimer = null;
      if (data.connected) { data.reconnecting = false; return; }
      data.lastReinitAt = Date.now();
      try {
        data.retry = (data.retry || 0) + 1;
        await createClient(sessionId, true);
      } catch {}
      finally { data.reconnecting = false; }
    }, delay);
  }

  data.sendMessageHelper = async (number, type, options = {}) => {
    const chatId = toChatId(number);
    async function fetchToBase64(url, defaultMime = 'application/octet-stream') {
      if (!_fetch) throw new Error('fetch_not_available');
      const res = await _fetch(url);
      if (!res.ok) throw new Error('fetch_failed_' + res.status);
      const buffer = await res.arrayBuffer();
      return {
        base64: Buffer.from(buffer).toString('base64'),
        mime: res.headers.get('content-type') || defaultMime
      };
    }
    switch (type) {
      case 'text':
        return client.sendMessage(chatId, options.text || '');
      case 'image': {
        const { base64, mime } = await fetchToBase64(options.url, 'image/jpeg');
        return client.sendMessage(chatId, new MessageMedia(mime, base64, 'image'), { caption: options.caption || '' });
      }
      case 'document':
      case 'file': {
        const { base64, mime } = await fetchToBase64(options.url, options.mimetype || 'application/octet-stream');
        return client.sendMessage(chatId, new MessageMedia(options.mimetype || mime, base64, options.fileName || 'file'));
      }
      case 'audio': {
        const { base64, mime } = await fetchToBase64(options.url, 'audio/mpeg');
        return client.sendMessage(chatId, new MessageMedia(mime, base64, options.fileName || 'audio.mp3'));
      }
      case 'video': {
        const { base64, mime } = await fetchToBase64(options.url, 'video/mp4');
        return client.sendMessage(chatId, new MessageMedia(mime, base64, options.fileName || 'video.mp4'), { caption: options.caption || '' });
      }
      default:
        return client.sendMessage(chatId, options.text || '');
    }
  };

  client.on('qr', (qr) => {
    data.qr = qr;
    sendWebhook(sessionId, 'qr', { qr });
    if (!data.connected && !data.qrTimer) {
      data.qrTimer = setTimeout(() => {
        sendWebhook(sessionId, 'qr_limit_reached', { reason: 'QR not scanned in time' });
        try { client.destroy(); } catch {}
      }, 5 * 60 * 1000);
    }
  });

  client.on('ready', () => {
    data.connected = true;
    data.qr = null;
    data.retry = 0;
    data.lastConnectAt = Date.now();
    if (data.qrTimer) { try { clearTimeout(data.qrTimer); } catch {} data.qrTimer = null; }
    if (data.reinitTimer) { try { clearTimeout(data.reinitTimer); } catch {} data.reinitTimer = null; }
    const wid = client.info && client.info.wid && client.info.wid._serialized || '';
    const phone = String(wid).split('@')[0] || undefined;
    data.phone = phone;
    sendWebhook(sessionId, 'connected', { phone });
  });

  client.on('disconnected', (reason) => {
    const r = String(reason || 'unknown');
    if (r.toUpperCase().includes('LOGGED_OUT')) {
      try{ clearInterval(data.healthTimer); }catch{}
      removeSessionDir(sessionId);
      delete clients[sessionId];
      sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' });
    } else {
      data.connected = false;
      sendWebhook(sessionId, 'reconnecting');
      scheduleReinit('disconnected');
    }
  });

  client.on('message_create', (m) => {
    data.lastEventAt = Date.now();
    const fromMe = !!m.fromMe;
    let jid = m.to || m.from;
    if (jid && jid.endsWith('@s.whatsapp.net')) jid = jid.replace('@s.whatsapp.net', '@c.us');
    const text = m.body || '';
    const rawId = (m.id && (m.id.id || m.id._serialized)) || '';
    const match = rawId && String(rawId).match(/[A-Fa-f0-9]{20,32}/);
    const message_id = match ? match[0] : rawId;
    if (fromMe) {
      sendWebhook(sessionId, 'outgoing_message', { to: jid, type: 'chat', text, message_id });
    } else {
      sendWebhook(sessionId, 'incoming_message', { from: jid, type: 'chat', text, message_id });
    }
  });

  client.on('message_ack', (m, ack) => {
    data.lastEventAt = Date.now();
    const statusNum = typeof ack === 'number' ? ack : undefined;
    const sequence = statusNum;
    const status = typeof statusNum === 'number' ? (ACK_MAP[statusNum] || String(statusNum)) : undefined;
    const rawId = (m.id && (m.id.id || m.id._serialized)) || '';
    const match = rawId && String(rawId).match(/[A-Fa-f0-9]{20,32}/);
    const message_id = match ? match[0] : rawId;
    let to = m.to || m.from;
    if (to && to.endsWith('@s.whatsapp.net')) to = to.replace('@s.whatsapp.net', '@c.us');
    sendWebhook(sessionId, 'message_status', { message_id, to, status, sequence, type: 'chat' });
  });

  clients[sessionId] = data;

  data.healthTimer = setInterval(async () => {
    const now = Date.now();
    const last = data.lastEventAt || data.lastConnectAt || now;
    const stale = now - last > 5 * 60 * 1000;
    if ((!data.connected || stale) && !data.reinitTimer) {
      try { client.destroy(); } catch {}
      scheduleReinit('health');
    }
  }, 60000);

  client.initialize();
  return data;
}

async function logout(sessionId) {
  const c = clients[sessionId];
  if (!c) return;
  try { await c.client.destroy(); } catch {}
  try { clearInterval(c.healthTimer); } catch {}
  removeSessionDir(sessionId);
  delete clients[sessionId];
  sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' });
}

module.exports = { createClient, clients, setWebhook, logout };