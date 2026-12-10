'use strict';

// AeroChess MCP server (stdio). Never write to stdout except via the MCP transport.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
require('./env.js').loadEnv();
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const tgUser = require('./tg-user-client.js');

const LICENSE_URL = (process.env.LICENSE_URL || 'http://127.0.0.1:' + (process.env.PORT || 8787)).replace(/\/+$/, '');
const STUDIO_URL = (process.env.STUDIO_URL || 'http://127.0.0.1:' + (process.env.STUDIO_PORT || 8791)).replace(/\/+$/, '');
const BRIDGE_URL = (process.env.INPUT_BRIDGE_URL || 'http://127.0.0.1:' + (process.env.INPUT_BRIDGE_PORT || 8788)).replace(/\/+$/, '');
const ADMIN_KEY = process.env.ADMIN_API_KEY || 'aero-dev-admin-key';

async function http(method, url, body, headers) {
  const resp = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  let data;
  try {
    data = await resp.json();
  } catch (_) {
    data = { ok: false, error: `HTTP ${resp.status}` };
  }
  return data;
}

function reply(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}

function fail(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: `Ошибка: ${err && err.message ? err.message : String(err)}` }]
  };
}

function wrap(fn) {
  return async (args) => {
    try {
      return reply(await fn(args || {}));
    } catch (err) {
      return fail(err);
    }
  };
}

