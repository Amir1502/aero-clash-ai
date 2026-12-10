'use strict';

const os = require('node:os');
const path = require('node:path');
const { createBotApp } = require('../server/telegram-bot.js');
const { LicenseStore } = require('../server/store.js');
const { setCors, readJson } = require('./_utils.js');

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, bot: 'AeroChess Telegram Webhook' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (secret) {
    const hdr = req.headers['x-telegram-bot-api-secret-token'];
    if (hdr !== secret) {
      return res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
    }
  }

  const update = await readJson(req);
  const dataDir = path.join(os.tmpdir(), 'aerochess-data');
  const store = new LicenseStore(dataDir, process.env.LICENSE_SECRET, { statelessFallback: true });
  const bot = createBotApp({ dataDir, store });

  try {
    await bot.handleUpdate(update);
  } catch (err) {
    console.error('[vercel-telegram] handleUpdate error:', err && err.message ? err.message : err);
  }
  // Always return 200 to Telegram so failed user messages don't loop retries
  return res.status(200).json({ ok: true });
};
