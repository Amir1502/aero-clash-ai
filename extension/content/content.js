(function () {
  'use strict';

  const { DEFAULT_CONFIG, PRESETS, mergeConfig, applyPreset } = globalThis.AeroChessDefaults;
  const License = globalThis.AeroLicense;
  const Utils = globalThis.AeroChessUtils;
  const OpeningBook = globalThis.AeroOpeningBook;
  const Explainer = globalThis.AeroMoveExplainer;
  const HumanProfile = globalThis.AeroHumanProfile;
  const { extractDomSnapshot, findBoard, setRemoteSelectors } = globalThis.AeroChessDomFallback;
  const { BoardOverlay } = globalThis.AeroChessOverlay;
  const { FloatingHud } = globalThis.AeroChessHud;
  const { GameReviewModal } = globalThis.AeroGameReview;
  const { AutoPlayer } = globalThis.AeroAutoPlayer;

  const START_CORE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';

  let rawConfig = mergeConfig(DEFAULT_CONFIG);
  let licenseState = null;
  let tierInfo = License.enforceTierLimits(rawConfig, licenseState);
  let config = tierInfo.effectiveConfig;

  let port = null;
  let reconnectTimer = null;
  let engineStatus = { state: 'BOOTING' };
  let currentSnapshot = null;
  let lastAnalyzedCoreFen = null;
  let currentAnalysis = null;
  let delayTimer = null;
  let peekActive = false;
  let prevPlayerCp = null;
  let audioCtx = null;

  let gameHistory = [];
  let pendingTransition = null;
  let lastBestAnalysisByCoreFen = new Map();
  let reviewResolver = null;
  let reviewTargetCoreFen = null;

  const autoPlayer = new AutoPlayer();
  const overlay = new BoardOverlay();
  overlay.setMode(rawConfig.stealth.overlayMode);

  const reviewModal = new GameReviewModal(overlay.getRootElement(), {
    onClose: () => {
      reviewResolver = null;
      reviewTargetCoreFen = null;
      triggerAnalysis(true);
    }
  });

  const hud = new FloatingHud(overlay.getRootElement(), {
    onToggleEngine: () => saveConfigPatch({ enabled: !rawConfig.enabled }),
    onToggleAutoplay: () => saveConfigPatch({ autoplay: { ...rawConfig.autoplay, enabled: !rawConfig.autoplay.enabled } }),
    onToggleOverlay: () => saveConfigPatch({ overlayVisible: !rawConfig.overlayVisible }),
    onForceAnalyze: () => triggerAnalysis(true),
    onToggleThreat: () => saveConfigPatch({ visuals: { ...rawConfig.visuals, showThreatArrow: !rawConfig.visuals.showThreatArrow } }),
    onCycleSide: () => {
      const order = ['auto', 'w', 'b'];
      const next = order[(order.indexOf(rawConfig.engine.sideOverride) + 1) % order.length];
      saveConfigPatch({ engine: { ...rawConfig.engine, sideOverride: next } });
    },
    onOpenReview: () => openGameReview(),
    onToggleTiktok: () => saveConfigPatch({ visuals: { ...rawConfig.visuals, tiktokMode: !rawConfig.visuals.tiktokMode } }),
    onCopyFen: () => {
      if (currentSnapshot && currentSnapshot.fen && navigator.clipboard) {
        navigator.clipboard.writeText(currentSnapshot.fen).catch(() => {});
        overlay.showAlert('FEN скопирован', true);
      }
    },
    onToggleCompact: () => saveConfigPatch({ visuals: { ...rawConfig.visuals, hudCompact: !rawConfig.visuals.hudCompact } }),
    onSavePosition: (pos) => saveConfigPatch({ visuals: { ...rawConfig.visuals, hudPosition: pos } })
  });

  function recomputeTier() {
    tierInfo = License.enforceTierLimits(rawConfig, licenseState);
    config = tierInfo.effectiveConfig;
    overlay.setMode(config.stealth && config.stealth.overlayMode ? config.stealth.overlayMode : 'shadow');
    const rootEl = overlay.getRootElement();
    hud.attachToRoot(rootEl);
    reviewModal.overlayRoot = rootEl;
  }

  function saveConfigPatch(patch) {
    rawConfig = mergeConfig({ ...rawConfig, ...patch });
    recomputeTier();
    if (!config.autoplay.enabled) {
      autoPlayer.cancel();
    }
    chrome.storage.local.set({ config: rawConfig }).catch(() => {});
  }

  function playTone(freq, durationSec) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.045, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationSec);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + durationSec + 0.01);
    } catch (_) {}
  }

  function playClassSound(code) {
    if (!config.assist.moveSounds) return;
    if (code === 'brilliant') playTone(987, 0.16);
    else if (code === 'great' || code === 'best') playTone(740, 0.1);
    else if (code === 'blunder') playTone(220, 0.22);
    else if (code === 'mistake') playTone(290, 0.16);
  }

  function connectPort() {
    if (port) return;
    try {
      port = chrome.runtime.connect({ name: 'aerochess-content' });
      port.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === 'ENGINE_STATUS') {
          engineStatus = msg.status || engineStatus;
          refreshHud();
        } else if (msg.type === 'ENGINE_UPDATE' && msg.update) {
          handleEngineUpdate(msg.update);
        }
      });
      port.onDisconnect.addListener(() => {
        port = null;
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectPort();
          }, 800);
        }
      });
    } catch (_) {
      port = null;
    }
  }

  function analyzeFenForReview(fen) {
    return new Promise((resolve) => {
      const check = Utils.validateFen(fen);
      if (!check.valid) {
        resolve(null);
        return;
      }
      connectPort();
      if (!port) {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => {
        if (reviewResolver === done) {
          reviewResolver = null;
          reviewTargetCoreFen = null;
          resolve(null);
        }
      }, 4000);

      const done = (update) => {
        clearTimeout(timer);
        resolve(update);
      };
      reviewResolver = done;
      reviewTargetCoreFen = check.coreFen;
      try {
        port.postMessage({
          type: 'ANALYZE',
          fen: check.normalizedFen,
          engineConfig: {
            searchMode: 'hybrid',
            depth: 12,
            movetimeMs: 260,
            multiPv: 1,
            strengthMode: 'full',
            hashMb: config.engine.hashMb,
            showWdl: false,
            minDisplayDepth: 1
          }
        });
      } catch (_) {
        clearTimeout(timer);
        reviewResolver = null;
        resolve(null);
      }
    });
  }

  function openGameReview() {
    autoPlayer.cancel();
    if (config.stealth.overlayMode === 'sidepanel-only') {
      saveConfigPatch({ stealth: { ...rawConfig.stealth, overlayMode: 'shadow' } });
    }
    reviewModal.open(gameHistory, {
      analyzeFenFn: analyzeFenForReview,
      isPro: tierInfo.isPro,
      maxPlies: tierInfo.gameReviewMaxPlies
    });
  }

  function effectiveOverlayConfig() {
    if (config.assist.holdToPeek) {
      return { ...config, overlayVisible: peekActive };
    }
    return config;
  }

  function getCurrentOpeningAndExplanation() {
    if (!currentSnapshot) return { opening: null, explanation: null };
    const opening = config.assist.openingBook && OpeningBook
      ? OpeningBook.lookupOpening(currentSnapshot.fen)
      : null;
    let explanation = null;
    if (config.assist.moveExplainer && Explainer && currentAnalysis && currentAnalysis.lines && currentAnalysis.lines[0]) {
      const idx = currentAnalysis.selectedIndex || 0;
      const line = currentAnalysis.lines[idx] || currentAnalysis.lines[0];
      if (line && line.pv && line.pv[0]) {
        explanation = Explainer.explainMove(currentSnapshot.fen, line.pv[0], line, opening);
      }
    }
    return { opening, explanation };
  }

  function publishSidePanelState() {
    if (!port || !currentSnapshot) return;
    const { opening, explanation } = getCurrentOpeningAndExplanation();
    try {
      port.postMessage({
        type: 'TAB_STATE',
        state: {
          site: currentSnapshot.site,
          fen: currentSnapshot.fen,
          turn: currentSnapshot.turn,
          flipped: currentSnapshot.flipped,
          clockSec: currentSnapshot.clockSec,
          tier: tierInfo.tier,
          opening,
          explanation,
          analysis: currentAnalysis,
          gameHistory: gameHistory.slice(-120)
        }
      });
    } catch (_) {}
  }

  function refreshOverlay() {
    if (config.stealth && config.stealth.overlayMode === 'sidepanel-only') return;
    const board = findBoard();
    if (board) overlay.attachBoard(board);
    const eff = effectiveOverlayConfig();
    if (!eff.enabled || !eff.overlayVisible || !currentAnalysis) {
      overlay.render(null, eff, currentSnapshot ? currentSnapshot.flipped : false);
      return;
    }
    overlay.render(currentAnalysis, eff, currentSnapshot ? currentSnapshot.flipped : false);
  }

  function refreshHud() {
    const { opening, explanation } = getCurrentOpeningAndExplanation();
    hud.update({
      config: effectiveOverlayConfig(),
      status: engineStatus,
      snapshot: currentSnapshot,
      analysis: currentAnalysis,
      tier: tierInfo.tier,
      opening,
      explanation,
      gameHistory
    });
    publishSidePanelState();
  }

  function findUciMoveBetween(fenBefore, fenAfter) {
    if (!fenBefore || !fenAfter) return null;
    const prevCheck = Utils.validateFen(fenBefore);
    const nextCheck = Utils.validateFen(fenAfter);
    if (!prevCheck.valid || !nextCheck.valid) return null;
    const prevBoard = prevCheck.board;
    const nextBoard = nextCheck.board;
    const movedIsWhite = prevCheck.turn === 'w';

    let fromSq = null;
    let toSq = null;
    let promotion = null;
    const candidatesFrom = [];
    const candidatesTo = [];

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const a = prevBoard[r][f];
        const b = nextBoard[r][f];
        if (a === b) continue;
        const sq = Utils.FILES[f] + String(r + 1);
        if (a && !b && (a === a.toUpperCase()) === movedIsWhite) {
          candidatesFrom.push({ sq, piece: a, r, f });
        } else if (b && (b === b.toUpperCase()) === movedIsWhite && a !== b) {
          candidatesTo.push({ sq, piece: b, prevPiece: a, r, f });
        }
      }
    }

    if (candidatesFrom.length === 1 && candidatesTo.length === 1) {
      fromSq = candidatesFrom[0].sq;
      toSq = candidatesTo[0].sq;
      if (candidatesFrom[0].piece.toUpperCase() === 'P' && candidatesTo[0].piece.toUpperCase() !== 'P') {
        promotion = candidatesTo[0].piece.toLowerCase();
      }
    } else if (candidatesFrom.length === 2 && candidatesTo.length === 2) {
      const kingFrom = candidatesFrom.find((c) => c.piece.toUpperCase() === 'K');
      const kingTo = candidatesTo.find((c) => c.piece.toUpperCase() === 'K');
      if (kingFrom && kingTo) {
        fromSq = kingFrom.sq;
        toSq = kingTo.sq;
      }
    }

    if (!fromSq || !toSq) return null;
    const uci = fromSq + toSq + (promotion || '');
    const san = Utils.uciToSan(fenBefore, uci);
    const matBefore = Utils.countMaterial(prevBoard);
    const matAfter = Utils.countMaterial(nextBoard);
    const myMatBefore = movedIsWhite ? matBefore.w : matBefore.b;
    const myMatAfter = movedIsWhite ? matAfter.w : matAfter.b;
    const isSacrifice = myMatAfter < myMatBefore;

    return { uci, san, toSq, side: prevCheck.turn, isSacrifice };
  }

  function finalizeMoveClassification(update) {
    if (!pendingTransition || !update || !update.lines || !update.lines[0]) return;
    if (update.coreFen !== pendingTransition.coreAfter) return;

    const lineAfter = update.lines[0];
    const vAfter = Utils.validateFen(pendingTransition.fenAfter);
    const wsAfter = Utils.normalizeScoreToWhite(lineAfter.scoreType, lineAfter.scoreValue, vAfter.valid ? vAfter.turn : 'w');
    const winAfterWhite = Utils.evalToWinPercent(wsAfter);

    const side = pendingTransition.side;
    const winBeforeSide = side === 'w' ? pendingTransition.winBeforeWhite : 100 - pendingTransition.winBeforeWhite;
    const winAfterSide = side === 'w' ? winAfterWhite : 100 - winAfterWhite;

    const isBook = OpeningBook ? OpeningBook.isBookMove(pendingTransition.fenBefore, pendingTransition.uci) : false;
    const isBestMove = Boolean(pendingTransition.bestMoveBefore && pendingTransition.bestMoveBefore === pendingTransition.uci);
    const acc = Utils.computeMoveAccuracy(winBeforeSide, winAfterSide);
    const cls = Utils.classifyMove({
      winBefore: winBeforeSide,
      winAfter: winAfterSide,
      isBook,
      isBestMove,
      isSacrifice: pendingTransition.isSacrifice
    });

    const record = {
      fenBefore: pendingTransition.fenBefore,
      fenAfter: pendingTransition.fenAfter,
      uci: pendingTransition.uci,
      san: pendingTransition.san,
      side,
      evalBefore: pendingTransition.winBeforeWhite,
      evalAfter: winAfterWhite,
      winAfterWhitePct: winAfterWhite,
      bestMoveBefore: pendingTransition.bestMoveBefore,
      accuracy: acc,
      classification: cls,
      isSacrifice: pendingTransition.isSacrifice
    };

    const existingIdx = gameHistory.findIndex((g) => g.fenAfter === record.fenAfter);
    if (existingIdx === -1) {
      gameHistory.push(record);
    }

    if (config.visuals.showMoveClassBadge && config.overlayVisible && config.enabled) {
      overlay.renderMoveClassBadge(
        pendingTransition.toSq,
        cls,
        currentSnapshot ? currentSnapshot.flipped : false,
        true
      );
    }

    if (update.isFinal) {
      playClassSound(cls.code);
      pendingTransition = null;
    }
  }

  function handleEngineUpdate(update) {
    if (reviewModal.isOpen() && reviewResolver) {
      if (update.coreFen === reviewTargetCoreFen && update.isFinal) {
        const fn = reviewResolver;
        reviewResolver = null;
        reviewTargetCoreFen = null;
        fn(update);
      }
      return;
    }

    if (!currentSnapshot || update.coreFen !== Utils.coreFen(currentSnapshot.fen)) {
      return;
    }

    const turn = currentSnapshot.turn;
    const openInfo = OpeningBook ? OpeningBook.lookupOpening(currentSnapshot.fen) : null;

    let selectedIndex = 0;
    if (HumanProfile && config.stealth && config.stealth.humanProfile && config.stealth.humanProfile !== 'max') {
      const sel = HumanProfile.selectHumanMove(update.lines || [], config.stealth.humanProfile, {
        isBook: Boolean(openInfo),
        bookMoves: openInfo ? openInfo.bookMoves : []
      });
      selectedIndex = sel.selectedIndex;
    } else {
      const humanized = Utils.selectHumanizedMove(update.lines || [], config.engine, update.coreFen);
      selectedIndex = humanized.selectedIndex;
    }

    currentAnalysis = {
      ...update,
      turn,
      selectedIndex
    };
    lastBestAnalysisByCoreFen.set(update.coreFen, currentAnalysis);
    if (lastBestAnalysisByCoreFen.size > 80) {
      const firstKey = lastBestAnalysisByCoreFen.keys().next().value;
      lastBestAnalysisByCoreFen.delete(firstKey);
    }

    finalizeMoveClassification(currentAnalysis);

    if (update.isFinal && currentAnalysis.lines.length > 0) {
      const best = currentAnalysis.lines[0];
      if (config.assist.mateAlert && best.scoreType === 'mate' && best.scoreValue > 0) {
        overlay.showAlert(`Мат в ${best.scoreValue}`, true);
        if (config.assist.audioPing) playTone(880, 0.14);
      } else if (config.assist.audioPing) {
        playTone(620, 0.08);
      }

      if (config.assist.blunderAlert && isMyTurn(currentSnapshot)) {
        const cpNow = best.scoreType === 'mate'
          ? (best.scoreValue > 0 ? 10000 : -10000)
          : best.scoreValue;
        if (prevPlayerCp !== null && prevPlayerCp - cpNow >= config.assist.blunderThresholdCp) {
          overlay.showAlert(`Ошибка: -${((prevPlayerCp - cpNow) / 100).toFixed(1)} пеш.`, false);
        }
        prevPlayerCp = cpNow;
      }
    }

    if (config.autoplay && config.autoplay.enabled && isMyTurn(currentSnapshot)) {
      const topMove = currentAnalysis.lines[currentAnalysis.selectedIndex || 0]?.pv?.[0];
      const isBook = Boolean(openInfo && topMove && openInfo.bookMoves.includes(topMove));
      autoPlayer.scheduleMove({
        snapshot: currentSnapshot,
        analysis: currentAnalysis,
        effectiveConfig: config,
        isPro: tierInfo.isPro,
        isBook,
        ply: gameHistory.length,
        boardEl: findBoard(),
        getLatestSnapshot: () => currentSnapshot,
        onBlocked: (reason) => {
          overlay.showAlert(reason, false);
          if (reason.includes('Pro')) {
            saveConfigPatch({ autoplay: { ...rawConfig.autoplay, enabled: false } });
          }
        },
        onExecuted: () => {
          refreshHud();
        }
      });
    }

    refreshOverlay();
    refreshHud();
  }

  function isModeAllowed(pageMode) {
    const modes = config.assist.modes;
    if (pageMode === 'bots') return Boolean(modes.bots);
    if (pageMode === 'puzzles') return Boolean(modes.puzzles);
    if (pageMode === 'analysis') return Boolean(modes.analysis);
    return Boolean(modes.live);
  }

  function isMyTurn(snap) {
    if (!snap) return false;
    const mySide = config.engine.sideOverride !== 'auto'
      ? config.engine.sideOverride
      : snap.playingAs;
    return snap.turn === mySide;
  }

  function shouldAnalyzeSnapshot(snap, force) {
    if (!snap || !config.enabled || snap.isGameOver) return false;
    if (snap.site === 'lichess.org' && !config.assist.enableLichess) return false;
    if (!isModeAllowed(snap.pageMode)) return false;
    if (force) return true;
    if (config.engine.triggerMode === 'manual') return false;
    if (config.engine.triggerMode === 'both-turns') return true;
    if (config.visuals.showMoveClassBadge || config.visuals.showSparkline) return true;
    return isMyTurn(snap);
  }

  function triggerAnalysis(force) {
    if (reviewModal.isOpen()) return;
    if (delayTimer) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }

    if (!currentSnapshot) {
      const dom = extractDomSnapshot();
      if (dom) currentSnapshot = dom;
    }
    if (!currentSnapshot) return;

    const check = Utils.validateFen(currentSnapshot.fen);
    if (!check.valid) return;

    if (!shouldAnalyzeSnapshot(currentSnapshot, force)) {
      if (port) {
        try { port.postMessage({ type: 'STOP' }); } catch (_) {}
      }
      currentAnalysis = null;
      lastAnalyzedCoreFen = null;
      refreshOverlay();
      refreshHud();
      return;
    }

    if (!force && lastAnalyzedCoreFen === check.coreFen) {
      return;
    }

    lastAnalyzedCoreFen = check.coreFen;
    currentAnalysis = null;
    refreshOverlay();
    refreshHud();

    const baseDelay = Number(config.engine.hintDelayMs) || 0;
    const jitter = Number(config.engine.hintJitterMs) || 0;
    const totalDelay = force ? 0 : baseDelay + (jitter > 0 ? Math.floor(Math.random() * jitter) : 0);

    // Ensure enough MultiPV candidate lines when a human ELO profile is active
    const reqEngineCfg = { ...config.engine };
    if (config.stealth && config.stealth.humanProfile !== 'max') {
      const p = HumanProfile && HumanProfile.PROFILE_PARAMS[config.stealth.humanProfile];
      if (p && p.engineDepthCap) {
        reqEngineCfg.depth = Math.min(reqEngineCfg.depth, p.engineDepthCap);
        reqEngineCfg.strengthMode = 'skill';
        reqEngineCfg.skillLevel = p.skillLevel;
      }
      if (tierInfo.isPro) {
        reqEngineCfg.multiPv = p && p.engineDepthCap ? 5 : Math.max(4, reqEngineCfg.multiPv || 1);
      }
    }

    const dispatch = () => {
      connectPort();
      if (port) {
        try {
          port.postMessage({
            type: 'ANALYZE',
            fen: check.normalizedFen,
            engineConfig: reqEngineCfg
          });
        } catch (_) {}
      }
    };

    if (totalDelay > 0) {
      delayTimer = setTimeout(dispatch, totalDelay);
    } else {
      dispatch();
    }
  }

  function onSnapshot(snap) {
    if (!snap) return;
    const check = Utils.validateFen(snap.fen);
    if (!check.valid) return;

    const prevSnap = currentSnapshot;
    const prevCore = prevSnap ? Utils.coreFen(prevSnap.fen) : null;
    const prevFlipped = prevSnap ? prevSnap.flipped : null;

    if (check.coreFen === START_CORE && prevCore && prevCore !== START_CORE) {
      gameHistory = [];
      prevPlayerCp = null;
      pendingTransition = null;
      autoPlayer.resetHistory();
      overlay.renderMoveClassBadge(null, null, snap.flipped, false);
    }

    currentSnapshot = { ...snap, fen: check.normalizedFen };

    const board = findBoard();
    if (board) overlay.attachBoard(board);

    if (prevCore !== check.coreFen) {
      autoPlayer.cancel();

      if (prevSnap && prevCore) {
        const moveDiff = findUciMoveBetween(prevSnap.fen, currentSnapshot.fen);
        if (moveDiff) {
          const prevAna = lastBestAnalysisByCoreFen.get(prevCore);
          let winBeforeWhite = 50;
          let bestMoveBefore = null;
          if (prevAna && prevAna.lines && prevAna.lines[0]) {
            const vPrev = Utils.validateFen(prevSnap.fen);
            const wsPrev = Utils.normalizeScoreToWhite(
              prevAna.lines[0].scoreType,
              prevAna.lines[0].scoreValue,
              vPrev.valid ? vPrev.turn : 'w'
            );
            winBeforeWhite = Utils.evalToWinPercent(wsPrev);
            bestMoveBefore = prevAna.lines[0].pv[0];
          }
          pendingTransition = {
            fenBefore: prevSnap.fen,
            fenAfter: currentSnapshot.fen,
            coreAfter: check.coreFen,
            uci: moveDiff.uci,
            san: moveDiff.san,
            toSq: moveDiff.toSq,
            side: moveDiff.side,
            isSacrifice: moveDiff.isSacrifice,
            winBeforeWhite,
            bestMoveBefore
          };
        }
      }

      triggerAnalysis(false);
    } else if (prevFlipped !== currentSnapshot.flipped) {
      refreshOverlay();
    }
    refreshHud();
  }

  // Read-only DOM polling (no MAIN world script or window.postMessage)
  setInterval(() => {
    const board = findBoard();
    if (board) overlay.attachBoard(board);
    const domSnap = extractDomSnapshot();
    if (domSnap) onSnapshot(domSnap);
  }, 280);

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && rawConfig.autoplay && rawConfig.autoplay.enabled) {
      autoPlayer.cancel();
      saveConfigPatch({ autoplay: { ...rawConfig.autoplay, enabled: false } });
      overlay.showAlert('Автоход остановлен', false);
      return;
    }

    if (config.assist.holdToPeek && ev.key === config.assist.holdToPeekKey && !peekActive) {
      peekActive = true;
      refreshOverlay();
      refreshHud();
    }

    const hk = config.hotkeys;
    if (Utils.matchHotkey(ev, hk.toggleOverlay)) {
      ev.preventDefault();
      saveConfigPatch({ overlayVisible: !rawConfig.overlayVisible });
    } else if (Utils.matchHotkey(ev, hk.toggleEngine)) {
      ev.preventDefault();
      saveConfigPatch({ enabled: !rawConfig.enabled });
    } else if (Utils.matchHotkey(ev, hk.forceAnalyze)) {
      ev.preventDefault();
      triggerAnalysis(true);
    } else if (Utils.matchHotkey(ev, hk.toggleThreat)) {
      ev.preventDefault();
      saveConfigPatch({ visuals: { ...rawConfig.visuals, showThreatArrow: !rawConfig.visuals.showThreatArrow } });
    } else if (Utils.matchHotkey(ev, hk.toggleHud)) {
      ev.preventDefault();
      saveConfigPatch({ visuals: { ...rawConfig.visuals, showHud: !rawConfig.visuals.showHud } });
    } else if (Utils.matchHotkey(ev, hk.cyclePreset)) {
      ev.preventDefault();
      const names = Object.keys(PRESETS);
      const nextName = names[(names.indexOf(rawConfig.visuals.theme) + 1) % names.length];
      saveConfigPatch(applyPreset(rawConfig, nextName));
    } else if (Utils.matchHotkey(ev, hk.toggleTiktokMode)) {
      ev.preventDefault();
      saveConfigPatch({ visuals: { ...rawConfig.visuals, tiktokMode: !rawConfig.visuals.tiktokMode } });
    } else if (Utils.matchHotkey(ev, hk.toggleAutoplay)) {
      ev.preventDefault();
      saveConfigPatch({ autoplay: { ...rawConfig.autoplay, enabled: !rawConfig.autoplay.enabled } });
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (config.assist.holdToPeek && ev.key === config.assist.holdToPeekKey && peekActive) {
      peekActive = false;
      refreshOverlay();
      refreshHud();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'OPEN_REVIEW') {
      openGameReview();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.remoteSelectors) {
      setRemoteSelectors(changes.remoteSelectors.newValue);
    }
    if (changes.licenseState) {
      licenseState = changes.licenseState.newValue || null;
      recomputeTier();
      refreshOverlay();
      refreshHud();
    }
    if (changes.config) {
      const prevEngineJson = JSON.stringify(config.engine);
      const prevEnabled = config.enabled;
      rawConfig = mergeConfig(changes.config.newValue);
      recomputeTier();
      if (!config.autoplay.enabled) autoPlayer.cancel();
      refreshOverlay();
      refreshHud();
      if (!config.enabled && prevEnabled) {
        if (port) {
          try { port.postMessage({ type: 'STOP' }); } catch (_) {}
        }
        currentAnalysis = null;
        lastAnalyzedCoreFen = null;
        refreshOverlay();
      } else if (config.enabled && (JSON.stringify(config.engine) !== prevEngineJson || !prevEnabled)) {
        triggerAnalysis(true);
      }
    }
  });

  chrome.storage.local.get(['config', 'licenseState', 'remoteSelectors']).then((res) => {
    if (res && res.config) rawConfig = mergeConfig(res.config);
    if (res && res.licenseState) licenseState = res.licenseState;
    if (res && res.remoteSelectors) setRemoteSelectors(res.remoteSelectors);
    recomputeTier();
    connectPort();
    refreshHud();
  }).catch(() => {
    connectPort();
  });
})();
