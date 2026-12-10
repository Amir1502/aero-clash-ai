import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const path = require('node:path');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
require(path.join(__dirname, '..', 'server', 'env.js')).loadEnv();

const arg = (process.argv[2] || '').trim();
const token = process.env.TELEGRAM_BOT_TOKEN;

if (!token) {
  console.error('Error: TELEGRAM_BOT_TOKEN is missing in server/.env or environment.');
  process.exit(1);
}

if (!arg) {
  console.error('Usage:');
  console.error('  npm run set-webhook -- https://<your-project>.vercel.app');
  console.error('  npm run set-webhook -- delete   (to switch back to local polling)');
  process.exit(1);
}

async function main() {
  if (arg === 'delete') {
    const res = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drop_pending_updates: false })
    }).then((r) => r.json());
    console.log('deleteWebhook:', JSON.stringify(res));
    if (!res.ok) process.exit(1);
    return;
  }

  const base = arg.replace(/\/+$/, '');
  const webhookUrl = base.endsWith('/api/telegram') ? base : `${base}/api/telegram`;
  const payload = {
    url: webhookUrl,
    allowed_updates: ['message', 'callback_query', 'pre_checkout_query']
  };
  if (process.env.TELEGRAM_WEBHOOK_SECRET) {
    payload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
  }

  const setRes = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).then((r) => r.json());
  console.log('setWebhook:', JSON.stringify(setRes));
  if (!setRes.ok) process.exit(1);

  const infoRes = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`).then((r) => r.json());
  console.log('getWebhookInfo:', JSON.stringify(infoRes));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
