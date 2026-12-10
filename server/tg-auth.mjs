import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';

const require = createRequire(import.meta.url);
const path = require('node:path');
const fs = require('node:fs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));

require(path.join(__dirname, 'env.js')).loadEnv();
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { SESSION_FILE, buildClientOptions } = require(path.join(__dirname, 'tg-user-client.js'));

async function main() {
  const apiId = Number(process.env.TG_APP_ID || 0);
  const apiHash = String(process.env.TG_API_HASH || '').trim();
  if (!apiId || !apiHash) {
    console.error('Ошибка: TG_APP_ID и TG_API_HASH должны быть заданы в server/.env');
    process.exit(1);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const opts = buildClientOptions();
  if (opts.proxy) {
    console.log(`Подключение через MTProto proxy: ${opts.proxy.ip}:${opts.proxy.port}`);
  }
  const client = new TelegramClient(new StringSession(''), apiId, apiHash, opts);

  try {
    await client.start({
      phoneNumber: async () => (await rl.question('Номер телефона Telegram (+7...): ')).trim(),
      password: async () => (await rl.question('Облачный пароль 2FA (если есть, иначе Enter): ')).trim(),
      phoneCode: async () => (await rl.question('Код из Telegram / SMS: ')).trim(),
      onError: (err) => console.error('Ошибка авторизации:', err.message)
    });

    const sessionStr = client.session.save();
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
    fs.writeFileSync(SESSION_FILE, sessionStr, 'utf8');

    const me = await client.getMe();
    console.log(`\nУспешный вход: ${me.firstName || ''} (@${me.username || 'без username'}, id=${me.id})`);
    console.log(`Сессия сохранена в ${SESSION_FILE}`);
  } finally {
    rl.close();
    await client.disconnect().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
