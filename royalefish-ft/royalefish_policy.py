"""Drop-in Policy adapter for ClashRoyaleBuildABot backed by fine-tuned RoyaleFish ONNX."""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort

_FT_ROOT = Path(__file__).resolve().parent
if str(_FT_ROOT) not in sys.path:
    sys.path.insert(0, str(_FT_ROOT))

_CR_ROOT = _FT_ROOT.parent / "clashroyale-ai"
if _CR_ROOT.is_dir() and str(_CR_ROOT) not in sys.path:
    sys.path.insert(0, str(_CR_ROOT))

try:
    from clashroyalebuildabot.bot.plays import Play, affordable_hand, tiles_for
except ModuleNotFoundError:
    import types
    _pkg = types.ModuleType("clashroyalebuildabot")
    _pkg.__path__ = [str(_CR_ROOT / "clashroyalebuildabot")]
    sys.modules["clashroyalebuildabot"] = _pkg
    _bot_pkg = types.ModuleType("clashroyalebuildabot.bot")
    _bot_pkg.__path__ = [str(_CR_ROOT / "clashroyalebuildabot" / "bot")]
    sys.modules["clashroyalebuildabot.bot"] = _bot_pkg
    from clashroyalebuildabot.bot.plays import Play, affordable_hand, tiles_for
from vision_bridge import state_to_netb_inputs
from vocab_bridge import VID, card_name_to_vocab_id, detector_unit_to_netb


def _softmax(x: np.ndarray) -> np.ndarray:
    z = x - np.max(x)
    e = np.exp(z)
    return e / np.sum(e)


