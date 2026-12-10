"""Vision-mode feature masking (for training/eval) and ClashRoyaleBuildABot State -> NetB tensor conversion."""
from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np

from vocab_bridge import VID, card_name_to_vocab_id, detector_unit_to_netb

ENT_W = 20
G_W = 25
MAXE = 64
MAXH = 160

# Standard Clash Royale tower coordinates in native world units (18000 x 32000)
# (name, is_mine, is_king, x, y, default_max_hp)
_TOWER_SPECS = (
    ("ally_king", 1.0, True, 9000.0, 3000.0, 4824.0),
    ("left_ally_princess", 1.0, False, 3500.0, 6500.0, 3052.0),
    ("right_ally_princess", 1.0, False, 14500.0, 6500.0, 3052.0),
    ("enemy_king", 0.0, True, 9000.0, 29000.0, 4824.0),
    ("left_enemy_princess", 0.0, False, 3500.0, 25500.0, 3052.0),
    ("right_enemy_princess", 0.0, False, 14500.0, 25500.0, 3052.0),
)


def apply_vision_mask(
    E: np.ndarray,
    G: np.ndarray,
    H: np.ndarray,
    M: np.ndarray,
    ready: int = 0,
    rng: np.random.Generator | None = None,
    jitter_tiles: float = 0.35,
    drop_history_prob: float = 0.25,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]:
    """Mask out simulator-only fields so NetB sees only what screen vision can observe."""
    E_in = np.asarray(E, dtype=np.float32)
    if len(E_in) > 0:
        keep = E_in[:, 19] <= 0.5  # drop spells in flight
        E_out = E_in[keep].copy()
    else:
        E_out = np.zeros((0, ENT_W), dtype=np.float32)

    if len(E_out) > 0:
        is_tower = E_out[:, 11] > 0.5
        E_out[:, 2] = 0.0  # form unknown from unit detector
        E_out[~is_tower, 6] = 1.0  # troops: alive (HP unknown); towers keep HP ratio
        E_out[:, 7] = 0.0  # log1p(maxhp)/9 unknown
        E_out[:, 9] = 0.0  # deploying
        E_out[:, 10] = 0.0  # attacking
        E_out[:, 12:19] = 0.0  # stun, kb, shield, charged, buffs, ability_windup/active
        E_out[:, 19] = 0.0  # is_spell

        if rng is not None and jitter_tiles > 0.0:
            non_tower = ~is_tower
            n_nt = int(non_tower.sum())
            if n_nt > 0:
                dx = rng.uniform(-jitter_tiles / 18.0, jitter_tiles / 18.0, size=n_nt).astype(np.float32)
                dy = rng.uniform(-jitter_tiles / 32.0, jitter_tiles / 32.0, size=n_nt).astype(np.float32)
                E_out[non_tower, 4] = np.clip(E_out[non_tower, 4] + dx, 0.0, 1.0)
                E_out[non_tower, 5] = np.clip(E_out[non_tower, 5] + dy, 0.0, 1.0)

    G_out = np.asarray(G, dtype=np.float32).copy()
    G_out[10:25] = 0.0  # ability button states not observed

    H_out = np.asarray(H, dtype=np.int64).copy()
    H_out[0:5, 1:3] = 0  # form and evo progress unknown from screen; keep H[4, 0] (next card)
    if rng is not None and rng.random() < 0.10:
        H_out[4, 0] = 0  # 10% next-card dropout for OCR miss robustness
    H_out[5:8, :] = 0  # ability buttons masked in vision mode

    M_in = np.asarray(M, dtype=np.float32)
    if len(M_in) > 0:
        if rng is not None and rng.random() < drop_history_prob:
            M_out = np.zeros((0, 7), dtype=np.float32)
        else:
            M_out = M_in.copy()
            M_out[:, 1] = 0.0  # form unknown
            if rng is not None and jitter_tiles > 0.0:
                valid = M_out[:, 6] > 0.5
                nv = int(valid.sum())
                if nv > 0:
                    M_out[valid, 3] = np.clip(
                        M_out[valid, 3] + rng.uniform(-jitter_tiles / 18.0, jitter_tiles / 18.0, size=nv),
                        0.0,
                        1.0,
                    )
                    M_out[valid, 4] = np.clip(
                        M_out[valid, 4] + rng.uniform(-jitter_tiles / 32.0, jitter_tiles / 32.0, size=nv),
                        0.0,
                        1.0,
                    )
    else:
        M_out = np.zeros((0, 7), dtype=np.float32)

    return E_out, G_out, H_out, M_out, 0


