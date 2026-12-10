'use strict';

importScripts('../shared/defaults.js', '../shared/license.js');

const { DEFAULT_CONFIG, mergeConfig } = globalThis.AeroChessDefaults;
const License = globalThis.AeroLicense;

const OFFSCREEN_URL = 'offscreen/offscreen.html';
let offscreenPromise = null;
let lastEngineStatus = {
  state: 'BOOTING',
  engineName: 'Stockfish 19',
  supportedOptions: [],
  logs: [],
  error: null
};
let lastEngineUpdate = null;
let lastTabState = null;
let activeSearchTabId = null;

const tabPorts = new Map();
const popupPorts = new Set();
const sidepanelPorts = new Set();

async function ensureDeviceId() {
  const res = await chrome.storage.local.get('deviceId');
  if (res && res.deviceId) return res.deviceId;
  const id = License.generateDeviceId();
  await chrome.storage.local.set({ deviceId: id });
  return id;
}

async function fetchRemoteSelectors(serverUrl) {
  try {
    const base = (serverUrl || DEFAULT_CONFIG.license.serverUrl).replace(/\/+$/, '');
    const resp = await fetch(`${base}/api/selectors`, { method: 'GET' });
    if (!resp.ok) return;
    const data = await resp.json();
    if (data && data.selectors) {
      await chrome.storage.local.set({ remoteSelectors: data.selectors });
    }
  } catch (_) {}
}

async function activateLicense(key, serverUrl) {
  const trimmed = String(key || '').trim();
  const base = (serverUrl || DEFAULT_CONFIG.license.serverUrl).replace(/\/+$/, '');
  const deviceId = await ensureDeviceId();

  try {
    const resp = await fetch(`${base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: trimmed, deviceId })
    });
    const data = await resp.json();
    if (resp.ok && data && data.ok) {
      const state = {
        key: trimmed,
        tier: data.tier || 'pro',
        expiresAt: data.expiresAt || 0,
        revoked: false,
        active: true,
        source: 'online',
        verifiedAt: Date.now()
      };
      await chrome.storage.local.set({ licenseState: state });
      return { ok: true, state };
    }
    return { ok: false, error: (data && data.error) || `Ошибка сервера (${resp.status})` };
  } catch (_) {
    const offlineCheck = License.verifyKeySignature(trimmed, License.OFFLINE_DEMO_SECRET);
    if (offlineCheck.valid) {
      const p = offlineCheck.payload;
      if (p.expiresAt > 0 && p.expiresAt * 1000 <= Date.now()) {
        return { ok: false, error: 'Срок действия ключа истёк' };
      }
      const state = {
        key: trimmed,
        tier: p.tier,
        expiresAt: p.expiresAt,
        revoked: false,
        active: true,
        source: 'offline-demo',
        verifiedAt: Date.now()
      };
      await chrome.storage.local.set({ licenseState: state });
      return { ok: true, state };
    }
    return { ok: false, error: 'Сервер лицензий недоступен' };
  }
}

async function verifyStoredLicense(serverUrl) {
  const res = await chrome.storage.local.get(['licenseState', 'config']);
  const state = res && res.licenseState;
  const cfg = mergeConfig(res && res.config ? res.config : DEFAULT_CONFIG);
  const key = (state && state.key) || cfg.license.key;
  if (!key) return { ok: false, error: 'Ключ не задан' };

  const base = (serverUrl || cfg.license.serverUrl).replace(/\/+$/, '');
  const deviceId = await ensureDeviceId();

  try {
    const resp = await fetch(`${base}/api/license/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, deviceId })
    });
    const data = await resp.json();
    if (resp.ok && data && data.ok && data.active) {
      const nextState = {
        key,
        tier: data.tier || 'pro',
        expiresAt: data.expiresAt || 0,
        revoked: false,
        active: true,
        source: 'online',
        verifiedAt: Date.now()
      };
      await chrome.storage.local.set({ licenseState: nextState });
      return { ok: true, state: nextState };
    }
    const revokedState = {
      key,
      tier: 'free',
      expiresAt: 0,
      revoked: Boolean(data && data.revoked),
      active: false,
      source: 'online',
      verifiedAt: Date.now()
    };
    await chrome.storage.local.set({ licenseState: revokedState });
    return { ok: false, error: (data && data.error) || 'Лицензия неактивна', state: revokedState };
  } catch (_) {
    if (state && License.isLicenseActive(state)) {
      return { ok: true, state, cached: true };
    }
    return { ok: false, error: 'Сервер лицензий недоступен' };
  }
}

