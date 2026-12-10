(function (root, factory) {
  const Utils = root.AeroChessUtils || (typeof require === 'function' ? require('../shared/chess-utils.js') : null);
  const HumanProfile = root.AeroHumanProfile || (typeof require === 'function' ? require('../shared/human-profile.js') : null);
  const api = factory(Utils, HumanProfile);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroAutoPlayer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils, HumanProfile) {
  'use strict';

  function computeDelayMs(autoplayCfg, context, rng, stealthCfg) {
    if (HumanProfile && typeof HumanProfile.computeHumanThinkTimeMs === 'function') {
      return HumanProfile.computeHumanThinkTimeMs(autoplayCfg, stealthCfg || {}, context || {}, rng);
    }
    const rand = typeof rng === 'function' ? rng : Math.random;
    const minD = Math.max(50, Number(autoplayCfg && autoplayCfg.minDelayMs) || 350);
    const maxD = Math.max(minD, Number(autoplayCfg && autoplayCfg.maxDelayMs) || 1600);
    return Math.round(minD + ((rand() + rand()) / 2) * (maxD - minD));
  }

  function squareToClientPoint(boardRect, file, rank, flipped, jitterRatio, rng) {
    const rand = typeof rng === 'function' ? rng : Math.random;
    const sqW = boardRect.width / 8;
    const sqH = boardRect.height / 8;
    const col = flipped ? 7 - file : file;
    const row = flipped ? rank : 7 - rank;
    const jitter = Math.max(0, Math.min(0.35, Number(jitterRatio) || 0));
    const jx = jitter > 0 ? (rand() * 2 - 1) * jitter * sqW : 0;
    const jy = jitter > 0 ? (rand() * 2 - 1) * jitter * sqH : 0;
    return {
      x: boardRect.left + (col + 0.5) * sqW + jx,
      y: boardRect.top + (row + 0.5) * sqH + jy
    };
  }

  function clientToScreenPoint(clientPt, winMetrics) {
    const m = winMetrics || {};
    const dpr = Number(m.devicePixelRatio) || 1;
    const screenX = Number(m.screenX) || 0;
    const screenY = Number(m.screenY) || 0;
    const outerW = Number(m.outerWidth) || Number(m.innerWidth) || 0;
    const innerW = Number(m.innerWidth) || outerW;
    const outerH = Number(m.outerHeight) || Number(m.innerHeight) || 0;
    const innerH = Number(m.innerHeight) || outerH;

    const borderLeft = Math.max(0, (outerW - innerW) / 2);
    const chromeTop = Math.max(0, outerH - innerH - borderLeft);

    return {
      x: Math.round((screenX + borderLeft + clientPt.x) * dpr),
      y: Math.round((screenY + chromeTop + clientPt.y) * dpr)
    };
  }

  function dispatchPointer(el, type, x, y) {
    if (!el) return;
    const common = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type.endsWith('up') || type === 'click' ? 0 : 1,
      view: window
    };
    if (type.startsWith('pointer') && typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, ...common }));
    } else if (typeof MouseEvent === 'function') {
      el.dispatchEvent(new MouseEvent(type, common));
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  class AutoPlayer {
    constructor() {
      this.pendingTimer = null;
      this.lastAttemptedCoreFen = null;
      this.mouseMovedDuringWait = false;
      this.executing = false;

      if (typeof window !== 'undefined') {
        window.addEventListener('mousemove', () => {
          this.mouseMovedDuringWait = true;
        }, { passive: true });
      }
    }

    cancel() {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
    }

    resetHistory() {
      this.lastAttemptedCoreFen = null;
    }

    _getWinMetrics() {
      return {
        screenX: window.screenX,
        screenY: window.screenY,
        outerWidth: window.outerWidth,
        innerWidth: window.innerWidth,
        outerHeight: window.outerHeight,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1
      };
    }

    _pickMotionStyle(stealthCfg) {
      const style = (stealthCfg && stealthCfg.mouseMotionStyle) || 'mixed';
      if (style === 'drag' || style === 'click') return style;
      return Math.random() < 0.72 ? 'drag' : 'click';
    }

    async _executeOsBridgeMove(boardEl, parsedMove, flipped, stealthCfg) {
      if (!boardEl || typeof chrome === 'undefined' || !chrome.runtime) {
        return { ok: false, error: 'runtime-unavailable' };
      }
      const rect = boardEl.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return { ok: false, error: 'board-too-small' };

      const fromClient = squareToClientPoint(rect, parsedMove.fromFile, parsedMove.fromRank, flipped, 0.16);
      const toClient = squareToClientPoint(rect, parsedMove.toFile, parsedMove.toRank, flipped, 0.16);
      const metrics = this._getWinMetrics();

      const payload = {
        from: clientToScreenPoint(fromClient, metrics),
        to: clientToScreenPoint(toClient, metrics),
        style: this._pickMotionStyle(stealthCfg)
      };

      if (parsedMove.promotion) {
        // Promotion queen usually spawns on target square (top of vertical promotion picker)
        payload.promotion = clientToScreenPoint(toClient, metrics);
      }

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'POPUP_COMMAND',
          command: 'OS_INPUT_MOVE',
          bridgeUrl: stealthCfg.inputBridgeUrl,
          payload
        });
        return res || { ok: false, error: 'empty-response' };
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }

    async _executeSyntheticBotsOnly(boardEl, parsedMove, flipped, site) {
      if (!boardEl) return false;
      const rect = boardEl.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return false;

      const fromPt = squareToClientPoint(rect, parsedMove.fromFile, parsedMove.fromRank, flipped, 0.15);
      const toPt = squareToClientPoint(rect, parsedMove.toFile, parsedMove.toRank, flipped, 0.15);

      const startTarget = document.elementFromPoint(fromPt.x, fromPt.y) || boardEl;
      dispatchPointer(startTarget, 'pointerdown', fromPt.x, fromPt.y);
      dispatchPointer(startTarget, 'mousedown', fromPt.x, fromPt.y);

      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mx = fromPt.x + (toPt.x - fromPt.x) * t;
        const my = fromPt.y + (toPt.y - fromPt.y) * t;
        dispatchPointer(boardEl, 'pointermove', mx, my);
        dispatchPointer(boardEl, 'mousemove', mx, my);
        await sleep(8 + Math.floor(Math.random() * 6));
      }

      const endTarget = document.elementFromPoint(toPt.x, toPt.y) || boardEl;
      dispatchPointer(endTarget, 'pointerup', toPt.x, toPt.y);
      dispatchPointer(endTarget, 'mouseup', toPt.x, toPt.y);
      dispatchPointer(endTarget, 'click', toPt.x, toPt.y);

      if (parsedMove.promotion) {
        await sleep(80);
        const promoChar = parsedMove.promotion.toLowerCase();
        if (site === 'lichess.org') {
          const roleMap = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
          const promoEl = document.querySelector(`#promotion-choice piece.${roleMap[promoChar] || 'queen'}`);
          if (promoEl) promoEl.click();
        } else {
          const promoEl =
            document.querySelector(`.promotion-piece.w${promoChar}, .promotion-piece.b${promoChar}`) ||
            document.querySelector(`.promotion-window [data-piece="${promoChar}"]`);
          if (promoEl) promoEl.click();
        }
      }
      return true;
    }

    scheduleMove(opts) {
      const {
        snapshot,
        analysis,
        effectiveConfig,
        isPro,
        isBook,
        ply,
        boardEl,
        getLatestSnapshot,
        onExecuted,
        onBlocked
      } = opts;

      const ap = effectiveConfig && effectiveConfig.autoplay;
      const st = (effectiveConfig && effectiveConfig.stealth) || {};
      if (!effectiveConfig || !effectiveConfig.enabled || !ap || !ap.enabled) {
        this.cancel();
        return;
      }
      if (!snapshot || !analysis || !Array.isArray(analysis.lines) || analysis.lines.length === 0) {
        return;
      }
      if (snapshot.pageMode === 'live' && !isPro) {
        if (typeof onBlocked === 'function') {
          onBlocked('Автоход в Live доступен на Pro');
        }
        return;
      }

      const bestLine = analysis.lines[analysis.selectedIndex || 0] || analysis.lines[0];
      if (!bestLine || !bestLine.pv || !bestLine.pv[0]) return;

      const ready = analysis.isFinal || analysis.depth >= (ap.minDepth || 10);
      if (!ready) return;

      const coreFen = Utils.coreFen(snapshot.fen);
      if (!coreFen || coreFen === this.lastAttemptedCoreFen || this.executing) return;

      this.cancel();
      this.mouseMovedDuringWait = false;

      const isMate = bestLine.scoreType === 'mate' && bestLine.scoreValue > 0;
      const isRecapture = Boolean(
        snapshot.lastMove && bestLine.pv[0].slice(2, 4) === snapshot.lastMove.to
      );

      let sharpnessWinGap = 0;
      if (analysis.lines.length >= 2) {
        const w1 = Utils.evalToWinPercent({ type: analysis.lines[0].scoreType, value: analysis.lines[0].scoreValue });
        const w2 = Utils.evalToWinPercent({ type: analysis.lines[1].scoreType, value: analysis.lines[1].scoreValue });
        sharpnessWinGap = Math.abs(w1 - w2);
      }

      const delayMs = computeDelayMs(ap, {
        isBook,
        isMate,
        isRecapture,
        sharpnessWinGap,
        ply: ply || 0,
        clockSec: snapshot.clockSec
      }, Math.random, st);

      this.pendingTimer = setTimeout(async () => {
        this.pendingTimer = null;
        if (this.executing) return;

        const latestSnap = typeof getLatestSnapshot === 'function' ? getLatestSnapshot() : snapshot;
        if (!latestSnap || Utils.coreFen(latestSnap.fen) !== coreFen) return;
        if (ap.onlyWhenFocused && typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          return;
        }
        if (ap.stopOnMouseMove && this.mouseMovedDuringWait) {
          if (typeof onBlocked === 'function') {
            onBlocked('Автоход отменён: движение мыши');
          }
          return;
        }

        const parsed = Utils.parseUciMove(bestLine.pv[0]);
        if (!parsed) return;
        if (parsed.promotion && ap.autoPromoteTo === 'q') {
          parsed.promotion = 'q';
        }

        this.executing = true;
        this.lastAttemptedCoreFen = coreFen;
        try {
          if (st.inputMode !== 'synthetic-bots-only') {
            const bridgeRes = await this._executeOsBridgeMove(boardEl, parsed, latestSnap.flipped, st);
            if (bridgeRes && bridgeRes.ok) {
              if (typeof onExecuted === 'function') {
                onExecuted({ uci: parsed.uci, method: 'win32-sendinput', delayMs });
              }
              return;
            }
            if (st.blockUntrustedInput !== false || latestSnap.pageMode === 'live') {
              if (typeof onBlocked === 'function') {
                onBlocked('Запустите npm run input-bridge (защита от isTrusted: false)');
              }
              return;
            }
          }

          if (st.blockUntrustedInput !== false || latestSnap.pageMode === 'live') {
            if (typeof onBlocked === 'function') {
              onBlocked('Синтетический ввод заблокирован в Live');
            }
            return;
          }

          const ok = await this._executeSyntheticBotsOnly(boardEl, parsed, latestSnap.flipped, latestSnap.site);
          if (ok && typeof onExecuted === 'function') {
            onExecuted({ uci: parsed.uci, method: 'synthetic-bots', delayMs });
          }
        } finally {
          this.executing = false;
        }
      }, delayMs);
    }
  }

  return {
    AutoPlayer,
    computeDelayMs,
    squareToClientPoint,
    clientToScreenPoint
  };
});
