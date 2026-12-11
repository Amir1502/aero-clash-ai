"""Windows desktop backend for Google Play Games on PC.

Captures the Clash Royale client area via Win32 GDI BitBlt and dispatches
mouse clicks/drags via SendInput, so no ADB or Android emulator is needed.
"""

import contextlib
import ctypes
import ctypes.wintypes as wt
import math
import sys
import threading
import time
import webbrowser
from collections.abc import Sequence

import cv2
import numpy as np
from loguru import logger

from clashroyalebuildabot.constants.device_screen import (
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
)
from clashroyalebuildabot.constants.screenshot import (
    SCREENSHOT_HEIGHT,
    SCREENSHOT_WIDTH,
)
from clashroyalebuildabot.game.cards import Card
from clashroyalebuildabot.utils.error_handling import WikifiedError

type Rect = tuple[int, int, int, int]

_TARGET_ASPECT = SCREENSHOT_WIDTH / SCREENSHOT_HEIGHT
_SRCCOPY = 0x00CC0020
_DIB_RGB_COLORS = 0
_INPUT_MOUSE = 0
_MOUSEEVENTF_MOVE = 0x0001
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_MOUSEEVENTF_VIRTUALDESK = 0x4000
_MOUSEEVENTF_ABSOLUTE = 0x8000
_SM_XVIRTUALSCREEN = 76
_SM_YVIRTUALSCREEN = 77
_SM_CXVIRTUALSCREEN = 78
_SM_CYVIRTUALSCREEN = 79


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD),
        ("biWidth", wt.LONG),
        ("biHeight", wt.LONG),
        ("biPlanes", wt.WORD),
        ("biBitCount", wt.WORD),
        ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD),
        ("biXPelsPerMeter", wt.LONG),
        ("biYPelsPerMeter", wt.LONG),
        ("biClrUsed", wt.DWORD),
        ("biClrImportant", wt.DWORD),
    ]


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wt.LONG),
        ("dy", wt.LONG),
        ("mouseData", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", _MOUSEINPUT)]


class _INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("_input", _INPUT_UNION)]


def enable_dpi_awareness() -> None:
    """Enable Per-Monitor V2 DPI awareness on Windows (best effort)."""
    if sys.platform != "win32":
        return
    with contextlib.suppress(AttributeError, OSError):
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        return
    with contextlib.suppress(AttributeError, OSError):
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return
    with contextlib.suppress(AttributeError, OSError):
        ctypes.windll.user32.SetProcessDPIAware()


@contextlib.contextmanager
def _per_monitor_dpi():
    """Temporarily run Win32 rect/GDI/input calls in Per-Monitor V2 DPI context."""
    if sys.platform != "win32":
        yield
        return
    prev_ctx = None
    user32 = ctypes.windll.user32
    try:
        user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        prev_ctx = user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    except (AttributeError, OSError):
        prev_ctx = None
    try:
        yield
    finally:
        if prev_ctx:
            with contextlib.suppress(AttributeError, OSError):
                user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(prev_ctx))