function buildServer() {
  const server = new McpServer({ name: 'aerochess', version: '1.0.0' });

  server.registerTool('aero_status', {
    description: 'Проверить, какие сервисы AeroChess сейчас запущены: сервер лицензий, студия автопостинга, OS input-bridge.'
  }, wrap(async () => {
    const probe = async (name, url) => {
      try {
        const d = await http('GET', url);
        return { name, up: Boolean(d && d.ok), url };
      } catch (err) {
        return { name, up: false, url, error: err.message };
      }
    };
    return {
      services: await Promise.all([
        probe('license-server', `${LICENSE_URL}/health`),
        probe('autopost-studio', `${STUDIO_URL}/api/state`),
        probe('input-bridge', `${BRIDGE_URL}/health`)
      ])
    };
  }));

  server.registerTool('aero_create_key', {
    description: 'Создать лицензионный ключ AeroChess Pro/VIP через сервер лицензий. days=0 значит бессрочно.',
    inputSchema: {
      tier: z.enum(['pro', 'vip']).default('pro'),
      days: z.number().int().min(0).max(3650).default(30),
      maxDevices: z.number().int().min(1).max(10).default(2),
      note: z.string().max(120).optional()
    }
  }, wrap(async ({ tier, days, maxDevices, note }) => {
    const d = await http('POST', `${LICENSE_URL}/api/admin/keys`,
      { tier, days, maxDevices, note: note || 'mcp' }, { 'x-admin-key': ADMIN_KEY });
    if (!d.ok) throw new Error(d.error || 'не удалось создать ключ');
    return { key: d.record.key, tier: d.record.tier, expiresAt: d.record.expiresAt, maxDevices: d.record.maxDevices };
  }));

  server.registerTool('aero_revoke_key', {
    description: 'Отозвать лицензионный ключ.',
    inputSchema: { key: z.string().min(10) }
  }, wrap(async ({ key }) => {
    const d = await http('POST', `${LICENSE_URL}/api/admin/revoke`, { key }, { 'x-admin-key': ADMIN_KEY });
    if (!d.ok) throw new Error(d.error || 'ключ не найден');
    return d;
  }));

  server.registerTool('aero_stats', {
    description: 'Статистика лицензий: всего, активных, отозванных, активаций устройств, выданных триалов.'
  }, wrap(async () => {
    const d = await http('GET', `${LICENSE_URL}/api/admin/stats`, undefined, { 'x-admin-key': ADMIN_KEY });
    if (!d.ok) throw new Error(d.error || 'нет доступа к статистике');
    return d.stats;
  }));

  server.registerTool('aero_generate_post', {
    description: 'Сгенерировать пост для Telegram-канала (Telegram HTML). useAi=false берёт готовый шаблон без OpenAI.',
    inputSchema: {
      rubric: z.enum(['tiktok_drop', 'feature_showcase', 'chess_trap', 'update_log', 'promo_trial']).default('feature_showcase'),
      tone: z.enum(['tiktok', 'expert', 'short']).default('tiktok'),
      topic: z.string().max(400).optional(),
      useAi: z.boolean().default(true)
    }
  }, wrap(async (args) => {
    const d = await http('POST', `${STUDIO_URL}/api/generate`, args);
    if (!d.ok) throw new Error(d.error || 'генерация не удалась');
    return { source: d.source, text: d.text };
  }));

  server.registerTool('aero_publish_post', {
    description: 'Опубликовать пост (Telegram HTML) в канал или отправить тест админу. К посту добавляется кнопка из настроек студии.',
    inputSchema: {
      text: z.string().min(1).max(4000),
      target: z.enum(['channel', 'admin']).default('admin'),
      imageUrl: z.string().url().optional()
    }
  }, wrap(async (args) => {
    const d = await http('POST', `${STUDIO_URL}/api/publish`, args);
    if (!d.ok) throw new Error(d.error || 'публикация не удалась');
    return { sent: true, target: d.entry.target, chatId: d.entry.chatId, messageId: d.entry.messageId };
  }));

  server.registerTool('aero_schedule_post', {
    description: 'Поставить пост в очередь студии на конкретное время (ISO 8601, например 2026-12-09T18:00:00+03:00).',
    inputSchema: {
      text: z.string().min(1).max(4000),
      scheduledAt: z.string().describe('ISO 8601 дата и время'),
      imageUrl: z.string().url().optional()
    }
  }, wrap(async ({ text, scheduledAt, imageUrl }) => {
    const ts = Date.parse(scheduledAt);
    if (!Number.isFinite(ts)) throw new Error('scheduledAt не похоже на ISO 8601');
    const d = await http('POST', `${STUDIO_URL}/api/queue`, { text, scheduledAt: ts, imageUrl });
    if (!d.ok) throw new Error(d.error || 'не удалось добавить в очередь');
    return { queued: true, id: d.item.id, scheduledAt: new Date(d.item.scheduledAt).toISOString() };
  }));

  server.registerTool('aero_set_channel', {
    description: 'Привязать публичный канал (@username) к студии и боту. Кнопка «Наш канал» в боте подтянется автоматически.',
    inputSchema: { channelUsername: z.string().min(2) }
  }, wrap(async ({ channelUsername }) => {
    const d = await http('POST', `${STUDIO_URL}/api/config`, { channelUsername });
    if (!d.ok) throw new Error(d.error || 'не удалось сохранить канал');
    return { channelUsername: d.state.channelUsername };
  }));

  server.registerTool('aero_check_channel', {
    description: 'Проверить, что канал существует и бот @chess_aibot в нём админ с правом публикации.',
    inputSchema: { channelUsername: z.string().optional() }
  }, wrap(async ({ channelUsername }) => {
    return http('POST', `${STUDIO_URL}/api/channel/check`, { channelUsername });
  }));

  server.registerTool('aero_autopilot', {
    description: 'Включить или выключить автопилот постинга и задать интервал в часах.',
    inputSchema: {
      enabled: z.boolean(),
      intervalHours: z.number().int().min(1).max(168).default(12)
    }
  }, wrap(async ({ enabled, intervalHours }) => {
    const d = await http('POST', `${STUDIO_URL}/api/config`, { autoPilot: { enabled, intervalHours } });
    if (!d.ok) throw new Error(d.error || 'не удалось сохранить автопилот');
    return { enabled: d.state.autoPilot.enabled, intervalHours: d.state.autoPilot.intervalHours };
  }));

  // Personal Telegram MTProto tools (requires `npm run tg-auth` once)
  server.registerTool('tg_me', {
    description: 'Информация о текущем личном Telegram-аккаунте (через MTProto).'
  }, wrap(async () => tgUser.getMe()));

  server.registerTool('tg_dialogs', {
    description: 'Список последних диалогов, групп и каналов личного Telegram.',
    inputSchema: { limit: z.number().int().min(1).max(50).default(20) }
  }, wrap(async ({ limit }) => ({ dialogs: await tgUser.listDialogs(limit) })));

  server.registerTool('tg_read_messages', {
    description: 'Прочитать последние сообщения из чата или канала по @username или ID.',
    inputSchema: {
      peer: z.string().min(1),
      limit: z.number().int().min(1).max(50).default(15)
    }
  }, wrap(async ({ peer, limit }) => ({ messages: await tgUser.readMessages(peer, limit) })));

  server.registerTool('tg_send_message', {
    description: 'Отправить сообщение от имени личного аккаунта в чат/канал по @username или ID.',
    inputSchema: {
      peer: z.string().min(1),
      text: z.string().min(1).max(4000)
    }
  }, wrap(async ({ peer, text }) => tgUser.sendMessage(peer, text)));

  server.registerTool('tg_create_channel', {
    description: 'Создать новый публичный Telegram-канал от личного аккаунта, задать @username, добавить @chess_aibot админом и привязать к студии.',
    inputSchema: {
      title: z.string().min(1).max(128),
      username: z.string().min(5).max(32).describe('Публичный @username канала латиницей'),
      about: z.string().max(255).default('AeroChess AI — Stockfish 19 для Chess.com и Lichess'),
      adminBotUsername: z.string().default('chess_aibot')
    }
  }, wrap(async ({ title, username, about, adminBotUsername }) => {
    const res = await tgUser.createPublicChannel({ title, about, username, adminBotUsername });
    if (res.username) {
      await http('POST', `${STUDIO_URL}/api/config`, { channelUsername: res.username }).catch(() => {});
    }
    return res;
  }));

  return server;
}

async function main() {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`[mcp-aerochess] ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
}

module.exports = { buildServer };
