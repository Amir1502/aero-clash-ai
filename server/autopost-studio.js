'use strict';

require('./env.js').loadEnv();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  RUBRICS,
  sanitizeTelegramHtml,
  buildSystemPrompt,
  renderFallbackPost
} = require('./post-templates.js');

const UI_DIR = path.join(__dirname, 'studio-ui');

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 131072) {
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
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
  });
  res.end(JSON.stringify(obj));
}

function maskKey(key) {
  if (!key || typeof key !== 'string') return '';
  if (key.length <= 10) return '****';
  return key.slice(0, 6) + '...' + key.slice(-4);
}

function createStudioServer(opts) {
  const dataPath = (opts && opts.dataPath) || path.join(__dirname, 'data', 'autopost.json');
  const tgToken = (opts && opts.tgToken) || process.env.TELEGRAM_BOT_TOKEN || '';
  const adminId = String((opts && opts.adminId) || process.env.ADMIN_TELEGRAM_ID || '');

  let state = {
    channelUsername: process.env.CHANNEL_USERNAME || '',
    botUsername: 'chess_aibot',
    ctaLabel: 'Забрать доступ в @chess_aibot',
    ctaUrl: 'https://t.me/chess_aibot?start=from_channel',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    autoPilot: {
      enabled: false,
      intervalHours: 12,
      rubric: 'feature_showcase',
      tone: 'tiktok',
      topics: [
        'Как скрытый Side Panel работает без единого узла на странице',
        'Профили 200-800 ELO для натуральной игры без палева',
        'Локальный разбор партии Stockfish 19 вместо платной подписки',
        'Ловушка в Гамбите Стаффорда с ходами'
      ],
      lastRunAt: 0,
      topicCursor: 0
    },
    queue: [],
    history: []
  };

  function loadState() {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    if (!fs.existsSync(dataPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = {
          ...state,
          ...parsed,
          autoPilot: { ...state.autoPilot, ...(parsed.autoPilot || {}) },
          queue: Array.isArray(parsed.queue) ? parsed.queue : [],
          history: Array.isArray(parsed.history) ? parsed.history : []
        };
      }
    } catch (_) {}
  }

  function saveState() {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    const tmp = dataPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, dataPath);
  }

  loadState();

  async function tgCall(method, body) {
    if (opts && typeof opts.tgCallOverride === 'function') {
      return opts.tgCallOverride(method, body);
    }
    if (!tgToken) throw new Error('TELEGRAM_BOT_TOKEN не задан');
    const resp = await fetch(`https://api.telegram.org/bot${tgToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const data = await resp.json();
    if (!data.ok) {
      throw new Error(data.description || `Telegram API ${resp.status}`);
    }
    return data.result;
  }

  async function generatePost({ rubric, tone, topic, useAi }) {
    const cleanRubric = RUBRICS.some((r) => r.id === rubric) ? rubric : 'feature_showcase';
    const cleanTone = ['tiktok', 'expert', 'short'].includes(tone) ? tone : 'tiktok';

    if (useAi !== false && state.openaiApiKey) {
      const sysPrompt = buildSystemPrompt(cleanRubric, cleanTone, state.channelUsername, state.botUsername);
      const userPrompt = topic && topic.trim()
        ? `Напиши пост на тему: ${topic.trim()}`
        : `Напиши свежий пост для рубрики "${cleanRubric}".`;

      const fetchFn = (opts && opts.openaiFetchOverride) || fetch;
      const resp = await fetchFn(`${state.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${state.openaiApiKey}`
        },
        body: JSON.stringify({
          model: state.openaiModel || 'gpt-4o-mini',
          temperature: 0.75,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userPrompt }
          ]
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.choices || !data.choices[0]) {
        const msg = (data && data.error && data.error.message) || `OpenAI HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const rawText = data.choices[0].message && data.choices[0].message.content ? data.choices[0].message.content : '';
      return { text: sanitizeTelegramHtml(rawText), source: 'openai' };
    }

    return {
      text: renderFallbackPost(cleanRubric, topic, state.botUsername),
      source: 'template'
    };
  }

  async function publishPost({ text, imageUrl, ctaLabel, ctaUrl, target }) {
    const cleanHtml = sanitizeTelegramHtml(text);
    if (!cleanHtml) throw new Error('Текст поста пустой');

    const chatId = target === 'admin'
      ? adminId
      : (state.channelUsername.startsWith('@') || /^-?\d+$/.test(state.channelUsername)
          ? state.channelUsername
          : '@' + state.channelUsername.replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, ''));

    if (!chatId || chatId === '@') {
      throw new Error(target === 'admin' ? 'ADMIN_TELEGRAM_ID не задан' : 'Укажи @username канала');
    }

    const btnText = (ctaLabel !== undefined ? ctaLabel : state.ctaLabel || '').trim();
    const btnUrl = (ctaUrl !== undefined ? ctaUrl : state.ctaUrl || '').trim();
    const replyMarkup = btnText && btnUrl
      ? { inline_keyboard: [[{ text: btnText, url: btnUrl }]] }
      : undefined;

    let result;
    if (imageUrl && imageUrl.trim()) {
      result = await tgCall('sendPhoto', {
        chat_id: chatId,
        photo: imageUrl.trim(),
        caption: cleanHtml,
        parse_mode: 'HTML',
        reply_markup: replyMarkup
      });
    } else {
      result = await tgCall('sendMessage', {
        chat_id: chatId,
        text: cleanHtml,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: replyMarkup
      });
    }

    const entry = {
      id: crypto.randomBytes(4).toString('hex'),
      target: target || 'channel',
      chatId,
      messageId: result && result.message_id ? result.message_id : null,
      text: cleanHtml,
      sentAt: Date.now()
    };
    state.history.unshift(entry);
    if (state.history.length > 30) state.history.length = 30;
    saveState();
    return entry;
  }

  async function tickScheduler() {
    const now = Date.now();
    let changed = false;

    for (const item of state.queue) {
      if (item.status === 'scheduled' && item.scheduledAt <= now) {
        try {
          const sent = await publishPost({
            text: item.text,
            imageUrl: item.imageUrl,
            ctaLabel: item.ctaLabel,
            ctaUrl: item.ctaUrl,
            target: 'channel'
          });
          item.status = 'sent';
          item.sentAt = sent.sentAt;
          item.messageId = sent.messageId;
        } catch (err) {
          item.status = 'failed';
          item.error = err && err.message ? err.message : String(err);
        }
        changed = true;
      }
    }

    if (state.autoPilot && state.autoPilot.enabled && state.channelUsername) {
      const intervalMs = Math.max(1, Number(state.autoPilot.intervalHours) || 12) * 3600 * 1000;
      if (now - (state.autoPilot.lastRunAt || 0) >= intervalMs) {
        const topics = Array.isArray(state.autoPilot.topics) ? state.autoPilot.topics : [];
        const topic = topics.length > 0
          ? topics[state.autoPilot.topicCursor % topics.length]
          : '';
        state.autoPilot.topicCursor = (state.autoPilot.topicCursor || 0) + 1;
        state.autoPilot.lastRunAt = now;
        try {
          const gen = await generatePost({
            rubric: state.autoPilot.rubric,
            tone: state.autoPilot.tone,
            topic,
            useAi: Boolean(state.openaiApiKey)
          });
          await publishPost({ text: gen.text, target: 'channel' });
        } catch (_) {}
        changed = true;
      }
    }

    if (changed) saveState();
  }

  const schedulerTimer = setInterval(() => {
    tickScheduler().catch(() => {});
  }, 20000);
  if (schedulerTimer.unref) schedulerTimer.unref();

  function sanitizedState() {
    return {
      channelUsername: state.channelUsername,
      botUsername: state.botUsername,
      ctaLabel: state.ctaLabel,
      ctaUrl: state.ctaUrl,
      hasOpenaiKey: Boolean(state.openaiApiKey),
      openaiKeyMasked: maskKey(state.openaiApiKey),
      openaiBaseUrl: state.openaiBaseUrl,
      openaiModel: state.openaiModel,
      autoPilot: state.autoPilot,
      queue: state.queue,
      history: state.history,
      rubrics: RUBRICS
    };
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const urlPath = (req.url || '/').split('?')[0];

    try {
      if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(path.join(UI_DIR, 'index.html')));
        return;
      }
      if (req.method === 'GET' && urlPath === '/style.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(fs.readFileSync(path.join(UI_DIR, 'style.css')));
        return;
      }
      if (req.method === 'GET' && urlPath === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(fs.readFileSync(path.join(UI_DIR, 'app.js')));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/state') {
        sendJson(res, 200, { ok: true, state: sanitizedState() });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/config') {
        const body = await readJsonBody(req);
        if (typeof body.channelUsername === 'string') {
          const ch = body.channelUsername.trim().replace(/^https?:\/\/t\.me\//i, '');
          state.channelUsername = ch ? (ch.startsWith('@') ? ch : '@' + ch) : '';
        }
        if (typeof body.botUsername === 'string' && body.botUsername.trim()) {
          state.botUsername = body.botUsername.trim().replace(/^@/, '');
        }
        if (typeof body.ctaLabel === 'string') state.ctaLabel = body.ctaLabel.trim();
        if (typeof body.ctaUrl === 'string') state.ctaUrl = body.ctaUrl.trim();
        if (typeof body.openaiApiKey === 'string' && body.openaiApiKey.trim()) {
          state.openaiApiKey = body.openaiApiKey.trim();
        }
        if (typeof body.openaiBaseUrl === 'string' && body.openaiBaseUrl.trim()) {
          state.openaiBaseUrl = body.openaiBaseUrl.trim().replace(/\/+$/, '');
        }
        if (typeof body.openaiModel === 'string' && body.openaiModel.trim()) {
          state.openaiModel = body.openaiModel.trim();
        }
        if (body.autoPilot && typeof body.autoPilot === 'object') {
          state.autoPilot = {
            ...state.autoPilot,
            enabled: Boolean(body.autoPilot.enabled),
            intervalHours: Math.max(1, Math.min(168, Number(body.autoPilot.intervalHours) || 12)),
            rubric: body.autoPilot.rubric || state.autoPilot.rubric,
            tone: body.autoPilot.tone || state.autoPilot.tone,
            topics: Array.isArray(body.autoPilot.topics) ? body.autoPilot.topics : state.autoPilot.topics
          };
        }
        saveState();
        sendJson(res, 200, { ok: true, state: sanitizedState() });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/channel/check') {
        const body = await readJsonBody(req);
        const ch = (body.channelUsername || state.channelUsername || '').trim();
        if (!ch) {
          sendJson(res, 400, { ok: false, error: 'Укажи @username канала' });
          return;
        }
        const chatId = ch.startsWith('@') ? ch : '@' + ch.replace(/^https?:\/\/t\.me\//i, '');
        const chat = await tgCall('getChat', { chat_id: chatId });
        const me = await tgCall('getMe', {});
        const member = await tgCall('getChatMember', { chat_id: chat.id, user_id: me.id });
        const canPost = member.status === 'creator' || (member.status === 'administrator' && member.can_post_messages !== false);
        sendJson(res, 200, {
          ok: canPost,
          title: chat.title || chatId,
          username: chat.username ? '@' + chat.username : chatId,
          botStatus: member.status,
          canPost,
          error: canPost ? null : `Бот @${me.username} должен быть админом с правом публикации`
        });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/generate') {
        const body = await readJsonBody(req);
        const gen = await generatePost({
          rubric: body.rubric,
          tone: body.tone,
          topic: body.topic,
          useAi: body.useAi
        });
        sendJson(res, 200, { ok: true, text: gen.text, source: gen.source });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/publish') {
        const body = await readJsonBody(req);
        const entry = await publishPost({
          text: body.text,
          imageUrl: body.imageUrl,
          ctaLabel: body.ctaLabel,
          ctaUrl: body.ctaUrl,
          target: body.target || 'channel'
        });
        sendJson(res, 200, { ok: true, entry, state: sanitizedState() });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/queue') {
        const body = await readJsonBody(req);
        const cleanHtml = sanitizeTelegramHtml(body.text || '');
        if (!cleanHtml) {
          sendJson(res, 400, { ok: false, error: 'Текст поста пустой' });
          return;
        }
        const ts = Number(body.scheduledAt) || (Date.now() + 3600000);
        const item = {
          id: crypto.randomBytes(4).toString('hex'),
          text: cleanHtml,
          imageUrl: (body.imageUrl || '').trim(),
          ctaLabel: body.ctaLabel !== undefined ? body.ctaLabel : state.ctaLabel,
          ctaUrl: body.ctaUrl !== undefined ? body.ctaUrl : state.ctaUrl,
          scheduledAt: ts,
          status: 'scheduled',
          createdAt: Date.now()
        };
        state.queue.push(item);
        state.queue.sort((a, b) => a.scheduledAt - b.scheduledAt);
        saveState();
        sendJson(res, 201, { ok: true, item, state: sanitizedState() });
        return;
      }

      if (req.method === 'DELETE' && urlPath.startsWith('/api/queue/')) {
        const id = urlPath.slice('/api/queue/'.length);
        state.queue = state.queue.filter((q) => q.id !== id);
        saveState();
        sendJson(res, 200, { ok: true, state: sanitizedState() });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Bad request' });
    }
  });

  server.on('close', () => clearInterval(schedulerTimer));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.STUDIO_PORT) || 8790;
  const server = createStudioServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`[autopost-studio] Running at http://127.0.0.1:${port}`);
  });
}

module.exports = { createStudioServer };
