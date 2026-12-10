'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const License = require('../extension/shared/license.js');

const DEFAULT_SELECTORS = {
  version: 2,
  chesscom: {
    board: 'wc-chess-board, chess-board'
  },
  lichess: {
    board: 'cg-board'
  }
};

class LicenseStore {
  constructor(dataDir, secret, options) {
    const defaultDir = process.env.VERCEL ? path.join(os.tmpdir(), 'aerochess-data') : path.join(__dirname, 'data');
    this.dataDir = dataDir || defaultDir;
    this.secret = secret || License.OFFLINE_DEMO_SECRET;
    this.statelessFallback = Boolean(options && options.statelessFallback);
    this.licensesPath = path.join(this.dataDir, 'licenses.json');
    this.selectorsPath = path.join(this.dataDir, 'selectors.json');
    this.db = { keys: {}, trialsByTg: {} };
    this._load();
  }

  _load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.licensesPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.licensesPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.db.keys = parsed.keys || {};
          this.db.trialsByTg = parsed.trialsByTg || {};
        }
      } catch (_) {}
    }
    if (!fs.existsSync(this.selectorsPath)) {
      fs.writeFileSync(this.selectorsPath, JSON.stringify(DEFAULT_SELECTORS, null, 2));
    }
  }

  _save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.licensesPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    fs.renameSync(tmp, this.licensesPath);
  }

  getSelectors() {
    try {
      if (fs.existsSync(this.selectorsPath)) {
        return JSON.parse(fs.readFileSync(this.selectorsPath, 'utf8'));
      }
    } catch (_) {}
    return DEFAULT_SELECTORS;
  }

  createKey(opts) {
    const {
      tier = 'pro',
      days = 30,
      maxDevices = 2,
      note = '',
      telegramUserId = null,
      secretOverride = null
    } = opts || {};

    const keyId = crypto.randomBytes(6).toString('hex');
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = Number(days) > 0 ? nowSec + Math.round(Number(days) * 86400) : 0;
    const normTier = tier === 'vip' ? 'vip' : 'pro';
    const devicesLimit = Math.max(1, Number(maxDevices) || 1);

    const key = License.signLicensePayload(
      { k: keyId, t: normTier, e: expiresAt, d: devicesLimit },
      secretOverride || this.secret
    );

    const record = {
      key,
      keyId,
      tier: normTier,
      createdAt: nowSec,
      expiresAt,
      maxDevices: devicesLimit,
      devices: [],
      revoked: false,
      telegramUserId: telegramUserId ? String(telegramUserId) : null,
      note: String(note || '')
    };

    if (!secretOverride) {
      this.db.keys[key] = record;
      if (telegramUserId && note === 'trial-24h') {
        this.db.trialsByTg[String(telegramUserId)] = nowSec;
      }
      this._save();
    }
    return record;
  }

  hasClaimedTrial(telegramUserId) {
    return Boolean(this.db.trialsByTg[String(telegramUserId)]);
  }

  getKeysByTelegramUser(telegramUserId) {
    const id = String(telegramUserId);
    return Object.values(this.db.keys).filter((r) => r.telegramUserId === id);
  }

  activateKey(key, deviceId) {
    const dev = String(deviceId || '').trim();
    if (!dev) return { ok: false, error: 'deviceId required' };

    const rec = this.db.keys[key];
    if (!rec) {
      if (this.statelessFallback) {
        return this._verifyStateless(key);
      }
      return { ok: false, error: 'Ключ не найден' };
    }
    if (rec.revoked) return { ok: false, error: 'Ключ отозван', revoked: true };

    const nowSec = Math.floor(Date.now() / 1000);
    if (rec.expiresAt > 0 && rec.expiresAt <= nowSec) {
      return { ok: false, error: 'Срок действия ключа истёк' };
    }

    if (!rec.devices.includes(dev)) {
      if (rec.devices.length >= rec.maxDevices) {
        return { ok: false, error: `Превышен лимит устройств (${rec.maxDevices})` };
      }
      rec.devices.push(dev);
      this._save();
    }

    return {
      ok: true,
      active: true,
      tier: rec.tier,
      expiresAt: rec.expiresAt,
      maxDevices: rec.maxDevices,
      devicesUsed: rec.devices.length
    };
  }

  verifyKey(key, deviceId) {
    const dev = String(deviceId || '').trim();
    const rec = this.db.keys[key];
    if (!rec) {
      if (this.statelessFallback) {
        return this._verifyStateless(key);
      }
      return { ok: false, active: false, error: 'Ключ не найден' };
    }
    if (rec.revoked) return { ok: false, active: false, revoked: true, error: 'Ключ отозван' };

    const nowSec = Math.floor(Date.now() / 1000);
    if (rec.expiresAt > 0 && rec.expiresAt <= nowSec) {
      return { ok: false, active: false, error: 'Срок действия ключа истёк' };
    }
    if (dev && rec.devices.length > 0 && !rec.devices.includes(dev)) {
      return { ok: false, active: false, error: 'Устройство не привязано к ключу' };
    }

    return {
      ok: true,
      active: true,
      tier: rec.tier,
      expiresAt: rec.expiresAt,
      devicesUsed: rec.devices.length,
      maxDevices: rec.maxDevices
    };
  }

  _verifyStateless(key) {
    const check = License.verifyKeySignature(key, this.secret);
    if (!check.valid) {
      return { ok: false, active: false, error: check.error || 'Ключ не найден' };
    }
    const p = check.payload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (p.expiresAt > 0 && p.expiresAt <= nowSec) {
      return { ok: false, active: false, error: 'Срок действия ключа истёк' };
    }
    return {
      ok: true,
      active: true,
      tier: p.tier,
      expiresAt: p.expiresAt,
      maxDevices: p.maxDevices,
      stateless: true
    };
  }

  revokeKey(key) {
    const rec = this.db.keys[key];
    if (!rec) return { ok: false, error: 'Ключ не найден' };
    rec.revoked = true;
    this._save();
    return { ok: true, key };
  }

  getStats() {
    const all = Object.values(this.db.keys);
    const nowSec = Math.floor(Date.now() / 1000);
    const active = all.filter((r) => !r.revoked && (r.expiresAt === 0 || r.expiresAt > nowSec));
    const activations = all.reduce((sum, r) => sum + r.devices.length, 0);
    return {
      totalKeys: all.length,
      activeKeys: active.length,
      revokedKeys: all.filter((r) => r.revoked).length,
      totalDeviceActivations: activations,
      trialsIssued: Object.keys(this.db.trialsByTg).length
    };
  }
}

module.exports = { LicenseStore, DEFAULT_SELECTORS };
