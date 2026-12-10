'use strict';

require('./env.js').loadEnv();
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { LicenseStore } = require('./store.js');

const PLANS = {
  pro_7d: { label: 'Pro на 7 дней', tier: 'pro', days: 7, maxDevices: 2, defaultStars: 150 },
  pro_30d: { label: 'Pro на 30 дней', tier: 'pro', days: 30, maxDevices: 3, defaultStars: 450 },
  pro_life: { label: 'Pro навсегда', tier: 'pro', days: 0, maxDevices: 3, defaultStars: 1500 },
  vip_life: { label: 'VIP навсегда (5 устр.)', tier: 'vip', days: 0, maxDevices: 5, defaultStars: 2900 }
};

function formatExpiry(expSec) {
  if (!expSec) return 'бессрочно';
  return new Date(expSec * 1000).toLocaleDateString('ru-RU');
}

function normalizeChannelLink(channelUsername) {
  const raw = String(channelUsername || '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://t.me/${raw.replace(/^@/, '')}`;
}

function createBotApp(opts) {
  const token = (opts && opts.token) || process.env.TELEGRAM_BOT_TOKEN || '';
  const adminId = String((opts && opts.adminId) || process.env.ADMIN_TELEGRAM_ID || '');
  const paymentUrl = (opts && opts.paymentUrl) || process.env.PAYMENT_URL || '';
  const defaultDataDir = process.env.VERCEL ? path.join(os.tmpdir(), 'aerochess-data') : path.join(__dirname, 'data');
  const dataDir = (opts && opts.dataDir) || defaultDataDir;
  const autopostPath = path.join(dataDir, 'autopost.json');
  const store = (opts && opts.store) || new LicenseStore(dataDir, process.env.LICENSE_SECRET, { statelessFallback: Boolean(process.env.VERCEL) });

  const prices = {
    pro_7d: Number(process.env.STARS_PRICE_7D) || PLANS.pro_7d.defaultStars,
    pro_30d: Number(process.env.STARS_PRICE_30D) || PLANS.pro_30d.defaultStars,
    pro_life: Number(process.env.STARS_PRICE_LIFETIME) || PLANS.pro_life.defaultStars,
    vip_life: Number(process.env.STARS_PRICE_VIP) || PLANS.vip_life.defaultStars
  };

  function getChannelLink() {
    try {
      if (fs.existsSync(autopostPath)) {
        const parsed = JSON.parse(fs.readFileSync(autopostPath, 'utf8'));
        if (parsed && parsed.channelUsername) {
          return normalizeChannelLink(parsed.channelUsername);
        }
      }
    } catch (_) {}
    return normalizeChannelLink(process.env.CHANNEL_USERNAME || process.env.CHANNEL_URL || '');
  }

  function saveChannelUsername(channelHandle) {
    const clean = String(channelHandle || '').trim();
    const formatted = clean.startsWith('@') || clean.startsWith('http') ? clean : '@' + clean;
    fs.mkdirSync(dataDir, { recursive: true });
    let current = {};
    if (fs.existsSync(autopostPath)) {
      try {
        current = JSON.parse(fs.readFileSync(autopostPath, 'utf8')) || {};
      } catch (_) {}
    }
    current.channelUsername = formatted;
    fs.writeFileSync(autopostPath, JSON.stringify(current, null, 2));
    return formatted;
  }

  async function tgCall(method, body) {
    const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const data = await resp.json();
    if (!data.ok) {
      throw new Error(`Telegram API ${method} error: ${data.description || resp.status}`);
    }
    return data.result;
  }

  function mainMenuKeyboard() {
    const rows = [
      [{ text: 'Купить Pro', callback_data: 'menu_buy' }],
      [{ text: 'Пробный ключ (24 часа)', callback_data: 'claim_trial' }],
      [{ text: 'Мои ключи', callback_data: 'my_keys' }, { text: 'Установка', callback_data: 'install_help' }]
    ];
    const chUrl = getChannelLink();
    if (chUrl) {
      rows.push([{ text: 'Наш канал', url: chUrl }]);
    }
    return { inline_keyboard: rows };
  }

  function buyMenuKeyboard() {
    return {
      inline_keyboard: [
        [{ text: `Pro 7 дней — ${prices.pro_7d} Stars`, callback_data: 'buy_pro_7d' }],
        [{ text: `Pro 30 дней — ${prices.pro_30d} Stars`, callback_data: 'buy_pro_30d' }],
        [{ text: `Pro Навсегда (3 устр.) — ${prices.pro_life} Stars`, callback_data: 'buy_pro_life' }],
        [{ text: `VIP Навсегда (5 устр. + Syzygy) — ${prices.vip_life} Stars`, callback_data: 'buy_vip_life' }],
        [{ text: 'Назад', callback_data: 'menu_home' }]
      ]
    };
  }

  async function handleMessage(msg) {
    if (!msg || !msg.chat) return;
    const chatId = msg.chat.id;
    const userId = msg.from ? String(msg.from.id) : String(chatId);
    const text = (msg.text || '').trim();

    if (msg.successful_payment) {
      const payload = msg.successful_payment.invoice_payload || 'pro_30d';
      const plan = PLANS[payload] || PLANS.pro_30d;
      const rec = store.createKey({
        tier: plan.tier || 'pro',
        days: plan.days,
        maxDevices: plan.maxDevices,
        telegramUserId: userId,
        note: `tg-stars:${payload}`
      });
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: `Оплата прошла. Твой ${plan.tier === 'vip' ? 'VIP' : 'Pro'}-ключ (ПК + Android):\n\n<code>${rec.key}</code>\n\nСрок: ${formatExpiry(rec.expiresAt)}, устройств: ${rec.maxDevices}. Вставь его во вкладке Подписка / Pro.`,
        parse_mode: 'HTML'
      });
      return;
    }

    if (text.startsWith('/start') || text === '/menu') {
      const fromChannel = text.includes('from_channel');
      const greeting = fromChannel
        ? 'Добро пожаловать из канала. Здесь можно забрать 24-часовой триал или оформить единый ключ Pro/VIP для ПК-расширения и Android-приложения (Stockfish 19 WASM для Chess.com и Lichess).'
        : 'AeroChess AI Pro — ПК-расширение и Android-приложение на базе Stockfish 19 WASM (оверлей, автоход Bezier, ELO 200–2400, дебютная книга, Syzygy). Выбери действие:';
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: greeting,
        reply_markup: mainMenuKeyboard()
      });
      return;
    }

    if (text === '/mykeys') {
      const keys = store.getKeysByTelegramUser(userId);
      const out = keys.length === 0
        ? 'У тебя пока нет ключей.'
        : keys.map((k) => `<code>${k.key}</code> — ${k.revoked ? 'отозван' : formatExpiry(k.expiresAt)}`).join('\n');
      await tgCall('sendMessage', { chat_id: chatId, text: out, parse_mode: 'HTML' });
      return;
    }

    if (adminId && userId === adminId) {
      if (text.startsWith('/setchannel ')) {
        const ch = text.slice(12).trim();
        if (!ch) {
          await tgCall('sendMessage', { chat_id: chatId, text: 'Укажи канал: /setchannel @username' });
          return;
        }
        const saved = saveChannelUsername(ch);
        await tgCall('sendMessage', {
          chat_id: chatId,
          text: `Канал привязан: ${saved}\nКнопка «Наш канал» добавлена в главное меню бота.`
        });
        return;
      }
      if (text.startsWith('/gen')) {
        const parts = text.split(/\s+/);
        const days = parts[1] !== undefined ? Number(parts[1]) : 30;
        const maxDev = parts[2] !== undefined ? Number(parts[2]) : 2;
        const rec = store.createKey({ tier: 'pro', days, maxDevices: maxDev, note: 'admin-tg' });
        await tgCall('sendMessage', {
          chat_id: chatId,
          text: `Создан ключ:\n<code>${rec.key}</code>\nСрок: ${formatExpiry(rec.expiresAt)} | Устройств: ${rec.maxDevices}`,
          parse_mode: 'HTML'
        });
        return;
      }
      if (text.startsWith('/revoke ')) {
        const key = text.slice(8).trim();
        const res = store.revokeKey(key);
        await tgCall('sendMessage', {
          chat_id: chatId,
          text: res.ok ? `Ключ отозван: ${key}` : `Ошибка: ${res.error}`
        });
        return;
      }
      if (text === '/stats') {
        const s = store.getStats();
        await tgCall('sendMessage', {
          chat_id: chatId,
          text: `Всего ключей: ${s.totalKeys}\nАктивных: ${s.activeKeys}\nОтозвано: ${s.revokedKeys}\nАктиваций устройств: ${s.totalDeviceActivations}\nТриалов выдано: ${s.trialsIssued}`
        });
        return;
      }
    }
  }

  async function handleCallback(cb) {
    if (!cb || !cb.message) return;
    const chatId = cb.message.chat.id;
    const userId = String(cb.from.id);
    const data = cb.data || '';

    await tgCall('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});

    if (data === 'menu_home') {
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: 'Выбери действие:',
        reply_markup: mainMenuKeyboard()
      });
    } else if (data === 'menu_buy') {
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: 'Тарифы AeroChess AI (единый ключ для ПК и Android):\n• Pro: глубина до 26, авто-скан оверлей, живой автоход Bezier, Shake-to-Hide, вибро-подсказки, FLAG_SECURE, дебютная книга, Тренер.\n• VIP: глубина 28, MultiPV 5, эндшпильная база Syzygy 7 фигур, невидимый вибро-режим, экспорт PGN, до 5 устройств.',
        reply_markup: buyMenuKeyboard()
      });
    } else if (data === 'claim_trial') {
      if (store.hasClaimedTrial(userId)) {
        await tgCall('sendMessage', { chat_id: chatId, text: 'Пробный ключ уже был выдан ранее.' });
        return;
      }
      const rec = store.createKey({
        tier: 'pro',
        days: 1,
        maxDevices: 1,
        telegramUserId: userId,
        note: 'trial-24h'
      });
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: `Пробный Pro-ключ на 24 часа:\n\n<code>${rec.key}</code>\n\nВставь его в расширение (вкладка Pro & Лог).`,
        parse_mode: 'HTML'
      });
    } else if (data === 'my_keys') {
      const keys = store.getKeysByTelegramUser(userId);
      const out = keys.length === 0
        ? 'У тебя пока нет ключей.'
        : keys.map((k) => `<code>${k.key}</code> — ${k.revoked ? 'отозван' : formatExpiry(k.expiresAt)}`).join('\n');
      await tgCall('sendMessage', { chat_id: chatId, text: out, parse_mode: 'HTML' });
    } else if (data === 'install_help') {
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: 'ПК (Chrome/Edge):\n1. Распакуй aerochess-pro-v2.1.0.zip.\n2. Открой chrome://extensions -> Режим разработчика -> Загрузить распакованное.\n\nAndroid (APK v2.2.0):\n1. Установи AeroChess-AI-v2.2.0.apk.\n2. Выдай разрешения Поверх окон и Жесты (для автохода).\n3. Вставь ключ во вкладке Подписка.'
      });
    } else if (data.startsWith('buy_')) {
      const planKey = data.slice(4);
      const plan = PLANS[planKey];
      if (!plan) return;
      if (paymentUrl) {
        await tgCall('sendMessage', {
          chat_id: chatId,
          text: `Оплата тарифа «${plan.label}»:\n${paymentUrl}\n\nПосле оплаты отправь чек администратору или используй Telegram Stars.`
        });
        return;
      }
      await tgCall('sendInvoice', {
        chat_id: chatId,
        title: `AeroChess AI — ${plan.label}`,
        description: `Лицензия Pro (${plan.maxDevices} устр.): полная глубина, автоход в Live, разбор партии, MultiPV, дебютная книга.`,
        payload: planKey,
        currency: 'XTR',
        prices: [{ label: plan.label, amount: prices[planKey] }]
      });
    }
  }

  async function handleUpdate(upd) {
    if (upd.pre_checkout_query) {
      await tgCall('answerPreCheckoutQuery', {
        pre_checkout_query_id: upd.pre_checkout_query.id,
        ok: true
      }).catch(() => {});
      return;
    }
    if (upd.callback_query) {
      await handleCallback(upd.callback_query);
      return;
    }
    if (upd.message) {
      await handleMessage(upd.message);
    }
  }

  async function startPolling() {
    if (!token) {
      throw new Error('TELEGRAM_BOT_TOKEN is required to start the bot');
    }
    let offset = 0;
    console.log('[telegram-bot] Long polling started');
    while (true) {
      try {
        const updates = await tgCall('getUpdates', { offset, timeout: 25 });
        for (const u of updates) {
          offset = u.update_id + 1;
          await handleUpdate(u).catch((e) => console.error('[telegram-bot] Update error:', e.message));
        }
      } catch (err) {
        console.error('[telegram-bot] Poll error:', err.message);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  return { handleUpdate, startPolling, PLANS, mainMenuKeyboard };
}

if (require.main === module) {
  const app = createBotApp();
  app.startPolling().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { createBotApp, PLANS };
