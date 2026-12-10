(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroChessUtils = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FILES = 'abcdefgh';
  const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  function validateFen(fen) {
    if (typeof fen !== 'string') {
      return { valid: false, error: 'FEN must be a string' };
    }
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4 || parts.length > 6) {
      return { valid: false, error: 'FEN must have 4 to 6 space-separated fields' };
    }

    const placement = parts[0];
    const turn = parts[1];
    const castling = parts[2];
    const ep = parts[3];
    const halfmove = parts.length >= 5 && /^\d+$/.test(parts[4]) ? parts[4] : '0';
    const fullmove = parts.length === 6 && /^[1-9]\d*$/.test(parts[5]) ? parts[5] : '1';

    const ranks = placement.split('/');
    if (ranks.length !== 8) {
      return { valid: false, error: 'FEN placement must have 8 ranks' };
    }

    const board = Array.from({ length: 8 }, () => Array(8).fill(null));
    let whiteKings = 0;
    let blackKings = 0;

    for (let r = 0; r < 8; r++) {
      const rankStr = ranks[r];
      let file = 0;
      for (let i = 0; i < rankStr.length; i++) {
        const ch = rankStr[i];
        if (ch >= '1' && ch <= '8') {
          file += Number(ch);
        } else if ('pnbrqkPNBRQK'.includes(ch)) {
          if (file >= 8) {
            return { valid: false, error: 'Rank exceeds 8 files' };
          }
          if (ch === 'K') whiteKings++;
          if (ch === 'k') blackKings++;
          board[7 - r][file] = ch;
          file++;
        } else {
          return { valid: false, error: 'Invalid piece character in FEN: ' + ch };
        }
      }
      if (file !== 8) {
        return { valid: false, error: 'Rank does not sum to 8 files' };
      }
    }

    if (whiteKings !== 1 || blackKings !== 1) {
      return { valid: false, error: 'FEN must contain exactly one white king and one black king' };
    }
    if (turn !== 'w' && turn !== 'b') {
      return { valid: false, error: 'Invalid turn in FEN' };
    }
    if (!/^(-|[KQkq]{1,4})$/.test(castling)) {
      return { valid: false, error: 'Invalid castling field in FEN' };
    }
    if (!/^(-|[a-h][36])$/.test(ep)) {
      return { valid: false, error: 'Invalid en-passant square in FEN' };
    }

    const core = `${placement} ${turn} ${castling} ${ep}`;
    const normalizedFen = `${core} ${halfmove} ${fullmove}`;
    return {
      valid: true,
      normalizedFen,
      coreFen: core,
      placement,
      turn,
      castling,
      ep,
      board
    };
  }

  function coreFen(fen) {
    const res = validateFen(fen);
    return res.valid ? res.coreFen : null;
  }

  function parseUciMove(uci) {
    if (typeof uci !== 'string') return null;
    const m = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i.exec(uci.trim());
    if (!m) return null;
    const fromFile = FILES.indexOf(m[1].toLowerCase());
    const fromRank = Number(m[2]) - 1;
    const toFile = FILES.indexOf(m[3].toLowerCase());
    const toRank = Number(m[4]) - 1;
    const promotion = m[5] ? m[5].toLowerCase() : null;
    return {
      uci: m[0].toLowerCase(),
      from: m[1].toLowerCase() + m[2],
      to: m[3].toLowerCase() + m[4],
      fromFile,
      fromRank,
      toFile,
      toRank,
      promotion
    };
  }

  function squareToSvgCoords(file, rank, flipped) {
    const f = flipped ? 7 - file : file;
    const r = flipped ? rank : 7 - rank;
    return {
      x: (f + 0.5) * 100,
      y: (r + 0.5) * 100
    };
  }

  function normalizeScoreToWhite(scoreType, scoreValue, turn) {
    const val = Number(scoreValue);
    if (!Number.isFinite(val)) {
      return { type: 'cp', value: 0 };
    }
    const mult = turn === 'b' ? -1 : 1;
    return {
      type: scoreType === 'mate' ? 'mate' : 'cp',
      value: val * mult
    };
  }

  function formatEval(whiteScore) {
    if (!whiteScore) return '0.0';
    if (whiteScore.type === 'mate') {
      if (whiteScore.value > 0) return `M${whiteScore.value}`;
      if (whiteScore.value < 0) return `-M${Math.abs(whiteScore.value)}`;
      return 'M0';
    }
    const pawns = whiteScore.value / 100;
    const sign = pawns > 0 ? '+' : '';
    return `${sign}${pawns.toFixed(Math.abs(pawns) >= 10 ? 1 : 2)}`;
  }

  function evalToWinPercent(whiteScore) {
    if (!whiteScore) return 50;
    if (whiteScore.type === 'mate') {
      return whiteScore.value >= 0 ? 100 : 0;
    }
    const clampedCp = Math.max(-1500, Math.min(1500, whiteScore.value));
    const pct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * clampedCp)) - 1);
    return Math.max(3, Math.min(97, Math.round(pct * 10) / 10));
  }

  function canPieceReach(board, fromRank, fromFile, toRank, toFile, pieceUpper) {
    const dr = toRank - fromRank;
    const df = toFile - fromFile;
    const adr = Math.abs(dr);
    const adf = Math.abs(df);
    if (dr === 0 && df === 0) return false;

    if (pieceUpper === 'N') {
      return (adr === 2 && adf === 1) || (adr === 1 && adf === 2);
    }
    if (pieceUpper === 'K') {
      return adr <= 1 && adf <= 1;
    }
    if (pieceUpper === 'R' || pieceUpper === 'Q') {
      if (dr === 0 || df === 0) {
        const sr = Math.sign(dr);
        const sc = Math.sign(df);
        let r = fromRank + sr;
        let f = fromFile + sc;
        while (r !== toRank || f !== toFile) {
          if (board[r][f] !== null) return false;
          r += sr;
          f += sc;
        }
        return true;
      }
      if (pieceUpper === 'R') return false;
    }
    if (pieceUpper === 'B' || pieceUpper === 'Q') {
      if (adr === adf) {
        const sr = Math.sign(dr);
        const sc = Math.sign(df);
        let r = fromRank + sr;
        let f = fromFile + sc;
        while (r !== toRank || f !== toFile) {
          if (board[r][f] !== null) return false;
          r += sr;
          f += sc;
        }
        return true;
      }
      return false;
    }
    return false;
  }

  function isSquareAttackedBy(board, targetRank, targetFile, attackerColor) {
    const isWhite = attackerColor === 'w';
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = board[r][f];
        if (!p) continue;
        const pWhite = p === p.toUpperCase();
        if (pWhite !== isWhite) continue;
        const upper = p.toUpperCase();
        if (upper === 'P') {
          const pawnDir = isWhite ? 1 : -1;
          if (r + pawnDir === targetRank && Math.abs(f - targetFile) === 1) {
            return true;
          }
        } else if (canPieceReach(board, r, f, targetRank, targetFile, upper)) {
          return true;
        }
      }
    }
    return false;
  }

  function findKing(board, color) {
    const target = color === 'w' ? 'K' : 'k';
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        if (board[r][f] === target) return { rank: r, file: f };
      }
    }
    return null;
  }

  function isKingInCheck(board, color) {
    const king = findKing(board, color);
    if (!king) return false;
    return isSquareAttackedBy(board, king.rank, king.file, color === 'w' ? 'b' : 'w');
  }

  function getPieceAttacks(board, fromRank, fromFile) {
    const p = board[fromRank][fromFile];
    if (!p) return [];
    const isWhite = p === p.toUpperCase();
    const upper = p.toUpperCase();
    const targets = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const target = board[r][f];
        if (!target) continue;
        const tWhite = target === target.toUpperCase();
        if (tWhite === isWhite) continue;
        let hits = false;
        if (upper === 'P') {
          const dir = isWhite ? 1 : -1;
          hits = fromRank + dir === r && Math.abs(fromFile - f) === 1;
        } else {
          hits = canPieceReach(board, fromRank, fromFile, r, f, upper);
        }
        if (hits) {
          targets.push({ rank: r, file: f, piece: target, value: PIECE_VALUES[target.toLowerCase()] || 0 });
        }
      }
    }
    return targets;
  }

  function countMaterial(board) {
    let w = 0;
    let b = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = board[r][f];
        if (!p) continue;
        const val = PIECE_VALUES[p.toLowerCase()] || 0;
        if (p === p.toUpperCase()) w += val;
        else b += val;
      }
    }
    return { w, b };
  }

  function applyMoveOnBoard(board, parsed, turn) {
    const piece = board[parsed.fromRank][parsed.fromFile];
    if (!piece) return false;
    const upper = piece.toUpperCase();
    const isWhite = turn === 'w';
    const targetPiece = board[parsed.toRank][parsed.toFile];
    let isEpCapture = false;

    if (upper === 'P' && parsed.fromFile !== parsed.toFile && !targetPiece) {
      isEpCapture = true;
    }

    board[parsed.fromRank][parsed.fromFile] = null;

    if (upper === 'K' && Math.abs(parsed.toFile - parsed.fromFile) === 2) {
      const rank = parsed.fromRank;
      if (parsed.toFile === 6) {
        board[rank][5] = board[rank][7];
        board[rank][7] = null;
      } else if (parsed.toFile === 2) {
        board[rank][3] = board[rank][0];
        board[rank][0] = null;
      }
    }

    if (isEpCapture) {
      board[parsed.fromRank][parsed.toFile] = null;
    }

    if (parsed.promotion) {
      board[parsed.toRank][parsed.toFile] = isWhite
        ? parsed.promotion.toUpperCase()
        : parsed.promotion.toLowerCase();
    } else {
      board[parsed.toRank][parsed.toFile] = piece;
    }
    return true;
  }

  function boardToFenPlacement(board) {
    const ranks = [];
    for (let r = 7; r >= 0; r--) {
      let row = '';
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = board[r][f];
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

  function fenAfterUci(fen, uciMove) {
    const v = validateFen(fen);
    const parsed = parseUciMove(uciMove);
    if (!v.valid || !parsed) return null;
    const copy = v.board.map((row) => row.slice());
    if (!applyMoveOnBoard(copy, parsed, v.turn)) return null;
    const nextTurn = v.turn === 'w' ? 'b' : 'w';
    return `${boardToFenPlacement(copy)} ${nextTurn} - - 0 1`;
  }

  function formatMoveOnBoard(board, uciMove, turn) {
    const parsed = parseUciMove(uciMove);
    if (!parsed) return uciMove;
    const piece = board[parsed.fromRank][parsed.fromFile];
    if (!piece) return uciMove;

    const upper = piece.toUpperCase();
    const targetPiece = board[parsed.toRank][parsed.toFile];
    const isEpCapture = upper === 'P' && parsed.fromFile !== parsed.toFile && !targetPiece;
    const isCapture = Boolean(targetPiece) || isEpCapture;

    let san = '';
    if (upper === 'K' && Math.abs(parsed.toFile - parsed.fromFile) === 2) {
      san = parsed.toFile === 6 ? 'O-O' : 'O-O-O';
    } else if (upper === 'P') {
      if (isCapture) {
        san = `${FILES[parsed.fromFile]}x${parsed.to}`;
      } else {
        san = parsed.to;
      }
      if (parsed.promotion) {
        san += '=' + parsed.promotion.toUpperCase();
      }
    } else {
      let sameFile = false;
      let sameRank = false;
      let anyOther = false;
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          if (r === parsed.fromRank && f === parsed.fromFile) continue;
          if (board[r][f] === piece && canPieceReach(board, r, f, parsed.toRank, parsed.toFile, upper)) {
            anyOther = true;
            if (f === parsed.fromFile) sameFile = true;
            if (r === parsed.fromRank) sameRank = true;
          }
        }
      }
      let disambig = '';
      if (anyOther) {
        if (!sameFile) disambig = FILES[parsed.fromFile];
        else if (!sameRank) disambig = String(parsed.fromRank + 1);
        else disambig = FILES[parsed.fromFile] + String(parsed.fromRank + 1);
      }
      san = upper + disambig + (isCapture ? 'x' : '') + parsed.to;
    }

    applyMoveOnBoard(board, parsed, turn);
    return san;
  }

  function uciToSan(fen, uciMove) {
    const v = validateFen(fen);
    if (!v.valid) return uciMove;
    return formatMoveOnBoard(v.board, uciMove, v.turn);
  }

  function pvToSan(fen, uciMoves, maxMoves) {
    const v = validateFen(fen);
    if (!v.valid || !Array.isArray(uciMoves)) return [];
    const limit = typeof maxMoves === 'number' ? Math.max(1, maxMoves) : uciMoves.length;
    const out = [];
    let turn = v.turn;
    for (let i = 0; i < Math.min(limit, uciMoves.length); i++) {
      const san = formatMoveOnBoard(v.board, uciMoves[i], turn);
      out.push(san);
      turn = turn === 'w' ? 'b' : 'w';
    }
    return out;
  }

  function computeMoveAccuracy(winBeforePct, winAfterPct) {
    const drop = Math.max(0, Number(winBeforePct) - Number(winAfterPct));
    const acc = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669;
    return Math.max(0, Math.min(100, Math.round(acc * 10) / 10));
  }

  function classifyMove(params) {
    const {
      winBefore = 50,
      winAfter = 50,
      isBook = false,
      isBestMove = false,
      isSacrifice = false,
      secondBestWinGap = 0
    } = params || {};

    if (isBook) {
      return { code: 'book', symbol: '📖', labelRu: 'Теория', color: '#c9a26b' };
    }
    const drop = Math.max(0, winBefore - winAfter);
    if (isBestMove && isSacrifice && drop <= 2.5 && winAfter >= 35) {
      return { code: 'brilliant', symbol: '!!', labelRu: 'Блестяще', color: '#1baca6' };
    }
    if (isBestMove && secondBestWinGap >= 8 && drop <= 2.5) {
      return { code: 'great', symbol: '!', labelRu: 'Отличный ход', color: '#5c8bb0' };
    }
    if (isBestMove || drop <= 2.0) {
      return { code: 'best', symbol: '★', labelRu: 'Лучший', color: '#81b64c' };
    }
    if (drop <= 5.5) {
      return { code: 'good', symbol: '✓', labelRu: 'Хороший', color: '#96bc4b' };
    }
    if (drop <= 11.0) {
      return { code: 'inaccuracy', symbol: '?!', labelRu: 'Неточность', color: '#f7c631' };
    }
    if (drop <= 20.0) {
      return { code: 'mistake', symbol: '?', labelRu: 'Ошибка', color: '#e6912c' };
    }
    return { code: 'blunder', symbol: '??', labelRu: 'Зевок', color: '#ca3431' };
  }

  function computeSideAccuracy(records, side) {
    if (!Array.isArray(records) || records.length === 0) return null;
    const filtered = records.filter((r) => r && r.side === side && typeof r.accuracy === 'number');
    if (filtered.length === 0) return null;
    const sum = filtered.reduce((acc, r) => acc + r.accuracy, 0);
    return Math.round((sum / filtered.length) * 10) / 10;
  }

  function scoreToComparableCp(line) {
    if (!line) return -999999;
    if (line.scoreType === 'mate') {
      return line.scoreValue >= 0 ? 100000 - line.scoreValue : -100000 - line.scoreValue;
    }
    return line.scoreValue;
  }

  function selectHumanizedMove(lines, engineConfig, fenSeed) {
    if (!Array.isArray(lines) || lines.length === 0) {
      return { selectedIndex: 0, lines: [] };
    }
    if (!engineConfig || !engineConfig.humanizeEnabled || lines.length === 1) {
      return { selectedIndex: 0, lines };
    }
    const best = lines[0];
    if (best.scoreType === 'mate' && best.scoreValue > 0) {
      return { selectedIndex: 0, lines };
    }
    const bestCp = scoreToComparableCp(best);
    const tol = Math.max(0, Number(engineConfig.humanizeCpTolerance) || 0);
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.scoreType === 'mate' && line.scoreValue < 0) continue;
      if (bestCp - scoreToComparableCp(line) <= tol) {
        candidates.push(i);
      }
    }
    if (candidates.length <= 1) {
      return { selectedIndex: 0, lines };
    }
    let hash = 0;
    const seed = String(fenSeed || best.pv?.[0] || '');
    for (let i = 0; i < seed.length; i++) {
      hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    }
    const chosen = candidates[Math.abs(hash) % candidates.length];
    return { selectedIndex: chosen, lines };
  }

  function matchHotkey(ev, comboStr) {
    if (!ev || typeof comboStr !== 'string' || !comboStr.trim()) return false;
    const target = ev.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return false;
    }
    const parts = comboStr.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0) return false;
    const keyPart = parts[parts.length - 1];
    const needAlt = parts.includes('alt');
    const needCtrl = parts.includes('ctrl') || parts.includes('control');
    const needShift = parts.includes('shift');
    const needMeta = parts.includes('meta') || parts.includes('cmd');

    if (Boolean(ev.altKey) !== needAlt) return false;
    if (Boolean(ev.ctrlKey) !== needCtrl) return false;
    if (Boolean(ev.shiftKey) !== needShift) return false;
    if (Boolean(ev.metaKey) !== needMeta) return false;

    const evKey = String(ev.key || '').toLowerCase();
    const evCode = String(ev.code || '').toLowerCase();
    if (evKey === keyPart) return true;
    if (keyPart.length === 1 && evCode === 'key' + keyPart) return true;
    if (evCode === keyPart) return true;
    return false;
  }

  return {
    FILES,
    PIECE_VALUES,
    validateFen,
    coreFen,
    parseUciMove,
    squareToSvgCoords,
    normalizeScoreToWhite,
    formatEval,
    evalToWinPercent,
    isSquareAttackedBy,
    isKingInCheck,
    getPieceAttacks,
    countMaterial,
    applyMoveOnBoard,
    boardToFenPlacement,
    fenAfterUci,
    uciToSan,
    pvToSan,
    computeMoveAccuracy,
    classifyMove,
    computeSideAccuracy,
    selectHumanizedMove,
    matchHotkey
  };
});
