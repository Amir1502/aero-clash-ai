"""Convert IL_Replay_1115 pro replays via royalesim.Battle into NetB training/val numpy arrays."""
from __future__ import annotations

import argparse
import collections as c
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import math
import os
import random
import shutil
import time
import zlib
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import royalesim
from tqdm import tqdm

from vocab_bridge import (
    TOWER_TROOP_MAP,
    UNIT_REMAP,
    VID,
    base_key,
    card_key_to_vocab_name,
    form_of,
)

SUB = royalesim.SUBTILE_PER_MILLITILE
EF = {n: i for i, n in enumerate(royalesim.ENTITY_FIELDS)}
BITS = {n: 1 << i for i, n in enumerate(royalesim.STATUS_BITS)}

ENT_W = 20
G_W = 25
MAXE = 64
MAX_TICKS = 7200
WAIT_EVERY = 10
MAX_RETRY = 60
ABILITY_SLOT = 4


def _ent_form(flags: int) -> int:
    if flags & BITS["hero"]:
        return 2
    if flags & BITS["evolved"]:
        return 1
    return 0


def _snapshot(b: royalesim.Battle) -> dict:
    st = json.loads(b.state_json())
    f = EF
    ents = [
        (
            e[f["uid"]],
            e[f["team"]],
            e[f["kind"]],
            e[f["card_id"]],
            e[f["x"]] // SUB,
            e[f["y"]] // SUB,
            e[f["hp"]],
            e[f["max_hp"]],
            e[f["flying"]],
            e[f["deploy_ticks"]],
            e[f["stun_ticks"]],
            e[f["knockback_ticks"]],
            e[f["attack_phase"]],
            e[f["status_flags"]] or 0,
            e[f["unit_type"]],
            e[f["shield"]] or 0,
            e[f["charge"]] or 0,
            len(e[f["buffs"]] or ()),
        )
        for e in st["entities"]
    ]
    spells = [(s[0], s[1], s[5] // SUB, s[6] // SUB, s[7]) for s in st["spells"]]
    pl = [
        (
            p["elixir_milli"],
            tuple(p["hand"]),
            p["next_card"],
            tuple(p["tower_hp"]),
            tuple(map(tuple, p["evo"])),
            tuple(map(tuple, p["abilities"])),
        )
        for p in st["players"]
    ]
    return {
        "tick": st["tick"],
        "ents": ents,
        "spells": spells,
        "players": pl,
        "overtime": st["overtime"],
        "rate": st["elixir_rate"],
    }


def _encode_snapshot(s: dict, names: list[str], deck0: list[str], forms0: list[int]) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    rows: list[list[float]] = []

    def vid(idx: int) -> int:
        if 0 <= idx < len(names):
            return VID.get(names[idx], VID["<unknown>"])
        return VID["<unknown>"]

    for e in s["ents"]:
        _uid, team, kind, cid, x, y, hp, mhp, fly, dep, stun, kb, ph, fl, ut, sh, ch, nb = e
        nid = VID["<king>"] if kind == 2 else VID["<princess>"] if kind == 3 else vid(cid)
        if ut is not None and 0 <= ut < len(UNIT_REMAP):
            ut_id = UNIT_REMAP[ut] + 1
        else:
            ut_id = 0
        rows.append([
            nid,
            ut_id,
            _ent_form(fl),
            1.0 if team == 0 else 0.0,
            x / 18000.0,
            y / 32000.0,
            hp / max(1, mhp),
            math.log1p(max(mhp, 0)) / 9.0,
            1.0 if fly else 0.0,
            1.0 if dep and dep > 0 else 0.0,
            1.0 if ph and ph > 0 else 0.0,
            1.0 if kind in (2, 3) else 0.0,
            1.0 if stun and stun > 0 else 0.0,
            1.0 if kb and kb > 0 else 0.0,
            1.0 if sh and sh > 0 else 0.0,
            1.0 if ch else 0.0,
            min(nb, 4) / 4.0,
            1.0 if fl & BITS["ability_windup"] else 0.0,
            1.0 if fl & BITS["ability_active"] else 0.0,
            0.0,
        ])

    for sp in s["spells"]:
        rows.append([
            vid(sp[1]),
            0,
            0,
            1.0 if sp[0] == 0 else 0.0,
            sp[2] / 18000.0,
            sp[3] / 32000.0,
            1.0,
            0.0,
            0.0,
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            min(max(sp[4], 0), 60) / 60.0,
            0.0,
            0.0,
            1.0,
        ])

    rows.sort(key=lambda r: (r[11] == 0.0, r[19], abs(r[5] * 32000.0 - 16000.0)))
    E = np.array(rows[:MAXE], dtype=np.float16).reshape(-1, ENT_W)

    me, op = s["players"]
    th = list(me[3]) + list(op[3])
    maxk = max(th[0], th[3], 1)
    maxp = max(th[1], th[2], th[4], th[5], 1)
    g = [
        me[0] / 10000.0,
        s["tick"] / 7200.0,
        1.0 if s["overtime"] else 0.0,
        th[0] / maxk,
        th[1] / maxp,
        th[2] / maxp,
        th[3] / maxk,
        th[4] / maxp,
        th[5] / maxp,
        (s.get("rate") or 1) / 3.0,
    ]
    buttons = [[0, 0]] * 3
    ready = 0
    for k in range(3):
        r = me[5][k] if k < len(me[5]) else None
        ok = bool(r and r[0] and r[2] * 1000 <= me[0])
        if ok:
            ready |= 1 << k
        g += [1.0 if ok else 0.0, 1.0 if r and r[1] else 0.0, (r[2] / 10.0) if r else 0.0]
        if r:
            buttons[k] = [vid(r[3]), 2]
    for k in range(3):
        r = op[5][k] if k < len(op[5]) else None
        g += [1.0 if r and r[0] else 0.0, 1.0 if r and r[1] else 0.0]

    evo = {r[0]: r for r in me[4]}
    fm_by_name = dict(zip(deck0, forms0))
    H = np.zeros((8, 3), dtype=np.int16)
    for k, c_idx in enumerate(list(me[1])[:4] + [me[2]]):
        if c_idx is None or c_idx < 0:
            continue
        card_vid = vid(c_idx)
        card_nm = names[c_idx] if 0 <= c_idx < len(names) else None
        r = evo.get(c_idx)
        if r is not None:
            f_val = 1 if r[2] else 0
            evo_pct = int(100 * min(r[1] / max(r[3], 1), 1.0))
        else:
            f_val = 2 if fm_by_name.get(card_nm) == 2 else 0
            evo_pct = 0
        H[k] = [card_vid, f_val, evo_pct]
    for k, b_info in enumerate(buttons):
        H[5 + k] = [b_info[0], b_info[1], 0]

    return E, np.array(g, dtype=np.float32), H, ready


def _build_deck_order(deck_entries: list[dict], events: list[dict], side_name: str) -> tuple[list[str], list[int], list[int]] | None:
    """Reconstruct 8-card starting order from first-played order + remaining deck."""
    by_vocab: dict[str, tuple[int, int]] = {}
    deck_order_all: list[str] = []
    for entry in deck_entries:
        vname = card_key_to_vocab_name(entry["card_key"])
        if vname is None:
            return None
        by_vocab[vname] = (form_of(entry["card_key"]), int(entry.get("level", 16)))
        if vname not in deck_order_all:
            deck_order_all.append(vname)

    if len(deck_order_all) != 8:
        return None

    ordered: list[str] = []
    for ev in events:
        if ev.get("side") != side_name or ev.get("kind") != "play_card":
            continue
        ck = ev.get("card_key")
        if not ck:
            continue
        vname = card_key_to_vocab_name(ck)
        if vname in by_vocab and vname not in ordered:
            ordered.append(vname)
            if len(ordered) == 8:
                break

    for vname in deck_order_all:
        if vname not in ordered:
            ordered.append(vname)

    forms = [by_vocab[v][0] for v in ordered]
    levels = [by_vocab[v][1] for v in ordered]
    return ordered, forms, levels


def convert_replay(
    payload_json: str,
    tag: str,
    delay_ticks: int,
    wait_keep: float,
    rng: random.Random,
) -> dict | None:
    p = json.loads(payload_json)
    battle = p.get("battle") or {}
    result = battle.get("result")
    if result not in ("victory", "defeat"):
        return None

    win_side_str = "team" if result == "victory" else "opponent"
    lose_side_str = "opponent" if result == "victory" else "team"
    mirror = win_side_str == "opponent"

    sides = {
        0: battle[win_side_str]["players"][0],
        1: battle[lose_side_str]["players"][0],
    }
    events = p.get("events") or []
    d0 = _build_deck_order(sides[0]["deck"], events, win_side_str)
    d1 = _build_deck_order(sides[1]["deck"], events, lose_side_str)
    if d0 is None or d1 is None:
        return None

    decks = [d0[0], d1[0]]
    forms = [d0[1], d1[1]]
    levels = [d0[2], d1[2]]
    tlev = [
        int((sides[0].get("tower_card") or {}).get("level") or levels[0][0]),
        int((sides[1].get("tower_card") or {}).get("level") or levels[1][0]),
    ]
    tt = [
        TOWER_TROOP_MAP.get((sides[0].get("tower_card") or {}).get("card_key") or "tower-princess"),
        TOWER_TROOP_MAP.get((sides[1].get("tower_card") or {}).get("card_key") or "tower-princess"),
    ]

    names = list(dict.fromkeys(decks[0] + decks[1]))
    try:
        b = royalesim.Battle(card_names=names, slot_of_k=[[0, 1, 2]] * 2)
        b.set_command_delay_ticks(delay_ticks, delay_ticks)
        b.reset(
            zlib.crc32(tag.encode()) & 0xFFFFFFFF,
            [[names.index(c) for c in decks[0]], [names.index(c) for c in decks[1]]],
            0,
            0,
            [6000, 6000],
            None,
            [],
            forms=forms,
            levels=levels,
            tower_levels=tlev,
            tower_troops=tt,
        )
    except Exception:
        return None

    # Schedule events per tick
    sched: dict[int, list[tuple[int, str, int, int]]] = c.defaultdict(list)
    last_tick = 0
    for ev in events:
        if ev.get("kind") != "play_card":
            continue
        ck = ev.get("card_key")
        vname = card_key_to_vocab_name(ck) if ck else None
        if vname is None or vname not in names:
            continue
        coords = (ev.get("coordinates") or {}).get("native_world_units")
        if not coords:
            continue
        nx, ny = int(coords["x"]), int(coords["y"])
        if mirror:
            nx, ny = 18000 - nx, 32000 - ny
        nx = min(17999, max(0, nx))
        ny = min(31999, max(0, ny))
        team = 0 if ev["side"] == win_side_str else 1
        t_cmd = max(0, int(ev["replay_tick_20hz"]) - delay_ticks)
        if t_cmd >= MAX_TICKS:
            continue
        sched[t_cmd].append((team, vname, nx, ny))
        last_tick = max(last_tick, t_cmd)

    if not sched:
        return None

    end_tick = min(MAX_TICKS, last_tick + 100)
    queue: list[c.deque] = [c.deque(), c.deque()]
    history: list[tuple[int, int, str, int, int, int]] = []
    samples_E: list[np.ndarray] = []
    samples_G: list[np.ndarray] = []
    samples_H: list[np.ndarray] = []
    samples_meta: list[tuple[int, int, int, int, int, int, int]] = []

    stats = {"cards_ok": 0, "cards_rejected": 0, "cards_missed": 0}

    for tick in range(end_tick + 1):
        for team, vname, nx, ny in sched.get(tick, ()):
            queue[team].append((tick, vname, nx, ny))

        for team in (0, 1):
            while queue[team] and tick - queue[team][0][0] > MAX_RETRY:
                queue[team].popleft()
                stats["cards_missed"] += 1

        st_now = json.loads(b.state_json())
        if st_now["game_over"]:
            break

        cmds = []
        meta = []
        for team in (0, 1):
            if not queue[team]:
                continue
            origin, want_name, px, py = queue[team][0]
            pl_ = st_now["players"][team]
            hh = [names[h] for h in pl_["hand"]]
            if want_name not in hh:
                continue
            slot = hh.index(want_name)
            why = royalesim.DEPLOY_REASONS[b.check_deploy(team, slot, px * SUB, py * SUB)]
            if why in ("OUT_OF_TERRITORY", "NO_DEPLOY", "WATER", "OCCUPIED"):
                fallback_ys = (
                    (min(py, 14500), 14000, 13500, 12500)
                    if team == 0
                    else (max(py, 17500), 18000, 18500, 19500)
                )
                for qy in fallback_ys:
                    if royalesim.DEPLOY_REASONS[b.check_deploy(team, slot, px * SUB, qy * SUB)] == "OK":
                        py = qy
                        why = "OK"
                        break
            if why != "OK":
                continue
            cmds.append((team, slot, px * SUB, py * SUB))
            meta.append((team, slot, origin, want_name, px, py))

        mine_cmd = next(((m, q) for m, q in zip(meta, cmds) if m[0] == 0), None)
        take_wait = (
            mine_cmd is None
            and not queue[0]
            and tick % WAIT_EVERY == 0
            and rng.random() < wait_keep
        )

        if mine_cmd is not None or take_wait:
            snap = _snapshot(b)
            E, G, H, ready = _encode_snapshot(snap, names, decks[0], forms[0])
            if len(E) > 0:
                if mine_cmd is not None:
                    m, q = mine_cmd
                    A = 1 + int(m[1])
                    X = min(17, max(0, int((q[2] // SUB) // 1000)))
                    Y = min(31, max(0, int((q[3] // SUB) // 1000)))
                else:
                    A, X, Y = 0, -1, -1
                samples_E.append(E)
                samples_G.append(G)
                samples_H.append(H)
                n_hist = sum(1 for h in history if h[1] == 0 or h[0] <= tick - delay_ticks)
                samples_meta.append((len(E), n_hist, tick, A, X, Y, ready))

        res = b.step(cmds, 1) if cmds else b.step([], 1)
        for m, q, r in zip(meta, cmds, res or []):
            team, slot, _orig, want_name, px, py = m
            if r[1] == 0:
                queue[team].popleft()
                stats["cards_ok"] += 1
                h_idx = st_now["players"][team]["hand"][slot]
                fm = 0
                for row in st_now["players"][team]["evo"]:
                    if row[0] == h_idx and row[2]:
                        fm = 1
                if forms[team][decks[team].index(names[h_idx])] == 2:
                    fm = 2
                history.append((tick, team, names[h_idx], fm, q[2] // SUB, q[3] // SUB))
            else:
                stats["cards_rejected"] += 1

    stats["cards_missed"] += sum(len(q) for q in queue)
    if not samples_meta:
        return None

    hist_arr = np.zeros((len(history), 6), dtype=np.float32)
    for i, (t, team, nm, fo, x, y) in enumerate(history):
        hist_arr[i] = [t, team, VID.get(nm, VID["<unknown>"]), fo, x / 18000.0, y / 32000.0]

    return {
        "split": "val" if zlib.crc32(tag.encode()) % 10 == 0 else "train",
        "E": np.concatenate(samples_E, axis=0).astype(np.float16),
        "G": np.stack(samples_G, axis=0).astype(np.float32),
        "H": np.stack(samples_H, axis=0).astype(np.int16),
        "hist": hist_arr,
        "meta": np.array(samples_meta, dtype=np.int32),
        "stats": stats,
    }


def _process_chunk(task: tuple[int, list[tuple[str, str]], int, float, str]) -> dict:
    chunk_id, rows, delay_ticks, wait_keep, parts_dir_str = task
    parts_dir = Path(parts_dir_str)
    buckets: dict[str, list[dict]] = {"train": [], "val": []}
    stats = {"games_attempted": 0, "games_converted": 0, "cards_ok": 0, "cards_rejected": 0, "cards_missed": 0}
    for tag, payload in rows:
        stats["games_attempted"] += 1
        rng = random.Random(zlib.crc32(tag.encode()) ^ 0xA5A5)
        out = convert_replay(payload, tag, delay_ticks, wait_keep, rng)
        if out is None:
            continue
        stats["games_converted"] += 1
        for k in ("cards_ok", "cards_rejected", "cards_missed"):
            stats[k] += out["stats"][k]
        buckets[out["split"]].append(out)

    counts: dict[str, tuple[int, int, int, int]] = {}
    for split, items in buckets.items():
        if not items:
            continue
        E_c = np.concatenate([x["E"] for x in items], axis=0)
        G_c = np.concatenate([x["G"] for x in items], axis=0)
        H_c = np.concatenate([x["H"] for x in items], axis=0)
        hist_c = np.concatenate([x["hist"] for x in items], axis=0)

        sn = sum(len(x["meta"]) for x in items)
        S_c = np.zeros((sn, 10), dtype=np.int64)
        e_off = s_off = h_off = 0
        for x in items:
            m = x["meta"]
            cnt = len(m)
            ee = e_off + np.concatenate([[0], np.cumsum(m[:, 0])[:-1]])
            S_c[s_off : s_off + cnt, 0] = ee
            S_c[s_off : s_off + cnt, 1] = m[:, 0]
            S_c[s_off : s_off + cnt, 2] = h_off
            S_c[s_off : s_off + cnt, 3] = m[:, 1]
            S_c[s_off : s_off + cnt, 4] = m[:, 2]
            S_c[s_off : s_off + cnt, 5] = m[:, 3]
            S_c[s_off : s_off + cnt, 6] = m[:, 4]
            S_c[s_off : s_off + cnt, 7] = m[:, 5]
            S_c[s_off : s_off + cnt, 8] = m[:, 6]
            S_c[s_off : s_off + cnt, 9] = 100
            e_off += len(x["E"])
            s_off += cnt
            h_off += len(x["hist"])

        np.savez(
            parts_dir / f"{split}_{chunk_id:04d}.npz",
            E=E_c,
            G=G_c,
            H=H_c,
            hist=hist_c,
            S=S_c,
        )
        counts[split] = (len(items), int(sn), int(len(E_c)), int(len(hist_c)))

    return {"chunk_id": chunk_id, "stats": stats, "counts": counts}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--replays", type=Path, default=Path("data/raw/replays_000000.parquet"))
    ap.add_argument("--out", type=Path, default=Path("data/prepared"))
    ap.add_argument("--max-games", type=int, default=5000)
    ap.add_argument("--delay-ticks", type=int, default=22)
    ap.add_argument("--wait-keep", type=float, default=0.25)
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    ap.add_argument("--chunk-size", type=int, default=50)
    args = ap.parse_args()

    t0 = time.time()
    args.out.mkdir(parents=True, exist_ok=True)
    parts_dir = args.out / "_parts_tmp"
    if parts_dir.exists():
        shutil.rmtree(parts_dir)
    parts_dir.mkdir(parents=True, exist_ok=True)

    table = pq.read_table(args.replays, columns=["replay_tag", "payload_json"])
    n_rows = min(args.max_games, table.num_rows)
    tags = table["replay_tag"].to_pylist()[:n_rows]
    payloads = table["payload_json"].to_pylist()[:n_rows]
    del table

    tasks = []
    for cid, start in enumerate(range(0, n_rows, args.chunk_size)):
        end = min(n_rows, start + args.chunk_size)
        chunk_rows = list(zip(tags[start:end], payloads[start:end]))
        tasks.append((cid, chunk_rows, args.delay_ticks, args.wait_keep, str(parts_dir)))
    del tags, payloads

    agg_stats = {"games_attempted": 0, "games_converted": 0, "cards_ok": 0, "cards_rejected": 0, "cards_missed": 0}
    totals = {"train": [0, 0, 0, 0], "val": [0, 0, 0, 0]}

    if args.workers <= 1:
        results = [_process_chunk(tk) for tk in tqdm(tasks, desc="Converting chunks")]
    else:
        results = []
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(_process_chunk, tk) for tk in tasks]
            for fut in tqdm(as_completed(futs), total=len(futs), desc=f"Converting chunks ({args.workers} workers)"):
                results.append(fut.result())

    for r in results:
        for k in agg_stats:
            agg_stats[k] += r["stats"][k]
        for sp, vals in r["counts"].items():
            totals[sp] = [a + b for a, b in zip(totals[sp], vals)]

    summary = {"stats": agg_stats, "splits": {}, "elapsed_s": 0.0}
    for split in ("train", "val"):
        n_games, sn, en, hn = totals[split]
        if sn == 0:
            continue
        Em = np.lib.format.open_memmap(args.out / f"{split}_E.npy", mode="w+", dtype=np.float16, shape=(en, ENT_W))
        Gm = np.lib.format.open_memmap(args.out / f"{split}_G.npy", mode="w+", dtype=np.float32, shape=(sn, G_W))
        Hm = np.lib.format.open_memmap(args.out / f"{split}_H.npy", mode="w+", dtype=np.int16, shape=(sn, 8, 3))
        Mm = np.lib.format.open_memmap(args.out / f"{split}_hist.npy", mode="w+", dtype=np.float32, shape=(max(1, hn), 6))
        Sm = np.lib.format.open_memmap(args.out / f"{split}_S.npy", mode="w+", dtype=np.int64, shape=(sn, 10))
        if hn == 0:
            Mm[:] = 0.0

        e_off = s_off = h_off = 0
        n_plays = n_waits = 0
        for p in sorted(parts_dir.glob(f"{split}_*.npz")):
            with np.load(p) as z:
                Ec, Gc, Hc, hc, Sc = z["E"], z["G"], z["H"], z["hist"], z["S"].copy()
                Sc[:, 0] += e_off
                Sc[:, 2] += h_off
                Em[e_off : e_off + len(Ec)] = Ec
                Gm[s_off : s_off + len(Sc)] = Gc
                Hm[s_off : s_off + len(Sc)] = Hc
                if len(hc) > 0:
                    Mm[h_off : h_off + len(hc)] = hc
                Sm[s_off : s_off + len(Sc)] = Sc
                n_plays += int((Sc[:, 5] >= 1).sum())
                n_waits += int((Sc[:, 5] == 0).sum())
                e_off += len(Ec)
                s_off += len(Sc)
                h_off += len(hc)

        for m_arr in (Em, Gm, Hm, Mm, Sm):
            m_arr.flush()

        summary["splits"][split] = {
            "games": int(n_games),
            "samples": int(sn),
            "plays": int(n_plays),
            "waits": int(n_waits),
            "entities": int(en),
            "history": int(hn),
        }

    shutil.rmtree(parts_dir, ignore_errors=True)
    summary["elapsed_s"] = round(time.time() - t0, 2)
    (args.out / "stats.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
