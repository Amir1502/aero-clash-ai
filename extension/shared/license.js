(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroLicense = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const OFFLINE_DEMO_SECRET = 'aero-offline-demo-2026';
  const OFFLINE_GRACE_MS = 72 * 60 * 60 * 1000;

  // Pure-JS UTF-8 encoder + SHA-256 + HMAC-SHA256 (works in Browser, Service Worker, Node)
  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Bytes(inputBytes) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : utf8Bytes(String(inputBytes));
    const len = bytes.length;
    const bitLen = len * 8;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach((val, idx) => outView.setUint32(idx * 4, val, false));
    return out;
  }

  function bytesToHex(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  function sha256Hex(str) {
    return bytesToHex(sha256Bytes(utf8Bytes(String(str))));
  }

  function hmacSha256Hex(key, msg) {
    let keyBytes = utf8Bytes(String(key));
    if (keyBytes.length > 64) {
      keyBytes = sha256Bytes(keyBytes);
    }
    const paddedKey = new Uint8Array(64);
    paddedKey.set(keyBytes);

    const ipad = new Uint8Array(64);
    const opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      ipad[i] = paddedKey[i] ^ 0x36;
      opad[i] = paddedKey[i] ^ 0x5c;
    }

    const msgBytes = utf8Bytes(String(msg));
    const inner = new Uint8Array(64 + msgBytes.length);
    inner.set(ipad);
    inner.set(msgBytes, 64);
    const innerHash = sha256Bytes(inner);

    const outer = new Uint8Array(64 + 32);
    outer.set(opad);
    outer.set(innerHash, 64);
    return bytesToHex(sha256Bytes(outer));
  }

  function base64UrlEncode(str) {
    const bytes = utf8Bytes(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = typeof btoa === 'function'
      ? btoa(bin)
      : Buffer.from(bytes).toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlDecode(b64u) {
    const b64 = String(b64u).replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '==='.slice((b64.length + 3) % 4);
    if (typeof atob === 'function') {
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    return Buffer.from(pad, 'base64').toString('utf8');
  }

  function signLicensePayload(payload, secret) {
    const tier = (payload.t === 'vip' ? 'VIP' : 'PRO');
    const encoded = base64UrlEncode(JSON.stringify({
      k: String(payload.k || ''),
      t: payload.t === 'vip' ? 'vip' : 'pro',
      e: Number(payload.e) || 0,
      d: Math.max(1, Number(payload.d) || 1)
    }));
    const sig = hmacSha256Hex(secret, `${tier}.${encoded}`).slice(0, 12).toUpperCase();
    return `AERO-${tier}-${encoded}-${sig}`;
  }

  function parseLicenseKey(key) {
    if (typeof key !== 'string') return { valid: false, error: 'Key must be a string' };
    const m = /^AERO-(PRO|VIP)-([A-Za-z0-9_-]+)-([0-9A-Fa-f]{12})$/.exec(key.trim());
    if (!m) return { valid: false, error: 'Неверный формат ключа (ожидается AERO-PRO-...)' };
    try {
      const jsonStr = base64UrlDecode(m[2]);
      const payload = JSON.parse(jsonStr);
      if (!payload || typeof payload.k !== 'string' || !payload.k) {
        return { valid: false, error: 'Повреждённый payload ключа' };
      }
      return {
        valid: true,
        tierTag: m[1],
        encodedPayload: m[2],
        sig: m[3].toUpperCase(),
        payload: {
          keyId: payload.k,
          tier: payload.t === 'vip' ? 'vip' : 'pro',
          expiresAt: Number(payload.e) || 0,
          maxDevices: Math.max(1, Number(payload.d) || 1)
        }
      };
    } catch (_) {
      return { valid: false, error: 'Ошибка декодирования ключа' };
    }
  }

  function verifyKeySignature(key, secret) {
    const parsed = parseLicenseKey(key);
    if (!parsed.valid) return parsed;
    const expected = hmacSha256Hex(secret, `${parsed.tierTag}.${parsed.encodedPayload}`).slice(0, 12).toUpperCase();
    if (expected !== parsed.sig) {
      return { valid: false, error: 'Неверная подпись ключа' };
    }
    return parsed;
  }

  function generateDeviceId() {
    const rnd = new Uint8Array(12);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(rnd);
    } else {
      for (let i = 0; i < rnd.length; i++) rnd[i] = Math.floor(Math.random() * 256);
    }
    return 'dev_' + bytesToHex(rnd);
  }

  function isLicenseActive(licenseState, nowMs) {
    if (!licenseState || typeof licenseState !== 'object') return false;
    if (licenseState.revoked) return false;
    const tier = licenseState.tier;
    if (tier !== 'pro' && tier !== 'vip') return false;

    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const exp = Number(licenseState.expiresAt) || 0;
    if (exp > 0 && exp * 1000 <= now) return false;

    if (licenseState.source === 'offline-demo') return true;
    const lastVerified = Number(licenseState.verifiedAt) || 0;
    if (lastVerified > 0 && (now - lastVerified) <= OFFLINE_GRACE_MS) {
      return true;
    }
    return Boolean(licenseState.active);
  }

  function enforceTierLimits(config, licenseState, nowMs) {
    const active = isLicenseActive(licenseState, nowMs);
    const tier = active ? (licenseState.tier === 'vip' ? 'vip' : 'pro') : 'free';
    const effectiveConfig = JSON.parse(JSON.stringify(config || {}));

    if (active) {
      const isVip = tier === 'vip';
      return {
        effectiveConfig,
        tier,
        isPro: true,
        isVip,
        autoplayLiveAllowed: true,
        gameReviewMaxPlies: Infinity,
        tierFeatures: {
          maxDepth: isVip ? 28 : 26,
          maxMultiPv: isVip ? 5 : 3,
          autoScanOverlay: true,
          shakeToHide: true,
          hapticCues: true,
          syzygyTablebase: isVip,
          invisibleHapticMode: isVip,
          pgnExport: isVip
        },
        locked: {}
      };
    }

    // Free tier gating
    if (effectiveConfig.engine) {
      effectiveConfig.engine.depth = Math.min(12, Number(effectiveConfig.engine.depth) || 12);
      effectiveConfig.engine.multiPv = 1;
      effectiveConfig.engine.humanizeEnabled = false;
      if (effectiveConfig.engine.searchMode === 'infinite') {
        effectiveConfig.engine.searchMode = 'hybrid';
      }
    }
    if (effectiveConfig.visuals) {
      effectiveConfig.visuals.maxArrows = 1;
      if (effectiveConfig.visuals.arrowStyle === 'neon' || effectiveConfig.visuals.arrowStyle === 'curved') {
        effectiveConfig.visuals.arrowStyle = 'classic';
      }
      effectiveConfig.visuals.showThreatArrow = false;
      effectiveConfig.visuals.tiktokMode = false;
      effectiveConfig.visuals.showMoveClassBadge = false;
      effectiveConfig.visuals.showSparkline = false;
    }
    if (effectiveConfig.assist) {
      effectiveConfig.assist.openingBook = false;
      effectiveConfig.assist.moveExplainer = false;
    }

    return {
      effectiveConfig,
      tier: 'free',
      isPro: false,
      isVip: false,
      autoplayLiveAllowed: false,
      gameReviewMaxPlies: 10,
      tierFeatures: {
        maxDepth: 12,
        maxMultiPv: 1,
        autoScanOverlay: false,
        shakeToHide: false,
        hapticCues: false,
        syzygyTablebase: false,
        invisibleHapticMode: false,
        pgnExport: false
      },
      locked: {
        depth: true,
        multiPv: true,
        humanizer: true,
        neonArrows: true,
        threatArrow: true,
        tiktokMode: true,
        moveClassBadge: true,
        sparkline: true,
        openingBook: true,
        moveExplainer: true,
        fullGameReview: true,
        autoplayLive: true
      }
    };
  }

  return {
    OFFLINE_DEMO_SECRET,
    OFFLINE_GRACE_MS,
    sha256Hex,
    hmacSha256Hex,
    signLicensePayload,
    parseLicenseKey,
    verifyKeySignature,
    generateDeviceId,
    isLicenseActive,
    enforceTierLimits
  };
});
