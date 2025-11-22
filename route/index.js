const express = require('express');
const { createClient, clients, setWebhook, logout } = require('../services');

const router = express.Router();
const API_KEY = process.env.X_API_KEY || process.env.API_KEY || '';
function auth(req,res,next){ const key = req.headers['x-api-key']; if(!API_KEY){ return next(); } if(key===API_KEY){ return next(); } return res.status(401).json({ error:'unauthorized' }); }
router.use(auth);

router.post('/start-session', async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId) return res.status(400).json({ error: 'bad_request', message: 'sessionId required' });
    if (clients[sessionId]) return res.json({ sessionId, status: 'exists' });
    const client = await createClient(sessionId);
    clients[sessionId] = client;
    res.json({ sessionId, status: 'started' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

router.post('/send-message', async (req, res) => {
  try {
    const { sessionId, number, type, message, url, fileName, mimetype, ptt } = req.body;
    const client = clients[sessionId];
    if (!client) return res.status(404).json({ success:false, error: 'not_found', message:'Session not found' });
    if (!client.connected) return res.status(409).json({ success:false, error:'session_not_connected', message:'WhatsApp session not connected' });
    if (!client.sendMessageHelper && !client.sendMessage) return res.status(500).json({ success:false, error: 'send_not_supported' });
    const fn = client.sendMessageHelper || client.sendMessage;
    const opts = { text: message, caption: message, url, fileName, mimetype, ptt };
    const r = await fn(number, type || (message ? 'text' : 'text'), opts);
    const raw = (r && r.key && r.key.id) || (r && r.id && (r.id._serialized || r.id.id)) || '';
    const match = raw && String(raw).match(/[A-Fa-f0-9]{20,32}/);
    const message_id = match ? match[0] : raw;
    if (!message_id) return res.status(500).json({ success:false, error:'send_failed', message:'Failed to obtain message id' });
    res.json({ success: true, message_id, number, type: type || 'text' });
  } catch (e) {
    const code = String(e) === 'Error: bad_request' ? 400 : 500;
    res.status(code).json({ success:false, error: 'exception', message: String(e) });
  }
});

router.get('/status/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const client = clients[sessionId];
  if (!client) return res.status(404).json({ error: 'not_found' });
  const connected = !!client.connected || client.status === 'connected';
  res.json({ sessionId, connected, status: connected ? 'CONNECTED' : 'DISCONNECTED' });
});

router.delete('/logout/:sessionId', async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (!clients[sessionId]) return res.status(404).json({ error: 'not_found' });
    await logout(sessionId);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

router.post('/set-webhook', (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'bad_request' });
  setWebhook(url);
  res.json({ ok: true });
});

module.exports = router;