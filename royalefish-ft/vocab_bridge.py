"""Bridge between IL_Replay_1115 card keys, RoyaleSim/meta.json vocab & unit types, and ClashRoyaleBuildABot names."""
from __future__ import annotations

import json
import re
from pathlib import Path

try:
    import royalesim  # type: ignore
except ImportError:
    royalesim = None  # type: ignore

ROOT = Path(__file__).resolve().parent
META_PATH = ROOT / "royalefish12m" / "meta.json"
CACHE_PATH = ROOT / "vocab_cache.json"
META = json.loads(META_PATH.read_text(encoding="utf-8"))

VOCAB: list[str] = META["vocab"]
VID: dict[str, int] = {name: idx for idx, name in enumerate(VOCAB)}
UNITS_COUNT: int = int(META["units"])  # 244 (0 = pad/none, 1..243 = unit types)

if royalesim is not None:
    _b_15535 = royalesim.Battle(
        card_names=None,
        slot_of_k=[[0, 1, 2]] * 2,
        calibration_overrides={"cards.CARD_TABLE": json.dumps("client15535")},
    )
    _units_15535: list[str] = json.loads(_b_15535.unit_types_json())
    _b_default = royalesim.Battle(card_names=None, slot_of_k=[[0, 1, 2]] * 2)
    _units_default: list[str] = json.loads(_b_default.unit_types_json())
    _extra_units = [u for u in _units_default if u not in _units_15535]
    UNITS_ALL: list[str] = _units_15535 + _extra_units
    UNIT_REMAP: list[int] = [UNITS_ALL.index(u) for u in _units_default]
    _CARDS_META = json.loads(royalesim.EMBEDDED_CARDS_JSON)["cards"]
elif CACHE_PATH.is_file():
    _cache = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    UNITS_ALL = list(_cache["units_all"])
    UNIT_REMAP = list(_cache["unit_remap"])
    _CARDS_META = list(_cache["cards_meta"])
else:
    raise ImportError("Neither royalesim nor vocab_cache.json is available")

UNIT_ID_BY_NAME: dict[str, int] = {u: i + 1 for i, u in enumerate(UNITS_ALL)}

TOWER_TROOP_MAP: dict[str, str | None] = {
    "tower-princess": None,
    "dagger-duchess": "DaggerDuchess",
    "cannoneer": "Cannoneer",
    "royal-chef": "ChefTower",
}


def base_key(card_key: str) -> str:
    return card_key.removesuffix("-ev1").removesuffix("-hero")


def form_of(card_key: str) -> int:
    if card_key.endswith("-ev1"):
        return 1
    if card_key.endswith("-hero"):
        return 2
    return 0


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


# Build normalized lookup from _CARDS_META (both name and display_name)
_NORM_TO_VOCAB: dict[str, str] = {}
for c in _CARDS_META:
    nm = c["name"]
    if nm in VID:
        _NORM_TO_VOCAB[_norm(nm)] = nm
        if c.get("display_name"):
            _NORM_TO_VOCAB[_norm(c["display_name"])] = nm

for nm in VOCAB[4:]:
    _NORM_TO_VOCAB.setdefault(_norm(nm), nm)

