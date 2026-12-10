"""Drop-in Policy backed by itzik123/ClashRoyaleAi's C++17 simulator and
UtilityTeacher (lookahead simulation search).
"""
from __future__ import annotations

import math
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any

import numpy as np
from loguru import logger

from clashroyalebuildabot.bot.plays import (
    HAND_SIZE,
    Play,
    affordable_hand,
    hand_card,
    tiles_for,
)
from clashroyalebuildabot.game.state import State

_FALLBACK_DECK = [15, 6, 25, 40, 24, 72, 33, 7]  # Hog 2.6
_DEFAULT_OPP_DECK = [15, 6, 25, 40, 24, 72, 33, 7]

_MINGW_FALLBACK = Path(
    r"C:\Users\user\AppData\Local\Microsoft\WinGet\Packages"
    r"\BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe"
    r"\mingw64\bin"
)

_ENGINE_LOADED = False
_CR: Any = None
_TEACHER_CLS: Any = None
_NAME_TO_ID: dict[str, int] = {}

_ALIASES: dict[str, str] = {
    "log": "the_log",
    "pekka": "p_e_k_k_a",
    "mini_pekka": "mini_p_e_k_k_a",
    "xbow": "x_bow",
    "skarmy": "skeleton_army",
    "skeleton": "skeletons",
    "goblin": "goblins",
    "minion": "minions",
    "barbarian": "barbarians",
    "bat": "bats",
    "spear_goblin": "spear_goblins",
    "archer": "archers",
    "wall_breaker": "wall_breakers",
    "royal_hog": "royal_hogs",
    "royal_recruit": "royal_recruits",
    "guard": "guards",
    "zappie": "zappies",
    "elite_barbarian": "elite_barbarians",
    "rascal": "rascals",
    "three_musketeer": "three_musketeers",
}


def _norm_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")


def _ensure_engine_importable() -> None:
    global _ENGINE_LOADED, _CR, _TEACHER_CLS, _NAME_TO_ID
    if _ENGINE_LOADED:
        return

    if os.name == "nt":
        dll_dirs: list[Path] = []
        gpp = shutil.which("g++")
        if gpp:
            dll_dirs.append(Path(gpp).resolve().parent)
        if _MINGW_FALLBACK.is_dir():
            dll_dirs.append(_MINGW_FALLBACK)
        for d in dll_dirs:
            if d.is_dir():
                try:
                    os.add_dll_directory(str(d))
                except OSError:
                    pass

    repo_root = Path(__file__).resolve().parents[3] / "ClashRoyaleAi"
    py_ai = repo_root / "python_ai"
    for p in (str(py_ai), str(repo_root)):
        if p not in sys.path:
            sys.path.insert(0, p)

    import clash_royale_env as cr
    from python_ai.opponents.teacher import UtilityTeacher

    name_map: dict[str, int] = {}
    for cid in cr.get_all_card_ids():
        info = cr.get_card_info(cid)
        key = _norm_name(str(info.get("name", "")))
        if key:
            name_map[key] = int(cid)

    _CR = cr
    _TEACHER_CLS = UtilityTeacher
    _NAME_TO_ID = name_map
    _ENGINE_LOADED = True


def _resolve_card_id(raw_name: str | None) -> int | None:
    if not raw_name:
        return None
    key = _norm_name(raw_name)
    if key in _NAME_TO_ID:
        return _NAME_TO_ID[key]
    alias = _ALIASES.get(key)
    if alias and alias in _NAME_TO_ID:
        return _NAME_TO_ID[alias]
    if f"{key}s" in _NAME_TO_ID:
        return _NAME_TO_ID[f"{key}s"]
    return None


def _build_deck_ids(deck_names: list[str] | None) -> list[int]:
    ids: list[int] = []
    for name in deck_names or ():
        cid = _resolve_card_id(name)
        if cid is not None and cid not in ids:
            ids.append(cid)
        if len(ids) == 8:
            break
    for fid in _FALLBACK_DECK:
        if len(ids) >= 8:
            break
        if fid not in ids:
            ids.append(fid)
    return ids[:8]