def compute_playfield_rect(frame_rgb: np.ndarray) -> Rect:
    """Locate the 9:16 Clash Royale playfield (vx, vy, vw, vh) inside a frame.

    Handles pillarboxed 16:9 Google Play Games windows, letterboxed windows,
    and native 9:16 portrait windows by finding non-black bounds and fitting
    the largest centered 368:652 rectangle.
    """
    if frame_rgb.ndim != 3 or frame_rgb.shape[0] == 0 or frame_rgb.shape[1] == 0:
        raise ValueError("frame_rgb must be a non-empty HxWxC image.")

    h, w = frame_rgb.shape[:2]
    vmax = frame_rgb.max(axis=2)
    # Exclude both black letterbox bars and Google Play Games dark gray sidebar (~RGB 25..42)
    col_p90 = np.percentile(vmax, 90, axis=0)
    row_p90 = np.percentile(vmax, 90, axis=1)
    bright_cols = np.where(col_p90 > 55)[0]
    bright_rows = np.where(row_p90 > 55)[0]

    if len(bright_rows) > 0 and len(bright_cols) > 0 and (bright_cols[-1] - bright_cols[0] + 1) >= w * 0.4:
        cy0, cy1 = int(bright_rows[0]), int(bright_rows[-1]) + 1
        cx0, cx1 = int(bright_cols[0]), int(bright_cols[-1]) + 1
    else:
        mask = vmax > 12
        row_active = np.where(mask.mean(axis=1) > 0.05)[0]
        col_active = np.where(mask.mean(axis=0) > 0.05)[0]
        if len(row_active) > 0 and len(col_active) > 0:
            cy0, cy1 = int(row_active[0]), int(row_active[-1]) + 1
            cx0, cx1 = int(col_active[0]), int(col_active[-1]) + 1
        else:
            cx0, cy0, cx1, cy1 = 0, 0, w, h

    cw = max(1, cx1 - cx0)
    ch = max(1, cy1 - cy0)
    cur_ratio = cw / ch
    if cur_ratio < _TARGET_ASPECT:
        # Strip dark-median emulator top toolbars (e.g. MuMu Player tab strip)
        # whose icons spike p90 above 55 while background rows stay <= 48.
        vh = max(1, round(cw / _TARGET_ASPECT))
        extra = max(0, ch - vh)
        if extra > 0:
            row_p50 = np.percentile(vmax[:, cx0:cx1], 50, axis=1)
            max_trim = min(extra, cy1 - cy0 - 1)
            trim = 0
            while trim < max_trim and row_p50[cy0 + trim] <= 48:
                trim += 1
            if trim > 0:
                cy0 += trim
                ch = max(1, cy1 - cy0)
                cur_ratio = cw / ch

    if abs(cur_ratio - _TARGET_ASPECT) / _TARGET_ASPECT <= 0.04:
        return (cx0, cy0, cw, ch)

    if cur_ratio > _TARGET_ASPECT:
        vw = max(1, round(ch * _TARGET_ASPECT))
        vh = ch
        vx = cx0 + (cw - vw) // 2
        vy = cy0
    else:
        vw = cw
        vh = max(1, round(cw / _TARGET_ASPECT))
        vx = cx0
        extra = ch - vh
        top_strip = vmax[cy0 : cy0 + extra, cx0:cx1]
        bot_strip = vmax[cy1 - extra : cy1, cx0:cx1]
        # Emulator chrome bars sit at the top edge and look darker/flatter
        # than the bottom Clash Royale HUD, so align the 9:16 crop to bottom.
        if extra > 0 and float(np.median(top_strip)) + 8.0 < float(np.median(bot_strip)):
            vy = cy1 - vh
        else:
            vy = cy0 + extra // 2
    return (vx, vy, vw, vh)


def display_to_screen(x: float, y: float, viewport: Rect) -> tuple[int, int]:
    """Map bot 720x1280 display coordinates into screen pixels."""
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError(f"Non-finite coordinates: ({x!r}, {y!r})")
    cx = min(max(x, 0.0), float(DISPLAY_WIDTH))
    cy = min(max(y, 0.0), float(DISPLAY_HEIGHT))
    vx, vy, vw, vh = viewport
    sx = round(vx + (cx / DISPLAY_WIDTH) * vw)
    sy = round(vy + (cy / DISPLAY_HEIGHT) * vh)
    return (sx, sy)


