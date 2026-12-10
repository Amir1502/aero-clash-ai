'use strict';

const RUBRICS = [
  { id: 'tiktok_drop', label: 'Разбор из TikTok' },
  { id: 'feature_showcase', label: 'Фича AeroChess AI' },
  { id: 'chess_trap', label: 'Дебютная ловушка' },
  { id: 'update_log', label: 'Обновление / Релиз' },
  { id: 'promo_trial', label: 'Триал и доступ в бота' }
];

function sanitizeTelegramHtml(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw
    .replace(/\r\n/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<(p|div|ul|ol|li|h[1-6])[^>]*>/gi, '')
    .replace(/<strong>/gi, '<b>')
    .replace(/<\/strong>/gi, '</b>')
    .replace(/<em>/gi, '<i>')
    .replace(/<\/em>/gi, '</i>');

  // Allow only Telegram-supported HTML tags: b, i, u, s, code, pre, blockquote, a
  s = s.replace(/<\/?([a-z0-9]+)(?:\s+[^>]*)?>/gi, (full, tag) => {
    const t = tag.toLowerCase();
    if (['b', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'a'].includes(t)) {
      return full;
    }
    return '';
  });

  return s.replace(/\n{3,}/g, '\n\n').trim();
}

function buildSystemPrompt(rubric, tone, channelHandle, botUsername) {
  const bot = (botUsername || 'chess_aibot').replace(/^@/, '');
  const ch = channelHandle ? (channelHandle.startsWith('@') ? channelHandle : '@' + channelHandle) : 'нашем канале';

  const toneGuide = {
    tiktok: 'Короткий хук в первой строке, разговорный прямой стиль, 500–800 символов, абзацы по 1–2 предложения.',
    expert: 'Спокойный разбор от сильного игрока, конкретные ходы/цифры, 600–1000 символов.',
    short: 'Максимально сжатый пост до 400 символов: факт, польза, переход.'
  }[tone] || 'Короткий прямой текст до 700 символов.';

  return [
    `Ты редактор Telegram-канала ${ch} про шахматы и расширение AeroChess AI (Stockfish 19 WASM для Chess.com и Lichess).`,
    `Рубрика: ${rubric}.`,
    `Тон: ${toneGuide}`,
    'Правила текста (строго):',
    '- Никаких эмодзи в заголовках и списках. Максимум 0-1 символ по делу.',
    '- Без воды, штампов ("революционный", "в мире шахмат", "не упустите") и двойных тире.',
    '- Только конкретика: реальные ходы, цифры (глубина, ELO 200-2400, 1.8 MB WASM, 24ч триал).',
    '- В конце короткий призыв перейти в бота @' + bot + '.',
    'Формат ответа: ТОЛЬКО валидный Telegram HTML (поддерживаются теги <b>, <i>, <code>, <blockquote>, <a>). Без Markdown (** или ##).'
  ].join('\n');
}

function renderFallbackPost(rubric, topic, botUsername) {
  const bot = (botUsername || 'chess_aibot').replace(/^@/, '');
  const cleanTopic = (topic || '').trim();

  if (rubric === 'tiktok_drop') {
    return sanitizeTelegramHtml(
      `<b>Разбор партии из нового ролика</b>\n\n` +
      `${cleanTopic ? cleanTopic + '\n\n' : ''}` +
      `Позиция выглядит равной, но Stockfish 19 на 18-й глубине сразу находит тактический ресурс и показывает его стрелкой поверх доски.\n\n` +
      `<blockquote>В расширении можно включить профили от 200 до 2400 ELO, чтобы не играть с 99% точностью, и смотреть разбор каждого хода в реальном времени.</blockquote>\n\n` +
      `Забрать доступ и 24-часовой триал: @${bot}`
    );
  }

  if (rubric === 'chess_trap') {
    return sanitizeTelegramHtml(
      `<b>Ловушка в дебюте: Гамбит Стаффорда</b>\n\n` +
      `После <code>1. e4 e5 2. Nf3 Nf6 3. Nxe5 Nc6 4. Nxc6 dxc6</code> чёрные отдают пешку ради быстрого развития слонов и коня на <code>g4</code>.\n\n` +
      `<blockquote>Если белые автоматически играют <code>5. d3 Bc5 6. Bg5??</code>, следует удар <code>6... Nxe4!</code> — ферзь на d1 провисает или идёт мат на f2.</blockquote>\n\n` +
      `Проверяй такие варианты прямо во время анализа в AeroChess: @${bot}`
    );
  }

  if (rubric === 'update_log') {
    return sanitizeTelegramHtml(
      `<b>Обновление AeroChess AI Pro v2.1</b>\n\n` +
      `${cleanTopic ? cleanTopic + '\n\n' : ''}` +
      `• Добавлен режим <b>Side Panel (0 DOM)</b>: подсказки и мини-доска открываются в боковой панели Chrome без изменений на странице.\n` +
      `• Вынесены профили <b>200, 400, 600, 800, 1200–2400 ELO</b> со сглаживанием выбора хода.\n` +
      `• Подключён локальный Win32 OS Bridge для естественных движений мыши по кривым Безье.\n\n` +
      `Скачать сборку и получить ключ: @${bot}`
    );
  }

  if (rubric === 'promo_trial') {
    return sanitizeTelegramHtml(
      `<b>Бесплатный доступ к Pro на 24 часа</b>\n\n` +
      `Если хочешь протестировать Stockfish 19 WASM со всеми функциями на Chess.com и Lichess, в боте доступен одноразовый триал-ключ.\n\n` +
      `<blockquote>Внутри: глубина до 28, до 5 линий MultiPV, дебютная книга ECO, бейджи ходов (!! / ??) и полный локальный разбор партии с экспортом в PGN.</blockquote>\n\n` +
      `Активировать триал за 10 секунд: @${bot}`
    );
  }

  return sanitizeTelegramHtml(
    `<b>Как работает локальный Stockfish 19 в браузере</b>\n\n` +
    `${cleanTopic ? cleanTopic + '\n\n' : ''}` +
    `Движок весит 1.8 MB и крутится в изолированном WebAssembly-воркере прямо на твоём ПК — без задержек сервера и лимитов на количество разборов.\n\n` +
    `<blockquote>Помимо стрелок лучших ходов, расширение считает точность партии (Accuracy %) и объясняет идею хода простым языком.</blockquote>\n\n` +
    `Попробовать расширение: @${bot}`
  );
}

module.exports = {
  RUBRICS,
  sanitizeTelegramHtml,
  buildSystemPrompt,
  renderFallbackPost
};
