(function () {
  'use strict';

  const { DEFAULT_CONFIG, mergeConfig } = globalThis.AeroChessDefaults;
  const Utils = globalThis.AeroChessUtils;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const PIECE_UNICODE = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟'
  };

  let config = mergeConfig(DEFAULT_CONFIG);
  let lastState = null;
  let lastStatus = null;

  const $ = (id) => document.getElementById(id);

  function elSvg(tag, attrs) {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) n.setAttribute(k, String(v));
      }
    }
    return n;
  }

  function drawBoard(fen, flipped, lines, turn) {
    const svg = $('spBoard');
    svg.innerHTML = '';

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const col = flipped ? 7 - f : f;
        const row = flipped ? r : 7 - r;
        const light = (f + r) % 2 === 1;
        svg.appendChild(elSvg('rect', {
          x: col * 50,
          y: row * 50,
          width: 50,
          height: 50,
          fill: light ? '#2c303a' : '#1b1d24'
        }));
      }
    }

    const v = fen ? Utils.validateFen(fen) : { valid: false };
    if (v.valid) {
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = v.board[r][f];
          if (!p) continue;
          const col = flipped ? 7 - f : f;
          const row = flipped ? r : 7 - r;
          const isW = p === p.toUpperCase();
          const txt = elSvg('text', {
            x: col * 50 + 25,
            y: row * 50 + 36,
            'text-anchor': 'middle',
            'font-size': '33',
            fill: isW ? '#f4f2ec' : '#090a0d',
            stroke: isW ? '#111214' : '#787d87',
            'stroke-width': isW ? '0.6' : '0.8'
          });
          txt.textContent = PIECE_UNICODE[p] || p;
          svg.appendChild(txt);
        }
      }
    }

    if (Array.isArray(lines) && lines.length > 0) {
      const colors = ['#22c55e', '#38bdf8', '#d9a441'];
      for (let i = Math.min(2, lines.length) - 1; i >= 0; i--) {
        const parsed = Utils.parseUciMove(lines[i].pv && lines[i].pv[0]);
        if (!parsed) continue;
        const s = Utils.squareToSvgCoords(parsed.fromFile, parsed.fromRank, flipped);
        const e = Utils.squareToSvgCoords(parsed.toFile, parsed.toRank, flipped);
        const sx = s.x * 0.5;
        const sy = s.y * 0.5;
        const ex = e.x * 0.5;
        const ey = e.y * 0.5;
        const angle = Math.atan2(ey - sy, ex - sx);
        const head = 12;
        const stopX = ex - Math.cos(angle) * (head * 0.65);
        const stopY = ey - Math.sin(angle) * (head * 0.65);

        svg.appendChild(elSvg('line', {
          x1: sx, y1: sy, x2: stopX, y2: stopY,
          stroke: colors[i],
          'stroke-width': i === 0 ? 7 : 4.5,
          'stroke-linecap': 'round',
          opacity: i === 0 ? 0.92 : 0.65
        }));

        const bx = ex - Math.cos(angle) * head;
        const by = ey - Math.sin(angle) * head;
        const px = -Math.sin(angle) * (i === 0 ? 8 : 5.5);
        const py = Math.cos(angle) * (i === 0 ? 8 : 5.5);
        svg.appendChild(elSvg('polygon', {
          points: `${ex},${ey} ${bx + px},${by + py} ${bx - px},${by - py}`,
          fill: colors[i],
          opacity: i === 0 ? 0.95 : 0.7
        }));
      }
    }
  }

  function render() {
    $('spToggleEngine').classList.toggle('active', Boolean(config.enabled));
    $('spToggleAutoplay').classList.toggle('active', Boolean(config.autoplay && config.autoplay.enabled));
    const isSidepanelOnly = config.stealth && config.stealth.overlayMode === 'sidepanel-only';
    $('spToggleOverlayMode').textContent = isSidepanelOnly ? 'Режим: 0-DOM' : 'Режим: Shadow';
    $('spToggleOverlayMode').classList.toggle('active', isSidepanelOnly);

    const dot = $('spDot');
    dot.className = 'sp-dot';
    if (lastStatus) {
      if (lastStatus.state === 'SEARCHING' || lastStatus.state === 'STOPPING') dot.classList.add('searching');
      else if (lastStatus.state === 'ERROR') dot.classList.add('error');
      else dot.classList.add('ready');
    }

    if (!lastState) {
      drawBoard(null, false, [], 'w');
      return;
    }

    const tierEl = $('spTier');
    tierEl.textContent = (lastState.tier || 'free').toUpperCase();
    tierEl.classList.toggle('pro', lastState.tier === 'pro' || lastState.tier === 'vip');

    $('spSite').textContent = lastState.site === 'lichess.org' ? 'Lichess' : 'Chess.com';

    const analysis = lastState.analysis;
    const lines = analysis && Array.isArray(analysis.lines) ? analysis.lines : [];
    const turn = lastState.turn || 'w';
    drawBoard(lastState.fen, Boolean(lastState.flipped), lines, turn);

    if (lines[0]) {
      const ws = Utils.normalizeScoreToWhite(lines[0].scoreType, lines[0].scoreValue, turn);
      $('spEvalWhite').style.height = `${Utils.evalToWinPercent(ws)}%`;
      $('spEvalText').textContent = Utils.formatEval(ws);
    }

    $('spMeta').textContent = analysis && analysis.depth
      ? `D${analysis.depth} · ${analysis.isFinal ? 'готово' : 'поиск'} · ${Math.round((analysis.nps || 0) / 1000)}k n/s`
      : 'Позиция синхронизирована';

    if (lastState.opening) {
      $('spOpening').style.display = 'block';
      $('spOpening').textContent = `${lastState.opening.eco} · ${lastState.opening.nameRu}`;
    } else {
      $('spOpening').style.display = 'none';
    }

    if (lastState.explanation) {
      $('spCoach').style.display = 'block';
      $('spCoach').textContent = `${lastState.explanation.shortTag}: ${lastState.explanation.textRu}`;
    } else {
      $('spCoach').style.display = 'none';
    }

    if (Array.isArray(lastState.gameHistory) && lastState.gameHistory.length > 0) {
      const wAcc = Utils.computeSideAccuracy(lastState.gameHistory, 'w');
      const bAcc = Utils.computeSideAccuracy(lastState.gameHistory, 'b');
      $('spAccRow').style.display = 'flex';
      $('spAccW').textContent = `Белые ${wAcc !== null ? wAcc.toFixed(1) + '%' : '—'}`;
      $('spAccB').textContent = `Черные ${bAcc !== null ? bAcc.toFixed(1) + '%' : '—'}`;
    } else {
      $('spAccRow').style.display = 'none';
    }

    const linesEl = $('spLines');
    linesEl.innerHTML = '';
    for (let i = 0; i < Math.min(3, lines.length); i++) {
      const row = document.createElement('div');
      row.className = 'sp-line' + (i === 0 ? ' primary' : '');
      const ws = Utils.normalizeScoreToWhite(lines[i].scoreType, lines[i].scoreValue, turn);
      row.innerHTML =
        `<span class="sp-line-eval">${Utils.formatEval(ws)}</span>` +
        `<span class="sp-line-pv">${Utils.pvToSan(lastState.fen, lines[i].pv, 5).join(' ')}</span>`;
      linesEl.appendChild(row);
    }
  }

  function refreshBridgeHealth() {
    chrome.runtime.sendMessage({ type: 'POPUP_COMMAND', command: 'OS_INPUT_HEALTH' })
      .then((res) => {
        const el = $('spBridge');
        if (res && res.ok) {
          el.textContent = 'OS: OK';
          el.classList.add('ok');
        } else {
          el.textContent = 'OS: OFF';
          el.classList.remove('ok');
        }
      })
      .catch(() => {});
  }

  $('spToggleEngine').addEventListener('click', () => {
    config.enabled = !config.enabled;
    chrome.storage.local.set({ config }).catch(() => {});
  });

  $('spToggleAutoplay').addEventListener('click', () => {
    config.autoplay.enabled = !config.autoplay.enabled;
    chrome.storage.local.set({ config }).catch(() => {});
  });

  $('spToggleOverlayMode').addEventListener('click', () => {
    config.stealth.overlayMode = config.stealth.overlayMode === 'sidepanel-only' ? 'shadow' : 'sidepanel-only';
    chrome.storage.local.set({ config }).catch(() => {});
  });

  chrome.storage.local.get('config').then((res) => {
    if (res && res.config) config = mergeConfig(res.config);
    render();
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.config) {
      config = mergeConfig(changes.config.newValue);
      render();
    }
  });

  const port = chrome.runtime.connect({ name: 'aerochess-sidepanel' });
  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'TAB_STATE') {
      lastState = msg.state;
      render();
    } else if (msg.type === 'ENGINE_STATUS') {
      lastStatus = msg.status;
      render();
    }
  });

  refreshBridgeHealth();
  setInterval(refreshBridgeHealth, 6000);
})();
