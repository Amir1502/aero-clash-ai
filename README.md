# AeroClash & AeroChess AI

Монорепозиторий с локальными ИИ-инструментами для **Clash Royale** (ПК + Android) и **шахмат** (Chrome/Edge MV3 + Android).

---

## 1. AeroClash AI — Clash Royale (`RoyaleFish 12.67M ONNX`)

Нейросеть **NetB (12.67M параметров)** на базе [fabiospalla9-tech/RoyaleFish](https://github.com/fabiospalla9-tech/RoyaleFish), дообученная на **5 000 реплеях Ultimate Champion** (`A1A2CV3/IL_Replay_1115` через симулятор `royalesim`) специально под **экранный ввод** (vision-only: без скрытых полей движка, с `next_card`, трекингом спавнов врага, маской легальных тайлов и 2D Gaussian-лоссом).

### Показатели модели (валидация на 67 047 vision-сэмплах)

| Метрика | Базовая `B-general-12m-424k` | После fine-tuning (5k реплеев, 3 эпохи) |
| --- | --- | --- |
| `act_loss` | `0.9228` | **`0.6501`** |
| Точность выбора карты / `wait` (`act_acc`) | `63.94%` | **`77.3%`** |
| Точность момента хода (`play_wait_acc`) | `68.49%` | **`77.5%`** |
| Средняя ошибка клетки (`mean_tile_l2`) | `4.03` тайла | **`3.63` тайла** |

- **ONNX INT8 (`royalefish_vision_int8.onnx`):** `12.68 МБ`, CPU latency `15.28 мс/кадр`, `argmax` совпадает с FP32.
- **Ограничение:** все метрики получены на оффлайн-валидации про-реплеев, юнит-тестах и ONNX-паритете (не тестировалось в живом матче на сервере).

### Запуск на телефоне (Android без ПК)

1. Скачай готовый APK из раздела **[Releases (`v2.0.0-royalefish`)](https://github.com/Amir1502/aero-clash-ai/releases/tag/v2.0.0-royalefish)**.
2. Установи `AeroClash-AI.apk`, выдай разрешение на показ поверх окон и захват экрана (`MediaProjection`).
3. Выбери колоду (встроены пресеты `Valk Логбейт`, `Splashyard Вальк`, `Хог Вальк 2.8` и др.) и нажми **«Запустить поверх Clash Royale»**.
4. Все 5 ONNX-моделей (`timer_digits`, `elixir_digits`, `card_embedder`, `units_tiles`, `royalefish_vision_int8`) крутятся локально на телефоне; для авто-кликов можно включить Accessibility-сервис.

### Запуск на ПК (в 1 клик)

Запусти **[`Start_PC_Bot.bat`](Start_PC_Bot.bat)** (или [`clashroyale-ai/start_pc.bat`](clashroyale-ai/start_pc.bat) сразу в авто-режиме):

- `[1]` **Авто-игра на ПК** — захват окна `Google Play Games / Clash Royale` + `RoyaleFish 12.67M ONNX`
- `[2]` **Подсказчик на ПК** — оверлей поверх окна без авто-кликов
- `[3]` **Телефон по ADB** — управление телефоном по USB / Wi-Fi с ПК
- `[4]` **Классический режим** — встроенная эвристика `ClashRoyaleBuildABot`
- `[5]` **Self-test** — быстрая проверка ONNX-инференса (`launch_aero.py --self-test`)

### Пайплайн дообучения и экспорта (`royalefish-ft/`)

```powershell
# 1. Конвертация про-реплеев через royalesim на всех ядрах CPU
royalefish-ft\.venv\Scripts\python.exe royalefish-ft\prepare_replays.py --max-games 5000 --workers 10 --delay-ticks 22

# 2. Дообучение NetB под vision-режим на CUDA (FP16 + KL-якорь + 2D Gaussian pos-loss)
royalefish-ft\.venv\Scripts\python.exe royalefish-ft\finetune_netb.py --prepared royalefish-ft\data\prepared_5k --epochs 3

# 3. Экспорт в FP32 + INT8 ONNX и проверка паритета
royalefish-ft\.venv\Scripts\python.exe royalefish-ft\export_onnx.py

# 4. Тесты
royalefish-ft\.venv\Scripts\python.exe -m pytest royalefish-ft\tests\test_pipeline.py -v
```

### Структура проекта

- `royalefish-ft/` — конвертация реплеев, `vocab_bridge.py`, `vision_bridge.py`, обучение `finetune_netb.py`, экспорт `export_onnx.py`, адаптер `royalefish_policy.py`.
- `clashroyale-ai/` — ПК-бот на базе `ClashRoyaleBuildABot` + `launch_aero.py` и захват окна Windows (`pc_window.py`, `overlay.py`).
- `android-clash/` — Android-приложение `AeroClash AI` (`RoyaleFishOnnxPolicy.kt`, `OnnxClashDetector.kt`, `ScreenCaptureService.kt`, `OverlayService.kt`).

---

## 2. AeroChess AI — Chess.com & Lichess (`extension/`, `android/`, `server/`)

Локальное расширение Chrome / Edge (Manifest V3) и Android-приложение на базе **Stockfish 19 WASM** (`lite-single`):

- **Два режима вывода:** нативный `Side Panel` (0 DOM-узлов на странице) или изолированный `Closed Shadow DOM`.
- **ELO-профили (`1200`–`2400` / `max`)** и Log-Normal тайминги.
- **Win32 Input Bridge (`isTrusted: true`):** `npm run input-bridge` поднимает локальный мост на `127.0.0.1:8788` через `SendInput` с кривыми Безье.

```bash
npm install
npm run build
npm test
npm run input-bridge   # Win32 OS Input Bridge
npm run server         # Сервер лицензий
npm run bot            # Telegram-бот
```
