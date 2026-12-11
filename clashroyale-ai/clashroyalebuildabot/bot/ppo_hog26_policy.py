"""Hybrid Policy: trained ClashRoyaleAi PPO (MicroRoyaleNet) + real-time Critic
lookahead search (`search_action_deadline`) with full live-board synchronization.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np
import torch
from loguru import logger

from clashroyalebuildabot.bot.lookahead_policy import (
    _DEFAULT_OPP_DECK,
    _ensure_engine_importable,
    _resolve_card_id,
)
from clashroyalebuildabot.bot.plays import (
    HAND_SIZE,
    Play,
    affordable_hand,
    hand_card,
    tiles_for,
)
from clashroyalebuildabot.game.state import State

_HOG26_IDS = [15, 6, 25, 40, 24, 72, 33, 7]
_DEFAULT_CKPT = (
    Path(__file__).resolve().parents[3]
    / "ClashRoyaleAi"
    / "python_ai"
    / "model_weights_gui_hog26.pth"
)


class PpoHog26Policy:
    """Runs the trained MicroRoyaleNet PPO checkpoint with real-time snapshot
    lookahead search scored by the trained Critic.
    """

    def __init__(
        self,
        ckpt_path: str | Path | None = None,
        use_search: bool = False,
        deadline_ms: float = 120.0,
        horizon_sec: int = 4,
    ) -> None:
        _ensure_engine_importable()
        import clash_royale_env as cr
        from python_ai.models.net import MicroRoyaleNet
        from python_ai.search.config import SearchCfg
        from python_ai.search.realtime_search import search_action_deadline

        self._cr = cr

        self.ckpt_path = Path(ckpt_path) if ckpt_path else _DEFAULT_CKPT
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.net = MicroRoyaleNet().to(self.device)
        ckpt = torch.load(self.ckpt_path, map_location=self.device, weights_only=False)
        sd = ckpt["model"] if isinstance(ckpt, dict) and "model" in ckpt else ckpt
        self.net.load_state_dict(sd, strict=False)
        self.net.eval()
        self.ep = ckpt.get("episodes_completed", "?") if isinstance(ckpt, dict) else "?"

        self.use_search = bool(use_search)
        self.deadline_ms = float(deadline_ms)
        self._search_cfg = SearchCfg(horizon=int(horizon_sec), k_cards=3, k_cells=2)
        self._search_fn = search_action_deadline

        self._hx = torch.zeros(1, self.net.lstm.hidden_size, device=self.device)
        self._cx = torch.zeros(1, self.net.lstm.hidden_size, device=self.device)
        self._last_time_left: float | None = None
        self._last_overtime: bool = False
        self._last_lstm_tick: int | None = None
        self._noted_opp_cards: set[int] = set()
        logger.info(
            f"PpoHog26Policy loaded {self.ckpt_path.name} "
            f"(ep={self.ep}, device={self.device}, search={self.use_search})"
        )

    def _reset_match_state(self) -> None:
        self._hx.zero_()
        self._cx.zero_()
        self._last_lstm_tick = None
        self._noted_opp_cards.clear()

    def _sync_tick(self, env: Any, state: State) -> int | None:
        timer = getattr(state, "timer", None)
        if timer is None:
            return None
        t_left = getattr(timer, "time_left", math.inf)
        overtime = bool(getattr(timer, "overtime", False))
        if not isinstance(t_left, (int, float)) or not math.isfinite(t_left):
            return None

        # Reset LSTM/cycle tracking when a new match starts (clock jumped back up).
        if (
            self._last_time_left is not None
            and not overtime
            and self._last_overtime
        ) or (
            self._last_time_left is not None
            and not overtime
            and not self._last_overtime
            and float(t_left) > self._last_time_left + 30.0
        ):
            self._reset_match_state()
        self._last_time_left = float(t_left)
        self._last_overtime = overtime

        if overtime:
            tick = int(round((180.0 + max(0.0, 120.0 - float(t_left))) * 10.0))
        else:
            tick = int(round(max(0.0, 180.0 - float(t_left)) * 10.0))
        tick = max(0, min(3600, tick))
        env.set_current_tick(tick)
        return tick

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
            elif isinstance(hp, (int, float)) and math.isfinite(hp) and hp > 0.0:
                max_hp = float(env.get_tower_max_hp(team, slot))
                scaled = float(hp) * max_hp if hp <= 1.0 else float(hp)
                env.set_tower_hp(team, slot, min(max_hp, max(1.0, scaled)))

    def _sync_hand(self, env: Any, state: State) -> list[int]:
        used: set[int] = set()
        hand_ids: list[int] = []
        for slot in range(HAND_SIZE):
            c = hand_card(state, slot)
            cid = _resolve_card_id(getattr(c, "name", None)) if c is not None else None
            if cid in _HOG26_IDS and cid not in hand_ids:
                hand_ids.append(cid)
                used.add(cid)
            else:
                filler = next(
                    (d for d in _HOG26_IDS if d not in used and d not in hand_ids),
                    _HOG26_IDS[slot],
                )
                hand_ids.append(filler)
                used.add(filler)
        env.set_hand_for_team(0, hand_ids)
        return hand_ids

    def _sync_units_and_cycle(self, env: Any, state: State) -> None:
        for card in getattr(state, "opponent_cards", ()):
            cid = _resolve_card_id(getattr(card, "name", None))
            if cid is not None:
                self._noted_opp_cards.add(cid)
                env.note_played_card(1, cid)

        for team, units in ((0, getattr(state, "allies", ())), (1, getattr(state, "enemies", ()))):
            for det in units:
                unit = getattr(det, "unit", None)
                pos = getattr(det, "position", None)
                if unit is None or pos is None:
                    continue
                cid = _resolve_card_id(getattr(unit, "name", None))
                if cid is None:
                    continue
                if team == 1 and cid not in self._noted_opp_cards:
                    self._noted_opp_cards.add(cid)
                    env.note_played_card(1, cid)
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

        env = self._cr.ClashRoyaleEnv(_HOG26_IDS, _DEFAULT_OPP_DECK, max_ticks=3600)
        env.seed(0)
        self._sync_hand(env, state)
        cur_tick = self._sync_tick(env, state)
        env.set_elixir_for_team(0, float(elixir))
        env.set_elixir_for_team(1, min(10.0, max(4.0, float(elixir))))
        self._sync_towers(env, state)
        self._sync_units_and_cycle(env, state)

        obs = np.asarray(env.get_observation_for_team(0), dtype=np.float32)
        o_t = torch.from_numpy(obs).unsqueeze(0).to(self.device)
        affordable_map = dict(affordable)

        with torch.no_grad():
            feats, embeds, sp = self.net.extract_features(o_t)
            cm = self.net.affordability_mask(o_t)
            cl, _, _, _, (hx_next, cx_next) = self.net.step_lstm_and_card(
                feats, (self._hx, self._cx), card_mask=cm
            )
            # Training runs at 1 Hz (10 ticks/step); only advance LSTM at ~1 Hz.
            if (
                cur_tick is None
                or self._last_lstm_tick is None
                or (cur_tick - self._last_lstm_tick) >= 8
            ):
                self._hx, self._cx = hx_next, cx_next
                if cur_tick is not None:
                    self._last_lstm_tick = cur_tick

            slot = int(cl.argmax(1).item())
            if slot < HAND_SIZE:
                pl = self.net.placement_given_card(
                    hx_next, embeds, torch.tensor([slot], device=self.device), o_t, sp
                )
                cell = int(pl.argmax(1).item())
                gx, gy = float(cell % 18), float(cell // 18)
            else:
                gx, gy = 0.0, 0.0
            greedy = (slot, gx, gy)

            search_info = ""
            if self.use_search:
                valid_by_slot = {
                    s: {tuple(t) for t in tiles_for(c, state)}
                    for s, c in affordable_map.items()
                }

                def _legal_filter(cidx: int, x: float, y: float) -> bool:
                    if cidx >= HAND_SIZE:
                        return True
                    vt = valid_by_slot.get(int(cidx))
                    return bool(vt)

                best_act, st = self._search_fn(
                    self.net,
                    env,
                    o_t,
                    cl,
                    embeds,
                    sp,
                    (hx_next, cx_next),
                    greedy,
                    self._search_cfg,
                    self.device,
                    deadline_ms=self.deadline_ms,
                    reserve_ms=35.0,
                    noop_slot=HAND_SIZE,
                    legal_filter=_legal_filter,
                )
                slot, gx, gy = int(best_act[0]), float(best_act[1]), float(best_act[2])
                search_info = (
                    f" [search {st.elapsed_ms:.0f}ms eval={st.evaluated}/{st.candidates}"
                    f" dev={st.deviated}]"
                )

        if slot >= HAND_SIZE:
            return None

        card = affordable_map.get(slot)
        if card is None:
            return None
        valid = tiles_for(card, state)
        if not valid:
            return None
        bx, by = min(valid, key=lambda t: (t[0] - gx) ** 2 + (t[1] - gy) ** 2)
        logger.info(f"PpoHog26Policy playing {card.name} (slot={slot}) at ({bx}, {by}){search_info}")
        return Play(slot, int(bx), int(by))
