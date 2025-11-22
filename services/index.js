const svcName = (process.env.WHATSAPP_SERVICE || 'baileys').toLowerCase();
let svc;
if (svcName === 'baileys') svc = require('./baileys');
else if (svcName === 'waweb' || svcName === 'wawebjs') svc = require('./waweb');
else if (svcName === 'venom') svc = require('./venom');
else svc = require('./baileys');

module.exports = {
  createClient: svc.createClient,
  clients: svc.clients,
  setWebhook: svc.setWebhook,
  logout: svc.logout
};