async function callOsBridge(bridgeUrl, endpoint, payload) {
  const base = (bridgeUrl || DEFAULT_CONFIG.stealth.inputBridgeUrl).replace(/\/+$/, '');
  try {
    const resp = await fetch(`${base}${endpoint}`, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined
    });
    const data = await resp.json();
    return data;
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'OS Bridge unreachable' };
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get('config');
  if (!existing || !existing.config) {
    await chrome.storage.local.set({ config: mergeConfig(DEFAULT_CONFIG) });
  }
  await ensureDeviceId();
  fetchRemoteSelectors();
});

chrome.runtime.onStartup.addListener(async () => {
  const res = await chrome.storage.local.get('config');
  const cfg = mergeConfig(res && res.config ? res.config : DEFAULT_CONFIG);
  fetchRemoteSelectors(cfg.license.serverUrl);
  verifyStoredLicense(cfg.license.serverUrl);
});

async function hasOffscreenDocument() {
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreen() {
  if (await hasOffscreenDocument()) return;
  if (!offscreenPromise) {
    offscreenPromise = (async () => {
      try {
        if (!(await hasOffscreenDocument())) {
          await chrome.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: ['WORKERS'],
            justification: 'Run local Stockfish 19 WASM chess engine inside a persistent Web Worker.'
          });
        }
      } finally {
        offscreenPromise = null;
      }
    })();
  }
  await offscreenPromise;
}

async function sendToOffscreen(payload) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ ...payload, target: 'offscreen' });
}

function broadcastSet(portSet, msg) {
  for (const port of portSet) {
    try {
      port.postMessage(msg);
    } catch (_) {
      portSet.delete(port);
    }
  }
}