class PcWindowDevice:
    """Device implementation that drives Clash Royale on Google Play Games PC."""

    def __init__(self, window_title: str = "Clash Royale") -> None:
        if sys.platform != "win32":
            raise WikifiedError(
                "006", "pc_window backend is only supported on Windows."
            )
        enable_dpi_awareness()
        self.window_title = window_title
        self._closed = threading.Event()
        self._input_lock = threading.Lock()
        self._viewport_lock = threading.Lock()
        self._viewport: Rect | None = None
        self._hwnd: int = self._find_window_or_raise()
        logger.info(
            f"Connected to PC window '{self._get_title(self._hwnd)}' "
            f"(hwnd={self._hwnd:#x})."
        )

    def viewport_rect(self) -> Rect | None:
        """Latest detected playfield (vx, vy, vw, vh) in screen pixels."""
        with self._viewport_lock:
            return self._viewport

    @staticmethod
    def _get_title(hwnd: int) -> str:
        user32 = ctypes.windll.user32
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return ""
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        return buf.value

    @classmethod
    def find_window(cls, title_query: str) -> int | None:
        """Find the largest visible non-minimized window matching title_query."""
        user32 = ctypes.windll.user32
        queries = [title_query.strip().lower()]
        if queries[0] == "clash royale":
            queries.extend(["google play games", "mumu"])

        candidates: list[tuple[int, int, int]] = []
        enum_proc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

        def callback(hwnd: int, _lparam: int) -> bool:
            if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
                return True
            title = cls._get_title(hwnd).lower()
            if not title:
                return True
            for prio, q in enumerate(queries):
                if q and q in title:
                    rect = wt.RECT()
                    if user32.GetClientRect(hwnd, ctypes.byref(rect)):
                        area = max(0, rect.right - rect.left) * max(
                            0, rect.bottom - rect.top
                        )
                        if area > 10000:
                            candidates.append((prio, -area, hwnd))
                    break
            return True

        user32.EnumWindows(enum_proc(callback), 0)
        if not candidates:
            return None
        candidates.sort()
        return candidates[0][2]

    def _find_window_or_raise(self) -> int:
        hwnd = self.find_window(self.window_title)
        if hwnd is None:
            raise WikifiedError(
                "006",
                f"Could not find a visible '{self.window_title}' window. "
                "Open Clash Royale in Google Play Games on PC and make sure "
                "it is not minimized.",
            )
        return hwnd

    def _ensure_window(self) -> int | None:
        user32 = ctypes.windll.user32
        if user32.IsWindow(self._hwnd) and not user32.IsIconic(self._hwnd):
            return self._hwnd
        found = self.find_window(self.window_title)
        if found is not None:
            self._hwnd = found
            return found
        return None

    def _client_screen_rect(self, hwnd: int) -> Rect | None:
        with _per_monitor_dpi():
            user32 = ctypes.windll.user32
            rect = wt.RECT()
            if not user32.GetClientRect(hwnd, ctypes.byref(rect)):
                return None
            cw = rect.right - rect.left
            ch = rect.bottom - rect.top
            if cw <= 0 or ch <= 0:
                return None
            pt = wt.POINT(0, 0)
            if not user32.ClientToScreen(hwnd, ctypes.byref(pt)):
                return None
            return (pt.x, pt.y, cw, ch)

    def _capture_rect_rgb(self, rect: Rect) -> np.ndarray | None:
        with _per_monitor_dpi():
            return self._capture_rect_rgb_impl(rect)

    def _capture_rect_rgb_impl(self, rect: Rect) -> np.ndarray | None:
        sx, sy, sw, sh = rect
        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32
        if hasattr(gdi32.GetDIBits, "argtypes") and gdi32.GetDIBits.argtypes is None:
            user32.GetDC.argtypes = [wt.HWND]
            user32.GetDC.restype = wt.HDC
            user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
            user32.ReleaseDC.restype = ctypes.c_int
            gdi32.CreateCompatibleDC.argtypes = [wt.HDC]
            gdi32.CreateCompatibleDC.restype = wt.HDC
            gdi32.DeleteDC.argtypes = [wt.HDC]
            gdi32.DeleteDC.restype = wt.BOOL
            gdi32.CreateCompatibleBitmap.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int]
            gdi32.CreateCompatibleBitmap.restype = wt.HBITMAP
            gdi32.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
            gdi32.SelectObject.restype = wt.HGDIOBJ
            gdi32.DeleteObject.argtypes = [wt.HGDIOBJ]
            gdi32.DeleteObject.restype = wt.BOOL
            gdi32.BitBlt.argtypes = [
                wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                wt.HDC, ctypes.c_int, ctypes.c_int, wt.DWORD,
            ]
            gdi32.BitBlt.restype = wt.BOOL
            gdi32.GetDIBits.argtypes = [
                wt.HDC, wt.HBITMAP, wt.UINT, wt.UINT,
                ctypes.c_void_p, ctypes.c_void_p, wt.UINT,
            ]
            gdi32.GetDIBits.restype = ctypes.c_int
        hwnd_dc = None
        mem_dc = None
        bmp = None
        old_bmp = None
        try:
            hwnd_dc = user32.GetDC(0)
            if not hwnd_dc:
                return None
            mem_dc = gdi32.CreateCompatibleDC(hwnd_dc)
            if not mem_dc:
                return None
            bmp = gdi32.CreateCompatibleBitmap(hwnd_dc, sw, sh)
            if not bmp:
                return None
            old_bmp = gdi32.SelectObject(mem_dc, bmp)
            if not gdi32.BitBlt(
                mem_dc, 0, 0, sw, sh, hwnd_dc, sx, sy, _SRCCOPY
            ):
                return None

            bmi = _BITMAPINFOHEADER()
            bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
            bmi.biWidth = sw
            bmi.biHeight = -sh  # top-down DIB
            bmi.biPlanes = 1
            bmi.biBitCount = 32
            bmi.biCompression = 0

            buf = np.empty((sh, sw, 4), dtype=np.uint8)
            rows = gdi32.GetDIBits(
                mem_dc,
                bmp,
                0,
                sh,
                buf.ctypes.data_as(ctypes.c_void_p),
                ctypes.byref(bmi),
                _DIB_RGB_COLORS,
            )
            if rows != sh:
                return None
            return cv2.cvtColor(buf, cv2.COLOR_BGRA2RGB)
        finally:
            if old_bmp and mem_dc:
                gdi32.SelectObject(mem_dc, old_bmp)
            if bmp:
                gdi32.DeleteObject(bmp)
            if mem_dc:
                gdi32.DeleteDC(mem_dc)
            if hwnd_dc:
                user32.ReleaseDC(0, hwnd_dc)

    def take_screenshot(self) -> np.ndarray | None:
        """Capture the Clash Royale playfield as a 368x652 RGB uint8 array."""
        while not self._closed.is_set():
            hwnd = self._ensure_window()
            if hwnd is None:
                self._closed.wait(0.25)
                continue
            crect = self._client_screen_rect(hwnd)
            if crect is None:
                self._closed.wait(0.25)
                continue
            frame_rgb = self._capture_rect_rgb(crect)
            if frame_rgb is None:
                self._closed.wait(0.1)
                continue

            vx, vy, vw, vh = compute_playfield_rect(frame_rgb)
            with self._viewport_lock:
                self._viewport = (crect[0] + vx, crect[1] + vy, vw, vh)

            cropped = frame_rgb[vy : vy + vh, vx : vx + vw]
            if cropped.shape[1] != SCREENSHOT_WIDTH or (
                cropped.shape[0] != SCREENSHOT_HEIGHT
            ):
                cropped = cv2.resize(
                    cropped,
                    (SCREENSHOT_WIDTH, SCREENSHOT_HEIGHT),
                    interpolation=cv2.INTER_AREA,
                )
            return np.ascontiguousarray(cropped)
        return None

    def _send_mouse_abs(self, screen_x: int, screen_y: int, flags: int) -> None:
        with _per_monitor_dpi():
            user32 = ctypes.windll.user32
            vx = user32.GetSystemMetrics(_SM_XVIRTUALSCREEN)
            vy = user32.GetSystemMetrics(_SM_YVIRTUALSCREEN)
            vw = max(1, user32.GetSystemMetrics(_SM_CXVIRTUALSCREEN))
            vh = max(1, user32.GetSystemMetrics(_SM_CYVIRTUALSCREEN))
            nx = int(((screen_x - vx) * 65535) / max(1, vw - 1))
            ny = int(((screen_y - vy) * 65535) / max(1, vh - 1))

            inp = _INPUT()
            inp.type = _INPUT_MOUSE
            inp._input.mi = _MOUSEINPUT(
                dx=nx,
                dy=ny,
                mouseData=0,
                dwFlags=flags | _MOUSEEVENTF_ABSOLUTE | _MOUSEEVENTF_VIRTUALDESK,
                time=0,
                dwExtraInfo=0,
            )
            user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(_INPUT))

    def _ready_viewport(self) -> Rect | None:
        if self._closed.is_set():
            return None
        hwnd = self._ensure_window()
        if hwnd is None:
            return None
        vp = self.viewport_rect()
        if vp is not None:
            return vp
        return self._client_screen_rect(hwnd)

    def click(self, x: float, y: float) -> None:
        self.tap_sequence([(x, y)])

    def tap_sequence(self, points: Sequence[tuple[float, float]]) -> None:
        with self._input_lock:
            vp = self._ready_viewport()
            if vp is None:
                return
            for i, (x, y) in enumerate(points):
                if self._closed.is_set():
                    return
                sx, sy = display_to_screen(x, y, vp)
                self._send_mouse_abs(sx, sy, _MOUSEEVENTF_MOVE)
                self._send_mouse_abs(sx, sy, _MOUSEEVENTF_LEFTDOWN)
                time.sleep(0.035)
                self._send_mouse_abs(sx, sy, _MOUSEEVENTF_LEFTUP)
                if i + 1 < len(points):
                    time.sleep(0.065)

    def swipe(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration_ms: int = 300,
    ) -> None:
        with self._input_lock:
            vp = self._ready_viewport()
            if vp is None:
                return
            sx1, sy1 = display_to_screen(x1, y1, vp)
            sx2, sy2 = display_to_screen(x2, y2, vp)
            steps = max(4, min(20, duration_ms // 20))
            self._send_mouse_abs(sx1, sy1, _MOUSEEVENTF_MOVE)
            self._send_mouse_abs(sx1, sy1, _MOUSEEVENTF_LEFTDOWN)
            dt = max(0.005, (duration_ms / 1000.0) / steps)
            for step in range(1, steps + 1):
                if self._closed.is_set():
                    break
                frac = step / steps
                ix = round(sx1 + (sx2 - sx1) * frac)
                iy = round(sy1 + (sy2 - sy1) * frac)
                self._send_mouse_abs(ix, iy, _MOUSEEVENTF_MOVE)
                time.sleep(dt)
            self._send_mouse_abs(sx2, sy2, _MOUSEEVENTF_LEFTUP)

    def load_deck(self, cards: Sequence[Card]) -> None:
        id_str = ";".join(str(card.id_) for card in cards)
        slot_str = ";".join("0" for _ in range(len(cards)))
        url = "&".join(
            [
                f"https://link.clashroyale.com/en/?clashroyale://copyDeck?deck={id_str}",
                f"slots={slot_str}",
                "tt=159000000",
                "l=Royals",
                "id=JR2RU0L90",
            ]
        )
        webbrowser.open(url)
        logger.info(f"Opened copy-deck link in browser: {url}")

    def close(self) -> None:
        self._closed.set()
