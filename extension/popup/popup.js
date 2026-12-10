(function () {
  'use strict';

  const { DEFAULT_CONFIG, mergeConfig, applyPreset } = globalThis.AeroChessDefaults;
  const License = globalThis.AeroLicense;

  let config = mergeConfig(DEFAULT_CONFIG);
  let licenseState = null;
  let saveTimer = null;
  let popupPort = null;
  let lastDiag = null;

  const $ = (id) => document.getElementById(id);

  function queueSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      chrome.storage.local.set({ config }).catch(() => {});
    }, 60);
  }

  function syncLicenseUi() {
    const active = License.isLicenseActive(licenseState);
    const pill = $('planPill');
    const tier = active ? (licenseState.tier === 'vip' ? 'VIP' : 'PRO') : 'FREE';
    pill.textContent = tier;
    pill.classList.toggle('pro', active);

    document.querySelectorAll('.pro-tag').forEach((tag) => {
      tag.classList.toggle('hidden', active);
    });

    if (active) {
      const expText = licenseState.expiresAt
        ? `до ${new Date(licenseState.expiresAt * 1000).toLocaleDateString('ru-RU')}`
        : 'бессрочно';
      const src = licenseState.source === 'offline-demo' ? 'offline-demo' : 'online';
      $('licenseBox').textContent = `Тариф: ${tier} (${expText}, ${src})`;
    } else {
      $('licenseBox').textContent =
        'Тариф: Free (глубина до 12, 1 стрелка, автоход в ботах/анализе, разбор до 10 полуходов).';
    }
  }

  function syncUiFromConfig() {
    $('enabled').checked = config.enabled;
    $('autoplayTop').checked = config.autoplay.enabled;
    $('overlayVisible').checked = config.overlayVisible;

    // Engine
    const e = config.engine;
    $('searchMode').value = e.searchMode;
    $('depth').value = e.depth;
    $('depthVal').textContent = e.depth;
    $('movetimeMs').value = e.movetimeMs;
    $('movetimeMsVal').textContent = `${e.movetimeMs} ms`;
    $('minDisplayDepth').value = e.minDisplayDepth;
    $('minDisplayDepthVal').textContent = e.minDisplayDepth;

    $('strengthMode').value = e.strengthMode;
    $('elo').value = e.elo;
    $('eloVal').textContent = e.elo;
    $('skillLevel').value = e.skillLevel;
    $('skillLevelVal').textContent = e.skillLevel;
    $('eloRow').style.display = e.strengthMode === 'elo' ? 'flex' : 'none';
    $('skillRow').style.display = e.strengthMode === 'skill' ? 'flex' : 'none';

    $('humanizeEnabled').checked = e.humanizeEnabled;
    $('humanizeCpTolerance').value = e.humanizeCpTolerance;
    $('humanizeCpToleranceVal').textContent = e.humanizeCpTolerance;
    $('humanizeTolRow').style.display = e.humanizeEnabled ? 'flex' : 'none';

    $('triggerMode').value = e.triggerMode;
    $('sideOverride').value = e.sideOverride;
    $('multiPv').value = e.multiPv;
    $('multiPvVal').textContent = e.multiPv;
    $('hashMb').value = String(e.hashMb);
    $('moveOverhead').value = e.moveOverhead;
    $('moveOverheadVal').textContent = `${e.moveOverhead} ms`;
    $('hintDelayMs').value = e.hintDelayMs;
    $('hintDelayMsVal').textContent = `${e.hintDelayMs} ms`;
    $('hintJitterMs').value = e.hintJitterMs;
    $('hintJitterMsVal').textContent = `${e.hintJitterMs} ms`;
    $('showWdl').checked = e.showWdl;

    // Autoplay
    const ap = config.autoplay;
    $('autoplayEnabled').checked = ap.enabled;
    $('autoplayMode').value = ap.mode;
    $('autoplayMinDelayMs').value = ap.minDelayMs;
    $('autoplayMinDelayMsVal').textContent = `${ap.minDelayMs} ms`;
    $('autoplayMaxDelayMs').value = ap.maxDelayMs;
    $('autoplayMaxDelayMsVal').textContent = `${ap.maxDelayMs} ms`;
    $('autoplayMinDepth').value = ap.minDepth;
    $('autoplayMinDepthVal').textContent = ap.minDepth;
    $('autoPromoteTo').value = ap.autoPromoteTo;
    $('onlyWhenFocused').checked = ap.onlyWhenFocused;
    $('stopOnMouseMove').checked = ap.stopOnMouseMove;

    // Stealth
    const st = config.stealth;
    $('overlayMode').value = st.overlayMode;
    $('humanProfile').value = st.humanProfile;
    $('inputMode').value = st.inputMode;
    $('mouseMotionStyle').value = st.mouseMotionStyle;
    $('blockUntrustedInput').checked = st.blockUntrustedInput;
    $('respectClock').checked = st.respectClock;

    // Visuals
    const v = config.visuals;
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === v.theme);
    });
    $('tiktokMode').checked = v.tiktokMode;
    $('showMoveClassBadge').checked = v.showMoveClassBadge;
    $('showSparkline').checked = v.showSparkline;
    $('arrowStyle').value = v.arrowStyle;
    $('maxArrows').value = v.maxArrows;
    $('maxArrowsVal').textContent = v.maxArrows;
    $('arrowWidth').value = v.arrowWidth;
    $('arrowWidthVal').textContent = v.arrowWidth;
    $('arrowOpacity').value = v.arrowOpacity;
    $('arrowOpacityVal').textContent = `${Math.round(v.arrowOpacity * 100)}%`;
    $('headScale').value = v.headScale;
    $('headScaleVal').textContent = `${v.headScale.toFixed(2)}x`;
    $('knightLShape').checked = v.knightLShape;
    $('animateArrows').checked = v.animateArrows;
    $('showThreatArrow').checked = v.showThreatArrow;
    $('showMoveBadges').checked = v.showMoveBadges;
    $('showSquareHighlights').checked = v.showSquareHighlights;
    $('highlightStyle').value = v.highlightStyle;

    $('colorPrimary').value = v.colors.primary;
    $('colorSecondary').value = v.colors.secondary;
    $('colorTertiary').value = v.colors.tertiary;
    $('colorThreat').value = v.colors.threat;
    $('colorFrom').value = v.colors.highlightFrom;
    $('colorTo').value = v.colors.highlightTo;

    $('showEvalBar').checked = v.showEvalBar;
    $('evalBarSide').value = v.evalBarSide;
    $('evalBarWidth').value = v.evalBarWidth;
    $('evalBarWidthVal').textContent = `${v.evalBarWidth} px`;
    $('showWdlBar').checked = v.showWdlBar;
    $('showHud').checked = v.showHud;
    $('hudCompact').checked = v.hudCompact;

    // Assist
    const a = config.assist;
    $('enableLichess').checked = a.enableLichess;
    $('modeLive').checked = a.modes.live;
    $('modeBots').checked = a.modes.bots;
    $('modePuzzles').checked = a.modes.puzzles;
    $('modeAnalysis').checked = a.modes.analysis;
    $('openingBook').checked = a.openingBook;
    $('moveExplainer').checked = a.moveExplainer;
    $('moveSounds').checked = a.moveSounds;
    $('blunderAlert').checked = a.blunderAlert;
    $('blunderThresholdCp').value = a.blunderThresholdCp;
    $('blunderThresholdCpVal').textContent = `${a.blunderThresholdCp} cp`;
    $('mateAlert').checked = a.mateAlert;
    $('audioPing').checked = a.audioPing;
    $('holdToPeek').checked = a.holdToPeek;
    $('holdToPeekKey').value = a.holdToPeekKey;

    // Pro & Hotkeys
    $('licenseKeyInput').value = config.license.key || '';
    $('serverUrlInput').value = config.license.serverUrl || DEFAULT_CONFIG.license.serverUrl;
    $('hkToggleOverlay').value = config.hotkeys.toggleOverlay;
    $('hkToggleEngine').value = config.hotkeys.toggleEngine;
    $('hkToggleAutoplay').value = config.hotkeys.toggleAutoplay;
    $('hkForceAnalyze').value = config.hotkeys.forceAnalyze;
    $('hkToggleThreat').value = config.hotkeys.toggleThreat;
    $('hkToggleHud').value = config.hotkeys.toggleHud;
    $('hkCyclePreset').value = config.hotkeys.cyclePreset;
    $('hkToggleTiktokMode').value = config.hotkeys.toggleTiktokMode;

    syncLicenseUi();
  }

  function updateFromInputs(sourceId) {
    const apChecked = sourceId === 'autoplayTop'
      ? $('autoplayTop').checked
      : $('autoplayEnabled').checked;

    config = mergeConfig({
      enabled: $('enabled').checked,
      overlayVisible: $('overlayVisible').checked,
      engine: {
        searchMode: $('searchMode').value,
        depth: Number($('depth').value),
        movetimeMs: Number($('movetimeMs').value),
        minDisplayDepth: Number($('minDisplayDepth').value),
        strengthMode: $('strengthMode').value,
        elo: Number($('elo').value),
        skillLevel: Number($('skillLevel').value),
        humanizeEnabled: $('humanizeEnabled').checked,
        humanizeCpTolerance: Number($('humanizeCpTolerance').value),
        triggerMode: $('triggerMode').value,
        sideOverride: $('sideOverride').value,
        multiPv: Number($('multiPv').value),
        hashMb: Number($('hashMb').value),
        moveOverhead: Number($('moveOverhead').value),
        hintDelayMs: Number($('hintDelayMs').value),
        hintJitterMs: Number($('hintJitterMs').value),
        showWdl: $('showWdl').checked
      },
      autoplay: {
        enabled: apChecked,
        mode: $('autoplayMode').value,
        minDelayMs: Number($('autoplayMinDelayMs').value),
        maxDelayMs: Number($('autoplayMaxDelayMs').value),
        minDepth: Number($('autoplayMinDepth').value),
        autoPromoteTo: $('autoPromoteTo').value,
        onlyWhenFocused: $('onlyWhenFocused').checked,
        stopOnMouseMove: $('stopOnMouseMove').checked
      },
      stealth: {
        ...config.stealth,
        overlayMode: $('overlayMode').value,
        humanProfile: $('humanProfile').value,
        inputMode: $('inputMode').value,
        mouseMotionStyle: $('mouseMotionStyle').value,
        blockUntrustedInput: $('blockUntrustedInput').checked,
        respectClock: $('respectClock').checked
      },
      visuals: {
        ...config.visuals,
        tiktokMode: $('tiktokMode').checked,
        showMoveClassBadge: $('showMoveClassBadge').checked,
        showSparkline: $('showSparkline').checked,
        arrowStyle: $('arrowStyle').value,
        maxArrows: Number($('maxArrows').value),
        arrowWidth: Number($('arrowWidth').value),
        arrowOpacity: Number($('arrowOpacity').value),
        headScale: Number($('headScale').value),
        knightLShape: $('knightLShape').checked,
        animateArrows: $('animateArrows').checked,
        showThreatArrow: $('showThreatArrow').checked,
        showMoveBadges: $('showMoveBadges').checked,
        showSquareHighlights: $('showSquareHighlights').checked,
        highlightStyle: $('highlightStyle').value,
        colors: {
          primary: $('colorPrimary').value,
          secondary: $('colorSecondary').value,
          tertiary: $('colorTertiary').value,
          threat: $('colorThreat').value,
          highlightFrom: $('colorFrom').value,
          highlightTo: $('colorTo').value
        },
        showEvalBar: $('showEvalBar').checked,
        evalBarSide: $('evalBarSide').value,
        evalBarWidth: Number($('evalBarWidth').value),
        showWdlBar: $('showWdlBar').checked,
        showHud: $('showHud').checked,
        hudCompact: $('hudCompact').checked
      },
      assist: {
        enableLichess: $('enableLichess').checked,
        modes: {
          live: $('modeLive').checked,
          bots: $('modeBots').checked,
          puzzles: $('modePuzzles').checked,
          analysis: $('modeAnalysis').checked
        },
        openingBook: $('openingBook').checked,
        moveExplainer: $('moveExplainer').checked,
        moveSounds: $('moveSounds').checked,
        blunderAlert: $('blunderAlert').checked,
        blunderThresholdCp: Number($('blunderThresholdCp').value),
        mateAlert: $('mateAlert').checked,
        audioPing: $('audioPing').checked,
        holdToPeek: $('holdToPeek').checked,
        holdToPeekKey: $('holdToPeekKey').value
      },
      hotkeys: {
        toggleOverlay: $('hkToggleOverlay').value,
        toggleEngine: $('hkToggleEngine').value,
        toggleAutoplay: $('hkToggleAutoplay').value,
        forceAnalyze: $('hkForceAnalyze').value,
        toggleThreat: $('hkToggleThreat').value,
        toggleHud: $('hkToggleHud').value,
        cyclePreset: $('hkCyclePreset').value,
        toggleTiktokMode: $('hkToggleTiktokMode').value
      },
      license: {
        key: $('licenseKeyInput').value,
        serverUrl: $('serverUrlInput').value
      }
    });
    syncUiFromConfig();
    queueSave();
  }

  function bindTabs() {
    document.querySelectorAll('.tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
        tabBtn.classList.add('active');
        $('tab-' + tabBtn.dataset.tab).classList.add('active');
      });
    });
  }

  function bindInputs() {
    const ids = [
      'enabled', 'autoplayTop', 'overlayVisible',
      'searchMode', 'depth', 'movetimeMs', 'minDisplayDepth',
      'strengthMode', 'elo', 'skillLevel', 'humanizeEnabled', 'humanizeCpTolerance',
      'triggerMode', 'sideOverride', 'multiPv', 'hashMb', 'moveOverhead',
      'hintDelayMs', 'hintJitterMs', 'showWdl',
      'autoplayEnabled', 'autoplayMode', 'autoplayMinDelayMs', 'autoplayMaxDelayMs',
      'autoplayMinDepth', 'autoPromoteTo', 'onlyWhenFocused', 'stopOnMouseMove',
      'overlayMode', 'humanProfile', 'inputMode', 'mouseMotionStyle', 'blockUntrustedInput', 'respectClock',
      'tiktokMode', 'showMoveClassBadge', 'showSparkline',
      'arrowStyle', 'maxArrows', 'arrowWidth', 'arrowOpacity', 'headScale',
      'knightLShape', 'animateArrows', 'showThreatArrow', 'showMoveBadges',
      'showSquareHighlights', 'highlightStyle',
      'colorPrimary', 'colorSecondary', 'colorTertiary', 'colorThreat', 'colorFrom', 'colorTo',
      'showEvalBar', 'evalBarSide', 'evalBarWidth', 'showWdlBar', 'showHud', 'hudCompact',
      'enableLichess', 'modeLive', 'modeBots', 'modePuzzles', 'modeAnalysis',
      'openingBook', 'moveExplainer', 'moveSounds',
      'blunderAlert', 'blunderThresholdCp', 'mateAlert', 'audioPing', 'holdToPeek', 'holdToPeekKey',
      'serverUrlInput'
    ];

    const customVisualInputs = new Set([
      'arrowStyle', 'arrowWidth', 'arrowOpacity', 'headScale', 'knightLShape',
      'animateArrows', 'showThreatArrow', 'showMoveBadges', 'showSquareHighlights',
      'highlightStyle', 'colorPrimary', 'colorSecondary', 'colorTertiary', 'colorThreat',
      'colorFrom', 'colorTo'
    ]);

    for (const id of ids) {
      const el = $(id);
      if (!el) continue;
      const evt = el.type === 'range' || el.type === 'color' ? 'input' : 'change';
      el.addEventListener(evt, () => {
        if (customVisualInputs.has(id)) config.visuals.theme = 'custom';
        updateFromInputs(id);
      });
    }

    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        config = applyPreset(config, btn.dataset.preset);
        syncUiFromConfig();
        queueSave();
      });
    });

    $('btnResetHudPos').addEventListener('click', () => {
      config.visuals.hudPosition = { x: null, y: null };
      queueSave();
    });

    $('btnClearHash').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'CLEAR_HASH' }).catch(() => {});
    });

    $('btnRestartEngine').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'RESTART_ENGINE' }).catch(() => {});
    });

    $('btnActivateKey').addEventListener('click', async () => {
      updateFromInputs();
      $('licenseBox').textContent = 'Проверка ключа…';
      const res = await chrome.runtime.sendMessage({
        type: 'POPUP_COMMAND',
        command: 'LICENSE_ACTIVATE',
        key: $('licenseKeyInput').value,
        serverUrl: $('serverUrlInput').value
      }).catch(() => ({ ok: false, error: 'Ошибка связи с background' }));

      if (res && res.ok) {
        licenseState = res.state;
        syncLicenseUi();
      } else {
        $('licenseBox').textContent = `Ошибка: ${(res && res.error) || 'не удалось активировать'}`;
      }
    });

    $('btnVerifyKey').addEventListener('click', async () => {
      $('licenseBox').textContent = 'Проверка лицензии…';
      const res = await chrome.runtime.sendMessage({
        type: 'POPUP_COMMAND',
        command: 'LICENSE_VERIFY',
        serverUrl: $('serverUrlInput').value
      }).catch(() => ({ ok: false, error: 'Ошибка проверки' }));
      if (res && res.state) licenseState = res.state;
      syncLicenseUi();
      if (!res || !res.ok) {
        $('licenseBox').textContent += `\nСтатус: ${(res && res.error) || 'неактивна'}`;
      }
    });

    $('btnDeactivateKey').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'LICENSE_DEACTIVATE' }).catch(() => {});
      licenseState = null;
      config.license.key = '';
      $('licenseKeyInput').value = '';
      queueSave();
      syncLicenseUi();
    });

    $('btnOpenReview').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'OPEN_REVIEW' }).catch(() => {});
      window.close();
    });

    $('btnOpenSidepanel').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'OPEN_SIDEPANEL' }).catch(() => {});
    });

    // Hotkey recorders
    document.querySelectorAll('.hotkey-input').forEach((inp) => {
      inp.addEventListener('focus', () => inp.classList.add('recording'));
      inp.addEventListener('blur', () => inp.classList.remove('recording'));
      inp.addEventListener('keydown', (ev) => {
        ev.preventDefault();
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key)) return;
        const parts = [];
        if (ev.ctrlKey) parts.push('Ctrl');
        if (ev.altKey) parts.push('Alt');
        if (ev.shiftKey) parts.push('Shift');
        const keyName = ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
        parts.push(keyName);
        inp.value = parts.join('+');
        inp.blur();
        updateFromInputs();
      });
    });

    $('btnExport').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'aerochess-config.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('btnImport').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        config = mergeConfig(JSON.parse(text));
        syncUiFromConfig();
        queueSave();
      } catch (_) {}
      ev.target.value = '';
    });

    $('btnResetAll').addEventListener('click', () => {
      config = mergeConfig(DEFAULT_CONFIG);
      syncUiFromConfig();
      queueSave();
    });
  }

  function renderDiagnostics(status, lastUpdate) {
    lastDiag = status || lastDiag;
    const dot = $('statusDot');
    const sub = $('engineSubtitle');
    if (lastDiag) {
      dot.className = 'status-dot';
      if (lastDiag.state === 'SEARCHING' || lastDiag.state === 'STOPPING') dot.classList.add('searching');
      else if (lastDiag.state === 'ERROR') dot.classList.add('error');
      else if (lastDiag.state === 'READY') dot.classList.add('ready');

      sub.textContent = `${lastDiag.engineName || 'Stockfish 19'} • ${lastDiag.state}`;
      const opts = Array.isArray(lastDiag.supportedOptions) ? lastDiag.supportedOptions.join(', ') : '—';
      const fenText = lastDiag.activeFen || (lastUpdate ? lastUpdate.fen : '—');
      const errText = lastDiag.error ? `\nОшибка: ${lastDiag.error}` : '';
      $('diagInfo').textContent =
        `Статус: ${lastDiag.state} | Search #${lastDiag.searchId || 0}\n` +
        `FEN: ${fenText}\n` +
        `Опции UCI: ${opts}${errText}`;
      $('uciLog').textContent = Array.isArray(lastDiag.logs) && lastDiag.logs.length > 0
        ? lastDiag.logs.join('\n')
        : 'Логи появятся после запуска анализа.';
    }
  }

  function connectDiagPort() {
    try {
      popupPort = chrome.runtime.connect({ name: 'aerochess-popup' });
      popupPort.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === 'ENGINE_STATUS') renderDiagnostics(msg.status, null);
        if (msg.type === 'ENGINE_UPDATE') renderDiagnostics(lastDiag, msg.update);
      });
    } catch (_) {}
    chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'GET_DIAGNOSTICS' })
      .then((res) => {
        if (res && res.ok) renderDiagnostics(res.status, res.lastUpdate);
      })
      .catch(() => {});

    chrome.runtime.sendMessage({
      type: 'POPUP_COMMAND',
      command: 'OS_INPUT_HEALTH',
      bridgeUrl: config.stealth.inputBridgeUrl
    }).then((res) => {
      const box = $('osBridgeStatus');
      if (!box) return;
      if (res && res.ok) {
        box.textContent = `OS Bridge: активен (${res.mode || 'win32-sendinput'})`;
        box.style.color = '#4ade80';
      } else {
        box.textContent = 'OS Bridge: не запущен (запусти npm run input-bridge для реального ввода мыши)';
        box.style.color = '#f3c874';
      }
    }).catch(() => {});
  }

  async function init() {
    bindTabs();
    bindInputs();
    const res = await chrome.storage.local.get(['config', 'licenseState']);
    if (res && res.config) config = mergeConfig(res.config);
    if (res && res.licenseState) licenseState = res.licenseState;
    syncUiFromConfig();
    connectDiagPort();
  }

  init();
})();
