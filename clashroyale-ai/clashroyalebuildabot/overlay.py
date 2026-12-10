"""Transparent click-through Windows overlay for Clash Royale AI.

Shows live mode (AUTO / HINT), opponent's tracked cards, and recommended
card + target tile arrow directly over the Google Play Games window.
Hotkeys: F8 toggles Hint/Auto mode, F9 hides/shows overlay, F10 pauses.
"""

import ctypes
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass

from loguru import logger

from clashroyalebuildabot.bot.plays import Play
from clashroyalebuildabot.constants.device_screen import (
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
    HAND_CARD_BOXES,
    TILE_HEIGHT,
    TILE_INIT_X,
    TILE_INIT_Y,
    TILE_WIDTH,
)
from clashroyalebuildabot.game.cards import Card
from clashroyalebuildabot.game.screens import ScreenName
from clashroyalebuildabot.game.state import State

type Rect = tuple[int, int, int, int]

_TRANSPARENT_HEX = "#010101"
_TRANSPARENT_COLORREF = 0x00010101
_GWL_EXSTYLE = -20
_GA_ROOT = 2
_WS_EX_LAYERED = 0x00080000
_WS_EX_TRANSPARENT = 0x00000020
_WS_EX_TOPMOST = 0x00000008
_WS_EX_NOACTIVATE = 0x08000000
_WS_EX_TOOLWINDOW = 0x00000080
_LWA_COLORKEY = 0x00000001
_WDA_EXCLUDEFROMCAPTURE = 0x00000011
_VK_F8 = 0x77
_VK_F9 = 0x78
_VK_F10 = 0x79


@dataclass(frozen=True)
class OverlaySnapshot:
    viewport: Rect | None
    state: State | None
    recommended: tuple[Play, Card] | None
    advisor_only: bool
    paused: bool


def _tile_rect_display(tile_x: int, tile_y: int) -> tuple[float, float, float, float]:
    left = TILE_INIT_X + tile_x * TILE_WIDTH
    bottom = DISPLAY_HEIGHT - TILE_INIT_Y - tile_y * TILE_HEIGHT
    return (left, bottom - TILE_HEIGHT, left + TILE_WIDTH, bottom)


