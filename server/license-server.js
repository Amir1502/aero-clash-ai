'use strict';

require('./env.js').loadEnv();
const http = require('node:http');
const { LicenseStore } = require('./store.js');

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(body);
}

function createLicenseServer(opts) {
  const store = (opts && opts.store) || new LicenseStore(null, process.env.LICENSE_SECRET);
  const adminApiKey = (opts && opts.adminApiKey) || process.env.ADMIN_API_KEY || 'aero-dev-admin-key';

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const urlPath = (req.url || '/').split('?')[0];

    try {
      if (req.method === 'GET' && urlPath === '/health') {
        sendJson(res, 200, { ok: true, service: 'aerochess-license-server' });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/selectors') {
        sendJson(res, 200, { ok: true, selectors: store.getSelectors() });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/license/activate') {
        const body = await readJsonBody(req);
        const result = store.activateKey(body.key, body.deviceId);
        sendJson(res, result.ok ? 200 : 403, result);
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/license/verify') {
        const body = await readJsonBody(req);
        const result = store.verifyKey(body.key, body.deviceId);
        sendJson(res, result.ok ? 200 : 403, result);
        return;
      }

      if (urlPath.startsWith('/api/admin/')) {
        const provided = req.headers['x-admin-key'];
        if (!provided || provided !== adminApiKey) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }

        if (req.method === 'POST' && urlPath === '/api/admin/keys') {
          const body = await readJsonBody(req);
          const rec = store.createKey({
            tier: body.tier || 'pro',
            days: body.days !== undefined ? Number(body.days) : 30,
            maxDevices: body.maxDevices || 2,
            note: body.note || '',
            telegramUserId: body.telegramUserId || null
          });
          sendJson(res, 201, { ok: true, record: rec });
          return;
        }

        if (req.method === 'POST' && urlPath === '/api/admin/revoke') {
          const body = await readJsonBody(req);
          const result = store.revokeKey(body.key);
          sendJson(res, result.ok ? 200 : 404, result);
          return;
        }

        if (req.method === 'GET' && urlPath === '/api/admin/stats') {
          sendJson(res, 200, { ok: true, stats: store.getStats() });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Bad request' });
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8787;
  if (!process.env.LICENSE_SECRET) {
    console.warn('[license-server] LICENSE_SECRET is not set; using dev fallback secret.');
  }
  const server = createLicenseServer();
  server.listen(port, () => {
    console.log(`[license-server] Listening on http://localhost:${port}`);
  });
}

module.exports = { createLicenseServer };
