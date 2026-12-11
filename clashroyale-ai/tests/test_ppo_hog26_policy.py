import time

from clashroyalebuildabot.bot.plays import affordable_hand, tiles_for
from clashroyalebuildabot.bot.ppo_hog26_policy import PpoHog26Policy
from clashroyalebuildabot.game.cards import Cards
from clashroyalebuildabot.game.screens import ScreenName
from clashroyalebuildabot.game.state import State
from clashroyalebuildabot.game.timer import Timer
from clashroyalebuildabot.game.towers import Tower, Towers
from clashroyalebuildabot.game.units import Position, Target, Transport, Unit, UnitCategory, UnitDetection


def test_ppo_hog26_hybrid_sync_and_search_latency() -> None:
    policy = PpoHog26Policy(use_search=True, deadline_ms=120.0, horizon_sec=4)
    enemy_hog = UnitDetection(
        unit=Unit(
            name="hog_rider",
            category=UnitCategory.TROOP,
            target=Target.BUILDINGS,
            transport=Transport.GROUND,
        ),
        position=Position(conf=0.95, tile_x=3, tile_y=14),
    )
    state = State(
        allies=[],
        enemies=[enemy_hog],
        elixir=8,
        towers=Towers(
            left_enemy_princess=Tower(hp=0.0),
            right_enemy_princess=Tower(hp=0.45),
            left_ally_princess=Tower(hp=0.8),
            right_ally_princess=Tower(hp=1.0),
            enemy_king=Tower(hp=1.0),
            ally_king=Tower(hp=1.0),
        ),
        timer=Timer(time_left=45.0, overtime=False),
        cards=[Cards.FIREBALL, Cards.CANNON, Cards.MUSKETEER, Cards.SKELETONS, Cards.HOG_RIDER],
        ready=[0, 1, 2, 3],
        screen=ScreenName.IN_GAME,
        opponent_cards=[Cards.HOG_RIDER],
    )
    t0 = time.perf_counter()
    play = policy.choose(state)
    dt = time.perf_counter() - t0
    assert dt < 1.0, f"Hybrid search exceeded budget: {dt:.3f}s"
    if play is not None:
        affordable = dict(affordable_hand(state))
        assert play.hand_index in affordable
        assert [play.tile_x, play.tile_y] in tiles_for(affordable[play.hand_index], state)
