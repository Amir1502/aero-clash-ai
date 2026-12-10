(function (root, factory) {
  const Utils = root.AeroChessUtils || (typeof require === 'function' ? require('./chess-utils.js') : null);
  const api = factory(Utils);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroMoveExplainer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils) {
  'use strict';

  const PIECE_NAMES_RU = {
    p: 'пешки',
    n: 'коня',
    b: 'слона',
    r: 'ладьи',
    q: 'ферзя',
    k: 'короля'
  };

  const CENTER_SQUARES = new Set(['d4', 'e4', 'd5', 'e5']);

  function explainMove(fen, uciMove, line, openingInfo) {
    if (!Utils || !fen || !uciMove) {
      return { shortTag: 'Ход', textRu: 'Позиционное усиление' };
    }

    if (line && line.scoreType === 'mate' && line.scoreValue > 0) {
      return {
        shortTag: `Мат в ${line.scoreValue}`,
        textRu: `Форсированный мат в ${line.scoreValue}`
      };
    }

    if (openingInfo && Array.isArray(openingInfo.bookMoves) && openingInfo.bookMoves.includes(uciMove.toLowerCase())) {
      return {
        shortTag: openingInfo.eco,
        textRu: `Теория: ${openingInfo.nameRu}`
      };
    }

    const v = Utils.validateFen(fen);
    const parsed = Utils.parseUciMove(uciMove);
    if (!v.valid || !parsed) {
      return { shortTag: 'Ход', textRu: 'Улучшение позиции' };
    }

    const boardBefore = v.board.map((r) => r.slice());
    const movedPiece = boardBefore[parsed.fromRank][parsed.fromFile];
    if (!movedPiece) {
      return { shortTag: 'Ход', textRu: 'Улучшение позиции' };
    }

    const upper = movedPiece.toUpperCase();
    const myColor = v.turn;
    const oppColor = myColor === 'w' ? 'b' : 'w';
    const capturedPiece = boardBefore[parsed.toRank][parsed.toFile];
    const isEpCapture = upper === 'P' && parsed.fromFile !== parsed.toFile && !capturedPiece;
    const wasAttacked = Utils.isSquareAttackedBy(boardBefore, parsed.fromRank, parsed.fromFile, oppColor);

    const boardAfter = boardBefore.map((r) => r.slice());
    Utils.applyMoveOnBoard(boardAfter, parsed, myColor);

    const givesCheck = Utils.isKingInCheck(boardAfter, oppColor);
    const isSafeAfter = !Utils.isSquareAttackedBy(boardAfter, parsed.toRank, parsed.toFile, oppColor);

    if (parsed.promotion) {
      return {
        shortTag: 'Превращение',
        textRu: `Превращение пешки в ${PIECE_NAMES_RU[parsed.promotion] || 'фигуру'}`
      };
    }

    if (upper === 'K' && Math.abs(parsed.toFile - parsed.fromFile) === 2) {
      return {
        shortTag: 'Рокировка',
        textRu: 'Рокировка — увод короля в безопасность и ввод ладьи'
      };
    }

    // Check tactical fork
    const attacks = Utils.getPieceAttacks(boardAfter, parsed.toRank, parsed.toFile);
    const myVal = Utils.PIECE_VALUES[movedPiece.toLowerCase()] || 1;
    const valuableTargets = attacks.filter((t) => {
      const tUpper = t.piece.toUpperCase();
      if (tUpper === 'K') return true;
      if (t.value > myVal) return true;
      const defended = Utils.isSquareAttackedBy(boardAfter, t.rank, t.file, oppColor);
      return t.value >= 3 && !defended;
    });
    if (valuableTargets.length >= 2) {
      return {
        shortTag: 'Вилка',
        textRu: 'Тактическая вилка — двойной удар по фигурам соперника'
      };
    }

    if (capturedPiece || isEpCapture) {
      const capChar = capturedPiece ? capturedPiece.toLowerCase() : 'p';
      const capVal = Utils.PIECE_VALUES[capChar] || 1;
      const nameGen = PIECE_NAMES_RU[capChar] || 'фигуры';
      if (capVal > myVal || isSafeAfter) {
        return {
          shortTag: 'Выигрыш',
          textRu: `Взятие ${nameGen} — выгодный размен / выигрыш материала`
        };
      }
      return {
        shortTag: 'Размен',
        textRu: `Взятие ${nameGen}${givesCheck ? ' с шахом' : ''}`
      };
    }

    if (givesCheck) {
      return {
        shortTag: 'Шах',
        textRu: 'Шах королю — перехват инициативы и темп'
      };
    }

    if (wasAttacked && isSafeAfter && myVal >= 3) {
      return {
        shortTag: 'Защита',
        textRu: 'Увод ценной фигуры из-под удара'
      };
    }

    if (CENTER_SQUARES.has(parsed.to)) {
      return {
        shortTag: 'Центр',
        textRu: 'Борьба за центр и пространство'
      };
    }

    const backRank = myColor === 'w' ? 0 : 7;
    if ((upper === 'N' || upper === 'B') && parsed.fromRank === backRank && parsed.toRank !== backRank) {
      return {
        shortTag: 'Развитие',
        textRu: 'Активное развитие лёгкой фигуры'
      };
    }

    return {
      shortTag: 'Позиция',
      textRu: 'Улучшение координации фигур и давление'
    };
  }

  return {
    explainMove
  };
});