class DesktopOverlay:
    """Thread-safe click-through overlay window aligned to the playfield."""

    _tk_host: object | None = None

    @classmethod
    def set_tk_host(cls, root: object | None) -> None:
        """Attach overlays as Toplevels on an existing Tk mainloop (avoids 2nd Tk thread)."""
        cls._tk_host = root

    def __init__(
        self,
        on_toggle_advisor: Callable[[], object] | None = None,
        on_toggle_pause: Callable[[], object] | None = None,
    ) -> None:
        self._on_toggle_advisor = on_toggle_advisor
        self._on_toggle_pause = on_toggle_pause
        self._lock = threading.Lock()
        self._snapshot: OverlaySnapshot | None = None
        self._dirty = False
        self._stop = threading.Event()
        self._visible = True
        self._thread: threading.Thread | None = None
        self._hosted_win: object | None = None

        if sys.platform != "win32":
            logger.warning("DesktopOverlay is only supported on Windows.")
            return

        try:
            import tkinter as tk

            self._tk = tk
        except Exception as e:
            logger.warning(f"tkinter unavailable, overlay disabled: {e}")
            return

        host = self._tk_host
        if host is not None:
            try:
                host.after(0, lambda: self._create_overlay_window(host, is_toplevel=True))  # type: ignore[attr-defined]
                return
            except Exception as e:
                logger.debug(f"Hosted Tk overlay fallback: {e}")

        self._thread = threading.Thread(target=self._run_tk_standalone, daemon=True)
        self._thread.start()

    def update(self, snapshot: OverlaySnapshot) -> None:
        with self._lock:
            self._snapshot = snapshot
            self._dirty = True

    def close(self) -> None:
        self._stop.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=1.5)

    @staticmethod
    def _make_click_through(widget_hwnd: int) -> None:
        user32 = ctypes.windll.user32
        top_hwnd = user32.GetAncestor(widget_hwnd, _GA_ROOT) or widget_hwnd
        style = user32.GetWindowLongW(top_hwnd, _GWL_EXSTYLE)
        user32.SetWindowLongW(
            top_hwnd,
            _GWL_EXSTYLE,
            style
            | _WS_EX_LAYERED
            | _WS_EX_TRANSPARENT
            | _WS_EX_TOPMOST
            | _WS_EX_NOACTIVATE
            | _WS_EX_TOOLWINDOW,
        )
        # Enforce color-key transparency and hide overlay from BitBlt screen capture
        user32.SetLayeredWindowAttributes(top_hwnd, _TRANSPARENT_COLORREF, 0, _LWA_COLORKEY)
        try:
            user32.SetWindowDisplayAffinity(top_hwnd, _WDA_EXCLUDEFROMCAPTURE)
        except Exception:
            pass

    def _run_tk_standalone(self) -> None:
        tk = self._tk
        root = tk.Tk()
        self._create_overlay_window(root, is_toplevel=False)
        try:
            root.mainloop()
        except Exception as e:
            logger.debug(f"Overlay loop ended: {e}")

    def _create_overlay_window(self, parent_or_root: object, is_toplevel: bool) -> None:
        tk = self._tk
        win = tk.Toplevel(parent_or_root) if is_toplevel else parent_or_root  # type: ignore[arg-type]
        self._hosted_win = win
        win.overrideredirect(True)  # type: ignore[attr-defined]
        win.attributes("-topmost", True)  # type: ignore[attr-defined]
        win.attributes("-transparentcolor", _TRANSPARENT_HEX)  # type: ignore[attr-defined]
        win.configure(bg=_TRANSPARENT_HEX)  # type: ignore[attr-defined]
        win.geometry("1x1+0+0")  # type: ignore[attr-defined]

        canvas = tk.Canvas(
            win, bg=_TRANSPARENT_HEX, highlightthickness=0, bd=0  # type: ignore[arg-type]
        )
        canvas.pack(fill=tk.BOTH, expand=True)
        win.update_idletasks()  # type: ignore[attr-defined]
        self._make_click_through(win.winfo_id())  # type: ignore[attr-defined]

        prev_keys = {_VK_F8: False, _VK_F9: False, _VK_F10: False}
        last_geom = ""

        def poll() -> None:
            nonlocal last_geom
            if self._stop.is_set():
                try:
                    win.destroy()  # type: ignore[attr-defined]
                except Exception:
                    pass
                return

            user32 = ctypes.windll.user32
            for vk in prev_keys:
                down = bool(user32.GetAsyncKeyState(vk) & 0x8000)
                if down and not prev_keys[vk]:
                    if vk == _VK_F8 and self._on_toggle_advisor is not None:
                        self._on_toggle_advisor()
                    elif vk == _VK_F9:
                        self._visible = not self._visible
                        if self._visible:
                            win.deiconify()  # type: ignore[attr-defined]
                        else:
                            win.withdraw()  # type: ignore[attr-defined]
                    elif vk == _VK_F10 and self._on_toggle_pause is not None:
                        self._on_toggle_pause()
                prev_keys[vk] = down

            snap: OverlaySnapshot | None = None
            with self._lock:
                if self._dirty:
                    snap = self._snapshot
                    self._dirty = False

            if snap is not None and self._visible:
                if snap.viewport is not None:
                    vx, vy, vw, vh = snap.viewport
                    geom = f"{max(1, vw)}x{max(1, vh)}+{vx}+{vy}"
                    if geom != last_geom:
                        win.geometry(geom)  # type: ignore[attr-defined]
                        last_geom = geom
                self._redraw(canvas, snap, win.winfo_width(), win.winfo_height())  # type: ignore[attr-defined]

            win.after(60, poll)  # type: ignore[attr-defined]

        win.after(60, poll)  # type: ignore[attr-defined]

    def _redraw(
        self, canvas: object, snap: OverlaySnapshot, w: int, h: int
    ) -> None:
        canvas.delete("all")  # type: ignore[attr-defined]
        sx = w / DISPLAY_WIDTH
        sy = h / DISPLAY_HEIGHT

        if snap.paused:
            mode_txt = "PAUSED [F10]"
            mode_col = "#facc15"
        elif snap.advisor_only:
            mode_txt = "HINT [F8]"
            mode_col = "#38bdf8"
        else:
            mode_txt = "AUTO [F8]"
            mode_col = "#22c55e"

        opp_txt = ""
        if snap.state is not None and snap.state.opponent_cards:
            names = ", ".join(
                c.name.replace("_", " ").title()
                for c in snap.state.opponent_cards[:4]
            )
            opp_txt = f"  |  Opp ({len(snap.state.opponent_cards)}): {names}"

        hud_text = f"AeroCR  {mode_txt}  [F9] Hide{opp_txt}"
        canvas.create_rectangle(  # type: ignore[attr-defined]
            6, 6, min(w - 6, 680), 30, fill="#111827", outline=mode_col, width=1
        )
        canvas.create_text(  # type: ignore[attr-defined]
            14,
            18,
            anchor="w",
            text=hud_text,
            fill=mode_col,
            font=("Segoe UI", 9, "bold"),
        )

        if (
            snap.state is None
            or snap.state.screen != ScreenName.IN_GAME
            or snap.recommended is None
        ):
            return

        play, card = snap.recommended
        cl, ct, cr, cb = HAND_CARD_BOXES[play.hand_index]
        cx = ((cl + cr) / 2) * sx
        cy = ((ct + cb) / 2) * sy
        canvas.create_rectangle(  # type: ignore[attr-defined]
            cl * sx,
            ct * sy,
            cr * sx,
            cb * sy,
            outline="#38bdf8",
            width=3,
        )

        tl, tt, tr, tb = _tile_rect_display(play.tile_x, play.tile_y)
        tx = ((tl + tr) / 2) * sx
        ty = ((tt + tb) / 2) * sy
        canvas.create_line(  # type: ignore[attr-defined]
            cx,
            cy,
            tx,
            ty,
            fill="#38bdf8",
            width=3,
            arrow="last",
            arrowshape=(12, 14, 5),
        )
        canvas.create_rectangle(  # type: ignore[attr-defined]
            tl * sx,
            tt * sy,
            tr * sx,
            tb * sy,
            outline="#22c55e",
            width=3,
        )
        label = (
            f"{card.name.replace('_', ' ').title()} "
            f"({play.tile_x},{play.tile_y})"
        )
        lx = max(60, min(w - 60, tx))
        ly = max(44, tt * sy - 12)
        canvas.create_rectangle(  # type: ignore[attr-defined]
            lx - 58, ly - 9, lx + 58, ly + 9, fill="#0f172a", outline="#38bdf8"
        )
        canvas.create_text(  # type: ignore[attr-defined]
            lx,
            ly,
            text=label,
            fill="#f8fafc",
            font=("Segoe UI", 8, "bold"),
        )