function sendToTab(tabId, msg) {
  if (tabId == null) return;
  const port = tabPorts.get(tabId);
  if (port) {
    try {
      port.postMessage(msg);
    } catch (_) {
      tabPorts.delete(tabId);
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'ENGINE_UPDATE') {
    lastEngineUpdate = msg.update;
    if (msg.update && msg.update.tabId != null) {
      sendToTab(msg.update.tabId, { type: 'ENGINE_UPDATE', update: msg.update });
    } else {
      for (const tabId of tabPorts.keys()) {
        sendToTab(tabId, { type: 'ENGINE_UPDATE', update: msg.update });
      }
    }
    broadcastSet(popupPorts, { type: 'ENGINE_UPDATE', update: msg.update });
    return false;
  }

  if (msg.type === 'ENGINE_STATUS') {
    lastEngineStatus = msg.status;
    for (const tabId of tabPorts.keys()) {
      sendToTab(tabId, { type: 'ENGINE_STATUS', status: msg.status });
    }
    broadcastSet(popupPorts, { type: 'ENGINE_STATUS', status: msg.status });
    broadcastSet(sidepanelPorts, { type: 'ENGINE_STATUS', status: msg.status });
    return false;
  }

  if (msg.type === 'POPUP_COMMAND') {
    (async () => {
      try {
        if (msg.command === 'GET_DIAGNOSTICS') {
          await ensureOffscreen();
          const res = await sendToOffscreen({ type: 'ENGINE_GET_STATUS' });
          if (res && res.status) lastEngineStatus = res.status;
          sendResponse({ ok: true, status: lastEngineStatus, lastUpdate: lastEngineUpdate });
          return;
        }
        if (msg.command === 'CLEAR_HASH') {
          await sendToOffscreen({ type: 'ENGINE_CLEAR_HASH' });
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'RESTART_ENGINE') {
          await sendToOffscreen({ type: 'ENGINE_RESTART' });
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'STOP_ENGINE') {
          await sendToOffscreen({ type: 'ENGINE_STOP' });
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'LICENSE_ACTIVATE') {
          const result = await activateLicense(msg.key, msg.serverUrl);
          sendResponse(result);
          return;
        }
        if (msg.command === 'LICENSE_VERIFY') {
          const result = await verifyStoredLicense(msg.serverUrl);
          sendResponse(result);
          return;
        }
        if (msg.command === 'LICENSE_DEACTIVATE') {
          await chrome.storage.local.remove('licenseState');
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'OPEN_REVIEW') {
          const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tabs && tabs[0] && tabs[0].id != null) {
            await chrome.tabs.sendMessage(tabs[0].id, { type: 'OPEN_REVIEW' }).catch(() => {});
          }
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'OPEN_SIDEPANEL') {
          if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tabs && tabs[0] && tabs[0].windowId != null) {
              await chrome.sidePanel.open({ windowId: tabs[0].windowId });
            }
          }
          sendResponse({ ok: true });
          return;
        }
        if (msg.command === 'OS_INPUT_HEALTH') {
          const res = await callOsBridge(msg.bridgeUrl, '/health', null);
          sendResponse(res);
          return;
        }
        if (msg.command === 'OS_INPUT_MOVE') {
          const res = await callOsBridge(msg.bridgeUrl, '/input/move', msg.payload);
          sendResponse(res);
          return;
        }
        sendResponse({ ok: false, error: 'Unknown command' });
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    })();
    return true;
  }

  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'aerochess-popup') {
    popupPorts.add(port);
    port.postMessage({ type: 'ENGINE_STATUS', status: lastEngineStatus });
    if (lastEngineUpdate) {
      port.postMessage({ type: 'ENGINE_UPDATE', update: lastEngineUpdate });
    }
    port.onDisconnect.addListener(() => popupPorts.delete(port));
    return;
  }

  if (port.name === 'aerochess-sidepanel') {
    sidepanelPorts.add(port);
    port.postMessage({ type: 'ENGINE_STATUS', status: lastEngineStatus });
    if (lastTabState) {
      port.postMessage({ type: 'TAB_STATE', state: lastTabState });
    }
    port.onDisconnect.addListener(() => sidepanelPorts.delete(port));
    return;
  }

  if (port.name === 'aerochess-content') {
    const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
    if (tabId != null) {
      tabPorts.set(tabId, port);
    }

    ensureOffscreen()
      .then(() => sendToOffscreen({ type: 'ENGINE_GET_STATUS' }))
      .then((res) => {
        if (res && res.status) {
          lastEngineStatus = res.status;
          try {
            port.postMessage({ type: 'ENGINE_STATUS', status: res.status });
          } catch (_) {}
        }
      })
      .catch(() => {});

    port.onMessage.addListener(async (msg) => {
      if (!msg) return;
      if (msg.type === 'TAB_STATE') {
        lastTabState = msg.state;
        broadcastSet(sidepanelPorts, { type: 'TAB_STATE', state: msg.state });
      } else if (msg.type === 'ANALYZE') {
        activeSearchTabId = tabId;
        try {
          await sendToOffscreen({
            type: 'ENGINE_ANALYZE',
            fen: msg.fen,
            engineConfig: msg.engineConfig,
            tabId
          });
        } catch (err) {
          sendToTab(tabId, {
            type: 'ENGINE_STATUS',
            status: { ...lastEngineStatus, state: 'ERROR', error: String(err) }
          });
        }
      } else if (msg.type === 'STOP') {
        try {
          await sendToOffscreen({ type: 'ENGINE_STOP' });
        } catch (_) {}
      } else if (msg.type === 'CLEAR_HASH') {
        try {
          await sendToOffscreen({ type: 'ENGINE_CLEAR_HASH' });
        } catch (_) {}
      }
    });

    port.onDisconnect.addListener(() => {
      if (tabId != null && tabPorts.get(tabId) === port) {
        tabPorts.delete(tabId);
        if (activeSearchTabId === tabId) {
          activeSearchTabId = null;
          sendToOffscreen({ type: 'ENGINE_STOP' }).catch(() => {});
        }
      }
    });
  }
});
