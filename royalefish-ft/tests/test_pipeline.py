"""End-to-end verification tests for royalefish-ft."""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest
import torch

ROOT = Path(__file__).resolve().parent.parent
CR_ROOT = ROOT.parent / "clashroyale-ai"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(CR_ROOT) not in sys.path:
    sys.path.insert(0, str(CR_ROOT))

from royalefish_policy import RoyaleFishPolicy
from clashroyalebuildabot.game.cards import Cards
from clashroyalebuildabot.game.screens import ScreenName
from clashroyalebuildabot.game.state import State
from clashroyalebuildabot.game.timer import Timer
from clashroyalebuildabot.game.towers import Tower, Towers
from clashroyalebuildabot.game.units import Position, UnitDetection, Units

import vocab_bridge as vb
from finetune_netb import build_gaussian_tile_targets, build_legal_tile_mask
from royalefish12m.load import load_model
from vision_bridge import apply_vision_mask, state_to_netb_inputs


def _make_mock_state(elixir: int = 8) -> State:
    towers = Towers(
        left_enemy_princess=Tower(hp=2500.0, level=11),
        right_enemy_princess=Tower(hp=3052.0, level=11),
        left_ally_princess=Tower(hp=2800.0, level=11),
        right_ally_princess=Tower(hp=3052.0, level=11),
        enemy_king=Tower(hp=math.inf, level=11),
        ally_king=Tower(hp=math.inf, level=11),
    )
    allies = [
        UnitDetection(unit=Units.KNIGHT, position=Position(tile_x=5, tile_y=8, conf=0.95)),
    ]
    enemies = [
        UnitDetection(unit=Units.HOG_RIDER, position=Position(tile_x=14, tile_y=18, conf=0.92)),
        UnitDetection(unit=Units.BABY_DRAGON, position=Position(tile_x=13, tile_y=20, conf=0.90)),
    ]
    cards = [
        Cards.ICE_SPIRIT,
        Cards.CANNON,
        Cards.MUSKETEER,
        Cards.FIREBALL,
        Cards.THE_LOG,
    ]
    ready = [i for i in range(4) if cards[i + 1].cost <= elixir]
    return State(
        allies=allies,
        enemies=enemies,
        elixir=elixir,
        towers=towers,
        timer=Timer(),
        cards=cards,
        ready=ready,
        screen=ScreenName.IN_GAME,
    )


def test_vocab_bridge_mappings():
    assert vb.UNITS_COUNT == 244
    assert len(vb.UNITS_ALL) == 243
    assert vb.card_key_to_vocab_name("wall-breakers-ev1") == "Wallbreakers"
    assert vb.form_of("wall-breakers-ev1") == 1
    assert vb.card_key_to_vocab_name("the-log") == "Log"
    assert vb.card_name_to_vocab_id("hog_rider") == vb.VID["HogRider"]
    vid, uid, fly = vb.detector_unit_to_netb("baby_dragon")
    assert vid == vb.VID["BabyDragon"]
    assert uid > 0
    assert fly == 1.0


def test_apply_vision_mask_invariants():
    E = np.ones((4, 20), dtype=np.float32)
    E[:, 19] = 0.0
    E[0, 11] = 1.0  # tower
    E[0, 6] = 0.42
    E[1, 11] = 0.0  # troop
    E[1, 6] = 0.30
    E[2, 19] = 1.0  # spell -> should be dropped
    E[3, 11] = 0.0
    E[3, 19] = 0.0

    G = np.ones((25,), dtype=np.float32)
    H = np.ones((8, 3), dtype=np.int64) * 5
    M = np.ones((3, 7), dtype=np.float32)
    rng = np.random.default_rng(0)

    Eo, Go, Ho, Mo, r = apply_vision_mask(E, G, H, M, ready=3, rng=None, drop_history_prob=0.0)
    assert len(Eo) == 3
    assert r == 0
    assert np.all(Eo[:, 2] == 0.0)
    assert np.isclose(Eo[0, 6], 0.42)  # tower hp preserved
    assert np.isclose(Eo[1, 6], 1.0)   # troop hp masked to 1.0
    assert np.all(Eo[:, 9:11] == 0.0)
    assert np.all(Eo[:, 12:20] == 0.0)
    assert np.all(Go[10:] == 0.0)
    assert np.all(Ho[0:5, 1:3] == 0)
    assert Ho[4, 0] == 5               # next_card kept when rng=None
    assert np.all(Ho[5:, :] == 0)
    assert np.all(Mo[:, 1] == 0.0)


