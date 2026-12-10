import time

from clashroyalebuildabot.bot.lookahead_policy import LookaheadPolicy
from clashroyalebuildabot.bot.plays import affordable_hand, tiles_for
from clashroyalebuildabot.game.cards import Cards
from clashroyalebuildabot.game.screens import ScreenName
from clashroyalebuildabot.game.state import State
from clashroyalebuildabot.game.timer import Timer
from clashroyalebuildabot.game.towers import Tower, Towers
from clashroyalebuildabot.game.units import Position, Target, Transport, Unit, UnitCategory, UnitDetection


def test_lookahead_policy_initializes_for_decks() -> None:
    p1 = LookaheadPolicy(
        deck_names=[
            "valkyrie",
            "ice_spirit",
            "princess",
            "skeleton_army",
            "cannon",
            "goblin_barrel",
            "dart_goblin",
            "wall_breakers",
        ],
        horizon_ticks=60,
    )
    p2 = LookaheadPolicy(
        deck_names=[
            "hog_rider",
            "musketeer",
            "cannon",
            "ice_golem",
            "skeletons",
            "ice_spirit",
            "the_log",
            "fireball",
        ],
        horizon_ticks=60,
    )
    assert len(p1.deck_ids) == 8
    assert len(p2.deck_ids) == 8


def test_lookahead_policy_defends_hog_rider_in_under_1s() -> None:
    policy = LookaheadPolicy(
        deck_names=[
            "hog_rider",
            "musketeer",
            "cannon",
            "ice_golem",
            "skeletons",
            "ice_spirit",
            "the_log",
            "fireball",
        ],
        horizon_ticks=60,
    )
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
            left_enemy_princess=Tower(hp=1.0),
            right_enemy_princess=Tower(hp=1.0),
            left_ally_princess=Tower(hp=1.0),
            right_ally_princess=Tower(hp=1.0),
            enemy_king=Tower(hp=1.0),
            ally_king=Tower(hp=1.0),
        ),
        timer=Timer(time_left=120.0, overtime=False),
        cards=[Cards.FIREBALL, Cards.CANNON, Cards.MUSKETEER, Cards.SKELETONS, Cards.HOG_RIDER],
        ready=[0, 1, 2, 3],
        screen=ScreenName.IN_GAME,
    )
    t0 = time.perf_counter()
    play = policy.choose(state)
    dt = time.perf_counter() - t0
    assert dt < 1.0, f"Lookahead took too long: {dt:.3f}s"
    assert play is not None
    affordable = dict(affordable_hand(state))
    assert play.hand_index in affordable
    assert [play.tile_x, play.tile_y] in tiles_for(affordable[play.hand_index], state)
