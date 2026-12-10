(function (root, factory) {
  const Utils = root.AeroChessUtils || (typeof require === 'function' ? require('./chess-utils.js') : null);
  const api = factory(Utils);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroOpeningBook = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils) {
  'use strict';

  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  // [ECO, NameRu, NameEn, UCI moves]
  const ECO_LINES = [
    ['C20', 'Дебют королевской пешки', "King's Pawn Game", ['e2e4', 'e7e5']],
    ['C20', 'Детский мат (ловушка)', "Scholar's Mate Trap", ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7']],
    ['C23', 'Дебют слона', "Bishop's Opening", ['e2e4', 'e7e5', 'f1c4']],
    ['C25', 'Венская партия', 'Vienna Game', ['e2e4', 'e7e5', 'b1c3', 'b8c6']],
    ['C29', 'Венский гамбит', 'Vienna Gambit', ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4']],
    ['C30', 'Королевский гамбит', "King's Gambit", ['e2e4', 'e7e5', 'f2f4', 'e5f4']],
    ['C41', 'Защита Филидора', 'Philidor Defense', ['e2e4', 'e7e5', 'g1f3', 'd7d6', 'd2d4']],
    ['C42', 'Русская партия (Петрова)', "Petrov's Defense", ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'd7d6']],
    ['C42', 'Гамбит Стаффорда', 'Stafford Gambit', ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'b8c6', 'e5c6', 'd7c6']],
    ['C44', 'Шотландский гамбит', 'Scotch Gambit', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f1c4']],
    ['C45', 'Шотландская партия', 'Scotch Game', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f3d4', 'g8f6']],
    ['C47', 'Дебют четырёх коней', 'Four Knights Game', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6', 'f1b5']],
    ['C50', 'Итальянская партия', 'Italian Game', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5']],
    ['C50', 'Итальянская: Джиоко Пиано', 'Giuoco Piano', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d4']],
    ['C51', 'Гамбит Эванса', 'Evans Gambit', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4', 'c5b4', 'c2c3']],
    ['C55', 'Защита двух коней', 'Two Knights Defense', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3']],
    ['C57', 'Атака жареной печени', 'Fried Liver Attack', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5', 'g5f7']],
    ['C60', 'Испанская партия', 'Ruy Lopez', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5']],
    ['C65', 'Испанская: Берлинская защита', 'Ruy Lopez Berlin', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6']],
    ['C78', 'Испанская: Защита Морфи', 'Ruy Lopez Morphy', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1']],
    ['C88', 'Испанская: Закрытый вариант', 'Ruy Lopez Closed', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1', 'f8e7']],
    ['B20', 'Сицилианская защита', 'Sicilian Defense', ['e2e4', 'c7c5']],
    ['B21', 'Сицилианская: Гамбит Морра', 'Smith-Morra Gambit', ['e2e4', 'c7c5', 'd2d4', 'c5d4', 'c2c3']],
    ['B22', 'Сицилианская: Вариант Алапина', 'Sicilian Alapin', ['e2e4', 'c7c5', 'c2c3', 'g8f6', 'e4e5', 'f6d5']],
    ['B23', 'Сицилианская: Закрытый вариант', 'Closed Sicilian', ['e2e4', 'c7c5', 'b1c3', 'b8c6', 'g2g3']],
    ['B32', 'Сицилианская: Открытая', 'Open Sicilian', ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4']],
    ['B33', 'Сицилианская: Свешникова', 'Sicilian Sveshnikov', ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'e7e5']],
    ['B50', 'Сицилианская: Россолимо', 'Sicilian Rossolimo', ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'f1b5']],
    ['B70', 'Сицилианская: Вариант Дракона', 'Sicilian Dragon', ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'g7g6']],
    ['B80', 'Сицилианская: Схевенинген', 'Sicilian Scheveningen', ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'e7e6']],
    ['B90', 'Сицилианская: Вариант Найдорфа', 'Sicilian Najdorf', ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6']],
    ['C00', 'Французская защита', 'French Defense', ['e2e4', 'e7e6', 'd2d4', 'd7d5']],
    ['C02', 'Французская: Закрытый вариант', 'French Advance', ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5']],
    ['C11', 'Французская: Классика', 'French Classical', ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6']],
    ['C15', 'Французская: Винавер', 'French Winawer', ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'f8b4']],
    ['B10', 'Защита Каро-Канн', 'Caro-Kann Defense', ['e2e4', 'c7c6', 'd2d4', 'd7d5']],
    ['B12', 'Каро-Канн: Закрытый вариант', 'Caro-Kann Advance', ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5']],
    ['B13', 'Каро-Канн: Разменный вариант', 'Caro-Kann Exchange', ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4d5', 'c6d5']],
    ['B18', 'Каро-Канн: Классический', 'Caro-Kann Classical', ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4', 'c8f5']],
    ['B01', 'Скандинавская защита', 'Scandinavian Defense', ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3']],
    ['B02', 'Защита Алехина', "Alekhine's Defense", ['e2e4', 'g8f6', 'e4e5', 'f6d5']],
    ['B06', 'Современная защита', 'Modern Defense', ['e2e4', 'g7g6', 'd2d4', 'f8g7']],
    ['B07', 'Защита Пирца-Уфимцева', 'Pirc Defense', ['e2e4', 'd7d6', 'd2d4', 'g8f6', 'b1c3', 'g7g6']],
    ['D00', 'Дебют ферзевой пешки', "Queen's Pawn Game", ['d2d4', 'd7d5']],
    ['D02', 'Лондонская система', 'London System', ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'c1f4']],
    ['D02', 'Лондонская система (2.Bf4)', 'London System', ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3']],
    ['D05', 'Система Колле', 'Colle System', ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'e2e3', 'e7e6', 'f1d3']],
    ['A45', 'Атака Тромповского', 'Trompowsky Attack', ['d2d4', 'g8f6', 'c1g5']],
    ['A40', 'Гамбит Энглунда', 'Englund Gambit', ['d2d4', 'e7e5', 'd4e5', 'b8c6']],
    ['D06', 'Ферзевый гамбит', "Queen's Gambit", ['d2d4', 'd7d5', 'c2c4']],
    ['D10', 'Славянская защита', 'Slav Defense', ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6']],
    ['D20', 'Принятый ферзевый гамбит', "Queen's Gambit Accepted", ['d2d4', 'd7d5', 'c2c4', 'd5c4', 'g1f3', 'g8f6']],
    ['D30', 'Отказанный ферзевый гамбит', "Queen's Gambit Declined", ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6']],
    ['D35', 'Ферзевый гамбит: Разменный', 'QGD Exchange', ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c4d5', 'e6d5']],
    ['E00', 'Каталонское начало', 'Catalan Opening', ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'g2g3', 'd7d5', 'f1g2']],
    ['E12', 'Новоиндийская защита', "Queen's Indian Defense", ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'g1f3', 'b7b6']],
    ['E20', 'Защита Нимцовича', 'Nimzo-Indian Defense', ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4']],
    ['D80', 'Защита Грюнфельда', 'Grunfeld Defense', ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'd7d5']],
    ['E60', 'Староиндийская защита', "King's Indian Defense", ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6']],
    ['A57', 'Волжский гамбит (Бенко)', 'Benko Gambit', ['d2d4', 'g8f6', 'c2c4', 'c7c5', 'd4d5', 'b7b5']],
    ['A60', 'Защита Бенони', 'Benoni Defense', ['d2d4', 'g8f6', 'c2c4', 'c7c5', 'd4d5', 'e7e6']],
    ['A80', 'Голландская защита', 'Dutch Defense', ['d2d4', 'f7f5', 'g2g3', 'g8f6']],
    ['A10', 'Английское начало', 'English Opening', ['c2c4', 'e7e5', 'b1c3', 'g8f6']],
    ['A20', 'Английское: Сицилианская в 1-й руке', 'English Reversed Sicilian', ['c2c4', 'e7e5', 'g2g3', 'g8f6', 'f1g2']],
    ['A30', 'Английское: Симметричный', 'English Symmetrical', ['c2c4', 'c7c5', 'g1f3', 'g8f6', 'b1c3']],
    ['A04', 'Дебют Рети', 'Reti Opening', ['g1f3', 'd7d5', 'c2c4', 'e7e6']],
    ['A06', 'Дебют Цукерторта', 'Zukertort Opening', ['g1f3', 'd7d5', 'd2d4']],
    ['A02', 'Дебют Бёрда', "Bird's Opening", ['f2f4', 'd7d5', 'g1f3']],
    ['A01', 'Дебют Ларсена', 'Nimzo-Larsen Attack', ['b2b3', 'e7e5', 'c1b2']]
  ];

  const BOOK_MAP = new Map();

  function keyFromFen(fen) {
    if (typeof fen !== 'string') return '';
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2) return '';
    return `${parts[0]} ${parts[1]}`;
  }

  function buildBook() {
    if (!Utils || typeof Utils.fenAfterUci !== 'function') return;
    for (const [eco, nameRu, nameEn, moves] of ECO_LINES) {
      let fen = START_FEN;
      for (let i = 0; i < moves.length; i++) {
        const move = moves[i];
        const k = keyFromFen(fen);
        let entry = BOOK_MAP.get(k);
        if (!entry) {
          entry = { eco: 'A00', nameRu: 'Начальная позиция', nameEn: 'Start Position', depth: i, bookMoves: new Set() };
          BOOK_MAP.set(k, entry);
        }
        entry.bookMoves.add(move);

        const nextFen = Utils.fenAfterUci(fen, move);
        if (!nextFen) break;
        fen = nextFen;

        const nextK = keyFromFen(fen);
        let existingNext = BOOK_MAP.get(nextK);
        if (!existingNext) {
          existingNext = { eco, nameRu, nameEn, depth: i + 1, exact: i === moves.length - 1, bookMoves: new Set() };
          BOOK_MAP.set(nextK, existingNext);
        } else if (i === moves.length - 1) {
          existingNext.eco = eco;
          existingNext.nameRu = nameRu;
          existingNext.nameEn = nameEn;
          existingNext.depth = i + 1;
          existingNext.exact = true;
        }
      }
    }
  }

  buildBook();

  function lookupOpening(fen) {
    const k = keyFromFen(fen);
    const entry = BOOK_MAP.get(k);
    if (!entry) return null;
    return {
      eco: entry.eco,
      nameRu: entry.nameRu,
      nameEn: entry.nameEn,
      bookMoves: Array.from(entry.bookMoves)
    };
  }

  function isBookMove(fen, uciMove) {
    if (!uciMove) return false;
    const k = keyFromFen(fen);
    const entry = BOOK_MAP.get(k);
    return Boolean(entry && entry.bookMoves.has(uciMove.toLowerCase()));
  }

  function getBookSize() {
    return BOOK_MAP.size;
  }

  return {
    lookupOpening,
    isBookMove,
    getBookSize
  };
});
