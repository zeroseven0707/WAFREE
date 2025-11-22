// c:\IAM V2\wafree\services\baileys.js
const path = require('path');
const fs = require('fs');
const { makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');

const clients = {};
let webhookUrl = process.env.URL_WEBHOOK || 'http://127.0.0.1:8000/api/webhook';
const ACK_MAP = { 0: 'PENDING', 1: 'PENDING', 2: 'SENT', 3: 'DELIVERED', 4: 'READ', 5: 'PLAYED' };
function log(sessionId, scope, msg, extra){
  const kv = extra ? Object.entries(extra).map(([k,v])=>`${k}=${v}`).join(' ') : '';
  console.log(`[wa] ${scope} session=${sessionId} ${msg}${kv? ' '+kv : ''}`);
}

async function sendWebhook(sessionId, event, payload = {}) {
  if (!webhookUrl || typeof fetch !== 'function') return;
  try {
    const body = { sessionId, event, ...payload };
    await fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {}
}

process.on('uncaughtException', (err) => { const msg = String((err && err.message) || err); if (msg.includes('Timed Out') || msg.includes('Stream Errored') || msg.includes('init queries')) return; });
process.on('unhandledRejection', (err) => { const msg = String((err && err.message) || err); if (msg.includes('Timed Out') || msg.includes('Stream Errored') || msg.includes('init queries')) return; });
function setWebhook(url) {
  webhookUrl = url || '';
  console.log(`[${new Date().toISOString()}] [WEBHOOK] set to ${webhookUrl || '-'} `);
}
function removeSessionDir(sessionId){
  const p = path.join(process.cwd(), 'sessions', sessionId);
  try{ if(fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }
  catch(e){ try{ fs.renameSync(p, p + '_pending_delete'); } catch{} }
}

function toJid(number) {
  let n = String(number).replace(/\D/g, '');
  if (!n.endsWith('@s.whatsapp.net') && !n.endsWith('@g.us')) n = n + '@s.whatsapp.net';
  return n;
}

async function createClient(sessionId, force = false) {
  if (clients[sessionId] && !force) return clients[sessionId];
  if (clients[sessionId] && force) {
    try { clearInterval(clients[sessionId].healthTimer); } catch {}
    try { clients[sessionId].sock && clients[sessionId].sock.end && clients[sessionId].sock.end(); } catch {}
    delete clients[sessionId];
  }
  const authDir = path.join(process.cwd(), 'sessions', sessionId);
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const { version } = await fetchLatestBaileysVersion();
  const P = require('pino');
  const LOG_LEVEL = process.env.BAILEYS_LOG_LEVEL || 'error';
  const sock = makeWASocket({ auth: state, version, printQRInTerminal: false, browser: ['WA-API','Chrome','1.0'], markOnlineOnConnect: false, syncFullHistory: false, logger: P({ level: LOG_LEVEL }) });
  const data = { sock, connected: false, qr: null };
  log(sessionId, 'SESSION', 'init client');
  function scheduleReinit(reason){
    if (data.reinitTimer || data.state === 'connecting') return;
    const base = Math.min(60000, ((data.retry || 0) + 1) * 2000);
    const jitter = Math.floor(Math.random() * 500);
    const delay = Math.max(2000, base + jitter);
    data.reconnecting = true;
    if (process.env.LOG_VERBOSE === '1') log(sessionId, 'CONN', 'schedule_reinit', { reason, retry: (data.retry || 0) + 1, delay });
    data.reinitTimer = setTimeout(async () => {
      data.reinitTimer = null;
      if (data.connected || data.state === 'open') { data.reconnecting = false; return; }
      data.lastReinitAt = Date.now();
      try {
        data.retry = (data.retry || 0) + 1;
        log(sessionId, 'CONN', 'reinit start');
        await createClient(sessionId, true);
        log(sessionId, 'CONN', 'reinit done');
      } catch {}
      finally { data.reconnecting = false; }
    }, delay);
  }

  data.sendMessageHelper = async (number, type, options = {}) => {
    const jid = toJid(number);
    switch (type) {
      case 'text': return sock.sendMessage(jid, { text: options.text || '' });
      case 'image': return sock.sendMessage(jid, { image: { url: options.url }, caption: options.caption || '' });
      case 'document':
      case 'file':
        return sock.sendMessage(jid, { document: { url: options.url }, mimetype: options.mimetype || 'application/octet-stream', fileName: options.fileName || 'file' });
      case 'audio': return sock.sendMessage(jid, { audio: { url: options.url }, ptt: !!options.ptt });
      case 'video': return sock.sendMessage(jid, { video: { url: options.url }, caption: options.caption || '' });
      default: return sock.sendMessage(jid, { text: options.text || '' });
    }
  };

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', (u) => {
    const { connection, lastDisconnect, qr } = u;
    data.state = connection;
    if (qr) {
      data.qr = qr;
      log(sessionId, 'QR', 'qr available');
      sendWebhook(sessionId, 'qr', { qr });
      if (!data.connected && !data.qrTimer) {
        data.qrTimer = setTimeout(() => {
          log(sessionId, 'QR', 'limit reached');
          sendWebhook(sessionId, 'qr_limit_reached', { reason: 'QR not scanned in time' });
          try { data.sock && data.sock.end(new Error('qr-timeout')); } catch {}
        }, 5 * 60 * 1000);
      }
    }
    if (connection === 'connecting') { data.connected = false; log(sessionId, 'CONN', 'connecting'); sendWebhook(sessionId, 'connecting'); }
    if (connection === 'open') {
      data.connected = true; data.qr = null; data.retry = 0; data.lastConnectAt = Date.now();
      if (data.qrTimer) { try { clearTimeout(data.qrTimer); } catch {} data.qrTimer = null; }
      if (data.reinitTimer) { try { clearTimeout(data.reinitTimer); } catch {} data.reinitTimer = null; }
      data.reconnecting = false;
      const me = sock.user;
      const jid = (me && me.id) || '';
      const phone = String(jid).split('@')[0].split(':')[0] || undefined;
      data.phone = phone;
      log(sessionId, 'CONN', 'connected', { phone });
      sendWebhook(sessionId, 'connected', { phone });
    }
    if (connection === 'close') {
      const isLoggedOut = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output && lastDisconnect.error.output.statusCode === 401;
      const reason = (lastDisconnect && lastDisconnect.error && (lastDisconnect.error.message || (lastDisconnect.error.output && lastDisconnect.error.output.statusCode))) || 'unknown';
      if (isLoggedOut) { log(sessionId, 'CONN', 'logged_out'); try{ clearInterval(data.healthTimer); }catch{} removeSessionDir(sessionId); delete clients[sessionId]; sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' }); }
      else {
        data.connected = false;
        if (!data.reconnecting) { log(sessionId, 'CONN', 'reconnecting', { reason }); sendWebhook(sessionId, 'reconnecting'); }
        scheduleReinit('close');
      }
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    const m = messages && messages[0];
    if (!m) return;
    data.lastEventAt = Date.now();
    const fromMe = !!m.key.fromMe;
    let jid = m.key.remoteJid;
    if (jid && jid.endsWith('@s.whatsapp.net')) jid = jid.replace('@s.whatsapp.net', '@c.us');
    const text = (m.message && (m.message.conversation || (m.message.extendedTextMessage && m.message.extendedTextMessage.text))) || '';
    const rawId = (m.key && (m.key.id || m.key._serialized)) || '';
    const match = rawId && String(rawId).match(/[A-F0-9]{20,32}/);
    const message_id = match ? match[0] : rawId;
    if (fromMe) {
      log(sessionId, 'MSG', 'outgoing', { to: jid, type, message_id });
      sendWebhook(sessionId, 'outgoing_message', { to: jid, type, text, message_id });
    } else {
      log(sessionId, 'MSG', 'incoming', { from: jid, type, message_id });
      sendWebhook(sessionId, 'incoming_message', { from: jid, type, text, message_id });
    }
  });
  sock.ev.on('messages.update', (updates) => {
    data.lastEventAt = Date.now();
    for (const u of updates || []) {
      const statusNum = (u.update && (u.update.status ?? u.update.ack)) ?? u.status;
      const sequence = typeof statusNum === 'number' ? statusNum : undefined;
      const status = typeof statusNum === 'number' ? (ACK_MAP[statusNum] || String(statusNum)) : (typeof statusNum === 'string' ? statusNum : undefined);
      const rawId = (u.key && (u.key.id || u.key._serialized)) || (u.update && u.update.key && u.update.key.id) || '';
      const match = rawId && String(rawId).match(/[A-F0-9]{20,32}/);
      const message_id = match ? match[0] : rawId;
      let to = (u.key && u.key.remoteJid) || (u.update && u.update.key && u.update.key.remoteJid);
      if (to && to.endsWith('@s.whatsapp.net')) to = to.replace('@s.whatsapp.net', '@c.us');
      const type = 'chat';
      log(sessionId, 'ACK', status || String(statusNum || 'unknown'), { to, message_id, sequence });
      sendWebhook(sessionId, 'message_status', { message_id, to, status, sequence, type });
    }
  });

  clients[sessionId] = data;
  data.healthTimer = setInterval(async () => {
    const now = Date.now();
    const last = data.lastEventAt || data.lastConnectAt || now;
    const stale = now - last > 5 * 60 * 1000;
    if ((!data.connected || stale) && !data.reinitTimer && data.state !== 'connecting') {
      if (process.env.LOG_VERBOSE === '1') log(sessionId, 'HEALTH', 'reinit_due_to_stale', { connected: data.connected, last });
      try { data.sock && data.sock.end && data.sock.end(); } catch {}
      scheduleReinit('health');
    }
  }, 60000);
  return data;
}

async function logout(sessionId) {
  const c = clients[sessionId];
  if (!c) return;
  log(sessionId, 'SESSION', 'logout');
  try { await c.sock.logout(); } catch {}
  try { clearInterval(c.healthTimer); } catch {}
  removeSessionDir(sessionId);
  delete clients[sessionId];
  sendWebhook(sessionId, 'disconnected', { reason: 'logged_out' });
}

module.exports = { createClient, clients, setWebhook, logout };