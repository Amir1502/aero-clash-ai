(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroChessDomFallback = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CHESSCOM_PIECE_MAP = {
    wp: 'P', wn: 'N', wb: 'B', wr: 'R', wq: 'Q', wk: 'K',
    bp: 'p', bn: 'n', bb: 'b', br: 'r', bq: 'q', bk: 'k'
  };

  const LICHESS_ROLE_MAP = {
    pawn: 'p',
    knight: 'n',
    bishop: 'b',
    rook: 'r',
    queen: 'q',
    king: 'k'
  };

  const FILES = 'abcdefgh';

  let trackedRights = { K: true, Q: true, k: true, q: true };
  let lastPieceCount = -1;
  let remoteSelectors = null;

  function setRemoteSelectors(sel) {
    remoteSelectors = sel && typeof sel === 'object' ? sel : null;
  }

  function isLichessHost() {
    return typeof location !== 'undefined' && (location.hostname || '').toLowerCase().includes('lichess.org');
  }

  function detectChessComMode() {
    const p = (typeof location !== 'undefined' ? location.pathname : '').toLowerCase();
    if (p.includes('/puzzles')) return 'puzzles';
    if (p.includes('/analysis') || p.includes('/explorer')) return 'analysis';
    if (p.includes('/play/computer') || p.includes('/bots')) return 'bots';
    return 'live';
  }

  function detectLichessMode() {
    const p = (typeof location !== 'undefined' ? location.pathname : '').toLowerCase();
    if (p.includes('/training')) return 'puzzles';
    if (p.includes('/analysis') || p.includes('/study')) return 'analysis';
    if (p.includes('/ai')) return 'bots';
    return 'live';
  }

  function findBoard() {
    if (isLichessHost()) {
      const sel = remoteSelectors && remoteSelectors.lichess && remoteSelectors.lichess.board
        ? remoteSelectors.lichess.board
        : 'cg-board';
      return document.querySelector(sel) || document.querySelector('cg-board');
    }
    const sel = remoteSelectors && remoteSelectors.chesscom && remoteSelectors.chesscom.board
      ? remoteSelectors.chesscom.board
      : 'wc-chess-board, chess-board';
    return document.querySelector(sel) || document.querySelector('wc-chess-board') || document.querySelector('chess-board');
  }

  function updateCastlingRights(grid, count) {
    if (count === 32 && lastPieceCount !== 32) {
      trackedRights = { K: true, Q: true, k: true, q: true };
    }
    lastPieceCount = count;

    if (grid[0][4] !== 'K') {
      trackedRights.K = false;
      trackedRights.Q = false;
    } else {
      if (grid[0][7] !== 'R') trackedRights.K = false;
      if (grid[0][0] !== 'R') trackedRights.Q = false;
    }

    if (grid[7][4] !== 'k') {
      trackedRights.k = false;
      trackedRights.q = false;
    } else {
      if (grid[7][7] !== 'r') trackedRights.k = false;
      if (grid[7][0] !== 'r') trackedRights.q = false;
    }

    let str = '';
    if (trackedRights.K) str += 'K';
    if (trackedRights.Q) str += 'Q';
    if (trackedRights.k) str += 'k';
    if (trackedRights.q) str += 'q';
    return str || '-';
  }

  function gridToPlacement(grid) {
    const ranks = [];
    for (let r = 7; r >= 0; r--) {
      let row = '';
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = grid[r][f];
        if (!p) {
          empty++;
        } else {
          if (empty > 0) {
            row += String(empty);
            empty = 0;
          }
          row += p;
        }
      }
      if (empty > 0) row += String(empty);
      ranks.push(row);
    }
    return ranks.join('/');
  }

  function parseLichessTransform(transformStr, sqW, sqH, flipped) {
    if (typeof transformStr !== 'string' || !sqW || !sqH) return null;
    const m = /translate(?:3d)?\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px/.exec(transformStr);
    if (!m) return null;
    const x = Number(m[1]);
    const y = Number(m[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const col = Math.round(x / sqW);
    const row = Math.round(y / sqH);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;

    const file = flipped ? 7 - col : col;
    const rank = flipped ? row : 7 - row;
    return {
      col,
      row,
      file,
      rank,
      square: FILES[file] + String(rank + 1)
    };
  }

  function parseClockText(text) {
    if (typeof text !== 'string') return null;
    const clean = text.trim().replace(/\s+/g, '');
    if (!clean) return null;
    // Matches HH:MM:SS, MM:SS, M:SS.d, SS.d
    const parts = clean.split(':');
    if (parts.length === 3) {
      const h = Number(parts[0]);
      const m = Number(parts[1]);
      const s = Number(parts[2]);
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
        return h * 3600 + m * 60 + s;
      }
    } else if (parts.length === 2) {
      const m = Number(parts[0]);
      const s = Number(parts[1]);
      if (Number.isFinite(m) && Number.isFinite(s)) {
        return m * 60 + s;
      }
    } else if (parts.length === 1) {
      const s = Number(parts[0]);
      if (Number.isFinite(s)) return s;
    }
    return null;
  }

  function readPlayerClockSeconds(site) {
    if (typeof document === 'undefined') return null;
    const selector = site === 'lichess.org'
      ? '.rclock-bottom .time'
      : '.clock-bottom .clock-time-monospace, .player-bottom .clock-component, .clock-bottom';
    const el = document.querySelector(selector);
    return el ? parseClockText(el.textContent || '') : null;
  }

  function extractLichessSnapshot() {
    const board = findBoard();
    if (!board) return null;
    const wrap = board.closest('.cg-wrap') || document.querySelector('.cg-wrap');
    const flipped = wrap ? wrap.classList.contains('orientation-black') : false;

    const rect = board.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    const sqW = rect.width / 8;
    const sqH = rect.height / 8;

    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    let count = 0;

    const pieces = board.querySelectorAll('piece');
    for (const pNode of pieces) {
      if (pNode.classList.contains('ghost') || pNode.classList.contains('dragging')) continue;

      let roleChar = null;
      let isWhite = null;
      for (const cls of pNode.classList) {
        if (cls === 'white') isWhite = true;
        else if (cls === 'black') isWhite = false;
        else if (LICHESS_ROLE_MAP[cls]) roleChar = LICHESS_ROLE_MAP[cls];
      }
      if (!roleChar || isWhite === null) continue;

      let coords = parseLichessTransform(pNode.style.transform, sqW, sqH, flipped);
      if (!coords) {
        const pr = pNode.getBoundingClientRect();
        const col = Math.round((pr.left - rect.left) / sqW);
        const row = Math.round((pr.top - rect.top) / sqH);
        if (col >= 0 && col <= 7 && row >= 0 && row <= 7) {
          const file = flipped ? 7 - col : col;
          const rank = flipped ? row : 7 - row;
          coords = { col, row, file, rank, square: FILES[file] + String(rank + 1) };
        }
      }
      if (!coords) continue;

      grid[coords.rank][coords.file] = isWhite ? roleChar.toUpperCase() : roleChar;
      count++;
    }

    if (count < 2) return null;

    // Infer turn & lastMove from <square class="last-move">
    let turn = null;
    let lastMove = null;
    const lmSquares = board.querySelectorAll('square.last-move');
    const lmList = [];
    for (const sq of lmSquares) {
      const c = parseLichessTransform(sq.style.transform, sqW, sqH, flipped);
      if (c) lmList.push(c);
    }

    let movedToSquare = null;
    let movedFromSquare = null;
    for (const c of lmList) {
      const pieceOnSq = grid[c.rank][c.file];
      if (pieceOnSq) {
        const movedIsWhite = pieceOnSq === pieceOnSq.toUpperCase();
        turn = movedIsWhite ? 'b' : 'w';
        movedToSquare = c.square;
      } else {
        movedFromSquare = c.square;
      }
    }
    if (movedFromSquare && movedToSquare) {
      lastMove = { from: movedFromSquare, to: movedToSquare };
    }

    if (!turn) {
      const moves = document.querySelectorAll('l4x kwdb, rm6 kwdb, .tview2 move');
      if (moves && moves.length > 0) {
        turn = moves.length % 2 === 0 ? 'w' : 'b';
      } else {
        turn = 'w';
      }
    }

    const placement = gridToPlacement(grid);
    const castling = updateCastlingRights(grid, count);
    let fen = `${placement} ${turn} ${castling} - 0 1`;

    // On /analysis page Lichess often exposes exact FEN input
    const fenInput = document.querySelector('input.copyable[spellcheck="false"]');
    if (fenInput && typeof fenInput.value === 'string' && fenInput.value.includes('/')) {
      const candidate = fenInput.value.trim();
      if (candidate.split(/\s+/).length >= 4 && candidate.startsWith(placement)) {
        fen = candidate;
      }
    }

    return {
      source: 'lichess-dom',
      site: 'lichess.org',
      fen,
      turn,
      playingAs: flipped ? 'b' : 'w',
      flipped,
      lastMove,
      clockSec: readPlayerClockSeconds('lichess.org'),
      isGameOver: false,
      pageMode: detectLichessMode()
    };
  }

  function extractChessComSnapshot() {
    const board = findBoard();
    if (!board) return null;

    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieceNodes = board.querySelectorAll('.piece');
    let count = 0;

    for (const node of pieceNodes) {
      let pieceChar = null;
      let file = -1;
      let rank = -1;

      for (const cls of node.classList) {
        if (CHESSCOM_PIECE_MAP[cls]) {
          pieceChar = CHESSCOM_PIECE_MAP[cls];
        } else if (cls.startsWith('square-')) {
          const m = /^square-([1-8])([1-8])$/.exec(cls);
          if (m) {
            file = Number(m[1]) - 1;
            rank = Number(m[2]) - 1;
          }
        }
      }

      if (pieceChar && file >= 0 && file < 8 && rank >= 0 && rank < 8) {
        grid[rank][file] = pieceChar;
        count++;
      }
    }

    if (count < 2) return null;

    let turn = null;
    let movedTo = null;
    let movedFrom = null;
    const highlights = board.querySelectorAll('.highlight');
    for (const h of highlights) {
      for (const cls of h.classList) {
        const m = /^square-([1-8])([1-8])$/.exec(cls);
        if (m) {
          const file = Number(m[1]) - 1;
          const rank = Number(m[2]) - 1;
          const sq = FILES[file] + String(rank + 1);
          const p = grid[rank][file];
          if (p) {
            const movedIsWhite = p === p.toUpperCase();
            turn = movedIsWhite ? 'b' : 'w';
            movedTo = sq;
          } else {
            movedFrom = sq;
          }
        }
      }
    }

    if (!turn) {
      const moveNodes = document.querySelectorAll('wc-simple-move-list .node, .move-list-wrapper .node, .move-text-component');
      turn = moveNodes && moveNodes.length > 0 ? (moveNodes.length % 2 === 0 ? 'w' : 'b') : 'w';
    }

    const placement = gridToPlacement(grid);
    const castling = updateCastlingRights(grid, count);
    const fen = `${placement} ${turn} ${castling} - 0 1`;
    const flipped = board.classList.contains('flipped');

    return {
      source: 'dom-fallback',
      site: 'chess.com',
      fen,
      turn,
      playingAs: flipped ? 'b' : 'w',
      flipped,
      lastMove: movedFrom && movedTo ? { from: movedFrom, to: movedTo } : null,
      clockSec: readPlayerClockSeconds('chess.com'),
      isGameOver: false,
      pageMode: detectChessComMode()
    };
  }

  function extractDomSnapshot() {
    return isLichessHost() ? extractLichessSnapshot() : extractChessComSnapshot();
  }

  return {
    extractDomSnapshot,
    extractLichessSnapshot,
    extractChessComSnapshot,
    parseLichessTransform,
    parseClockText,
    readPlayerClockSeconds,
    setRemoteSelectors,
    findBoard,
    isLichessHost
  };
});
