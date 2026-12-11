import math
from typing import TYPE_CHECKING, cast

import numpy as np
import pytest

from clashroyalebuildabot.bot.bot import Bot
from clashroyalebuildabot.bot.plays import Play
from clashroyalebuildabot.bot.visualizer import Visualizer
from clashroyalebuildabot.constants.device_screen import (
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
)
from clashroyalebuildabot.game import Cards, ScreenName, State
from clashroyalebuildabot.pc_window import (
    compute_playfield_rect,
    display_to_screen,
)
from tests.conftest import StateFactory, default_config

if TYPE_CHECKING:
    from clashroyalebuildabot.bot.policy import Policy


class _FakeDevice:
    def __init__(self) -> None:
        self.clicks: list[tuple[float, float]] = []
        self.taps: list[list[tuple[float, float]]] = []
        self.closed = False

    def take_screenshot(self) -> np.ndarray:
        return np.zeros((652, 368, 3), dtype=np.uint8)

    def click(self, x: float, y: float) -> None:
        self.clicks.append((x, y))

    def tap_sequence(self, points: list[tuple[float, float]]) -> None:
        self.taps.append(list(points))

    def swipe(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration_ms: int = 300,
    ) -> None:
        del x1, y1, x2, y2, duration_ms

    def load_deck(self, cards: object) -> None:
        del cards

    def close(self) -> None:
        self.closed = True


class _FakeStateReader:
    def __init__(self, state: State) -> None:
        self.state = state

    def run(self, image: np.ndarray) -> State:
        del image
        return self.state

    def record_play(
        self, card: object, tile_x: int, tile_y: int, now: float
    ) -> None:
        del card, tile_x, tile_y, now

    def close(self) -> None:
        pass


class _FixedPolicy:
    def __init__(self, play: Play | None) -> None:
        self.play = play

    def choose(self, state: State) -> Play | None:
        del state
        return self.play


def test_compute_playfield_rect_pillarboxed_16_9() -> None:
    frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
    # 9:16 playfield centered inside 1920x1080 (approx width 610)
    frame[:, 655:1265, :] = 128
    vx, vy, vw, vh = compute_playfield_rect(frame)
    assert abs(vx - 655) <= 2
    assert vy == 0
    assert abs(vw - 610) <= 2
    assert vh == 1080


def test_compute_playfield_rect_ignores_gpg_sidebar() -> None:
    # 620x1028 window with a 40px dark-gray Google Play Games sidebar (~35) on the left
    frame = np.full((1028, 620, 3), 35, dtype=np.uint8)
    frame[:, 40:620, :] = 140
    vx, vy, vw, vh = compute_playfield_rect(frame)
    assert abs(vx - 40) <= 2
    assert vy == 0
    assert abs(vw - 580) <= 2
    assert vh == 1028


def test_compute_playfield_rect_native_portrait() -> None:
    frame = np.full((652, 368, 3), 80, dtype=np.uint8)
    assert compute_playfield_rect(frame) == (0, 0, 368, 652)


def test_compute_playfield_rect_letterboxed() -> None:
    frame = np.zeros((900, 368, 3), dtype=np.uint8)
    frame[124:776, :, :] = 90
    vx, vy, vw, vh = compute_playfield_rect(frame)
    assert vx == 0
    assert abs(vy - 124) <= 2
    assert vw == 368
    assert abs(vh - 652) <= 2


def test_display_to_screen_maps_and_clamps() -> None:
    vp = (100, 50, 360, 640)
    assert display_to_screen(0, 0, vp) == (100, 50)
    assert display_to_screen(DISPLAY_WIDTH, DISPLAY_HEIGHT, vp) == (460, 690)
    assert display_to_screen(-50, 9999, vp) == (100, 690)
    with pytest.raises(ValueError, match="Non-finite"):
        display_to_screen(math.nan, 10, vp)


def test_advisor_only_recommends_without_clicking(
    state_factory: StateFactory,
) -> None:
    state = state_factory(
        elixir=5,
        cards=[Cards.ARCHERS, Cards.KNIGHT, Cards.CANNON, Cards.WITCH, Cards.MUSKETEER],
        ready=[0, 1, 2, 3],
        screen=ScreenName.IN_GAME,
    )
    config = default_config()
    config.bot.advisor_only = True
    device = _FakeDevice()
    play = Play(hand_index=0, tile_x=8, tile_y=10)
    bot = Bot(
        actions=[],
        config=config,
        policy=cast("Policy", _FixedPolicy(play)),
        device=device,  # type: ignore[arg-type]
        state_reader=_FakeStateReader(state),  # type: ignore[arg-type]
    )

    bot.step(None)
    assert bot.recommended_play == (play, Cards.KNIGHT)
    assert device.taps == []
    assert device.clicks == []

    # Also never clicks menus in advisor_only mode
    lobby_state = state_factory(screen=ScreenName.LOBBY)
    bot.state_reader = _FakeStateReader(lobby_state)  # type: ignore[assignment]
    bot.step(state)
    assert bot.recommended_play is None
    assert device.clicks == []

    # Toggling advisor_only off enables clicking on next step
    assert bot.toggle_advisor() is False
    bot.state_reader = _FakeStateReader(state)  # type: ignore[assignment]
    bot.step(lobby_state)
    assert len(device.taps) == 1


def test_visualizer_renders_recommended_hint(
    state_factory: StateFactory, tmp_path: object
) -> None:
    frames: list[np.ndarray] = []
    vis = Visualizer(
        save_labels=False,
        save_images=False,
        show_images=True,
        desktop_overlay=True,
        labels_dir=str(tmp_path),
        screenshots_dir=str(tmp_path),
        on_frame=frames.append,
    )
    state = state_factory(screen=ScreenName.IN_GAME)
    img = np.zeros((652, 368, 3), dtype=np.uint8)
    vis.run(img, state, recommended=(Play(0, 8, 10), Cards.KNIGHT))
    assert len(frames) == 1
    assert frames[0].shape == (652, 368, 3)
    assert frames[0].sum() > 0


def test_compute_playfield_rect_strips_mumu_top_toolbar() -> None:
    # 540x996 window: 39px MuMu dark top toolbar (p50=34 with bright icons p90>120)
    # sitting above a full 540x957 (~9:16) Clash Royale playfield flush with bottom.
    frame = np.full((996, 540, 3), 130, dtype=np.uint8)
    frame[:39, :, :] = 34
    frame[10:22, 20:140, :] = 180  # tab icons inside dark toolbar
    vx, vy, vw, vh = compute_playfield_rect(frame)
    assert vx == 0
    assert vw == 540
    assert 37 <= vy <= 41
    assert vy + vh == 996
