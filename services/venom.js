// c:\IAM V2\wafree\services\venom.js
const path = require('path');
const fs = require('fs');

let venom;
try { venom = require('venom-bot'); } catch { venom = null; }

const clients = {};
let webhookUrl = process.env.URL_WEBHOOK || '';

let _fetch = global.fetch;
try { if (!_fetch) { _fetch = require('node-fetch'); } } catch {}

const ACK_MAP = { 0: 'PENDING', 1: 'SENT', 2: 'DELIVERED', 3: 'READ', 4: 'PLAYED' };

async function sendWebhook(sessionId, event, payload = {}) {
  if (!webhookUrl || (!_fetch && event !== 'connected')) return;
  try {
    const body = { sessionId, event, ...payload };
    await _fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {}
}

function setWebhook(url) {
  webhookUrl = url || '';
}

function toChatId(number) {
  let n = String(number).replace(/\D/g, '');
  if (!n.endsWith('@c.us') && !n.endsWith('@g.us')) n = n + '@c.us';
  return n;
}

function removeSessionDir(sessionId){
  const p = path.join(process.cwd(), 'sessions', sessionId);
  try{ if(fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }
  catch(e){ try{ fs.renameSync(p, p + '_pending_delete'); } catch{} }
}

async function createClient(sessionId, force = false) {
  if (!venom) throw new Error('venom-bot not installed');
  if (clients[sessionId] && !force) return clients[sessionId];
  if (clients[sessionId] && force) {
    try { clearInterval(clients[sessionId].healthTimer); } catch {}
    try { clients[sessionId].client && clients[sessionId].client.close(); } catch {}
    delete clients[sessionId];
  }

  const sessionPath = path.join(process.cwd(), 'sessions');
  const client = await venom.create({
    session: sessionId,
    multidevice: true,
    folderNameToken: 'sessions',
    mkdirFolderToken: true,
    headless: true,
    catchQR: (base64Qr, asciiQR, attempt, urlCode) => {
      sendWebhook(sessionId, 'qr', { qr: urlCode || base64Qr });
    }
  });

  const data = { client, connected: false, qr: null };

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
        return client.sendText(chatId, options.text || '');
      case 'image': {
        const { base64, mime } = await fetchToBase64(options.url, 'image/jpeg');
        return client.sendImage(chatId, 'data:' + mime + ';base64,' + base64, 'image', options.caption || '');
      }
      case 'document':
      case 'file': {
        const { base64, mime } = await fetchToBase64(options.url, options.mimetype || 'application/octet-stream');
        return client.sendFile(chatId, 'data:' + (options.mimetype || mime) + ';base64,' + base64, options.fileName || 'file', options.caption || '');
      }
      case 'audio': {
        const { base64, mime } = await fetchToBase64(options.url, 'audio/mpeg');
        return client.sendFile(chatId, 'data:' + mime + ';base64,' + base64, options.fileName || 'audio.mp3', '');
      }
      case 'video': {
        const { base64, mime } = await fetchToBase64(options.url, 'video/mp4');
        return client.sendFile(chatId, 'data:' + mime + ';base64,' + base64, options.fileName || 'video.mp4', options.caption || '');
      }
      default:
        return client.sendText(chatId, options.text || '');
    }
  };

  client.onStateChange((state) => {
    const s = String(state || '').toUpperCase();
    if (s.includes('CONNECTED')) {
      data.connected = true;
      data.retry = 0;
      data.lastConnectAt = Date.now();
      client.getHostDevice().then((info) => {
        const phone = String(info && info.id && info.id._serialized || '').split('@')[0] || undefined;
        data.phone = phone;
        sendWebhook(sessionId, 'connected', { phone });
      }).catch(() => sendWebhook(sessionId, 'connected', {}));
    } else if (s.includes('LOGGED_OUT')) {
      try{ clearInterval(data.healthTimer); }catch{}
      removeSessionDir(sessionId);
      delete clients[sessionId];
      sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' });
    } else if (s.includes('DISCONNECTED')) {
      data.connected = false;
      sendWebhook(sessionId, 'reconnecting');
      scheduleReinit('disconnected');
    }
  });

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

  client.onMessage((m) => {
    data.lastEventAt = Date.now();
    const fromMe = !!m.fromMe;
    let jid = fromMe ? m.to : m.from;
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

  client.onAck((m, ack) => {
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
      try { await client.close(); } catch {}
      scheduleReinit('health');
    }
  }, 60000);

  return data;
}

async function logout(sessionId) {
  const c = clients[sessionId];
  if (!c) return;
  try { await c.client.close(); } catch {}
  try { clearInterval(c.healthTimer); } catch {}
  removeSessionDir(sessionId);
  delete clients[sessionId];
  sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' });
}

async function isRegistered(sessionId, number){
  const c = clients[sessionId];
  if (!c || !c.client) return false;
  try{
    const status = await c.client.checkNumberStatus(String(number).replace(/\D/g,''));
    return !!(status && status.numberExists);
  }catch{ return false; }
}

module.exports = { createClient, clients, setWebhook, logout, isRegistered };