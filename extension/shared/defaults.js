(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroChessDefaults = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_CONFIG = {
    enabled: true,
    overlayVisible: true,
    engine: {
      searchMode: 'hybrid',
      depth: 16,
      movetimeMs: 800,
      strengthMode: 'full',
      elo: 2200,
      skillLevel: 20,
      multiPv: 3,
      hashMb: 64,
      moveOverhead: 10,
      showWdl: true,
      minDisplayDepth: 4,
      triggerMode: 'my-turn',
      sideOverride: 'auto',
      hintDelayMs: 0,
      hintJitterMs: 0,
      humanizeEnabled: false,
      humanizeCpTolerance: 45
    },
    visuals: {
      theme: 'tiktok-neon',
      arrowStyle: 'neon',
      knightLShape: true,
      arrowWidth: 14,
      arrowOpacity: 0.9,
      headScale: 1.0,
      animateArrows: true,
      maxArrows: 2,
      colors: {
        primary: '#00e676',
        secondary: '#00b0ff',
        tertiary: '#ffab00',
        threat: '#ff3d57',
        highlightFrom: '#00e676',
        highlightTo: '#00e676'
      },
      showThreatArrow: true,
      showSquareHighlights: true,
      highlightStyle: 'glow',
      showMoveBadges: true,
      showMoveClassBadge: true,
      showSparkline: true,
      tiktokMode: false,
      showEvalBar: true,
      evalBarSide: 'left',
      evalBarWidth: 22,
      showWdlBar: true,
      showHud: true,
      hudCompact: false,
      hudPosition: { x: null, y: null }
    },
    assist: {
      blunderAlert: true,
      blunderThresholdCp: 180,
      mateAlert: true,
      audioPing: false,
      moveSounds: true,
      openingBook: true,
      moveExplainer: true,
      gameReview: true,
      enableLichess: true,
      holdToPeek: false,
      holdToPeekKey: 'Shift',
      modes: {
        live: true,
        bots: true,
        puzzles: true,
        analysis: true
      }
    },
    hotkeys: {
      toggleOverlay: 'Alt+A',
      toggleEngine: 'Alt+E',
      forceAnalyze: 'Alt+R',
      toggleThreat: 'Alt+T',
      toggleHud: 'Alt+H',
      cyclePreset: 'Alt+P',
      toggleTiktokMode: 'Alt+K',
      toggleAutoplay: 'Alt+G'
    },
    autoplay: {
      enabled: false,
      mode: 'human',
      minDelayMs: 350,
      maxDelayMs: 1600,
      minDepth: 10,
      onlyWhenFocused: true,
      stopOnMouseMove: false,
      autoPromoteTo: 'engine'
    },
    stealth: {
      overlayMode: 'shadow',
      inputMode: 'os-bridge',
      inputBridgeUrl: 'http://127.0.0.1:8788',
      blockUntrustedInput: true,
      mouseMotionStyle: 'mixed',
      humanProfile: '1800',
      respectClock: true,
      longThinkChance: 0.08
    },
    license: {
      key: '',
      serverUrl: 'https://aerochess-bot.vercel.app',
      cachedState: null
    }
  };

  const PRESETS = {
    'tiktok-neon': {
      theme: 'tiktok-neon',
      arrowStyle: 'neon',
      knightLShape: true,
      arrowWidth: 15,
      arrowOpacity: 0.92,
      headScale: 1.05,
      animateArrows: true,
      maxArrows: 2,
      colors: {
        primary: '#00e676',
        secondary: '#00b0ff',
        tertiary: '#ffab00',
        threat: '#ff3d57',
        highlightFrom: '#00e676',
        highlightTo: '#00e676'
      },
      showThreatArrow: true,
      showSquareHighlights: true,
      highlightStyle: 'glow',
      showMoveBadges: true,
      showMoveClassBadge: true,
      showSparkline: true,
      showEvalBar: true,
      evalBarWidth: 22,
      showWdlBar: true
    },
    'gm-analysis': {
      theme: 'gm-analysis',
      arrowStyle: 'classic',
      knightLShape: false,
      arrowWidth: 12,
      arrowOpacity: 0.85,
      headScale: 0.95,
      animateArrows: false,
      maxArrows: 3,
      colors: {
        primary: '#22c55e',
        secondary: '#38bdf8',
        tertiary: '#eab308',
        threat: '#f43f5e',
        highlightFrom: '#38bdf8',
        highlightTo: '#22c55e'
      },
      showThreatArrow: true,
      showSquareHighlights: true,
      highlightStyle: 'fill',
      showMoveBadges: true,
      showMoveClassBadge: true,
      showSparkline: true,
      showEvalBar: true,
      evalBarWidth: 24,
      showWdlBar: true
    },
    'stealth-minimal': {
      theme: 'stealth-minimal',
      arrowStyle: 'minimal',
      knightLShape: false,
      arrowWidth: 8,
      arrowOpacity: 0.68,
      headScale: 0.85,
      animateArrows: false,
      maxArrows: 1,
      colors: {
        primary: '#a3e635',
        secondary: '#94a3b8',
        tertiary: '#64748b',
        threat: '#fb7185',
        highlightFrom: '#a3e635',
        highlightTo: '#a3e635'
      },
      showThreatArrow: false,
      showSquareHighlights: true,
      highlightStyle: 'border',
      showMoveBadges: false,
      showMoveClassBadge: false,
      showSparkline: false,
      showEvalBar: false,
      evalBarWidth: 16,
      showWdlBar: false
    }
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function clampFloat(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function pickEnum(val, allowed, fallback) {
    return allowed.includes(val) ? val : fallback;
  }

  function sanitizeHex(val, fallback) {
    return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())
      ? val.trim().toLowerCase()
      : fallback;
  }

  function sanitizeHotkey(val, fallback) {
    if (typeof val !== 'string') return fallback;
    const trimmed = val.trim();
    return trimmed.length > 0 && trimmed.length <= 32 ? trimmed : fallback;
  }

  function mergeConfig(partial) {
    const base = clone(DEFAULT_CONFIG);
    if (!partial || typeof partial !== 'object') return base;

    if (typeof partial.enabled === 'boolean') base.enabled = partial.enabled;
    if (typeof partial.overlayVisible === 'boolean') base.overlayVisible = partial.overlayVisible;

    if (partial.engine && typeof partial.engine === 'object') {
      const e = partial.engine;
      base.engine.searchMode = pickEnum(e.searchMode, ['depth', 'movetime', 'hybrid', 'infinite'], base.engine.searchMode);
      base.engine.depth = clampInt(e.depth, 1, 28, base.engine.depth);
      base.engine.movetimeMs = clampInt(e.movetimeMs, 50, 10000, base.engine.movetimeMs);
      base.engine.strengthMode = pickEnum(e.strengthMode, ['full', 'elo', 'skill'], base.engine.strengthMode);
      base.engine.elo = clampInt(e.elo, 1320, 3190, base.engine.elo);
      base.engine.skillLevel = clampInt(e.skillLevel, 0, 20, base.engine.skillLevel);
      base.engine.multiPv = clampInt(e.multiPv, 1, 5, base.engine.multiPv);
      base.engine.hashMb = pickEnum(Number(e.hashMb), [16, 32, 64, 128, 256], base.engine.hashMb);
      base.engine.moveOverhead = clampInt(e.moveOverhead, 0, 500, base.engine.moveOverhead);
      if (typeof e.showWdl === 'boolean') base.engine.showWdl = e.showWdl;
      base.engine.minDisplayDepth = clampInt(e.minDisplayDepth, 1, 14, base.engine.minDisplayDepth);
      base.engine.triggerMode = pickEnum(e.triggerMode, ['my-turn', 'both-turns', 'manual'], base.engine.triggerMode);
      base.engine.sideOverride = pickEnum(e.sideOverride, ['auto', 'w', 'b'], base.engine.sideOverride);
      base.engine.hintDelayMs = clampInt(e.hintDelayMs, 0, 3000, base.engine.hintDelayMs);
      base.engine.hintJitterMs = clampInt(e.hintJitterMs, 0, 1000, base.engine.hintJitterMs);
      if (typeof e.humanizeEnabled === 'boolean') base.engine.humanizeEnabled = e.humanizeEnabled;
      base.engine.humanizeCpTolerance = clampInt(e.humanizeCpTolerance, 0, 200, base.engine.humanizeCpTolerance);
    }

    if (partial.visuals && typeof partial.visuals === 'object') {
      const v = partial.visuals;
      base.visuals.theme = pickEnum(v.theme, ['tiktok-neon', 'gm-analysis', 'stealth-minimal', 'custom'], base.visuals.theme);
      base.visuals.arrowStyle = pickEnum(v.arrowStyle, ['neon', 'classic', 'minimal', 'curved'], base.visuals.arrowStyle);
      if (typeof v.knightLShape === 'boolean') base.visuals.knightLShape = v.knightLShape;
      base.visuals.arrowWidth = clampInt(v.arrowWidth, 4, 24, base.visuals.arrowWidth);
      base.visuals.arrowOpacity = clampFloat(v.arrowOpacity, 0.15, 1.0, base.visuals.arrowOpacity);
      base.visuals.headScale = clampFloat(v.headScale, 0.6, 1.6, base.visuals.headScale);
      if (typeof v.animateArrows === 'boolean') base.visuals.animateArrows = v.animateArrows;
      base.visuals.maxArrows = clampInt(v.maxArrows, 1, 5, base.visuals.maxArrows);

      if (v.colors && typeof v.colors === 'object') {
        base.visuals.colors.primary = sanitizeHex(v.colors.primary, base.visuals.colors.primary);
        base.visuals.colors.secondary = sanitizeHex(v.colors.secondary, base.visuals.colors.secondary);
        base.visuals.colors.tertiary = sanitizeHex(v.colors.tertiary, base.visuals.colors.tertiary);
        base.visuals.colors.threat = sanitizeHex(v.colors.threat, base.visuals.colors.threat);
        base.visuals.colors.highlightFrom = sanitizeHex(v.colors.highlightFrom, base.visuals.colors.highlightFrom);
        base.visuals.colors.highlightTo = sanitizeHex(v.colors.highlightTo, base.visuals.colors.highlightTo);
      }

      if (typeof v.showThreatArrow === 'boolean') base.visuals.showThreatArrow = v.showThreatArrow;
      if (typeof v.showSquareHighlights === 'boolean') base.visuals.showSquareHighlights = v.showSquareHighlights;
      base.visuals.highlightStyle = pickEnum(v.highlightStyle, ['glow', 'fill', 'border'], base.visuals.highlightStyle);
      if (typeof v.showMoveBadges === 'boolean') base.visuals.showMoveBadges = v.showMoveBadges;
      if (typeof v.showMoveClassBadge === 'boolean') base.visuals.showMoveClassBadge = v.showMoveClassBadge;
      if (typeof v.showSparkline === 'boolean') base.visuals.showSparkline = v.showSparkline;
      if (typeof v.tiktokMode === 'boolean') base.visuals.tiktokMode = v.tiktokMode;
      if (typeof v.showEvalBar === 'boolean') base.visuals.showEvalBar = v.showEvalBar;
      base.visuals.evalBarSide = pickEnum(v.evalBarSide, ['left', 'right'], base.visuals.evalBarSide);
      base.visuals.evalBarWidth = clampInt(v.evalBarWidth, 14, 36, base.visuals.evalBarWidth);
      if (typeof v.showWdlBar === 'boolean') base.visuals.showWdlBar = v.showWdlBar;
      if (typeof v.showHud === 'boolean') base.visuals.showHud = v.showHud;
      if (typeof v.hudCompact === 'boolean') base.visuals.hudCompact = v.hudCompact;
      if (v.hudPosition && typeof v.hudPosition === 'object') {
        base.visuals.hudPosition = {
          x: typeof v.hudPosition.x === 'number' && Number.isFinite(v.hudPosition.x) ? Math.round(v.hudPosition.x) : null,
          y: typeof v.hudPosition.y === 'number' && Number.isFinite(v.hudPosition.y) ? Math.round(v.hudPosition.y) : null
        };
      }
    }

    if (partial.assist && typeof partial.assist === 'object') {
      const a = partial.assist;
      if (typeof a.blunderAlert === 'boolean') base.assist.blunderAlert = a.blunderAlert;
      base.assist.blunderThresholdCp = clampInt(a.blunderThresholdCp, 50, 500, base.assist.blunderThresholdCp);
      if (typeof a.mateAlert === 'boolean') base.assist.mateAlert = a.mateAlert;
      if (typeof a.audioPing === 'boolean') base.assist.audioPing = a.audioPing;
      if (typeof a.moveSounds === 'boolean') base.assist.moveSounds = a.moveSounds;
      if (typeof a.openingBook === 'boolean') base.assist.openingBook = a.openingBook;
      if (typeof a.moveExplainer === 'boolean') base.assist.moveExplainer = a.moveExplainer;
      if (typeof a.gameReview === 'boolean') base.assist.gameReview = a.gameReview;
      if (typeof a.enableLichess === 'boolean') base.assist.enableLichess = a.enableLichess;
      if (typeof a.holdToPeek === 'boolean') base.assist.holdToPeek = a.holdToPeek;
      base.assist.holdToPeekKey = pickEnum(a.holdToPeekKey, ['Shift', 'Alt', 'Control'], base.assist.holdToPeekKey);
      if (a.modes && typeof a.modes === 'object') {
        if (typeof a.modes.live === 'boolean') base.assist.modes.live = a.modes.live;
        if (typeof a.modes.bots === 'boolean') base.assist.modes.bots = a.modes.bots;
        if (typeof a.modes.puzzles === 'boolean') base.assist.modes.puzzles = a.modes.puzzles;
        if (typeof a.modes.analysis === 'boolean') base.assist.modes.analysis = a.modes.analysis;
      }
    }

    if (partial.hotkeys && typeof partial.hotkeys === 'object') {
      const h = partial.hotkeys;
      base.hotkeys.toggleOverlay = sanitizeHotkey(h.toggleOverlay, base.hotkeys.toggleOverlay);
      base.hotkeys.toggleEngine = sanitizeHotkey(h.toggleEngine, base.hotkeys.toggleEngine);
      base.hotkeys.forceAnalyze = sanitizeHotkey(h.forceAnalyze, base.hotkeys.forceAnalyze);
      base.hotkeys.toggleThreat = sanitizeHotkey(h.toggleThreat, base.hotkeys.toggleThreat);
      base.hotkeys.toggleHud = sanitizeHotkey(h.toggleHud, base.hotkeys.toggleHud);
      base.hotkeys.cyclePreset = sanitizeHotkey(h.cyclePreset, base.hotkeys.cyclePreset);
      base.hotkeys.toggleTiktokMode = sanitizeHotkey(h.toggleTiktokMode, base.hotkeys.toggleTiktokMode);
      base.hotkeys.toggleAutoplay = sanitizeHotkey(h.toggleAutoplay, base.hotkeys.toggleAutoplay);
    }

    if (partial.autoplay && typeof partial.autoplay === 'object') {
      const ap = partial.autoplay;
      if (typeof ap.enabled === 'boolean') base.autoplay.enabled = ap.enabled;
      base.autoplay.mode = pickEnum(ap.mode, ['instant', 'human', 'smart'], base.autoplay.mode);
      base.autoplay.minDelayMs = clampInt(ap.minDelayMs, 50, 5000, base.autoplay.minDelayMs);
      base.autoplay.maxDelayMs = clampInt(ap.maxDelayMs, 100, 10000, base.autoplay.maxDelayMs);
      if (base.autoplay.maxDelayMs < base.autoplay.minDelayMs) {
        base.autoplay.maxDelayMs = base.autoplay.minDelayMs;
      }
      base.autoplay.minDepth = clampInt(ap.minDepth, 4, 24, base.autoplay.minDepth);
      if (typeof ap.onlyWhenFocused === 'boolean') base.autoplay.onlyWhenFocused = ap.onlyWhenFocused;
      if (typeof ap.stopOnMouseMove === 'boolean') base.autoplay.stopOnMouseMove = ap.stopOnMouseMove;
      base.autoplay.autoPromoteTo = pickEnum(ap.autoPromoteTo, ['engine', 'q'], base.autoplay.autoPromoteTo);
    }

    if (partial.stealth && typeof partial.stealth === 'object') {
      const st = partial.stealth;
      base.stealth.overlayMode = pickEnum(st.overlayMode, ['sidepanel-only', 'shadow'], base.stealth.overlayMode);
      base.stealth.inputMode = pickEnum(st.inputMode, ['os-bridge', 'synthetic-bots-only'], base.stealth.inputMode);
      if (typeof st.inputBridgeUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(st.inputBridgeUrl.trim())) {
        base.stealth.inputBridgeUrl = st.inputBridgeUrl.trim().replace(/\/+$/, '');
      }
      if (typeof st.blockUntrustedInput === 'boolean') base.stealth.blockUntrustedInput = st.blockUntrustedInput;
      base.stealth.mouseMotionStyle = pickEnum(st.mouseMotionStyle, ['drag', 'click', 'mixed'], base.stealth.mouseMotionStyle);
      base.stealth.humanProfile = pickEnum(st.humanProfile, ['200', '400', '600', '800', '1200', '1500', '1800', '2100', '2400', 'max'], base.stealth.humanProfile);
      if (typeof st.respectClock === 'boolean') base.stealth.respectClock = st.respectClock;
      base.stealth.longThinkChance = clampFloat(st.longThinkChance, 0, 0.25, base.stealth.longThinkChance);
    }

    if (partial.license && typeof partial.license === 'object') {
      const l = partial.license;
      if (typeof l.key === 'string') base.license.key = l.key.trim();
      if (typeof l.serverUrl === 'string' && /^https?:\/\/.+/.test(l.serverUrl.trim())) {
        base.license.serverUrl = l.serverUrl.trim().replace(/\/+$/, '');
      }
      if (l.cachedState && typeof l.cachedState === 'object') {
        base.license.cachedState = clone(l.cachedState);
      }
    }

    return base;
  }

  function applyPreset(config, presetName) {
    const preset = PRESETS[presetName];
    if (!preset) return mergeConfig(config);
    const merged = mergeConfig(config);
    merged.visuals = Object.assign({}, merged.visuals, clone(preset));
    return mergeConfig(merged);
  }

  return {
    DEFAULT_CONFIG,
    PRESETS,
    mergeConfig,
    applyPreset,
    clone
  };
});
