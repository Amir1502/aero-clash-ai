(function (root, factory) {
  const api = factory(root.AeroChessUtils, root.AeroOpeningBook, root.AeroMoveExplainer);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroGameReview = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils, OpeningBook, Explainer) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  class GameReviewModal {
    constructor(overlayRoot, handlers) {
      this.overlayRoot = overlayRoot;
      this.handlers = handlers || {};
      this.backdrop = null;
      this.running = false;
      this.aborted = false;
      this.results = [];
      this.onlyErrors = false;
    }

    isOpen() {
      return Boolean(this.backdrop);
    }

    close() {
      this.aborted = true;
      this.running = false;
      if (this.backdrop && this.backdrop.parentNode) {
        this.backdrop.parentNode.removeChild(this.backdrop);
      }
      this.backdrop = null;
      if (typeof this.handlers.onClose === 'function') {
        this.handlers.onClose();
      }
    }

    async open(gameHistory, opts) {
      if (this.backdrop) this.close();
      const { analyzeFenFn, isPro, maxPlies } = opts || {};
      const allMoves = Array.isArray(gameHistory) ? gameHistory : [];
      const limit = isPro ? allMoves.length : Math.min(allMoves.length, maxPlies || 10);
      const slice = allMoves.slice(0, limit);

      this.aborted = false;
      this.running = true;
      this.results = [];
      this.onlyErrors = false;

      this._buildModal(allMoves.length, limit, isPro);

      if (slice.length === 0) {
        this._setStatus('Нет записанных ходов для разбора. Сыграйте хотя бы 1 ход.');
        this.running = false;
        return;
      }

      for (let i = 0; i < slice.length; i++) {
        if (this.aborted) return;
        const item = slice[i];
        this._setProgress(i + 1, slice.length, `Анализ полухода ${i + 1} из ${slice.length}…`);

        let evalBefore = item.evalBefore;
        let evalAfter = item.evalAfter;
        let bestUci = item.bestMoveBefore || null;
        let bestLine = null;

        try {
          if (typeof analyzeFenFn === 'function') {
            if (!evalBefore && item.fenBefore) {
              const resBefore = await analyzeFenFn(item.fenBefore);
              if (this.aborted) return;
              if (resBefore && resBefore.lines && resBefore.lines[0]) {
                bestLine = resBefore.lines[0];
                bestUci = bestLine.pv[0];
                const vB = Utils.validateFen(item.fenBefore);
                const ws = Utils.normalizeScoreToWhite(bestLine.scoreType, bestLine.scoreValue, vB.valid ? vB.turn : 'w');
                evalBefore = Utils.evalToWinPercent(ws);
              }
            }
            if (item.fenAfter) {
              const resAfter = await analyzeFenFn(item.fenAfter);
              if (this.aborted) return;
              if (resAfter && resAfter.lines && resAfter.lines[0]) {
                const lineA = resAfter.lines[0];
                const vA = Utils.validateFen(item.fenAfter);
                const wsA = Utils.normalizeScoreToWhite(lineA.scoreType, lineA.scoreValue, vA.valid ? vA.turn : 'w');
                evalAfter = Utils.evalToWinPercent(wsA);
              }
            }
          }
        } catch (_) {}

        const side = item.side || 'w';
        const winBeforeSide = side === 'w' ? (evalBefore ?? 50) : 100 - (evalBefore ?? 50);
        const winAfterSide = side === 'w' ? (evalAfter ?? 50) : 100 - (evalAfter ?? 50);
        const isBook = OpeningBook && item.fenBefore && item.uci ? OpeningBook.isBookMove(item.fenBefore, item.uci) : false;
        const isBest = Boolean(bestUci && item.uci && bestUci === item.uci);
        const acc = Utils.computeMoveAccuracy(winBeforeSide, winAfterSide);
        const cls = Utils.classifyMove({
          winBefore: winBeforeSide,
          winAfter: winAfterSide,
          isBook,
          isBestMove: isBest,
          isSacrifice: Boolean(item.isSacrifice)
        });

        const openInfo = OpeningBook && item.fenBefore ? OpeningBook.lookupOpening(item.fenBefore) : null;
        const coach = Explainer && item.fenBefore && bestUci
          ? Explainer.explainMove(item.fenBefore, bestUci, bestLine, openInfo)
          : null;

        this.results.push({
          ply: i + 1,
          side,
          san: item.san || item.uci || '—',
          uci: item.uci,
          bestSan: bestUci && item.fenBefore ? Utils.uciToSan(item.fenBefore, bestUci) : '—',
          accuracy: acc,
          winAfterWhitePct: evalAfter ?? 50,
          classification: cls,
          coachText: coach ? coach.textRu : ''
        });
        this._renderResults();
      }

      this.running = false;
      this._setStatus(`Разбор завершён (${this.results.length} полуходов)`);
    }

    _buildModal(totalCount, limitCount, isPro) {
      if (!this.overlayRoot) return;
      this.backdrop = document.createElement('div');
      this.backdrop.className = 'ac-review-backdrop';

      const modal = document.createElement('div');
      modal.className = 'ac-review-modal';

      const header = document.createElement('div');
      header.className = 'ac-review-header';
      const title = document.createElement('div');
      title.className = 'ac-review-title';
      title.textContent = 'Разбор партии (Stockfish 19)';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ac-hud-btn';
      closeBtn.style.flex = '0 0 auto';
      closeBtn.textContent = 'Закрыть';
      closeBtn.addEventListener('click', () => this.close());
      header.appendChild(title);
      header.appendChild(closeBtn);

      const body = document.createElement('div');
      body.className = 'ac-review-body';

      this.statusEl = document.createElement('div');
      this.statusEl.style.fontSize = '11.5px';
      this.statusEl.style.color = '#8e939e';
      this.statusEl.textContent = 'Подготовка…';

      const progWrap = document.createElement('div');
      progWrap.className = 'ac-review-progress';
      this.progFill = document.createElement('div');
      this.progFill.className = 'ac-review-progress-fill';
      progWrap.appendChild(this.progFill);

      const summary = document.createElement('div');
      summary.className = 'ac-review-summary';
      this.whiteCard = document.createElement('div');
      this.whiteCard.className = 'ac-review-card';
      this.whiteCard.innerHTML = '<span>Точность белых</span><span class="ac-review-acc-num">—</span>';
      this.blackCard = document.createElement('div');
      this.blackCard.className = 'ac-review-card';
      this.blackCard.innerHTML = '<span>Точность черных</span><span class="ac-review-acc-num">—</span>';
      summary.appendChild(this.whiteCard);
      summary.appendChild(this.blackCard);

      this.chartSvg = document.createElementNS(SVG_NS, 'svg');
      this.chartSvg.setAttribute('class', 'ac-review-chart');
      this.chartSvg.setAttribute('viewBox', '0 0 600 88');
      this.chartSvg.setAttribute('preserveAspectRatio', 'none');

      const tableWrap = document.createElement('div');
      this.table = document.createElement('table');
      this.table.className = 'ac-review-table';
      this.table.innerHTML =
        '<thead><tr><th>#</th><th>Ход</th><th>Оценка</th><th>Лучший</th><th>Комментарий</th></tr></thead><tbody></tbody>';
      this.tbody = this.table.querySelector('tbody');
      tableWrap.appendChild(this.table);

      body.appendChild(this.statusEl);
      body.appendChild(progWrap);

      if (!isPro && totalCount > limitCount) {
        const note = document.createElement('div');
        note.className = 'ac-review-note';
        note.textContent = `Free-тариф разбирает первые ${limitCount} полуходов из ${totalCount}. Полный разбор партии доступен в Pro.`;
        body.appendChild(note);
      }

      body.appendChild(summary);
      body.appendChild(this.chartSvg);
      body.appendChild(tableWrap);

      const footer = document.createElement('div');
      footer.className = 'ac-review-footer';

      const filterBtn = document.createElement('button');
      filterBtn.type = 'button';
      filterBtn.className = 'ac-hud-btn';
      filterBtn.style.flex = '0 0 auto';
      filterBtn.textContent = 'Только ошибки';
      filterBtn.addEventListener('click', () => {
        this.onlyErrors = !this.onlyErrors;
        filterBtn.classList.toggle('active', this.onlyErrors);
        this._renderResults();
      });

      const rightBtns = document.createElement('div');
      rightBtns.style.display = 'flex';
      rightBtns.style.gap = '6px';

      const pgnBtn = document.createElement('button');
      pgnBtn.type = 'button';
      pgnBtn.className = 'ac-hud-btn';
      pgnBtn.textContent = 'Копировать PGN';
      pgnBtn.addEventListener('click', () => {
        const pgn = this._buildPgn();
        if (navigator.clipboard) navigator.clipboard.writeText(pgn).catch(() => {});
        pgnBtn.textContent = 'Скопировано';
        setTimeout(() => { pgnBtn.textContent = 'Копировать PGN'; }, 1400);
      });

      const jsonBtn = document.createElement('button');
      jsonBtn.type = 'button';
      jsonBtn.className = 'ac-hud-btn';
      jsonBtn.textContent = 'Скачать JSON';
      jsonBtn.addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(this.results, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'aerochess-review.json';
        a.click();
        URL.revokeObjectURL(url);
      });

      rightBtns.appendChild(pgnBtn);
      rightBtns.appendChild(jsonBtn);
      footer.appendChild(filterBtn);
      footer.appendChild(rightBtns);

      modal.appendChild(header);
      modal.appendChild(body);
      modal.appendChild(footer);
      this.backdrop.appendChild(modal);
      this.overlayRoot.appendChild(this.backdrop);
    }

    _setStatus(text) {
      if (this.statusEl) this.statusEl.textContent = text;
    }

    _setProgress(done, total, text) {
      if (this.progFill) {
        this.progFill.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
      }
      this._setStatus(text);
    }

    _buildPgn() {
      const tokens = [];
      for (let i = 0; i < this.results.length; i++) {
        const r = this.results[i];
        if (r.side === 'w') {
          tokens.push(`${Math.floor(i / 2) + 1}. ${r.san}`);
        } else {
          tokens.push(r.san);
        }
      }
      return tokens.join(' ');
    }

    _renderResults() {
      const wAcc = Utils.computeSideAccuracy(this.results, 'w');
      const bAcc = Utils.computeSideAccuracy(this.results, 'b');
      this.whiteCard.querySelector('.ac-review-acc-num').textContent =
        wAcc !== null ? `${wAcc.toFixed(1)}%` : '—';
      this.blackCard.querySelector('.ac-review-acc-num').textContent =
        bAcc !== null ? `${bAcc.toFixed(1)}%` : '—';

      // Render chart
      this.chartSvg.innerHTML = '';
      const mid = document.createElementNS(SVG_NS, 'line');
      mid.setAttribute('x1', '0');
      mid.setAttribute('y1', '44');
      mid.setAttribute('x2', '600');
      mid.setAttribute('y2', '44');
      mid.setAttribute('stroke', '#2a2d36');
      mid.setAttribute('stroke-dasharray', '4 4');
      this.chartSvg.appendChild(mid);

      if (this.results.length >= 2) {
        const pts = this.results.map((r, idx) => {
          const x = (idx / (this.results.length - 1)) * 600;
          const y = Math.max(4, Math.min(84, 88 - (r.winAfterWhitePct / 100) * 88));
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        const poly = document.createElementNS(SVG_NS, 'polyline');
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', '#22c55e');
        poly.setAttribute('stroke-width', '2');
        poly.setAttribute('points', pts.join(' '));
        this.chartSvg.appendChild(poly);
      }

      // Render table
      this.tbody.innerHTML = '';
      const rows = this.onlyErrors
        ? this.results.filter((r) => ['inaccuracy', 'mistake', 'blunder'].includes(r.classification.code))
        : this.results;

      for (const r of rows) {
        const tr = document.createElement('tr');
        const moveNum = `${Math.ceil(r.ply / 2)}${r.side === 'w' ? '.' : '...'}`;
        tr.innerHTML =
          `<td>${moveNum}</td>` +
          `<td><strong>${r.san}</strong></td>` +
          `<td><span class="ac-review-pill" style="background:${r.classification.color}">${r.classification.symbol} ${r.classification.labelRu}</span></td>` +
          `<td>${r.bestSan}</td>` +
          `<td style="color:#8e939e">${r.coachText || '—'}</td>`;
        this.tbody.appendChild(tr);
      }
    }
  }

  return { GameReviewModal };
});