class LookaheadPolicy:
    """Evaluates live board state in ClashRoyaleEnv and picks the highest-scoring
    play via UtilityTeacher's forward simulation rollouts.
    """

    def __init__(
        self,
        deck_names: list[str] | None = None,
        horizon_ticks: int = 60,
        k_cells: int = 2,
    ) -> None:
        _ensure_engine_importable()
        self.deck_ids: list[int] = _build_deck_ids(deck_names)
        self.horizon_ticks = int(horizon_ticks)
        self.k_cells = int(k_cells)
        self._teacher = _TEACHER_CLS(
            list(self.deck_ids),
            team=0,
            horizon_ticks=self.horizon_ticks,
            k_cells=self.k_cells,
        )
        self._teacher.epsilon = 0.0

    def _sync_tick(self, env: Any, state: State) -> None:
        timer = getattr(state, "timer", None)
        if timer is None:
            return
        t_left = getattr(timer, "time_left", math.inf)
        if not isinstance(t_left, (int, float)) or not math.isfinite(t_left):
            return
        if getattr(timer, "overtime", False):
            tick = int(round((180.0 + max(0.0, 120.0 - float(t_left))) * 10.0))
        else:
            tick = int(round(max(0.0, 180.0 - float(t_left)) * 10.0))
        env.set_current_tick(max(0, min(3600, tick)))

    def _sync_towers(self, env: Any, state: State) -> None:
        towers = getattr(state, "towers", None)
        if towers is None:
            return
        mapping = (
            (0, 0, getattr(towers, "ally_king", None)),
            (0, 1, getattr(towers, "left_ally_princess", None)),
            (0, 2, getattr(towers, "right_ally_princess", None)),
            (1, 0, getattr(towers, "enemy_king", None)),
            (1, 1, getattr(towers, "left_enemy_princess", None)),
            (1, 2, getattr(towers, "right_enemy_princess", None)),
        )
        for team, slot, tower in mapping:
            if tower is None:
                continue
            hp = getattr(tower, "hp", math.inf)
            if hp == 0:
                env.destroy_tower(team, slot)
            elif isinstance(hp, (int, float)) and math.isfinite(hp) and 0.0 < hp <= 1.0:
                max_hp = float(env.get_tower_max_hp(team, slot))
                env.set_tower_hp(team, slot, max(1.0, float(hp) * max_hp))

    def _sync_hand(self, env: Any, state: State) -> list[int] | None:
        raw_ids: list[int | None] = []
        deck_changed = False
        for slot in range(HAND_SIZE):
            card = hand_card(state, slot)
            cid = _resolve_card_id(getattr(card, "name", None)) if card is not None else None
            if cid is not None and cid not in self.deck_ids:
                # Replace the last non-hand slot so all visible hand cards belong to deck_ids.
                for idx in range(len(self.deck_ids) - 1, -1, -1):
                    if self.deck_ids[idx] not in raw_ids:
                        self.deck_ids[idx] = cid
                        deck_changed = True
                        break
            raw_ids.append(cid)

        if deck_changed:
            self._teacher.set_deck(list(self.deck_ids))
            return None

        used: set[int] = {c for c in raw_ids if c is not None}
        hand_ids: list[int] = []
        for cid in raw_ids:
            if cid is not None and cid not in hand_ids:
                hand_ids.append(cid)
            else:
                filler = next((d for d in self.deck_ids if d not in used and d not in hand_ids), None)
                if filler is None:
                    return hand_ids if len(hand_ids) == 4 else None
                used.add(filler)
                hand_ids.append(filler)
        if len(hand_ids) == 4:
            env.set_hand_for_team(0, hand_ids)
        return hand_ids

    def _inject_units(self, env: Any, state: State) -> None:
        for team, units in ((0, getattr(state, "allies", ())), (1, getattr(state, "enemies", ()))):
            for det in units:
                unit = getattr(det, "unit", None)
                pos = getattr(det, "position", None)
                if unit is None or pos is None:
                    continue
                cid = _resolve_card_id(getattr(unit, "name", None))
                if cid is None:
                    continue
                tx = max(0.5, min(17.5, float(pos.tile_x)))
                ty = max(0.5, min(33.5, float(pos.tile_y)))
                env.inject(cid, tx, ty, team, -1.0, 0)

    def choose(self, state: State) -> Play | None:
        affordable = affordable_hand(state)
        if not affordable:
            return None

        elixir = getattr(state, "elixir", None)
        if elixir is None:
            return None

        env = _CR.ClashRoyaleEnv(self.deck_ids, _DEFAULT_OPP_DECK, max_ticks=3600)
        env.seed(0)

        # Ensure deck includes every card currently visible in hand before setting hand.
        if self._sync_hand(env, state) is None:
            env = _CR.ClashRoyaleEnv(self.deck_ids, _DEFAULT_OPP_DECK, max_ticks=3600)
            env.seed(0)
            self._sync_hand(env, state)

        self._sync_tick(env, state)
        env.set_elixir_for_team(0, float(elixir))
        env.set_elixir_for_team(1, min(10.0, max(4.0, float(elixir))))
        self._sync_towers(env, state)
        self._inject_units(env, state)

        obs = np.asarray(env.get_observation_for_team(0), dtype=np.float32)
        slot, tx, ty = self._teacher.act(env, obs)
        if slot >= HAND_SIZE:
            return None

        affordable_map = dict(affordable)
        card = affordable_map.get(int(slot))
        if card is None:
            return None

        valid = tiles_for(card, state)
        if not valid:
            return None

        bx, by = min(valid, key=lambda t: (t[0] - tx) ** 2 + (t[1] - ty) ** 2)
        logger.info(
            f"LookaheadPolicy playing {card.name} (slot={slot}) at ({bx}, {by}) "
            f"[sim ({tx:.1f}, {ty:.1f}), kind={self._teacher.last_kind}]"
        )
        return Play(int(slot), int(bx), int(by))
