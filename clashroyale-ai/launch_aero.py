"""Convenient Aero launcher for ClashRoyaleBuildABot with RoyaleFish 12.67M ONNX policy."""
from __future__ import annotations

import argparse
import math
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FT_ROOT = ROOT.parent / "royalefish-ft"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(FT_ROOT) not in sys.path:
    sys.path.insert(0, str(FT_ROOT))

from clashroyalebuildabot.cli import run as cli_run
from clashroyalebuildabot.config import load_config


def _build_royalefish_policy(tau: float = 0.25):
    from royalefish_policy import RoyaleFishPolicy

    return RoyaleFishPolicy(tau=tau)


def _run_self_test() -> int:
    from clashroyalebuildabot.game.cards import Cards
    from clashroyalebuildabot.game.screens import ScreenName
    from clashroyalebuildabot.game.state import State
    from clashroyalebuildabot.game.timer import Timer
    from clashroyalebuildabot.game.towers import Tower, Towers
    from clashroyalebuildabot.game.units import Position, UnitDetection, Units

    policy = _build_royalefish_policy()
    state = State(
        allies=[UnitDetection(unit=Units.VALKYRIE, position=Position(tile_x=5, tile_y=8, conf=0.95))],
        enemies=[
            UnitDetection(unit=Units.HOG_RIDER, position=Position(tile_x=14, tile_y=18, conf=0.92)),
            UnitDetection(unit=Units.MUSKETEER, position=Position(tile_x=13, tile_y=21, conf=0.90)),
        ],
        elixir=10,
        towers=Towers(
            left_enemy_princess=Tower(hp=2600.0, level=13),
            right_enemy_princess=Tower(hp=3052.0, level=13),
            left_ally_princess=Tower(hp=2900.0, level=13),
            right_ally_princess=Tower(hp=3052.0, level=13),
            enemy_king=Tower(hp=math.inf, level=13),
            ally_king=Tower(hp=math.inf, level=13),
        ),
        timer=Timer(),
        cards=[Cards.ICE_SPIRIT, Cards.CANNON, Cards.VALKYRIE, Cards.FIREBALL, Cards.THE_LOG],
        ready=[0, 1, 2, 3],
        screen=ScreenName.IN_GAME,
    )
    policy.tau = 0.0  # force play on self-test
    t0 = time.perf_counter()
    play = policy.choose(state)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    print(f"[Aero self-test] model={policy.onnx_path.name}, play={play}, latency={dt_ms:.2f} ms")
    return 0 if play is not None else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="AeroClash PC Launcher (RoyaleFish 12.67M ONNX)")
    ap.add_argument("--mode", choices=("auto", "advisor", "adb"), default="auto")
    ap.add_argument("--policy", choices=("royalefish", "heuristic"), default="royalefish")
    ap.add_argument("--tau", type=float, default=0.25)
    ap.add_argument("--deck", default="")
    ap.add_argument("--window-title", default="Clash Royale")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--headless", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return _run_self_test()

    config = load_config()
    if args.deck:
        cards = [c.strip() for c in args.deck.split(",") if c.strip()]
        if len(cards) == 8:
            config.bot.deck = cards
    if args.mode == "auto":
        config.adb.backend = "pc_window"
        config.adb.window_title = args.window_title
        config.bot.advisor_only = False
        config.visuals.desktop_overlay = True
    elif args.mode == "advisor":
        config.adb.backend = "pc_window"
        config.adb.window_title = args.window_title
        config.bot.advisor_only = True
        config.visuals.desktop_overlay = True
    elif args.mode == "adb":
        config.adb.backend = "adb"
        config.bot.advisor_only = False
        config.visuals.desktop_overlay = False

    policy = _build_royalefish_policy(tau=args.tau) if args.policy == "royalefish" else None
    cli_run(
        config,
        host=args.host,
        port=args.port,
        open_browser=not args.headless,
        policy=policy,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