class RoyaleFishPolicy:
    """Implements ClashRoyaleBuildABot's `Policy` protocol (`choose(state) -> Play | None`)."""

    def __init__(
        self,
        onnx_path: str | Path | None = None,
        tau: float | None = None,
        providers: list[str] | None = None,
    ) -> None:
        if onnx_path is None:
            int8_cand = _FT_ROOT / "exports" / "royalefish_vision_int8.onnx"
            fp32_cand = _FT_ROOT / "exports" / "royalefish_vision_fp32.onnx"
            onnx_path = int8_cand if int8_cand.is_file() else fp32_cand

        if tau is None:
            tau = 0.25

        self.onnx_path = Path(onnx_path)
        self.tau = float(tau)
        self.session = ort.InferenceSession(
            str(self.onnx_path),
            providers=providers or ["CPUExecutionProvider"],
        )
        self.history: list[tuple[int, int, int, float, float]] = []
        self._prev_enemies: list[tuple[int, float, float]] = []
        self._recent_enemy_spawns: list[tuple[int, int, float, float]] = []
        self._start_t = time.monotonic()

    def _estimate_tick(self, state: Any) -> tuple[int, bool, int]:
        # Timer in ClashRoyaleBuildABot counts down or holds phase; fallback to wall-clock if unavailable
        rem = getattr(getattr(state, "timer", None), "seconds_left", None)
        if isinstance(rem, (int, float)) and not math.isnan(rem):
            elapsed = max(0.0, 180.0 - float(rem))
            tick = int(elapsed * 20.0)
            overtime = elapsed >= 180.0
            rate = 2 if elapsed >= 120.0 else 1
            return tick, overtime, rate
        elapsed = time.monotonic() - self._start_t
        tick = int(elapsed * 20.0)
        return tick, elapsed >= 180.0, (2 if elapsed >= 120.0 else 1)

    def _observe_enemy_spawns(self, state: Any, tick: int) -> None:
        """Track newly spawned enemy units across frames and append inferred opponent plays to history."""
        cur: list[tuple[int, float, float]] = []
        for det in getattr(state, "enemies", ()):
            vid, _utid, _fly = detector_unit_to_netb(det.unit.name)
            if vid <= 0 or vid == VID["<unknown>"]:
                continue
            cur.append((vid, float(det.position.tile_x), float(det.position.tile_y)))

        used_prev = [False] * len(self._prev_enemies)
        unmatched: list[tuple[int, float, float]] = []
        for vid, tx, ty in cur:
            best_j = -1
            best_d2 = 4.5 * 4.5
            for j, (pvid, px, py) in enumerate(self._prev_enemies):
                if used_prev[j] or pvid != vid:
                    continue
                d2 = (tx - px) ** 2 + (ty - py) ** 2
                if d2 <= best_d2:
                    best_d2 = d2
                    best_j = j
            if best_j >= 0:
                used_prev[best_j] = True
            else:
                unmatched.append((vid, tx, ty))

        self._prev_enemies = cur
        self._recent_enemy_spawns = [r for r in self._recent_enemy_spawns if tick - r[0] <= 35]

        # Group simultaneous swarm detections of the same card into 1 opponent play
        for vid, tx, ty in unmatched:
            if any(
                r_vid == vid and ((tx - rx) ** 2 + (ty - ry) ** 2) <= 4.0 * 4.0
                for _rt, r_vid, rx, ry in self._recent_enemy_spawns
            ):
                continue
            self._recent_enemy_spawns.append((tick, vid, tx, ty))
            x_norm = min(1.0, max(0.0, (tx + 0.5) / 18.0))
            y_norm = min(1.0, max(0.0, (ty + 0.5) / 32.0))
            self.history.append((tick, 1, vid, x_norm, y_norm))

        if len(self.history) > 160:
            self.history = self.history[-160:]

    def choose(self, state: Any) -> Play | None:
        tick, overtime, elixir_rate = self._estimate_tick(state)
        self._observe_enemy_spawns(state, tick)

        affordable = affordable_hand(state)
        if not affordable:
            return None

        E, N, G, H, M, ready = state_to_netb_inputs(
            state,
            history=self.history,
            tick=tick,
            overtime=overtime,
            elixir_rate=elixir_rate,
        )

        act_logits, pos_logits_all = self.session.run(
            None,
            {"E": E, "N": N, "G": G, "H": H, "M": M, "ready": ready},
        )
        act_lg = act_logits[0].astype(np.float64)  # [8]: 0=wait, 1..4=hand 0..3, 5..7=abilities

        # Mask out abilities & unaffordable hand slots
        masked_lg = np.full(5, -1e9, dtype=np.float64)
        masked_lg[0] = act_lg[0]
        affordable_slots: list[int] = []
        for hand_idx, card in affordable:
            if 0 <= hand_idx < 4 and tiles_for(card, state):
                masked_lg[1 + hand_idx] = act_lg[1 + hand_idx]
                affordable_slots.append(hand_idx)

        if not affordable_slots:
            return None

        probs = _softmax(masked_lg)
        p_play = float(np.sum(probs[1:]))
        has_threat = any(e.position.tile_y <= 15 for e in getattr(state, "enemies", ()))
        if getattr(state, "elixir", 0) >= 10:
            eff_tau = 0.0
        elif has_threat:
            eff_tau = min(self.tau, 0.12)
        elif getattr(state, "elixir", 0) >= 9:
            eff_tau = min(self.tau, 0.16)
        else:
            eff_tau = self.tau

        if p_play < eff_tau:
            return None

        best_slot = max(affordable_slots, key=lambda s: float(masked_lg[1 + s]))
        chosen_card = state.cards[best_slot + 1]
        legal_tiles = tiles_for(chosen_card, state)
        if not legal_tiles:
            return None

        pos_lg = pos_logits_all[0, best_slot].astype(np.float64)  # [576], idx = y * 18 + x
        best_tile = max(
            legal_tiles,
            key=lambda xy: float(pos_lg[int(xy[1]) * 18 + int(xy[0])]),
        )
        tx, ty = int(best_tile[0]), int(best_tile[1])

        # Record play in rolling history
        vid = card_name_to_vocab_id(chosen_card.name)
        self.history.append((tick, 0, vid, (tx + 0.5) / 18.0, (ty + 0.5) / 32.0))
        if len(self.history) > 160:
            self.history = self.history[-160:]

        return Play(hand_index=best_slot, tile_x=tx, tile_y=ty)