# Explicit aliases where RoyaleAPI slug differs from RoyaleSim internal card name
_EXPLICIT_ALIASES: dict[str, str] = {
    "the-log": "Log",
    "log": "Log",
    "barbarian-barrel": "BarbLog",
    "dart-goblin": "BlowdartGoblin",
    "furnace": "FirespiritHut",
    "ice-spirit": "IceSpirits",
    "fire-spirit": "FireSpirits",
    "ice-golem": "IceGolemite",
    "executioner": "AxeMan",
    "bandit": "Assassin",
    "royal-ghost": "Ghost",
    "zappies": "MiniSparkys",
    "cannon-cart": "MovingCannon",
    "skeleton-barrel": "SkeletonBalloon",
    "flying-machine": "DartBarrell",
    "elixir-collector": "Elixir Collector",
    "x-bow": "Xbow",
    "lumberjack": "RageBarbarian",
    "elite-barbarians": "AngryBarbarians",
    "guards": "SkeletonWarriors",
    "magic-archer": "EliteArcher",
    "mother-witch": "WitchMother",
    "sparky": "ZapMachine",
    "night-witch": "DarkWitch",
    "giant-snowball": "Snowball",
    "heal-spirit": "Heal",
    "void": "DarkMagic",
    "rune-giant": "GiantBuffer",
    "spirit-empress": "MergeMaiden",
    "archers": "Archer",
    "wall-breakers": "Wallbreakers",
    "pekka": "Pekka",
    "mini-pekka": "MiniPekka",
    "three-musketeers": "ThreeMusketeers",
    "skeleton-dragons": "SkeletonDragons",
    "electro-spirit": "ElectroSpirit",
    "electro-giant": "ElectroGiant",
    "electro-wizard": "ElectroWizard",
    "electro-dragon": "ElectroDragon",
    "goblin-demolisher": "GoblinDemolisher",
    "goblin-machine": "GoblinMachine",
    "goblin-curse": "GoblinCurse",
    "goblin-drill": "GoblinDrill",
    "goblin-cage": "GoblinCage",
    "goblin-hut": "GoblinHut",
    "goblin-barrel": "GoblinBarrel",
    "goblin-giant": "GoblinGiant",
    "goblin-gang": "GoblinGang",
    "suspicious-bush": "SuspiciousBush",
    "boss-bandit": "BossBandit",
    "little-prince": "LittlePrince",
    "goblinstein": "Goblinstein",
    "golden-knight": "GoldenKnight",
    "archer-queen": "ArcherQueen",
    "skeleton-king": "SkeletonKing",
    "mighty-miner": "MightyMiner",
    "royal-delivery": "RoyalDelivery",
    "royal-hogs": "RoyalHogs",
    "royal-recruits": "RoyalRecruits",
    "royal-giant": "RoyalGiant",
    "mega-knight": "MegaKnight",
    "mega-minion": "MegaMinion",
    "inferno-dragon": "InfernoDragon",
    "inferno-tower": "InfernoTower",
    "bomb-tower": "BombTower",
    "barbarian-hut": "BarbarianHut",
    "battle-ram": "BattleRam",
    "battle-healer": "BattleHealer",
    "ram-rider": "RamRider",
    "hog-rider": "HogRider",
    "giant-skeleton": "GiantSkeleton",
    "baby-dragon": "BabyDragon",
    "dark-prince": "DarkPrince",
    "minion-horde": "MinionHorde",
    "spear-goblins": "SpearGoblins",
    "skeleton-army": "SkeletonArmy",
    "ice-wizard": "IceWizard",
    "lava-hound": "LavaHound",
    "elixir-golem": "ElixirGolem",
    "vines": "Vines",
    "berserker": "Berserker",
    "barbarian-king": "BarbarianKing",
}

# Build unit-type normalized lookup for detector units
_NORM_TO_UNIT_ID: dict[str, int] = {_norm(u): uid for u, uid in UNIT_ID_BY_NAME.items()}

# Extra detector unit name -> (vocab_name, unit_type_name, is_flying)
_DETECTOR_UNIT_OVERRIDES: dict[str, tuple[str, str, bool]] = {
    "archer": ("Archer", "Archer", False),
    "archers": ("Archer", "Archer", False),
    "baby_dragon": ("BabyDragon", "BabyDragon", True),
    "balloon": ("Balloon", "Balloon", True),
    "bandit": ("Assassin", "Assassin", False),
    "barbarian": ("Barbarians", "Barbarian", False),
    "brawler": ("GoblinCage", "GoblinBrawler", False),
    "cannon_cart": ("MovingCannon", "MovingCannon", False),
    "cannon": ("Cannon", "Cannon", False),
    "dark_prince": ("DarkPrince", "DarkPrince", False),
    "dart_goblin": ("BlowdartGoblin", "BlowdartGoblin", False),
    "electro_dragon": ("ElectroDragon", "ElectroDragon", True),
    "electro_spirit": ("ElectroSpirit", "ElectroSpirit", False),
    "electro_wizard": ("ElectroWizard", "ElectroWizard", False),
    "elite_barbarian": ("AngryBarbarians", "AngryBarbarian", False),
    "elixir_golem": ("ElixirGolem", "ElixirGolem1", False),
    "elixir_golem_large": ("ElixirGolem", "ElixirGolem1", False),
    "elixir_golem_medium": ("ElixirGolem", "ElixirGolem2", False),
    "elixir_golem_small": ("ElixirGolem", "ElixirGolem4", False),
    "elixir_golemite": ("ElixirGolem", "ElixirGolem2", False),
    "elixir_blob": ("ElixirGolem", "ElixirGolem4", False),
    "goblinstein_doctor": ("Goblinstein", "Doctor", False),
    "spirit_empress_mounted": ("MergeMaiden", "MergeMaiden_Mounted", True),
    "bomb": ("GiantSkeleton", "Bomb", False),
    "executioner": ("AxeMan", "AxeMan", False),
    "fire_spirit": ("FireSpirits", "FireSpirit", False),
    "flying_machine": ("DartBarrell", "DartBarrell", True),
    "furnace": ("FirespiritHut", "FirespiritHut", False),
    "giant_skeleton": ("GiantSkeleton", "GiantSkeleton", False),
    "goblin": ("Goblins", "Goblin", False),
    "golemite": ("Golem", "Golemite", False),
    "guard": ("SkeletonWarriors", "SkeletonWarrior", False),
    "heal_spirit": ("Heal", "HealSpirit", False),
    "ice_golem": ("IceGolemite", "IceGolemite", False),
    "ice_spirit": ("IceSpirits", "IceSpirit", False),
    "lava_hound": ("LavaHound", "LavaHound", True),
    "lava_pup": ("LavaHound", "LavaPup", True),
    "lumberjack": ("RageBarbarian", "RageBarbarian", False),
    "magic_archer": ("EliteArcher", "EliteArcher", False),
    "mega_minion": ("MegaMinion", "MegaMinion", True),
    "minion": ("Minions", "Minion", True),
    "mother_witch": ("WitchMother", "WitchMother", False),
    "night_witch": ("DarkWitch", "DarkWitch", False),
    "rascal_boy": ("Rascals", "RascalBoy", False),
    "rascal_girl": ("Rascals", "RascalGirl", False),
    "royal_ghost": ("Ghost", "Ghost", False),
    "royal_hog": ("RoyalHogs", "RoyalHog", False),
    "royal_recruit": ("RoyalRecruits", "RoyalRecruit", False),
    "skeleton": ("Skeletons", "Skeleton", False),
    "skeleton_barrel": ("SkeletonBalloon", "SkeletonBalloon", True),
    "skeleton_dragon": ("SkeletonDragons", "SkeletonDragon", True),
    "sparky": ("ZapMachine", "ZapMachine", False),
    "spear_goblin": ("SpearGoblins", "SpearGoblin", False),
    "wall_breaker": ("Wallbreakers", "Wallbreaker", False),
    "zappy": ("MiniSparkys", "MiniSparky", False),
    "bat": ("Bats", "Bat", True),
    "phoenix": ("Phoenix", "Phoenix", True),
    "phoenix_large": ("Phoenix", "Phoenix", True),
    "phoenix_small": ("Phoenix", "Phoenix", True),
    "phoenix_egg": ("Phoenix", "PhoenixEgg", False),
    "hog": ("WitchMother", "CurseHog", False),
    "royal_guardian": ("LittlePrince", "RoyalGuardian", False),
}