def test_state_to_netb_inputs_shapes_and_bounds():
    st = _make_mock_state(elixir=8)
    E, N, G, H, M, ready = state_to_netb_inputs(st, history=[(100, 0, vb.VID["Cannon"], 0.5, 0.3)])
    assert E.shape == (1, 64, 20)
    assert N.tolist() == [9]  # 6 towers + 1 ally + 2 enemies
    assert G.shape == (1, 25)
    assert H.shape == (1, 8, 3)
    assert H[0, 4, 0] == vb.VID["IceSpirits"]
    assert M.shape == (1, 160, 7)
    assert M[0, 0, 6] == 1.0 and M[0, 1, 6] == 0.0
    assert ready.tolist() == [0]
    assert np.isfinite(E).all() and np.isfinite(G).all() and np.isfinite(M).all()
    assert np.isclose(G[0, 0], 0.8)


def test_gaussian_targets_and_legal_mask():
    g = build_gaussian_tile_targets(sigma=0.70, radius=2)
    assert g.shape == (576, 576)
    assert torch.allclose(g.sum(dim=-1), torch.ones(576), atol=1e-5)

    G_b = torch.ones((2, 25), dtype=torch.float32)
    vids = torch.tensor([vb.VID["Knight"], vb.VID["Fireball"]], dtype=torch.long)
    mask = build_legal_tile_mask(vids, G_b)
    assert mask[0, 18 * 18] is False or not bool(mask[0, 18 * 18])
    assert bool(mask[0, 5 * 18 + 5])
    assert bool(mask[1, 25 * 18 + 9])


def test_enemy_spawn_debouncing():
    fp32 = ROOT / "exports" / "royalefish_vision_fp32.onnx"
    if not fp32.is_file():
        pytest.skip("ONNX export not present yet")
    pol = RoyaleFishPolicy(onnx_path=fp32, tau=0.0)
    st1 = _make_mock_state(elixir=5)
    st1.enemies = [
        UnitDetection(unit=Units.SKELETON, position=Position(tile_x=5, tile_y=20, conf=0.9)),
        UnitDetection(unit=Units.SKELETON, position=Position(tile_x=6, tile_y=20, conf=0.9)),
        UnitDetection(unit=Units.SKELETON, position=Position(tile_x=5, tile_y=21, conf=0.9)),
    ]
    pol._observe_enemy_spawns(st1, tick=100)
    assert len(pol.history) == 1
    assert pol.history[0][1] == 1  # enemy team
    # Same swarm on next frame should not duplicate
    pol._observe_enemy_spawns(st1, tick=110)
    assert len(pol.history) == 1


def test_checkpoint_onnx_and_policy_end_to_end():
    ckpt = ROOT / "checkpoints" / "royalefish_vision_ft.pt"
    fp32 = ROOT / "exports" / "royalefish_vision_fp32.onnx"
    if not ckpt.is_file() or not fp32.is_file():
        pytest.skip("Trained checkpoint or ONNX export not present yet")

    net, tau = load_model(str(ckpt), device="cpu")
    assert 0.1 < tau < 0.9

    policy_fp32 = RoyaleFishPolicy(onnx_path=fp32, tau=0.55)  # even with high tau, elixir=10 must never leak
    assert policy_fp32.choose(_make_mock_state(elixir=0)) is None

    play = policy_fp32.choose(_make_mock_state(elixir=10))
    assert play is not None
    assert 0 <= play.hand_index < 4
    assert 0 <= play.tile_x < 18
    assert 0 <= play.tile_y < 32
