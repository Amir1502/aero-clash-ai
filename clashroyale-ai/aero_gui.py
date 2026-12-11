"""Native Windows desktop GUI launcher for AeroClash AI (RoyaleFish 12.67M ONNX)."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _ensure_venv() -> None:
    if os.environ.get("AERO_VENV_REEXEC") == "1":
        return
    venv_dir = ROOT / ".venv"
    venv_name = "pythonw.exe" if Path(sys.executable).name.lower() == "pythonw.exe" else "python.exe"
    venv_py = venv_dir / "Scripts" / venv_name
    if not venv_py.exists():
        venv_py = venv_dir / "Scripts" / "python.exe"
    if not venv_py.exists():
        return
    try:
        if Path(sys.prefix).resolve() == venv_dir.resolve():
            return
        if Path(sys.executable).resolve() == venv_py.resolve():
            return
    except OSError:
        return

    env = os.environ.copy()
    env["AERO_VENV_REEXEC"] = "1"
    raise SystemExit(
        subprocess.call([str(venv_py), str(Path(__file__).resolve()), *sys.argv[1:]], env=env)
    )


_ensure_venv()

FT_ROOT = ROOT.parent / "royalefish-ft"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(FT_ROOT) not in sys.path:
    sys.path.insert(0, str(FT_ROOT))

# Enable Per-Monitor V2 DPI awareness BEFORE creating any Tk/overlay windows
# so Win32 BitBlt, SendInput, and DesktopOverlay share exact physical coordinates.
from clashroyalebuildabot.pc_window import PcWindowDevice, enable_dpi_awareness

enable_dpi_awareness()

import tkinter as tk
from tkinter import ttk

# Under pythonw.exe on Windows, sys.stdout and sys.stderr are None, which crashes loguru/uvicorn.
if sys.stdout is None or sys.stderr is None:
    _log_file = open(ROOT / "aero_gui.log", "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = _log_file
    if sys.stderr is None:
        sys.stderr = _log_file

import uvicorn
from loguru import logger

from clashroyalebuildabot.api import EventHub, create_app
from clashroyalebuildabot.bot.controller import BotController, BotStatus
from clashroyalebuildabot.config import load_config
from clashroyalebuildabot.overlay import DesktopOverlay
from clashroyalebuildabot.utils.logger import follow_log_level

SETTINGS_PATH = ROOT / "aero_pc_settings.json"

BG_ROOT = "#0B0F17"
BG_CARD = "#131B29"
BG_INPUT = "#1A2436"
BORDER = "#24324A"
ACCENT_GREEN = "#22C55E"
ACCENT_CYAN = "#38BDF8"
ACCENT_AMBER = "#FACC15"
ACCENT_RED = "#EF4444"
TEXT_PRIMARY = "#F8FAFC"
TEXT_SECONDARY = "#94A3B8"

DECK_PRESETS: list[tuple[str, list[str]]] = [
    (
        "Valk Логбейт",
        ["valkyrie", "ice_spirit", "princess", "skeleton_army", "cannon", "goblin_barrel", "dart_goblin", "wall_breakers"],
    ),
    (
        "Splashyard Вальк",
        ["valkyrie", "ice_wizard", "barbarian_barrel", "baby_dragon", "poison", "tornado", "graveyard", "cannon"],
    ),
    (
        "Хог Вальк 2.8",
        ["valkyrie", "ice_spirit", "hog_rider", "cannon", "fireball", "the_log", "musketeer", "skeletons"],
    ),
    (
        "Хог 2.6",
        ["hog_rider", "musketeer", "ice_spirit", "skeletons", "cannon", "fireball", "the_log", "ice_golem"],
    ),
    (
        "Логбейт",
        ["goblin_barrel", "princess", "goblin_gang", "knight", "inferno_tower", "rocket", "the_log", "ice_spirit"],
    ),
    (
        "Пекка Спам",
        ["pekka", "battle_ram", "bandit", "royal_ghost", "electro_wizard", "magic_archer", "poison", "zap"],
    ),
]

CARD_RU: dict[str, str] = {
    "valkyrie": "Валькирия",
    "ice_spirit": "Лед. дух",
    "princess": "Принцесса",
    "skeleton_army": "Армия скелетов",
    "cannon": "Пушка",
    "goblin_barrel": "Бочка гоблинов",
    "dart_goblin": "Гоблин с дротиком",
    "wall_breakers": "Стенобои",
    "ice_wizard": "Лед. колдун",
    "barbarian_barrel": "Бочка с варваром",
    "baby_dragon": "Дракончик",
    "poison": "Яд",
    "tornado": "Торнадо",
    "graveyard": "Кладбище",
    "hog_rider": "Хог",
    "fireball": "Фаербол",
    "the_log": "Бревно",
    "musketeer": "Мушкетёр",
    "skeletons": "Скелеты",
    "ice_golem": "Лед. голем",
    "goblin_gang": "Банда гоблинов",
    "knight": "Рыцарь",
    "inferno_tower": "Инферно",
    "rocket": "Ракета",
    "pekka": "ПЕККА",
    "battle_ram": "Таран",
    "bandit": "Бандитка",
    "royal_ghost": "Призрак",
    "electro_wizard": "Электромаг",
    "magic_archer": "Маг. лучник",
    "zap": "Разряд",
}


def load_gui_settings() -> dict:
    defaults = {
        "mode": "auto",
        "engine": "lookahead",
        "tau": 0.25,
        "window_title": "Clash Royale",
        "overlay": True,
        "auto_start": False,
        "deck": DECK_PRESETS[0][1],
    }
    if SETTINGS_PATH.is_file():
        try:
            data = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                defaults.update(data)
        except Exception:
            pass
    return defaults


def save_gui_settings(data: dict) -> None:
    SETTINGS_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


class AeroClashDesktopApp:
    def __init__(self, check_mode: bool = False) -> None:
        self.check_mode = check_mode
        try:
            from clashroyalebuildabot.pc_window import enable_dpi_awareness

            enable_dpi_awareness()
        except Exception:
            pass
        self.root = tk.Tk()
        if check_mode:
            self.root.withdraw()
        self.root.title("AeroClash AI — ПК Лаунчер (RoyaleFish 12.67M)")
        DesktopOverlay.set_tk_host(self.root)
        self.root.geometry("620x790")
        self.root.minsize(560, 720)
        self.root.configure(bg=BG_ROOT)

        self.cfg_data = load_gui_settings()
        self.config = load_config()
        self.hub = EventHub()
        self.policy = None
        self.controller = BotController(self.config, policy=None)
        follow_log_level(self.controller, [self.hub.log_sink])

        self._api_server: uvicorn.Server | None = None
        self._api_thread: threading.Thread | None = None
        self._preset_buttons: list[tuple[tk.Button, list[str]]] = []
        self._closed = False

        self.var_mode = tk.StringVar(value=self.cfg_data["mode"])
        self.var_engine = tk.StringVar(value=self.cfg_data["engine"])
        self.var_tau = tk.DoubleVar(value=float(self.cfg_data["tau"]))
        self.var_window = tk.StringVar(value=str(self.cfg_data["window_title"]))
        self.var_overlay = tk.BooleanVar(value=bool(self.cfg_data["overlay"]))
        self.var_auto_start = tk.BooleanVar(value=bool(self.cfg_data["auto_start"]))

        self._build_ui()
        self._apply_preset_highlight()
        self._wire_callbacks()

        if not check_mode:
            self._start_web_server()
            self._poll_window()
            self.root.protocol("WM_DELETE_WINDOW", self._on_close)

    def _card_frame(self, parent: tk.Misc) -> tk.Frame:
        return tk.Frame(
            parent,
            bg=BG_CARD,
            highlightbackground=BORDER,
            highlightthickness=1,
            padx=14,
            pady=12,
        )

    def _build_ui(self) -> None:
        style = ttk.Style()
        style.theme_use("clam")
        style.configure("Dark.Horizontal.TScale", background=BG_CARD, troughcolor=BG_INPUT)

        container = tk.Frame(self.root, bg=BG_ROOT, padx=16, pady=14)
        container.pack(fill="both", expand=True)

        # Header
        hdr = tk.Frame(container, bg=BG_ROOT)
        hdr.pack(fill="x", pady=(0, 10))
        left_h = tk.Frame(hdr, bg=BG_ROOT)
        left_h.pack(side="left", fill="x", expand=True)
        tk.Label(
            left_h, text="AeroClash AI", bg=BG_ROOT, fg=TEXT_PRIMARY, font=("Segoe UI", 18, "bold")
        ).pack(anchor="w")
        tk.Label(
            left_h,
            text="RoyaleFish 12.67M ONNX • ПК-бот (Google Play Games / ADB)",
            bg=BG_ROOT,
            fg=TEXT_SECONDARY,
            font=("Segoe UI", 9),
        ).pack(anchor="w")

        self.lbl_status_badge = tk.Label(
            hdr,
            text="ОСТАНОВЛЕН",
            bg=BG_INPUT,
            fg=ACCENT_CYAN,
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=5,
        )
        self.lbl_status_badge.pack(side="right")

        # Action buttons row
        btn_row = tk.Frame(container, bg=BG_ROOT)
        btn_row.pack(fill="x", pady=(0, 10))

        self.btn_start = tk.Button(
            btn_row,
            text="▶  Запустить бота",
            bg=ACCENT_GREEN,
            fg="#041209",
            activebackground="#16A34A",
            font=("Segoe UI", 12, "bold"),
            relief="flat",
            cursor="hand2",
            pady=10,
            command=self._on_start_stop,
        )
        self.btn_start.pack(side="left", fill="x", expand=True, padx=(0, 6))

        self.btn_pause = tk.Button(
            btn_row,
            text="Пауза",
            bg=BG_INPUT,
            fg=TEXT_PRIMARY,
            font=("Segoe UI", 10, "bold"),
            relief="flat",
            width=10,
            pady=10,
            state="disabled",
            command=self._on_pause_resume,
        )
        self.btn_pause.pack(side="left", padx=(0, 6))

        self.btn_test = tk.Button(
            btn_row,
            text="Тест ИИ",
            bg=BG_INPUT,
            fg=ACCENT_CYAN,
            font=("Segoe UI", 10, "bold"),
            relief="flat",
            width=8,
            pady=10,
            command=self._on_self_test,
        )
        self.btn_test.pack(side="left", padx=(0, 6))

        self.btn_frame = tk.Button(
            btn_row,
            text="Кадр",
            bg=BG_INPUT,
            fg=TEXT_PRIMARY,
            font=("Segoe UI", 10, "bold"),
            relief="flat",
            width=6,
            pady=10,
            command=self._on_frame_check,
        )
        self.btn_frame.pack(side="left")

        # Window card
        win_card = self._card_frame(container)
        win_card.pack(fill="x", pady=(0, 10))
        self.lbl_window_status = tk.Label(
            win_card,
            text="● Проверяю окно игры...",
            bg=BG_CARD,
            fg=ACCENT_AMBER,
            font=("Segoe UI", 10, "bold"),
        )
        self.lbl_window_status.pack(anchor="w")

        win_row = tk.Frame(win_card, bg=BG_CARD)
        win_row.pack(fill="x", pady=(6, 0))
        tk.Label(win_row, text="Окно:", bg=BG_CARD, fg=TEXT_SECONDARY, font=("Segoe UI", 9)).pack(side="left")
        tk.Entry(
            win_row,
            textvariable=self.var_window,
            bg=BG_INPUT,
            fg=TEXT_PRIMARY,
            insertbackground=TEXT_PRIMARY,
            relief="flat",
            font=("Segoe UI", 9),
        ).pack(side="left", fill="x", expand=True, padx=(8, 8), ipady=3)
        tk.Button(
            win_row,
            text="Web UI",
            bg=BG_INPUT,
            fg=ACCENT_CYAN,
            font=("Segoe UI", 9, "bold"),
            relief="flat",
            padx=10,
            command=lambda: webbrowser.open("http://127.0.0.1:8000/"),
        ).pack(side="right")

        # Mode & Engine card
        mode_card = self._card_frame(container)
        mode_card.pack(fill="x", pady=(0, 10))
        tk.Label(
            mode_card, text="Режим работы и мозги ИИ", bg=BG_CARD, fg=TEXT_PRIMARY, font=("Segoe UI", 10, "bold")
        ).pack(anchor="w")

        m_row = tk.Frame(mode_card, bg=BG_CARD)
        m_row.pack(fill="x", pady=(6, 2))
        for val, text in (
            ("auto", "Автоигра (ПК)"),
            ("advisor", "Подсказчик (только стрелки)"),
            ("adb", "Телефон / MuMu (ADB)"),
        ):
            tk.Radiobutton(
                m_row,
                text=text,
                value=val,
                variable=self.var_mode,
                bg=BG_CARD,
                fg=TEXT_PRIMARY,
                selectcolor=BG_INPUT,
                activebackground=BG_CARD,
                activeforeground=TEXT_PRIMARY,
                font=("Segoe UI", 9),
                command=self._on_mode_change,
            ).pack(side="left", padx=(0, 10))

        e_row = tk.Frame(mode_card, bg=BG_CARD)
        e_row.pack(fill="x", pady=(2, 4))
        for val, text, col in (
            ("lookahead", "ClashRoyaleAi C++ (Lookahead 6s)", ACCENT_GREEN),
            ("ppo_hog26", "PPO + Lookahead (Hog 2.6)", ACCENT_AMBER),
            ("royalefish", "RoyaleFish 12.7M (ONNX)", ACCENT_CYAN),
            ("heuristic", "Классическая эвристика", TEXT_SECONDARY),
        ):
            tk.Radiobutton(
                e_row,
                text=text,
                value=val,
                variable=self.var_engine,
                bg=BG_CARD,
                fg=col,
                selectcolor=BG_INPUT,
                activebackground=BG_CARD,
                activeforeground=col,
                font=("Segoe UI", 9, "bold"),
                command=self._persist,
            ).pack(side="left", padx=(0, 14))

        c_row = tk.Frame(mode_card, bg=BG_CARD)
        c_row.pack(fill="x")
        tk.Checkbutton(
            c_row,
            text="Оверлей поверх игры",
            variable=self.var_overlay,
            bg=BG_CARD,
            fg=TEXT_SECONDARY,
            selectcolor=BG_INPUT,
            activebackground=BG_CARD,
            font=("Segoe UI", 9),
            command=self._persist,
        ).pack(side="left", padx=(0, 14))
        tk.Checkbutton(
            c_row,
            text="Авто-старт следующего боя",
            variable=self.var_auto_start,
            bg=BG_CARD,
            fg=TEXT_SECONDARY,
            selectcolor=BG_INPUT,
            activebackground=BG_CARD,
            font=("Segoe UI", 9),
            command=self._persist,
        ).pack(side="left")

        # Tempo slider
        self.lbl_tau = tk.Label(
            mode_card,
            text="",
            bg=BG_CARD,
            fg=TEXT_SECONDARY,
            font=("Segoe UI", 9),
        )
        self.lbl_tau.pack(anchor="w", pady=(6, 0))
        self.scale_tau = ttk.Scale(
            mode_card,
            from_=0.10,
            to=0.40,
            variable=self.var_tau,
            style="Dark.Horizontal.TScale",
            command=self._on_tau_change,
        )
        self.scale_tau.pack(fill="x", pady=(2, 0))
        self._update_tau_label()

        # Deck Presets card
        deck_card = self._card_frame(container)
        deck_card.pack(fill="x", pady=(0, 10))
        tk.Label(
            deck_card, text="Колода (1 клик)", bg=BG_CARD, fg=TEXT_PRIMARY, font=("Segoe UI", 10, "bold")
        ).pack(anchor="w")

        self.lbl_deck = tk.Label(
            deck_card,
            text="",
            bg=BG_CARD,
            fg=TEXT_SECONDARY,
            font=("Segoe UI", 9),
            wraplength=560,
            justify="left",
        )
        self.lbl_deck.pack(anchor="w", pady=(4, 8))

        p_grid = tk.Frame(deck_card, bg=BG_CARD)
        p_grid.pack(fill="x")
        for idx, (label, deck) in enumerate(DECK_PRESETS):
            btn = tk.Button(
                p_grid,
                text=label,
                bg=BG_INPUT,
                fg=TEXT_PRIMARY,
                font=("Segoe UI", 9),
                relief="flat",
                padx=10,
                pady=5,
                cursor="hand2",
                command=lambda d=deck, lb=label: self._select_deck(d, lb),
            )
            btn.grid(row=idx // 3, column=idx % 3, sticky="ew", padx=3, pady=3)
            self._preset_buttons.append((btn, deck))
        for col in range(3):
            p_grid.columnconfigure(col, weight=1)

        # Live feed & log card
        log_card = self._card_frame(container)
        log_card.pack(fill="both", expand=True)
        self.lbl_live_obs = tk.Label(
            log_card,
            text="Бой: ожидание запуска",
            bg=BG_CARD,
            fg=ACCENT_CYAN,
            font=("Segoe UI", 9, "bold"),
        )
        self.lbl_live_obs.pack(anchor="w", pady=(0, 6))

        self.txt_log = tk.Text(
            log_card,
            height=7,
            bg=BG_ROOT,
            fg=TEXT_SECONDARY,
            font=("Consolas", 9),
            relief="flat",
            state="disabled",
            wrap="word",
        )
        self.txt_log.pack(fill="both", expand=True)

    def _wire_callbacks(self) -> None:
        def on_status(st: BotStatus) -> None:
            if not self._closed:
                self.root.after(0, lambda: self._update_status_ui(st))

        def on_obs(obs) -> None:
            if not self._closed:
                st = obs.state
                txt = f"Бой: эликсир {st.elixir}/10 | свои {len(st.allies)} | враги {len(st.enemies)} | экран {st.screen.name}"
                self.root.after(0, lambda: self.lbl_live_obs.configure(text=txt))

        self.controller.add_status_listener(on_status)
        self.controller.add_observation_listener(on_obs)
        logger.add(
            lambda msg: self._append_log(msg.rstrip()),
            level="INFO",
            format="{time:HH:mm:ss} | {level} | {message}",
        )

    def _append_log(self, line: str) -> None:
        if self._closed:
            return
        def _do() -> None:
            self.txt_log.configure(state="normal")
            self.txt_log.insert("end", line + "\n")
            if int(self.txt_log.index("end-1c").split(".")[0]) > 150:
                self.txt_log.delete("1.0", "20.0")
            self.txt_log.see("end")
            self.txt_log.configure(state="disabled")
        self.root.after(0, _do)

    def _update_tau_label(self) -> None:
        pct = int(round(self.var_tau.get() * 100))
        self.lbl_tau.configure(text=f"Порог хода ИИ (темп): {pct}% (при 10 эл. ходит всегда)")

    def _on_tau_change(self, _val: str) -> None:
        self._update_tau_label()
        if self.policy is not None:
            self.policy.tau = float(self.var_tau.get())
        self._persist()

    def _select_deck(self, deck: list[str], label: str) -> None:
        self.cfg_data["deck"] = list(deck)
        self._apply_preset_highlight()
        self._persist()
        self._append_log(f"Выбрана колода: {label}")

    def _apply_preset_highlight(self) -> None:
        cur = self.cfg_data.get("deck") or DECK_PRESETS[0][1]
        self.lbl_deck.configure(text=" • ".join(CARD_RU.get(c, c) for c in cur))
        for btn, d in self._preset_buttons:
            active = d == cur
            btn.configure(
                bg="#16352A" if active else BG_INPUT,
                fg=ACCENT_GREEN if active else TEXT_PRIMARY,
            )

    def _persist(self) -> None:
        self.cfg_data["mode"] = self.var_mode.get()
        self.cfg_data["engine"] = self.var_engine.get()
        self.cfg_data["tau"] = round(float(self.var_tau.get()), 2)
        self.cfg_data["window_title"] = self.var_window.get().strip() or "Clash Royale"
        self.cfg_data["overlay"] = bool(self.var_overlay.get())
        self.cfg_data["auto_start"] = bool(self.var_auto_start.get())
        save_gui_settings(self.cfg_data)

    def _poll_window(self) -> None:
        if self._closed:
            return
        mode = self.var_mode.get()
        if mode == "adb":
            self.lbl_window_status.configure(text="● Режим ADB: подключи телефон по USB / Wi-Fi", fg=ACCENT_CYAN)
        else:
            q = self.var_window.get().strip() or "Clash Royale"
            hwnd = PcWindowDevice.find_window(q)
            if hwnd:
                title = PcWindowDevice._get_title(hwnd)
                self.lbl_window_status.configure(text=f"✓ Окно найдено: {title}", fg=ACCENT_GREEN)
            else:
                self.lbl_window_status.configure(
                    text="● Открой Clash Royale (Google Play Games / эмулятор)", fg=ACCENT_AMBER
                )
        self.root.after(1500, self._poll_window)

    def _build_policy(self):
        eng = self.var_engine.get()
        if eng == "lookahead":
            from clashroyalebuildabot.bot.lookahead_policy import LookaheadPolicy

            return LookaheadPolicy(deck_names=list(self.cfg_data["deck"]), horizon_ticks=60)
        if eng == "ppo_hog26":
            from clashroyalebuildabot.bot.ppo_hog26_policy import PpoHog26Policy

            return PpoHog26Policy()
        if eng == "royalefish":
            from royalefish_policy import RoyaleFishPolicy

            return RoyaleFishPolicy(tau=float(self.var_tau.get()))
        return None

    @staticmethod
    def _resolve_adb_serial() -> str | None:
        from clashroyalebuildabot.constants.paths import ADB_PATH

        adb_exe = str(ADB_PATH)
        if not Path(adb_exe).exists():
            return None
        try:
            subprocess.run(
                [adb_exe, "connect", "127.0.0.1:16384"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            out = subprocess.check_output([adb_exe, "devices"], text=True, timeout=4)
            online = [
                line.split()[0]
                for line in out.splitlines()
                if "\tdevice" in line
            ]
            if "127.0.0.1:16384" in online:
                return "127.0.0.1:16384"
            return online[0] if online else None
        except Exception:
            return None

    def _apply_config_to_controller(self) -> None:
        self._persist()
        mode = self.var_mode.get()
        adb_cfg: dict = {
            "backend": "adb" if mode == "adb" else "pc_window",
            "window_title": self.cfg_data["window_title"],
        }
        if mode == "adb":
            serial = self._resolve_adb_serial()
            if serial:
                adb_cfg["device_serial"] = serial
        changes: dict = {
            "bot": {
                "advisor_only": (mode == "advisor"),
                "auto_start_game": bool(self.var_auto_start.get()),
                "deck": list(self.cfg_data["deck"]),
            },
            "adb": adb_cfg,
            "visuals": {
                "desktop_overlay": bool(self.var_overlay.get()) and mode != "adb",
            },
        }
        self.controller.update_config(changes)
        self.policy = self._build_policy()
        self.controller.policy = self.policy

    def _on_start_stop(self) -> None:
        if self.controller.is_running:
            self.controller.stop()
            self._append_log("Останавливаю бота...")
            return
        try:
            self._apply_config_to_controller()
            ok = self.controller.start()
            if ok:
                self._append_log(f"Бот запущен ({self.var_mode.get()} / {self.var_engine.get()})")
        except Exception as exc:
            self._append_log(f"Ошибка запуска: {exc}")

    def _on_pause_resume(self) -> None:
        if self.controller.is_paused:
            self.controller.resume()
        else:
            self.controller.pause()

    def _on_mode_change(self) -> None:
        self._persist()
        mode = self.var_mode.get()
        is_adv = mode == "advisor"
        self.controller.update_config({"bot": {"advisor_only": is_adv}})
        bot = getattr(self.controller, "_bot", None)
        if bot is not None:
            bot.advisor_only = is_adv
            self._append_log(f"Режим переключён на лету: {'Подсказчик' if is_adv else 'Автоигра'}")

    def _on_frame_check(self) -> None:
        def _worker() -> None:
            try:
                import cv2
                from clashroyalebuildabot.detectors.screen_detector import ScreenDetector

                title = self.var_window.get().strip() or "Clash Royale"
                dev = PcWindowDevice(title)
                shot = dev.take_screenshot()
                if shot is None:
                    self._append_log("Кадр: не удалось захватить окно")
                    return
                debug_dir = ROOT / "debug"
                debug_dir.mkdir(parents=True, exist_ok=True)
                cv2.imwrite(str(debug_dir / "last_check.png"), cv2.cvtColor(shot, cv2.COLOR_RGB2BGR))
                sd = ScreenDetector()
                scr = sd.run(shot)
                btns = ", ".join(b.name for b in sd.last_buttons[:4])
                self._append_log(
                    f"Кадр OK: screen={scr.name}, timer={sd.last_timer}, elixir={sd.last_elixir}, btns=[{btns}]"
                )
            except Exception as exc:
                self._append_log(f"Кадр ошибка: {exc}")

        threading.Thread(target=_worker, daemon=True).start()

    def _on_self_test(self) -> None:
        def _worker() -> None:
            try:
                from launch_aero import _run_self_test

                t0 = time.perf_counter()
                rc = _run_self_test()
                dt = (time.perf_counter() - t0) * 1000.0
                self._append_log(f"Self-test: {'OK' if rc == 0 else 'FAIL'} ({dt:.1f} мс)")
            except Exception as exc:
                self._append_log(f"Self-test ошибка: {exc}")

        threading.Thread(target=_worker, daemon=True).start()

    def _update_status_ui(self, st: BotStatus) -> None:
        mapping = {
            BotStatus.STOPPED: ("ОСТАНОВЛЕН", ACCENT_CYAN, "▶  Запустить бота", ACCENT_GREEN, "disabled", "Пауза"),
            BotStatus.RUNNING: ("РАБОТАЕТ", ACCENT_GREEN, "■  Остановить", ACCENT_RED, "normal", "Пауза"),
            BotStatus.PAUSED: ("НА ПАУЗЕ", ACCENT_AMBER, "■  Остановить", ACCENT_RED, "normal", "Продолжить"),
            BotStatus.STOPPING: ("ОСТАНОВКА...", ACCENT_AMBER, "Остановка...", BG_INPUT, "disabled", "Пауза"),
        }
        badge_txt, badge_col, btn_txt, btn_col, pause_st, pause_txt = mapping[st]
        self.lbl_status_badge.configure(text=badge_txt, fg=badge_col)
        self.btn_start.configure(text=btn_txt, bg=btn_col, fg="#041209" if st == BotStatus.STOPPED else TEXT_PRIMARY)
        self.btn_pause.configure(state=pause_st, text=pause_txt)

    def _start_web_server(self) -> None:
        app = create_app(self.controller, self.hub, host="127.0.0.1")
        cfg = uvicorn.Config(app, host="127.0.0.1", port=8000, log_level="warning", log_config=None)
        self._api_server = uvicorn.Server(cfg)
        self._api_thread = threading.Thread(target=self._api_server.run, daemon=True)
        self._api_thread.start()

    def _on_close(self) -> None:
        self._closed = True
        DesktopOverlay.set_tk_host(None)
        try:
            if self.controller.is_running:
                self.controller.stop()
            if self._api_server is not None:
                self._api_server.should_exit = True
        except Exception:
            pass
        self.root.destroy()

    def run(self) -> int:
        if self.check_mode:
            self._persist()
            self._apply_config_to_controller()
            print(f"[aero_gui check] ok, deck={len(self.cfg_data['deck'])} cards, tau={self.var_tau.get():.2f}")
            self.root.destroy()
            return 0
        self.root.mainloop()
        return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Headless self-check and exit")
    args = ap.parse_args()
    app = AeroClashDesktopApp(check_mode=args.check)
    return app.run()


if __name__ == "__main__":
    raise SystemExit(main())
