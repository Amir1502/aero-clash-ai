import ctypes
from ctypes import wintypes
import json
import math
import random
import sys
import time

user32 = ctypes.WinDLL("user32", use_last_error=True)

# Per-Monitor V2 DPI awareness so physical pixels match screen coordinates
try:
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

INPUT_MOUSE = 0
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]


class POINT(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]


def get_virtual_screen_bounds():
    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = max(1, user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    vh = max(1, user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
    return vx, vy, vw, vh


def to_absolute_coords(x, y):
    vx, vy, vw, vh = get_virtual_screen_bounds()
    nx = int(((x - vx) * 65535) / max(1, vw - 1))
    ny = int(((y - vy) * 65535) / max(1, vh - 1))
    nx = max(0, min(65535, nx))
    ny = max(0, min(65535, ny))
    return nx, ny


def send_mouse_event(flags, x=None, y=None):
    dx = 0
    dy = 0
    if x is not None and y is not None:
        dx, dy = to_absolute_coords(x, y)
        flags |= MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    inp = INPUT(
        type=INPUT_MOUSE,
        union=_INPUT_UNION(mi=MOUSEINPUT(dx=dx, dy=dy, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)),
    )
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))


def get_cursor_pos():
    pt = POINT()
    if user32.GetCursorPos(ctypes.byref(pt)):
        return int(pt.x), int(pt.y)
    return 0, 0


def generate_bezier_path(x0, y0, x1, y1, steps=24):
    dist = math.hypot(x1 - x0, y1 - y0)
    steps = max(18, min(38, int(18 + dist / 45.0)))
    dx = x1 - x0
    dy = y1 - y0
    perp_x = -dy
    perp_y = dx
    norm = max(1.0, math.hypot(perp_x, perp_y))
    perp_x /= norm
    perp_y /= norm

    arc_scale = min(45.0, max(8.0, dist * 0.16)) * random.choice([-1.0, 1.0]) * random.uniform(0.4, 1.0)
    c1x = x0 + dx * random.uniform(0.22, 0.38) + perp_x * arc_scale
    c1y = y0 + dy * random.uniform(0.22, 0.38) + perp_y * arc_scale
    c2x = x0 + dx * random.uniform(0.62, 0.80) + perp_x * arc_scale * random.uniform(0.3, 0.8)
    c2y = y0 + dy * random.uniform(0.62, 0.80) + perp_y * arc_scale * random.uniform(0.3, 0.8)

    pts = []
    for i in range(1, steps + 1):
        u = i / steps
        # Minimum-jerk easing
        t = (10.0 * (u ** 3)) - (15.0 * (u ** 4)) + (6.0 * (u ** 5))
        mt = 1.0 - t
        px = (mt ** 3) * x0 + 3 * (mt ** 2) * t * c1x + 3 * mt * (t ** 2) * c2x + (t ** 3) * x1
        py = (mt ** 3) * y0 + 3 * (mt ** 2) * t * c1y + 3 * mt * (t ** 2) * c2y + (t ** 3) * y1
        if 1 < i < steps:
            px += random.uniform(-0.8, 0.8)
            py += random.uniform(-0.8, 0.8)
        pts.append((round(px), round(py)))

    pts[-1] = (round(x1), round(y1))
    return pts


def move_bezier(target_x, target_y, hold_left=False):
    cur_x, cur_y = get_cursor_pos()
    pts = generate_bezier_path(cur_x, cur_y, target_x, target_y)
    prev_expected = (cur_x, cur_y)

    for px, py in pts:
        actual_x, actual_y = get_cursor_pos()
        if math.hypot(actual_x - prev_expected[0], actual_y - prev_expected[1]) > 24:
            if hold_left:
                send_mouse_event(MOUSEEVENTF_LEFTUP, actual_x, actual_y)
            return False, "user-moved-mouse", len(pts)

        send_mouse_event(MOUSEEVENTF_MOVE, px, py)
        prev_expected = (px, py)
        time.sleep(random.uniform(0.0045, 0.0115))

    return True, None, len(pts)


def execute_move(cmd):
    frm = cmd.get("from") or {}
    to = cmd.get("to") or {}
    fx, fy = float(frm.get("x", 0)), float(frm.get("y", 0))
    tx, ty = float(to.get("x", 0)), float(to.get("y", 0))
    style = cmd.get("style", "drag")
    dry_run = bool(cmd.get("dryRun", False))

    if dry_run:
        path = generate_bezier_path(fx, fy, tx, ty)
        return {
            "ok": True,
            "dryRun": True,
            "style": style,
            "pointCount": len(path),
            "firstPoint": {"x": path[0][0], "y": path[0][1]},
            "lastPoint": {"x": path[-1][0], "y": path[-1][1]},
        }

    ok, err, count1 = move_bezier(fx, fy, hold_left=False)
    if not ok:
        return {"ok": False, "aborted": err}

    time.sleep(random.uniform(0.025, 0.06))

    if style == "click":
        send_mouse_event(MOUSEEVENTF_LEFTDOWN, fx, fy)
        time.sleep(random.uniform(0.022, 0.048))
        send_mouse_event(MOUSEEVENTF_LEFTUP, fx, fy)
        time.sleep(random.uniform(0.035, 0.085))
        ok, err, count2 = move_bezier(tx, ty, hold_left=False)
        if not ok:
            return {"ok": False, "aborted": err}
        time.sleep(random.uniform(0.02, 0.05))
        send_mouse_event(MOUSEEVENTF_LEFTDOWN, tx, ty)
        time.sleep(random.uniform(0.022, 0.048))
        send_mouse_event(MOUSEEVENTF_LEFTUP, tx, ty)
    else:
        send_mouse_event(MOUSEEVENTF_LEFTDOWN, fx, fy)
        time.sleep(random.uniform(0.025, 0.055))
        ok, err, count2 = move_bezier(tx, ty, hold_left=True)
        if not ok:
            return {"ok": False, "aborted": err}
        time.sleep(random.uniform(0.02, 0.055))
        send_mouse_event(MOUSEEVENTF_LEFTUP, tx, ty)

    promo = cmd.get("promotion")
    if isinstance(promo, dict) and "x" in promo and "y" in promo:
        time.sleep(random.uniform(0.075, 0.13))
        px, py = float(promo["x"]), float(promo["y"])
        ok, err, _ = move_bezier(px, py, hold_left=False)
        if not ok:
            return {"ok": False, "aborted": err}
        send_mouse_event(MOUSEEVENTF_LEFTDOWN, px, py)
        time.sleep(random.uniform(0.022, 0.045))
        send_mouse_event(MOUSEEVENTF_LEFTUP, px, py)

    return {"ok": True, "style": style, "points": count1 + count2}


def main():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        req_id = None
        try:
            cmd = json.loads(line)
            req_id = cmd.get("id")
            res = execute_move(cmd)
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        out = {"id": req_id, **res}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
