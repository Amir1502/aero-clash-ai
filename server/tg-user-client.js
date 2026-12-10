'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { Logger, LogLevel } = require('telegram/extensions/Logger');

const SESSION_FILE = path.join(__dirname, 'data', 'tg.session');

function readStoredSession() {
  if (process.env.TG_SESSION && process.env.TG_SESSION.trim()) {
    return process.env.TG_SESSION.trim();
  }
  if (fs.existsSync(SESSION_FILE)) {
    return fs.readFileSync(SESSION_FILE, 'utf8').trim();
  }
  return '';
}

function getCredentials() {
  const apiId = Number(process.env.TG_APP_ID || 0);
  const apiHash = String(process.env.TG_API_HASH || '').trim();
  if (!apiId || !apiHash) {
    throw new Error('Не заданы TG_APP_ID / TG_API_HASH в server/.env');
  }
  return { apiId, apiHash };
}

function getProxyConfig() {
  const host = String(process.env.TG_MTPROXY_HOST || '').trim();
  const port = Number(process.env.TG_MTPROXY_PORT || 0);
  const secret = String(process.env.TG_MTPROXY_SECRET || '').trim();
  if (host && port && secret) {
    return { ip: host, port, MTProxy: true, secret };
  }
  return undefined;
}

function buildClientOptions() {
  const proxy = getProxyConfig();
  const opts = {
    connectionRetries: 3,
    baseLogger: new Logger(LogLevel.NONE)
  };
  if (proxy) opts.proxy = proxy;
  return opts;
}

async function withUserClient(fn) {
  const { apiId, apiHash } = getCredentials();
  const sessionStr = readStoredSession();
  if (!sessionStr) {
    throw new Error('Сессия личного Telegram не найдена. Выполни один раз в терминале: npm run tg-auth');
  }

  const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, buildClientOptions());
  client.setLogLevel('none');

  await client.connect();
  const authorized = await client.checkAuthorization();
  if (!authorized) {
    await client.disconnect();
    throw new Error('Сессия Telegram устарела. Выполни повторный вход: npm run tg-auth');
  }

  try {
    return await fn(client);
  } finally {
    await client.disconnect().catch(() => {});
  }
}

async function getMe() {
  return withUserClient(async (client) => {
    const me = await client.getMe();
    return {
      id: String(me.id),
      username: me.username || null,
      firstName: me.firstName || null,
      lastName: me.lastName || null,
      phone: me.phone || null
    };
  });
}

async function listDialogs(limit) {
  return withUserClient(async (client) => {
    const dialogs = await client.getDialogs({ limit: Math.max(1, Math.min(50, Number(limit) || 20)) });
    return dialogs.map((d) => ({
      id: String(d.id),
      title: d.title || d.name || '',
      username: d.entity && d.entity.username ? d.entity.username : null,
      isChannel: Boolean(d.isChannel),
      isGroup: Boolean(d.isGroup),
      unreadCount: d.unreadCount || 0
    }));
  });
}

async function readMessages(peer, limit) {
  return withUserClient(async (client) => {
    const msgs = await client.getMessages(peer, { limit: Math.max(1, Math.min(50, Number(limit) || 15)) });
    return msgs.map((m) => ({
      id: m.id,
      date: m.date ? new Date(m.date * 1000).toISOString() : null,
      out: Boolean(m.out),
      text: m.message || ''
    }));
  });
}

async function sendMessage(peer, text) {
  return withUserClient(async (client) => {
    const res = await client.sendMessage(peer, { message: String(text || '') });
    return { sent: true, messageId: res.id };
  });
}

async function createPublicChannel({ title, about, username, adminBotUsername }) {
  return withUserClient(async (client) => {
    const created = await client.invoke(
      new Api.channels.CreateChannel({
        title: String(title),
        about: String(about || ''),
        broadcast: true
      })
    );

    const channel = created.chats && created.chats[0];
    if (!channel) {
      throw new Error('Telegram не вернул объект созданного канала');
    }

    let finalUsername = null;
    if (username && String(username).trim()) {
      const cleanUser = String(username).trim().replace(/^@/, '');
      await client.invoke(
        new Api.channels.UpdateUsername({
          channel,
          username: cleanUser
        })
      );
      finalUsername = '@' + cleanUser;
    }

    let botPromoted = false;
    if (adminBotUsername && String(adminBotUsername).trim()) {
      const botHandle = String(adminBotUsername).trim().replace(/^@/, '');
      const botEntity = await client.getInputEntity(botHandle);
      await client.invoke(
        new Api.channels.EditAdmin({
          channel,
          userId: botEntity,
          adminRights: new Api.ChatAdminRights({
            changeInfo: false,
            postMessages: true,
            editMessages: true,
            deleteMessages: true,
            banUsers: false,
            inviteUsers: true,
            pinMessages: true,
            addAdmins: false,
            manageCall: false,
            other: false
          }),
          rank: 'AeroChess'
        })
      );
      botPromoted = true;
    }

    return {
      ok: true,
      channelId: String(channel.id),
      title: channel.title,
      username: finalUsername,
      botPromoted
    };
  });
}

module.exports = {
  SESSION_FILE,
  readStoredSession,
  buildClientOptions,
  getMe,
  listDialogs,
  readMessages,
  sendMessage,
  createPublicChannel
};
