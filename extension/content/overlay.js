(function (root, factory) {
  const api = factory(root.AeroChessUtils);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroChessOverlay = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function elSvg(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) {
          node.setAttribute(k, String(v));
        }
      }
    }
    return node;
  }

  class BoardOverlay {
    constructor() {
      this.mode = 'shadow'; // 'shadow' | 'sidepanel-only'
      this.host = null;
      this.shadow = null;
      this.root = null;
      this.stage = null;
      this.svg = null;
      this.defs = null;
      this.highlightsLayer = null;
      this.arrowsLayer = null;
      this.badgesLayer = null;
      this.classBadgeLayer = null;
      this.evalBar = null;
      this.evalWhite = null;
      this.evalTopLabel = null;
      this.evalBottomLabel = null;
      this.wdlStrip = null;
      this.wdlW = null;
      this.wdlD = null;
      this.wdlL = null;
      this.alertBanner = null;

      this.boardEl = null;
      this.resizeObserver = null;
      this.rafPending = false;
      this.lastData = null;
      this.lastConfig = null;
      this.lastFlipped = false;
      this.alertTimer = null;

      this._onScrollOrResize = () => this.scheduleSync();
    }

    setMode(mode) {
      const next = mode === 'sidepanel-only' ? 'sidepanel-only' : 'shadow';
      if (this.mode === next) return;
      this.mode = next;
      if (next === 'sidepanel-only') {
        this._unmountDom();
      } else {
        this.mount();
      }
    }

    _unmountDom() {
      if (this.host && this.host.parentNode) {
        this.host.parentNode.removeChild(this.host);
      }
      this.host = null;
      this.shadow = null;
      this.root = null;
      this.stage = null;
      this.svg = null;
      this.evalBar = null;
      this.alertBanner = null;
    }

    mount() {
      if (this.mode === 'sidepanel-only') return;
      if (this.root) return;

      // Anonymous neutral host element with closed Shadow DOM
      this.host = document.createElement('div');
      this.host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
      this.shadow = this.host.attachShadow({ mode: 'closed' });

      const styleEl = document.createElement('style');
      styleEl.textContent = globalThis.AeroOverlayCssText || '';
      this.shadow.appendChild(styleEl);

      this.root = document.createElement('div');
      this.root.className = 'ac-root';

      this.stage = document.createElement('div');
      this.stage.className = 'ac-stage';

      this.svg = elSvg('svg', {
        class: 'ac-svg',
        viewBox: '0 0 800 800',
        preserveAspectRatio: 'none'
      });

      this.defs = elSvg('defs');
      const filter = elSvg('filter', {
        id: 'ac-glow',
        x: '-30%',
        y: '-30%',
        width: '160%',
        height: '160%'
      });
      filter.appendChild(elSvg('feGaussianBlur', { stdDeviation: '5', result: 'blur' }));
      const merge = elSvg('feMerge');
      merge.appendChild(elSvg('feMergeNode', { in: 'blur' }));
      merge.appendChild(elSvg('feMergeNode', { in: 'SourceGraphic' }));
      filter.appendChild(merge);
      this.defs.appendChild(filter);
      this.svg.appendChild(this.defs);

      this.highlightsLayer = elSvg('g');
      this.arrowsLayer = elSvg('g');
      this.badgesLayer = elSvg('g');
      this.classBadgeLayer = elSvg('g');
      this.svg.appendChild(this.highlightsLayer);
      this.svg.appendChild(this.arrowsLayer);
      this.svg.appendChild(this.badgesLayer);
      this.svg.appendChild(this.classBadgeLayer);

      this.stage.appendChild(this.svg);
      this.root.appendChild(this.stage);

      this.evalBar = document.createElement('div');
      this.evalBar.className = 'ac-eval-bar';
      this.evalBar.style.display = 'none';

      const track = document.createElement('div');
      track.className = 'ac-eval-track';

      this.evalWhite = document.createElement('div');
      this.evalWhite.className = 'ac-eval-white';
      this.evalWhite.style.height = '50%';
      this.evalWhite.style.bottom = '0';

      this.evalTopLabel = document.createElement('div');
      this.evalTopLabel.className = 'ac-eval-label top';

      this.evalBottomLabel = document.createElement('div');
      this.evalBottomLabel.className = 'ac-eval-label bottom';

      track.appendChild(this.evalWhite);
      track.appendChild(this.evalTopLabel);
      track.appendChild(this.evalBottomLabel);

      this.wdlStrip = document.createElement('div');
      this.wdlStrip.className = 'ac-wdl-strip';
      this.wdlW = document.createElement('div');
      this.wdlW.className = 'ac-wdl-w';
      this.wdlD = document.createElement('div');
      this.wdlD.className = 'ac-wdl-d';
      this.wdlL = document.createElement('div');
      this.wdlL.className = 'ac-wdl-l';
      this.wdlStrip.appendChild(this.wdlW);
      this.wdlStrip.appendChild(this.wdlD);
      this.wdlStrip.appendChild(this.wdlL);

      this.evalBar.appendChild(track);
      this.evalBar.appendChild(this.wdlStrip);
      this.root.appendChild(this.evalBar);

      this.alertBanner = document.createElement('div');
      this.alertBanner.className = 'ac-alert-banner';
      this.alertBanner.style.display = 'none';
      this.root.appendChild(this.alertBanner);

      this.shadow.appendChild(this.root);
      document.documentElement.appendChild(this.host);
      window.addEventListener('scroll', this._onScrollOrResize, true);
      window.addEventListener('resize', this._onScrollOrResize);
    }

    getRootElement() {
      this.mount();
      return this.root;
    }

    attachBoard(boardEl) {
      if (this.mode === 'sidepanel-only') return;
      this.mount();
      if (this.boardEl === boardEl) {
        this.scheduleSync();
        return;
      }
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      this.boardEl = boardEl;
      if (this.boardEl && typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(() => this.scheduleSync());
        this.resizeObserver.observe(this.boardEl);
      }
      this.scheduleSync();
    }

    scheduleSync() {
      if (this.mode === 'sidepanel-only' || this.rafPending) return;
      this.rafPending = true;
      requestAnimationFrame(() => {
        this.rafPending = false;
        this.syncRect();
      });
    }

    syncRect() {
      if (this.mode === 'sidepanel-only' || !this.stage) return;
      if (!this.boardEl || !document.contains(this.boardEl)) {
        this.stage.style.display = 'none';
        if (this.evalBar) this.evalBar.style.display = 'none';
        return;
      }
      const rect = this.boardEl.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) {
        this.stage.style.display = 'none';
        this.evalBar.style.display = 'none';
        return;
      }
      this.stage.style.display = 'block';
      this.stage.style.left = `${rect.left}px`;
      this.stage.style.top = `${rect.top}px`;
      this.stage.style.width = `${rect.width}px`;
      this.stage.style.height = `${rect.height}px`;

      this._positionEvalBar(rect);
      this._positionAlertBanner(rect);
    }

    _positionEvalBar(rect) {
      if (!this.evalBar || !this.lastConfig) return;
      const v = this.lastConfig.visuals;
      if (!this.lastConfig.overlayVisible || !this.lastConfig.enabled || !v.showEvalBar) {
        this.evalBar.style.display = 'none';
        return;
      }
      const w = v.evalBarWidth || 22;
      const gap = 8;
      let left = v.evalBarSide === 'right' ? rect.right + gap : rect.left - w - gap;
      left = Math.max(4, Math.min(window.innerWidth - w - 4, left));

      this.evalBar.style.display = 'flex';
      this.evalBar.style.left = `${left}px`;
      this.evalBar.style.top = `${rect.top}px`;
      this.evalBar.style.width = `${w}px`;
      this.evalBar.style.height = `${rect.height}px`;
    }

    _positionAlertBanner(rect) {
      if (!this.alertBanner || this.alertBanner.style.display === 'none') return;
      this.alertBanner.style.left = `${rect.left + rect.width / 2}px`;
      this.alertBanner.style.top = `${Math.max(8, rect.top + 8)}px`;
    }

    showAlert(text, isMate) {
      if (this.mode === 'sidepanel-only' || !this.alertBanner) return;
      this.alertBanner.textContent = text;
      this.alertBanner.className = 'ac-alert-banner' + (isMate ? ' mate' : '');
      this.alertBanner.style.display = 'block';
      if (this.boardEl) {
        this._positionAlertBanner(this.boardEl.getBoundingClientRect());
      }
      if (this.alertTimer) clearTimeout(this.alertTimer);
      this.alertTimer = setTimeout(() => {
        if (this.alertBanner) this.alertBanner.style.display = 'none';
      }, 2800);
    }

    renderMoveClassBadge(toSquare, classification, flipped, enabled) {
      if (this.mode === 'sidepanel-only') return;
      this.mount();
      if (!this.classBadgeLayer) return;
      this.classBadgeLayer.innerHTML = '';

      if (!enabled || !classification || !toSquare) return;
      const parsed = Utils.parseUciMove(toSquare + toSquare);
      if (!parsed) return;

      const { x, y } = this._squareTopLeft(parsed.fromFile, parsed.fromRank, flipped);
      const cx = x + 84;
      const cy = y + 16;

      const g = elSvg('g', { class: 'ac-class-badge' });
      g.appendChild(elSvg('circle', {
        cx,
        cy,
        r: 16,
        fill: classification.color || '#81b64c',
        stroke: '#ffffff',
        'stroke-width': 2.5
      }));

      const txt = elSvg('text', {
        x: cx,
        y: cy + 5,
        'text-anchor': 'middle',
        fill: '#ffffff',
        'font-size': classification.symbol.length > 1 ? '13' : '15',
        'font-weight': '900',
        'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
      });
      txt.textContent = classification.symbol;
      g.appendChild(txt);
      this.classBadgeLayer.appendChild(g);
    }

    clear() {
      this.lastData = null;
      if (this.highlightsLayer) this.highlightsLayer.innerHTML = '';
      if (this.arrowsLayer) this.arrowsLayer.innerHTML = '';
      if (this.badgesLayer) this.badgesLayer.innerHTML = '';
    }

    render(data, config, flipped) {
      if (this.mode === 'sidepanel-only') return;
      this.mount();
      this.lastData = data;
      this.lastConfig = config;
      this.lastFlipped = Boolean(flipped);

      this.syncRect();
      this.highlightsLayer.innerHTML = '';
      this.arrowsLayer.innerHTML = '';
      this.badgesLayer.innerHTML = '';

      if (!config.enabled || !config.overlayVisible || !data || !Array.isArray(data.lines) || data.lines.length === 0) {
        return;
      }

      const v = config.visuals;
      const lines = data.lines;
      const selectedIdx = data.selectedIndex || 0;
      const orderedLines = [];
      if (lines[selectedIdx]) orderedLines.push(lines[selectedIdx]);
      for (let i = 0; i < lines.length; i++) {
        if (i !== selectedIdx) orderedLines.push(lines[i]);
      }

      const maxDraw = Math.min(v.maxArrows, config.engine.multiPv, orderedLines.length);
      const colors = [v.colors.primary, v.colors.secondary, v.colors.tertiary, '#a78bfa', '#94a3b8'];

      const primaryMove = Utils.parseUciMove(orderedLines[0].pv[0]);
      if (primaryMove && v.showSquareHighlights) {
        this._drawSquareHighlight(primaryMove.fromFile, primaryMove.fromRank, v.colors.highlightFrom, v.highlightStyle, flipped);
        this._drawSquareHighlight(primaryMove.toFile, primaryMove.toRank, v.colors.highlightTo, v.highlightStyle, flipped);
      }

      for (let i = maxDraw - 1; i >= 0; i--) {
        const line = orderedLines[i];
        const parsed = Utils.parseUciMove(line.pv[0]);
        if (!parsed) continue;
        const opacity = i === 0 ? v.arrowOpacity : Math.max(0.25, v.arrowOpacity * (0.68 - i * 0.1));
        const width = i === 0 ? v.arrowWidth : Math.max(4, v.arrowWidth * (0.76 - i * 0.08));
        this._drawArrow(parsed, {
          color: colors[i] || colors[0],
          width,
          opacity,
          headScale: v.headScale,
          style: v.arrowStyle,
          knightLShape: v.knightLShape,
          animate: v.animateArrows,
          dashed: false
        }, flipped);

        if (v.showMoveBadges) {
          this._drawBadge(parsed, line, data.turn, i + 1, colors[i] || colors[0], flipped);
        }
      }

      if (v.showThreatArrow && orderedLines[0].pv.length >= 2) {
        const threatMove = Utils.parseUciMove(orderedLines[0].pv[1]);
        if (threatMove) {
          this._drawArrow(threatMove, {
            color: v.colors.threat,
            width: Math.max(5, v.arrowWidth * 0.72),
            opacity: Math.min(0.85, v.arrowOpacity),
            headScale: v.headScale * 0.9,
            style: v.arrowStyle === 'neon' ? 'neon' : 'classic',
            knightLShape: false,
            animate: v.animateArrows,
            dashed: true
          }, flipped);
        }
      }

      this._updateEvalBar(orderedLines[0], data.turn, flipped, v);
    }

    _squareTopLeft(file, rank, flipped) {
      const f = flipped ? 7 - file : file;
      const r = flipped ? rank : 7 - rank;
      return { x: f * 100, y: r * 100 };
    }

    _drawSquareHighlight(file, rank, color, style, flipped) {
      const { x, y } = this._squareTopLeft(file, rank, flipped);
      if (style === 'border') {
        this.highlightsLayer.appendChild(elSvg('rect', {
          x: x + 3,
          y: y + 3,
          width: 94,
          height: 94,
          rx: 8,
          fill: 'none',
          stroke: color,
          'stroke-width': 5,
          'stroke-opacity': 0.85
        }));
      } else if (style === 'fill') {
        this.highlightsLayer.appendChild(elSvg('rect', {
          x: x + 1,
          y: y + 1,
          width: 98,
          height: 98,
          fill: color,
          'fill-opacity': 0.28
        }));
      } else {
        this.highlightsLayer.appendChild(elSvg('rect', {
          x: x + 3,
          y: y + 3,
          width: 94,
          height: 94,
          rx: 10,
          fill: color,
          'fill-opacity': 0.16,
          stroke: color,
          'stroke-width': 4,
          'stroke-opacity': 0.82,
          filter: 'url(#ac-glow)'
        }));
      }
    }

    _drawArrow(parsed, opts, flipped) {
      const start = Utils.squareToSvgCoords(parsed.fromFile, parsed.fromRank, flipped);
      const end = Utils.squareToSvgCoords(parsed.toFile, parsed.toRank, flipped);

      const df = Math.abs(parsed.toFile - parsed.fromFile);
      const dr = Math.abs(parsed.toRank - parsed.fromRank);
      const isKnight = (df === 2 && dr === 1) || (df === 1 && dr === 2);

      const headLen = Math.max(20, opts.width * 2.2 * opts.headScale);
      const headHalfW = Math.max(12, opts.width * 1.35 * opts.headScale);

      let pathD = '';
      let angle = 0;
      const tipX = end.x;
      const tipY = end.y;

      if (isKnight && (opts.style === 'curved' || opts.knightLShape) && !opts.dashed) {
        const mid = Math.abs(end.x - start.x) > Math.abs(end.y - start.y)
          ? { x: end.x, y: start.y }
          : { x: start.x, y: end.y };
        angle = Math.atan2(end.y - mid.y, end.x - mid.x);
        const stopX = tipX - Math.cos(angle) * (headLen * 0.72);
        const stopY = tipY - Math.sin(angle) * (headLen * 0.72);
        pathD = `M ${start.x} ${start.y} Q ${mid.x} ${mid.y} ${stopX} ${stopY}`;
      } else {
        angle = Math.atan2(end.y - start.y, end.x - start.x);
        const len = Math.hypot(end.x - start.x, end.y - start.y);
        const trimStart = Math.min(18, len * 0.15);
        const sx = start.x + Math.cos(angle) * trimStart;
        const sy = start.y + Math.sin(angle) * trimStart;
        const stopX = tipX - Math.cos(angle) * (headLen * 0.72);
        const stopY = tipY - Math.sin(angle) * (headLen * 0.72);
        pathD = `M ${sx} ${sy} L ${stopX} ${stopY}`;
      }

      const g = elSvg('g', {
        class: opts.animate ? 'ac-arrow-anim' : '',
        opacity: opts.opacity
      });

      const strokeAttrs = {
        d: pathD,
        fill: 'none',
        stroke: opts.color,
        'stroke-width': opts.width,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round'
      };
      if (opts.dashed) {
        strokeAttrs['stroke-dasharray'] = `${opts.width * 1.1} ${opts.width * 0.85}`;
      }
      if (opts.style === 'neon') {
        strokeAttrs.filter = 'url(#ac-glow)';
      }

      g.appendChild(elSvg('path', strokeAttrs));

      if (opts.style === 'neon' && !opts.dashed) {
        g.appendChild(elSvg('path', {
          d: pathD,
          fill: 'none',
          stroke: '#ffffff',
          'stroke-width': Math.max(2, opts.width * 0.28),
          'stroke-linecap': 'round',
          'stroke-opacity': 0.65
        }));
      }

      const baseX = tipX - Math.cos(angle) * headLen;
      const baseY = tipY - Math.sin(angle) * headLen;
      const perpX = -Math.sin(angle) * headHalfW;
      const perpY = Math.cos(angle) * headHalfW;

      const p1 = `${tipX.toFixed(1)},${tipY.toFixed(1)}`;
      const p2 = `${(baseX + perpX).toFixed(1)},${(baseY + perpY).toFixed(1)}`;
      const p3 = `${(baseX - perpX).toFixed(1)},${(baseY - perpY).toFixed(1)}`;

      const head = elSvg('polygon', {
        points: `${p1} ${p2} ${p3}`,
        fill: opts.color
      });
      if (opts.style === 'neon') {
        head.setAttribute('filter', 'url(#ac-glow)');
      }
      g.appendChild(head);

      this.arrowsLayer.appendChild(g);
    }

    _drawBadge(parsed, line, turn, rankNum, color, flipped) {
      const end = Utils.squareToSvgCoords(parsed.toFile, parsed.toRank, flipped);
      const whiteScore = Utils.normalizeScoreToWhite(line.scoreType, line.scoreValue, turn);
      const evalText = Utils.formatEval(whiteScore);
      const promo = parsed.promotion ? `=${parsed.promotion.toUpperCase()}` : '';
      const label = rankNum === 1 ? `${evalText}${promo}` : `#${rankNum} ${evalText}`;

      const pillW = Math.max(46, label.length * 9 + 14);
      const pillH = 22;
      const bx = Math.max(4, Math.min(796 - pillW, end.x - pillW / 2));
      const by = Math.max(4, Math.min(796 - pillH, end.y - 44));

      const g = elSvg('g');
      g.appendChild(elSvg('rect', {
        x: bx,
        y: by,
        width: pillW,
        height: pillH,
        rx: 11,
        fill: '#0b1018',
        'fill-opacity': 0.92,
        stroke: color,
        'stroke-width': 2
      }));

      const txt = elSvg('text', {
        x: bx + pillW / 2,
        y: by + 15,
        'text-anchor': 'middle',
        fill: '#f8fafc',
        'font-size': '12',
        'font-weight': '800',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      });
      txt.textContent = label;
      g.appendChild(txt);
      this.badgesLayer.appendChild(g);
    }

    _updateEvalBar(bestLine, turn, flipped, visuals) {
      if (!this.evalBar || !visuals.showEvalBar) return;
      const whiteScore = Utils.normalizeScoreToWhite(bestLine.scoreType, bestLine.scoreValue, turn);
      const whitePct = Utils.evalToWinPercent(whiteScore);
      const evalText = Utils.formatEval(whiteScore);

      if (flipped) {
        this.evalWhite.style.top = '0';
        this.evalWhite.style.bottom = 'auto';
      } else {
        this.evalWhite.style.bottom = '0';
        this.evalWhite.style.top = 'auto';
      }
      this.evalWhite.style.height = `${whitePct}%`;

      const whiteAhead = whiteScore.type === 'mate' ? whiteScore.value > 0 : whiteScore.value >= 0;
      if (whiteAhead) {
        this.evalTopLabel.textContent = flipped ? evalText : '';
        this.evalBottomLabel.textContent = flipped ? '' : evalText;
        this.evalTopLabel.style.color = flipped ? '#111214' : '#eceae4';
        this.evalBottomLabel.style.color = flipped ? '#eceae4' : '#111214';
      } else {
        this.evalTopLabel.textContent = flipped ? '' : evalText;
        this.evalBottomLabel.textContent = flipped ? evalText : '';
        this.evalTopLabel.style.color = '#eceae4';
        this.evalBottomLabel.style.color = '#eceae4';
      }

      if (visuals.showWdlBar && bestLine.wdl) {
        const w = turn === 'b' ? bestLine.wdl.l : bestLine.wdl.w;
        const d = bestLine.wdl.d;
        const l = turn === 'b' ? bestLine.wdl.w : bestLine.wdl.l;
        const sum = Math.max(1, w + d + l);
        this.wdlStrip.style.display = 'flex';
        this.wdlW.style.width = `${(w / sum) * 100}%`;
        this.wdlD.style.width = `${(d / sum) * 100}%`;
        this.wdlL.style.width = `${(l / sum) * 100}%`;
      } else {
        this.wdlStrip.style.display = 'none';
      }
    }

    destroy() {
      window.removeEventListener('scroll', this._onScrollOrResize, true);
      window.removeEventListener('resize', this._onScrollOrResize);
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this.alertTimer) clearTimeout(this.alertTimer);
      this._unmountDom();
    }
  }

  return { BoardOverlay };
});