_FLYING_UNITS = {
    "baby_dragon", "balloon", "bat", "bats", "electro_dragon", "flying_machine",
    "inferno_dragon", "lava_hound", "lava_pup", "mega_minion", "minion",
    "minions", "minion_horde", "phoenix", "skeleton_barrel", "skeleton_dragon",
}


def card_key_to_vocab_name(card_key: str) -> str | None:
    """Resolve an IL_Replay_1115 card_key (e.g. 'wall-breakers-ev1') to a NetB VOCAB entry."""
    bk = base_key(card_key).lower()
    if bk in _EXPLICIT_ALIASES:
        nm = _EXPLICIT_ALIASES[bk]
        return nm if nm in VID else None
    n = _norm(bk)
    if n in _NORM_TO_VOCAB:
        return _NORM_TO_VOCAB[n]
    if n.endswith("s") and n[:-1] in _NORM_TO_VOCAB:
        return _NORM_TO_VOCAB[n[:-1]]
    if (n + "s") in _NORM_TO_VOCAB:
        return _NORM_TO_VOCAB[n + "s"]
    return None


def card_name_to_vocab_id(card_name: str) -> int:
    """Resolve a ClashRoyaleBuildABot card name (snake_case or kebab-case) to NetB vocab_id."""
    if not card_name or card_name == "blank":
        return 0
    kebab = card_name.replace("_", "-")
    nm = card_key_to_vocab_name(kebab)
    if nm is not None and nm in VID:
        return VID[nm]
    return VID["<unknown>"]


def detector_unit_to_netb(unit_name: str) -> tuple[int, int, float]:
    """Map a ClashRoyaleBuildABot unit name -> (vocab_id, unit_type_id, is_flying)."""
    key = unit_name.lower()
    if key in _DETECTOR_UNIT_OVERRIDES:
        v_nm, u_nm, fly = _DETECTOR_UNIT_OVERRIDES[key]
        return VID.get(v_nm, VID["<unknown>"]), UNIT_ID_BY_NAME.get(u_nm, 0), 1.0 if fly else 0.0

    vocab_id = card_name_to_vocab_id(key)
    n = _norm(key)
    unit_id = _NORM_TO_UNIT_ID.get(n, 0)
    if unit_id == 0 and n.endswith("s"):
        unit_id = _NORM_TO_UNIT_ID.get(n[:-1], 0)
    if unit_id == 0 and vocab_id >= 4:
        unit_id = _NORM_TO_UNIT_ID.get(_norm(VOCAB[vocab_id]), 0)
    is_flying = 1.0 if key in _FLYING_UNITS else 0.0
    return vocab_id, unit_id, is_flying