def _tower_hp_ratio(hp: float, default_max_hp: float) -> float:
    if hp is None or math.isinf(hp) or math.isnan(hp):
        return 1.0
    if hp <= 0.0:
        return 0.0
    return float(min(1.0, max(0.0, hp / max(default_max_hp, hp))))


def state_to_netb_inputs(
    state: Any,
    history: Sequence[tuple[int, int, int, float, float]] | None = None,
    tick: int = 1800,
    overtime: bool = False,
    elixir_rate: int = 1,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Convert a ClashRoyaleBuildABot State to batched [1, ...] NetB inputs matching vision_mask."""
    rows: list[list[float]] = []

    # Towers first (matches prepare_dataset sorting: towers before troops)
    tower_ratios: list[float] = []
    for attr, mine, is_king, tx, ty, def_hp in _TOWER_SPECS:
        t = getattr(state.towers, attr, None)
        hp = getattr(t, "hp", math.inf) if t is not None else math.inf
        ratio = _tower_hp_ratio(hp, def_hp)
        tower_ratios.append(ratio)
        if ratio > 0.0:
            nid = VID["<king>"] if is_king else VID["<princess>"]
            row = [0.0] * ENT_W
            row[0] = float(nid)
            row[1] = 0.0
            row[2] = 0.0
            row[3] = mine
            row[4] = tx / 18000.0
            row[5] = ty / 32000.0
            row[6] = ratio
            row[8] = 0.0
            row[11] = 1.0
            rows.append(row)

    # Troops / buildings
    unit_rows: list[list[float]] = []
    for mine, det_list in ((1.0, state.allies), (0.0, state.enemies)):
        for det in det_list:
            nid, utid, fly = detector_unit_to_netb(det.unit.name)
            x_norm = min(1.0, max(0.0, (float(det.position.tile_x) + 0.5) / 18.0))
            y_norm = min(1.0, max(0.0, (float(det.position.tile_y) + 0.5) / 32.0))
            row = [0.0] * ENT_W
            row[0] = float(nid)
            row[1] = float(utid)
            row[2] = 0.0
            row[3] = mine
            row[4] = x_norm
            row[5] = y_norm
            row[6] = 1.0
            row[8] = fly
            rows.append(row)
            unit_rows.append(row)

    # Sort exactly as RoyaleFish: towers first, then closest to river (y=16000)
    rows.sort(key=lambda r: (r[11] == 0.0, abs(r[5] * 32000.0 - 16000.0)))
    rows = rows[:MAXE]
    E = np.zeros((1, MAXE, ENT_W), dtype=np.float32)
    if rows:
        E[0, : len(rows)] = np.asarray(rows, dtype=np.float32)
    N = np.array([len(rows)], dtype=np.int64)

    # Global features G [1, 25]
    # Note: tower_ratios order matches _TOWER_SPECS:
    # [0]=ally_king, [1]=left_ally_princess, [2]=right_ally_princess,
    # [3]=enemy_king, [4]=left_enemy_princess, [5]=right_enemy_princess
    G = np.zeros((1, G_W), dtype=np.float32)
    G[0, 0] = min(1.0, max(0.0, float(state.elixir) / 10.0))
    G[0, 1] = min(1.5, max(0.0, float(tick) / 7200.0))
    G[0, 2] = 1.0 if overtime else 0.0
    G[0, 3:9] = np.asarray(tower_ratios, dtype=np.float32)
    G[0, 9] = float(elixir_rate) / 3.0

    # Hand H [1, 8, 3]: slots 0..3 from state.cards[1:5], slot 4 (next card) from state.cards[0]
    H = np.zeros((1, 8, 3), dtype=np.int64)
    for slot in range(4):
        idx = slot + 1
        card = state.cards[idx] if idx < len(state.cards) else None
        if card is not None:
            H[0, slot, 0] = card_name_to_vocab_id(card.name)
    next_card = state.cards[0] if len(state.cards) > 0 else None
    if next_card is not None:
        H[0, 4, 0] = card_name_to_vocab_id(next_card.name)

    # Rolling memory M [1, MAXH, 7]
    hist_items = list(history[-MAXH:]) if history else []
    M = np.zeros((1, MAXH, 7), dtype=np.float32)
    for i, (t_play, team, vid, x_norm, y_norm) in enumerate(hist_items):
        M[0, i, 0] = float(vid)
        M[0, i, 1] = 0.0
        M[0, i, 2] = 1.0 if team == 0 else 0.0
        M[0, i, 3] = float(x_norm)
        M[0, i, 4] = float(y_norm)
        M[0, i, 5] = float(max(0, tick - t_play)) / 600.0
        M[0, i, 6] = 1.0

    ready = np.array([0], dtype=np.int64)
    return E, N, G, H, M, ready
