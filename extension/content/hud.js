(function (root, factory) {
  const api = factory(root.AeroChessUtils);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroChessHud = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  class FloatingHud {
    constructor(overlayRoot, handlers) {
      this.overlayRoot = overlayRoot;
      this.handlers = handlers || {};
      this.el = null;
      this.dotEl = null;
      this.srcEl = null;
      this.tierEl = null;
      this.metaEl = null;
      this.autoplayEl = null;
      this.openingEl = null;
      this.coachEl = null;
      this.accRowEl = null;
      this.accWhiteEl = null;
      this.accBlackEl = null;
      this.sparkWrapEl = null;
      this.sparkSvg = null;
      this.linesEl = null;
      this.actionsEl = null;

      this.btnPower = null;
      this.btnAutoplay = null;
      this.btnArrows = null;
      this.btnThreat = null;
      this.btnSide = null;
      this.btnTiktok = null;
      this.btnCompact = null;

      this.dragging = false;
      this.dragOffsetX = 0;
      this.dragOffsetY = 0;
      this._build();
    }

    _build() {
      this.el = document.createElement('div');
      this.el.className = 'ac-hud';

      const header = document.createElement('div');
      header.className = 'ac-hud-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'ac-hud-title';
      this.dotEl = document.createElement('span');
      this.dotEl.className = 'ac-status-dot';
      const titleText = document.createElement('span');
      titleText.textContent = 'AeroChess 19';
      titleWrap.appendChild(this.dotEl);
      titleWrap.appendChild(titleText);

      const badges = document.createElement('div');
      badges.className = 'ac-header-badges';
      this.tierEl = document.createElement('span');
      this.tierEl.className = 'ac-badge-tier';
      this.tierEl.textContent = 'FREE';
      this.srcEl = document.createElement('span');
      this.srcEl.className = 'ac-badge-src';
      this.srcEl.textContent = 'WAIT';
      badges.appendChild(this.tierEl);
      badges.appendChild(this.srcEl);

      header.appendChild(titleWrap);
      header.appendChild(badges);

      this.metaEl = document.createElement('div');
      this.metaEl.className = 'ac-hud-meta';
      this.metaEl.textContent = 'Готов к анализу';

      this.autoplayEl = document.createElement('div');
      this.autoplayEl.className = 'ac-autoplay-pill';
      this.autoplayEl.style.display = 'none';
      this.autoplayEl.innerHTML = '<span>Автоход активен</span><span>Esc стоп</span>';

      this.openingEl = document.createElement('div');
      this.openingEl.className = 'ac-hud-opening';
      this.openingEl.style.display = 'none';

      this.coachEl = document.createElement('div');
      this.coachEl.className = 'ac-hud-coach';
      this.coachEl.style.display = 'none';

      this.accRowEl = document.createElement('div');
      this.accRowEl.className = 'ac-hud-acc-row';
      this.accRowEl.style.display = 'none';
      this.accWhiteEl = document.createElement('span');
      this.accWhiteEl.className = 'ac-acc-pill white';
      this.accBlackEl = document.createElement('span');
      this.accBlackEl.className = 'ac-acc-pill black';
      this.accRowEl.appendChild(this.accWhiteEl);
      this.accRowEl.appendChild(this.accBlackEl);

      this.sparkWrapEl = document.createElement('div');
      this.sparkWrapEl.className = 'ac-sparkline-wrap';
      this.sparkWrapEl.style.display = 'none';
      this.sparkSvg = document.createElementNS(SVG_NS, 'svg');
      this.sparkSvg.setAttribute('class', 'ac-sparkline');
      this.sparkSvg.setAttribute('viewBox', '0 0 240 28');
      this.sparkSvg.setAttribute('preserveAspectRatio', 'none');
      this.sparkWrapEl.appendChild(this.sparkSvg);

      this.linesEl = document.createElement('div');
      this.linesEl.className = 'ac-hud-lines';

      this.actionsEl = document.createElement('div');
      this.actionsEl.className = 'ac-hud-actions';

      this.btnPower = this._makeBtn('ИИ', () => this.handlers.onToggleEngine && this.handlers.onToggleEngine());
      this.btnAutoplay = this._makeBtn('Авто', () => this.handlers.onToggleAutoplay && this.handlers.onToggleAutoplay());
      this.btnAutoplay.classList.add('amber');
      this.btnArrows = this._makeBtn('Стрелки', () => this.handlers.onToggleOverlay && this.handlers.onToggleOverlay());
      const btnAnalyze = this._makeBtn('Анализ', () => this.handlers.onForceAnalyze && this.handlers.onForceAnalyze());
      this.btnThreat = this._makeBtn('Угроза', () => this.handlers.onToggleThreat && this.handlers.onToggleThreat());
      this.btnSide = this._makeBtn('Auto', () => this.handlers.onCycleSide && this.handlers.onCycleSide());
      const btnReview = this._makeBtn('Разбор', () => this.handlers.onOpenReview && this.handlers.onOpenReview());
      this.btnTiktok = this._makeBtn('Запись', () => this.handlers.onToggleTiktok && this.handlers.onToggleTiktok());
      const btnFen = this._makeBtn('FEN', () => this.handlers.onCopyFen && this.handlers.onCopyFen());
      this.btnCompact = this._makeBtn('−', () => this.handlers.onToggleCompact && this.handlers.onToggleCompact());

      this.actionsEl.appendChild(this.btnPower);
      this.actionsEl.appendChild(this.btnAutoplay);
      this.actionsEl.appendChild(this.btnArrows);
      this.actionsEl.appendChild(btnAnalyze);
      this.actionsEl.appendChild(this.btnThreat);
      this.actionsEl.appendChild(this.btnSide);
      this.actionsEl.appendChild(btnReview);
      this.actionsEl.appendChild(this.btnTiktok);
      this.actionsEl.appendChild(btnFen);
      this.actionsEl.appendChild(this.btnCompact);

      this.el.appendChild(header);
      this.el.appendChild(this.metaEl);
      this.el.appendChild(this.autoplayEl);
      this.el.appendChild(this.openingEl);
      this.el.appendChild(this.accRowEl);
      this.el.appendChild(this.sparkWrapEl);
      this.el.appendChild(this.linesEl);
      this.el.appendChild(this.coachEl);
      this.el.appendChild(this.actionsEl);

      this._setupDrag(header);
      if (this.overlayRoot) {
        this.overlayRoot.appendChild(this.el);
      }
      this._applyPosition(null, null);
    }

    attachToRoot(newRoot) {
      this.overlayRoot = newRoot || null;
      if (this.overlayRoot && this.el && this.el.parentNode !== this.overlayRoot) {
        this.overlayRoot.appendChild(this.el);
      }
    }

    _makeBtn(label, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ac-hud-btn';
      b.textContent = label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    }

    _setupDrag(handle) {
      handle.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        const rect = this.el.getBoundingClientRect();
        this.dragOffsetX = e.clientX - rect.left;
        this.dragOffsetY = e.clientY - rect.top;
        e.preventDefault();
      });

      window.addEventListener('mousemove', (e) => {
        if (!this.dragging) return;
        const x = Math.max(8, Math.min(window.innerWidth - this.el.offsetWidth - 8, e.clientX - this.dragOffsetX));
        const y = Math.max(8, Math.min(window.innerHeight - this.el.offsetHeight - 8, e.clientY - this.dragOffsetY));
        this.el.style.left = `${x}px`;
        this.el.style.top = `${y}px`;
        this.el.style.right = 'auto';
        this.el.style.bottom = 'auto';
      });

      window.addEventListener('mouseup', () => {
        if (!this.dragging) return;
        this.dragging = false;
        const rect = this.el.getBoundingClientRect();
        if (typeof this.handlers.onSavePosition === 'function') {
          this.handlers.onSavePosition({ x: Math.round(rect.left), y: Math.round(rect.top) });
        }
      });
    }

    _applyPosition(x, y) {
      if (typeof x === 'number' && typeof y === 'number') {
        const clampedX = Math.max(8, Math.min(window.innerWidth - 316, x));
        const clampedY = Math.max(8, Math.min(window.innerHeight - 180, y));
        this.el.style.left = `${clampedX}px`;
        this.el.style.top = `${clampedY}px`;
        this.el.style.right = 'auto';
        this.el.style.bottom = 'auto';
      } else {
        this.el.style.left = 'auto';
        this.el.style.top = '16px';
        this.el.style.right = '16px';
        this.el.style.bottom = 'auto';
      }
    }

    _renderSparkline(history) {
      this.sparkSvg.innerHTML = '';
      const midLine = document.createElementNS(SVG_NS, 'line');
      midLine.setAttribute('x1', '0');
      midLine.setAttribute('y1', '14');
      midLine.setAttribute('x2', '240');
      midLine.setAttribute('y2', '14');
      midLine.setAttribute('stroke', '#2a2d36');
      midLine.setAttribute('stroke-dasharray', '3 3');
      this.sparkSvg.appendChild(midLine);

      if (!Array.isArray(history) || history.length < 2) return;
      const pts = [];
      const n = history.length;
      for (let i = 0; i < n; i++) {
        const x = (i / Math.max(1, n - 1)) * 240;
        const winPct = typeof history[i].winAfterWhitePct === 'number' ? history[i].winAfterWhitePct : 50;
        const y = Math.max(2, Math.min(26, 28 - (winPct / 100) * 28));
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      const poly = document.createElementNS(SVG_NS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', '#22c55e');
      poly.setAttribute('stroke-width', '1.8');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', pts.join(' '));
      this.sparkSvg.appendChild(poly);
    }

    update(state) {
      const { config, status, snapshot, analysis, tier, opening, explanation, gameHistory } = state;
      if (!this.overlayRoot || !config || !config.visuals.showHud) {
        this.el.style.display = 'none';
        return;
      }
      this.attachToRoot(this.overlayRoot);
      this.el.style.display = 'block';
      this.el.classList.toggle('compact', Boolean(config.visuals.hudCompact));
      this.el.classList.toggle('tiktok-mode', Boolean(config.visuals.tiktokMode));

      if (!this.dragging) {
        const pos = config.visuals.hudPosition;
        this._applyPosition(pos ? pos.x : null, pos ? pos.y : null);
      }

      const engineState = status && status.state ? status.state : 'READY';
      this.dotEl.className = 'ac-status-dot';
      if (!config.enabled) {
        // idle gray
      } else if (engineState === 'SEARCHING' || engineState === 'STOPPING') {
        this.dotEl.classList.add('searching');
      } else if (engineState === 'ERROR') {
        this.dotEl.classList.add('error');
      } else {
        this.dotEl.classList.add('ready');
      }

      this.tierEl.textContent = tier === 'vip' ? 'VIP' : tier === 'pro' ? 'PRO' : 'FREE';
      this.tierEl.className = 'ac-badge-tier' + (tier === 'pro' || tier === 'vip' ? ' pro' : '');

      if (snapshot) {
        const siteTag = snapshot.site === 'lichess.org' ? 'LI' : 'CC';
        const srcTag = snapshot.source === 'game-api' ? 'API' : 'DOM';
        this.srcEl.textContent = `${siteTag}:${srcTag}`;
      } else {
        this.srcEl.textContent = 'NO BOARD';
      }

      this.btnPower.classList.toggle('active', Boolean(config.enabled));
      this.btnAutoplay.classList.toggle('active', Boolean(config.autoplay && config.autoplay.enabled));
      this.btnArrows.classList.toggle('active', Boolean(config.overlayVisible));
      this.btnThreat.classList.toggle('active', Boolean(config.visuals.showThreatArrow));
      this.btnTiktok.classList.toggle('active', Boolean(config.visuals.tiktokMode));
      this.btnSide.textContent =
        config.engine.sideOverride === 'w' ? 'Белые' : config.engine.sideOverride === 'b' ? 'Черные' : 'Auto';
      this.btnCompact.textContent = config.visuals.hudCompact ? '+' : '−';

      this.actionsEl.style.display = config.visuals.tiktokMode ? 'none' : 'flex';
      this.autoplayEl.style.display =
        config.enabled && config.autoplay && config.autoplay.enabled ? 'flex' : 'none';

      if (!config.enabled) {
        this.metaEl.textContent = 'Движок выключен';
      } else if (analysis && analysis.depth) {
        const npsK = analysis.nps ? `${Math.round(analysis.nps / 1000)}k n/s` : '';
        const flag = analysis.isFinal ? 'готово' : 'поиск';
        this.metaEl.textContent = `D${analysis.depth} · ${flag} · ${npsK}`;
      } else if (engineState === 'SEARCHING') {
        this.metaEl.textContent = 'Расчёт позиции…';
      } else {
        this.metaEl.textContent = 'Ожидание хода';
      }

      if (opening && config.assist.openingBook && !config.visuals.hudCompact) {
        this.openingEl.style.display = 'block';
        this.openingEl.textContent = `${opening.eco} · ${opening.nameRu}`;
      } else {
        this.openingEl.style.display = 'none';
      }

      if (config.visuals.showSparkline && Array.isArray(gameHistory) && gameHistory.length > 0 && !config.visuals.hudCompact) {
        const wAcc = Utils.computeSideAccuracy(gameHistory, 'w');
        const bAcc = Utils.computeSideAccuracy(gameHistory, 'b');
        this.accRowEl.style.display = 'flex';
        this.accWhiteEl.textContent = `Белые ${wAcc !== null ? wAcc.toFixed(1) + '%' : '—'}`;
        this.accBlackEl.textContent = `Черные ${bAcc !== null ? bAcc.toFixed(1) + '%' : '—'}`;
        this.sparkWrapEl.style.display = 'block';
        this._renderSparkline(gameHistory);
      } else {
        this.accRowEl.style.display = 'none';
        this.sparkWrapEl.style.display = 'none';
      }

      if (explanation && config.assist.moveExplainer && !config.visuals.hudCompact) {
        this.coachEl.style.display = 'block';
        this.coachEl.textContent = `${explanation.shortTag}: ${explanation.textRu}`;
      } else {
        this.coachEl.style.display = 'none';
      }

      this.linesEl.innerHTML = '';
      if (config.visuals.hudCompact || !analysis || !Array.isArray(analysis.lines) || analysis.lines.length === 0) {
        return;
      }

      const fen = analysis.fen;
      const turn = analysis.turn || 'w';
      const limit = Math.min(3, analysis.lines.length);
      for (let i = 0; i < limit; i++) {
        const line = analysis.lines[i];
        const row = document.createElement('div');
        row.className = 'ac-hud-line' + (i === (analysis.selectedIndex || 0) ? ' primary' : '');

        const rank = document.createElement('span');
        rank.className = 'ac-hud-rank';
        rank.textContent = `#${i + 1}`;

        const ev = document.createElement('span');
        ev.className = 'ac-hud-eval';
        const ws = Utils.normalizeScoreToWhite(line.scoreType, line.scoreValue, turn);
        ev.textContent = Utils.formatEval(ws);

        const pv = document.createElement('span');
        pv.className = 'ac-hud-pv';
        pv.textContent = Utils.pvToSan(fen, line.pv, 5).join(' ');

        row.appendChild(rank);
        row.appendChild(ev);
        row.appendChild(pv);
        this.linesEl.appendChild(row);
      }
    }
  }

  return { FloatingHud };
});
