'use strict';

const os = require('node:os');
const path = require('node:path');
const { LicenseStore } = require('../../server/store.js');
const { setCors, readJson } = require('../_utils.js');

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const body = await readJson(req);
  const store = new LicenseStore(path.join(os.tmpdir(), 'aerochess-data'), process.env.LICENSE_SECRET, {
    statelessFallback: true
  });
  const result = store.activateKey(body.key, body.deviceId);
  return res.status(result.ok ? 200 : 403).json(result);
};
