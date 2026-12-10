"""Fine-tune RoyaleFish NetB (12.67M) on RTX 3050 CUDA for vision-mode inputs."""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

from royalefish12m.load import load_model
from vision_bridge import ENT_W, MAXH, apply_vision_mask
from vocab_bridge import VID

ANYWHERE_CARDS = {
    "Miner", "GoblinBarrel", "GoblinDrill", "Graveyard",
    "Fireball", "Arrows", "Rage", "Rocket", "Freeze", "Mirror",
    "Lightning", "Zap", "Poison", "Log", "Tornado", "Clone",
    "Earthquake", "BarbLog", "Snowball", "RoyalDelivery",
    "GoblinCurse", "DarkMagic", "Vines",
}
ANYWHERE_VIDS = {VID[c] for c in ANYWHERE_CARDS if c in VID}


def build_gaussian_tile_targets(sigma: float = 0.70, radius: int = 2) -> torch.Tensor:
    """Precompute [576, 576] row-normalized 2D Gaussian soft targets on the 18x32 arena grid."""
    ys = torch.arange(32, dtype=torch.float32)
    xs = torch.arange(18, dtype=torch.float32)
    gy, gx = torch.meshgrid(ys, xs, indexing="ij")
    coords = torch.stack([gx.reshape(-1), gy.reshape(-1)], dim=-1)  # [576, 2]
    diff = coords[:, None, :] - coords[None, :, :]  # [576, 576, 2]
    d2 = (diff ** 2).sum(dim=-1)
    if sigma <= 0.0:
        return torch.eye(576, dtype=torch.float32)
    w = torch.exp(-0.5 * d2 / (sigma * sigma))
    w = w.masked_fill(d2 > float(radius * radius + 1e-4), 0.0)
    return w / w.sum(dim=-1, keepdim=True).clamp_min(1e-8)


def build_legal_tile_mask(
    card_vids: torch.Tensor,
    G_batch: torch.Tensor,
    target_cells: torch.Tensor | None = None,
) -> torch.Tensor:
    """Return [B, 576] boolean mask of legal placement tiles for each played card."""
    B = card_vids.shape[0]
    dev = card_vids.device
    ys = torch.arange(32, device=dev).repeat_interleave(18)  # [576]
    xs = torch.arange(18, device=dev).repeat(32)             # [576]

    own = (ys < 15)[None, :].expand(B, 576).clone()
    left_down = (G_batch[:, 7] <= 0.01)[:, None]
    right_down = (G_batch[:, 8] <= 0.01)[:, None]
    left_pocket = ((xs < 9) & (ys >= 15) & (ys < 21))[None, :]
    right_pocket = ((xs >= 9) & (ys >= 15) & (ys < 21))[None, :]
    legal = own | (left_down & left_pocket) | (right_down & right_pocket)

    if ANYWHERE_VIDS:
        any_t = torch.tensor(sorted(ANYWHERE_VIDS), device=dev, dtype=card_vids.dtype)
        is_any = (card_vids[:, None] == any_t[None, :]).any(dim=-1)
        legal = legal | is_any[:, None]

    if target_cells is not None:
        valid_t = (target_cells >= 0) & (target_cells < 576)
        if valid_t.any():
            rows = torch.arange(B, device=dev)[valid_t]
            legal[rows, target_cells[valid_t]] = True

    return legal


class ReplayDataset(Dataset):
    def __init__(
        self,
        prepared_dir: Path,
        split: str,
        vision_mode: str = "prob",
        vision_prob: float = 0.85,
        is_train: bool = True,
        seed: int = 42,
    ) -> None:
        self.E = np.load(prepared_dir / f"{split}_E.npy", mmap_mode="r")
        self.G = np.load(prepared_dir / f"{split}_G.npy", mmap_mode="r")
        self.H = np.load(prepared_dir / f"{split}_H.npy", mmap_mode="r")
        self.hist = np.load(prepared_dir / f"{split}_hist.npy", mmap_mode="r")
        self.S = np.load(prepared_dir / f"{split}_S.npy", mmap_mode="r")
        self.vision_mode = vision_mode
        self.vision_prob = vision_prob
        self.is_train = is_train
        self.rng = np.random.default_rng(seed)

    def __len__(self) -> int:
        return len(self.S)

    def __getitem__(self, idx: int):
        e0, en, h0, hn, tick, A, X, Y, ready, _w = [int(v) for v in self.S[idx]]
        E = np.array(self.E[e0 : e0 + en], dtype=np.float32)
        G = np.array(self.G[idx], dtype=np.float32)
        H = np.array(self.H[idx], dtype=np.int64)

        if hn > 0:
            h_slice = self.hist[h0 : h0 + hn][-MAXH:]
            M = np.zeros((len(h_slice), 7), dtype=np.float32)
            M[:, 0] = h_slice[:, 2]  # vocab_id
            M[:, 1] = h_slice[:, 3]  # form
            M[:, 2] = (h_slice[:, 1] == 0).astype(np.float32)  # mine
            M[:, 3] = h_slice[:, 4]  # x/18000
            M[:, 4] = h_slice[:, 5]  # y/32000
            M[:, 5] = np.maximum(0.0, float(tick) - h_slice[:, 0]) / 600.0
            M[:, 6] = 1.0
        else:
            M = np.zeros((0, 7), dtype=np.float32)

        use_vision = self.vision_mode == "always" or (
            self.vision_mode == "prob" and self.rng.random() < self.vision_prob
        )
        if use_vision:
            E, G, H, M, ready = apply_vision_mask(
                E,
                G,
                H,
                M,
                ready,
                rng=self.rng if self.is_train else None,
                jitter_tiles=0.35 if self.is_train else 0.0,
                drop_history_prob=0.5 if self.is_train else 0.0,
            )

        cell = (Y * 18 + X) if (1 <= A <= 4 and 0 <= X < 18 and 0 <= Y < 32) else -1
        return E, G, H, M, int(ready), int(A), int(cell)


def collate_batch(batch):
    B = len(batch)
    max_e = max(1, max(len(x[0]) for x in batch))
    max_m = max(1, max(len(x[3]) for x in batch))

    E = torch.zeros((B, max_e, ENT_W), dtype=torch.float32)
    N = torch.zeros((B,), dtype=torch.long)
    G = torch.zeros((B, 25), dtype=torch.float32)
    H = torch.zeros((B, 8, 3), dtype=torch.long)
    M = torch.zeros((B, max_m, 7), dtype=torch.float32)
    ready = torch.zeros((B,), dtype=torch.long)
    A = torch.zeros((B,), dtype=torch.long)
    cell = torch.zeros((B,), dtype=torch.long)

    for i, (e_i, g_i, h_i, m_i, r_i, a_i, c_i) in enumerate(batch):
        ne = len(e_i)
        if ne > 0:
            E[i, :ne] = torch.from_numpy(e_i)
        N[i] = ne
        G[i] = torch.from_numpy(g_i)
        H[i] = torch.from_numpy(h_i)
        nm = len(m_i)
        if nm > 0:
            M[i, :nm] = torch.from_numpy(m_i)
        ready[i] = r_i
        A[i] = a_i
        cell[i] = c_i

    return E, N, G, H, M, ready, A, cell


@torch.no_grad()
def evaluate(net, loader: DataLoader, device: torch.device) -> dict[str, float]:
    net.eval()
    tot_n = 0
    tot_play = 0
    sum_act_loss = 0.0
    sum_pos_loss = 0.0
    act_correct = 0
    pw_correct = 0
    tile_top1 = 0
    tile_top5 = 0
    sum_l2 = 0.0

    all_probs_play: list[np.ndarray] = []
    all_is_play: list[np.ndarray] = []

    for E, N, G, H, M, ready, A, cell in loader:
        E, N, G, H, M, ready, A, cell = (
            E.to(device), N.to(device), G.to(device), H.to(device),
            M.to(device), ready.to(device), A.to(device), cell.to(device),
        )
        with torch.amp.autocast("cuda", enabled=device.type == "cuda", dtype=torch.float16):
            h, lg = net(E, N, G, H, M, ready)
        lg = lg.float()
        B = len(A)
        tot_n += B
        sum_act_loss += float(F.cross_entropy(lg, A, reduction="sum").item())

        pred_a = lg.argmax(dim=-1)
        act_correct += int((pred_a == A).sum().item())
        pw_correct += int(((pred_a > 0) == (A > 0)).sum().item())

        probs = F.softmax(lg, dim=-1)
        p_play = (1.0 - probs[:, 0]).cpu().numpy()
        all_probs_play.append(p_play)
        all_is_play.append((A > 0).cpu().numpy())

        pm = (A >= 1) & (A <= 4) & (cell >= 0)
        if pm.any():
            slot = A[pm] - 1
            played_vids = H[pm][torch.arange(int(pm.sum().item()), device=device), slot, 0]
            legal = build_legal_tile_mask(played_vids, G[pm], cell[pm])
            with torch.amp.autocast("cuda", enabled=device.type == "cuda", dtype=torch.float16):
                pos_lg = net.pos_logits(h[pm], slot)
            pos_lg = pos_lg.float().masked_fill(~legal, -1e4)
            tgt = cell[pm]
            np_ = int(pm.sum().item())
            tot_play += np_
            sum_pos_loss += float(F.cross_entropy(pos_lg, tgt, reduction="sum").item())

            top5 = pos_lg.topk(5, dim=-1).indices
            pred_c = top5[:, 0]
            tile_top1 += int((pred_c == tgt).sum().item())
            tile_top5 += int((top5 == tgt[:, None]).any(dim=-1).sum().item())

            px, py = (pred_c % 18).float(), (pred_c // 18).float()
            tx, ty = (tgt % 18).float(), (tgt // 18).float()
            sum_l2 += float(torch.sqrt((px - tx) ** 2 + (py - ty) ** 2).sum().item())

    p_play_all = np.concatenate(all_probs_play) if all_probs_play else np.zeros(0)
    y_play_all = np.concatenate(all_is_play) if all_is_play else np.zeros(0, dtype=bool)
    best_tau = 0.5
    best_pw = -1.0
    if len(p_play_all) > 0:
        for t in np.linspace(0.20, 0.75, 23):
            acc = float(((p_play_all >= t) == y_play_all).mean())
            if acc > best_pw:
                best_pw = acc
                best_tau = float(t)

    return {
        "act_loss": sum_act_loss / max(1, tot_n),
        "pos_loss": sum_pos_loss / max(1, tot_play),
        "act_acc": act_correct / max(1, tot_n),
        "play_wait_acc": pw_correct / max(1, tot_n),
        "tile_top1": tile_top1 / max(1, tot_play),
        "tile_top5": tile_top5 / max(1, tot_play),
        "mean_tile_l2": sum_l2 / max(1, tot_play),
        "calibrated_tau": best_tau,
        "calibrated_pw_acc": best_pw,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-ckpt", type=Path, default=Path("models/B-general-12m-424k.pt"))
    ap.add_argument("--prepared", type=Path, default=Path("data/prepared"))
    ap.add_argument("--out-ckpt", type=Path, default=Path("checkpoints/royalefish_vision_ft.pt"))
    ap.add_argument("--metrics-out", type=Path, default=Path("checkpoints/metrics.json"))
    ap.add_argument("--epochs", type=int, default=3)
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--grad-accum", type=int, default=4)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--kl-weight", type=float, default=0.1)
    ap.add_argument("--vision-mask-prob", type=float, default=0.85)
    ap.add_argument("--pos-sigma", type=float, default=0.70)
    args = ap.parse_args()

    torch.manual_seed(42)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Device: {device}" + (f" ({torch.cuda.get_device_name(0)})" if device.type == "cuda" else ""))

    net, base_tau = load_model(str(args.base_ckpt), device=str(device))
    ref_net, _ = load_model(str(args.base_ckpt), device=str(device))
    ref_net.eval()
    for p in ref_net.parameters():
        p.requires_grad_(False)

    train_ds = ReplayDataset(args.prepared, "train", vision_mode="prob", vision_prob=args.vision_mask_prob, is_train=True)
    val_sim_ds = ReplayDataset(args.prepared, "val", vision_mode="never", is_train=False)
    val_vis_ds = ReplayDataset(args.prepared, "val", vision_mode="always", is_train=False)

    train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True, collate_fn=collate_batch, num_workers=0, pin_memory=(device.type == "cuda"))
    val_sim_loader = DataLoader(val_sim_ds, batch_size=args.batch_size, shuffle=False, collate_fn=collate_batch, num_workers=0, pin_memory=(device.type == "cuda"))
    val_vis_loader = DataLoader(val_vis_ds, batch_size=args.batch_size, shuffle=False, collate_fn=collate_batch, num_workers=0, pin_memory=(device.type == "cuda"))

    gauss_table = build_gaussian_tile_targets(sigma=args.pos_sigma).to(device)
    print(f"Samples: train={len(train_ds)}, val={len(val_vis_ds)}, base_tau={base_tau:.4f}, pos_sigma={args.pos_sigma}")

    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-2)
    total_opt_steps = max(1, (len(train_loader) * args.epochs) // args.grad_accum)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=total_opt_steps, eta_min=args.lr * 0.1)
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")

    history_log: list[dict] = []
    if device.type == "cuda":
        torch.cuda.reset_peak_memory_stats()

    # Epoch 0: baseline pretrained evaluation
    m_sim_0 = evaluate(net, val_sim_loader, device)
    m_vis_0 = evaluate(net, val_vis_loader, device)
    print(f"[Epoch 0 baseline] val_sim: {m_sim_0}")
    print(f"[Epoch 0 baseline] val_vis: {m_vis_0}")
    history_log.append({"epoch": 0, "val_sim": m_sim_0, "val_vision": m_vis_0})

    best_score = m_vis_0["act_loss"] + 0.25 * m_vis_0["pos_loss"]
    best_tau = m_vis_0["calibrated_tau"]
    args.out_ckpt.parent.mkdir(parents=True, exist_ok=True)
    torch.save({**{f"net.{k}": v.detach().cpu() for k, v in net.state_dict().items()}, "tau": best_tau}, args.out_ckpt)

    t0 = time.time()
    for epoch in range(1, args.epochs + 1):
        net.train()
        opt.zero_grad(set_to_none=True)
        run_loss = 0.0
        n_steps = 0

        for step, (E, N, G, H, M, ready, A, cell) in enumerate(train_loader, start=1):
            E, N, G, H, M, ready, A, cell = (
                E.to(device), N.to(device), G.to(device), H.to(device),
                M.to(device), ready.to(device), A.to(device), cell.to(device),
            )
            with torch.amp.autocast("cuda", enabled=device.type == "cuda", dtype=torch.float16):
                h, lg = net(E, N, G, H, M, ready)
                act_loss = F.cross_entropy(lg, A)
                pm = (A >= 1) & (A <= 4) & (cell >= 0)
                if pm.any():
                    slot = A[pm] - 1
                    played_vids = H[pm][torch.arange(int(pm.sum().item()), device=device), slot, 0]
                    legal = build_legal_tile_mask(played_vids, G[pm], cell[pm])
                    pos_lg = net.pos_logits(h[pm], slot).float().masked_fill(~legal, -1e4)
                    soft_tgt = gauss_table[cell[pm]] * legal.float()
                    soft_tgt = soft_tgt / soft_tgt.sum(dim=-1, keepdim=True).clamp_min(1e-8)
                    pos_loss = -(soft_tgt * F.log_softmax(pos_lg, dim=-1)).sum(dim=-1).mean()
                else:
                    legal = None
                    pos_lg = None
                    pos_loss = torch.zeros((), device=device)

                with torch.no_grad():
                    ref_h, ref_lg = ref_net(E, N, G, H, M, ready)
                    ref_lg = ref_lg.float()
                kl_act = F.kl_div(F.log_softmax(lg, dim=-1), F.softmax(ref_lg, dim=-1), reduction="batchmean")
                if pm.any() and pos_lg is not None and legal is not None:
                    with torch.no_grad():
                        ref_pos = ref_net.pos_logits(ref_h[pm], slot).float().masked_fill(~legal, -1e4)
                    kl_pos = F.kl_div(F.log_softmax(pos_lg, dim=-1), F.softmax(ref_pos, dim=-1), reduction="batchmean")
                else:
                    kl_pos = torch.zeros((), device=device)

                loss = act_loss + pos_loss + args.kl_weight * (kl_act + 0.5 * kl_pos)
                scaled_loss = loss / args.grad_accum

            scaler.scale(scaled_loss).backward()
            run_loss += float(loss.item())
            n_steps += 1

            if step % args.grad_accum == 0 or step == len(train_loader):
                scaler.unscale_(opt)
                torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
                scaler.step(opt)
                scaler.update()
                opt.zero_grad(set_to_none=True)
                sched.step()

        m_sim = evaluate(net, val_sim_loader, device)
        m_vis = evaluate(net, val_vis_loader, device)
        train_loss = run_loss / max(1, n_steps)
        score = m_vis["act_loss"] + 0.25 * m_vis["pos_loss"]
        print(f"[Epoch {epoch}/{args.epochs}] train_loss={train_loss:.4f} | val_vis act={m_vis['act_loss']:.4f} pos={m_vis['pos_loss']:.4f} act_acc={m_vis['act_acc']:.3f} pw_acc={m_vis['play_wait_acc']:.3f} tile1={m_vis['tile_top1']:.3f} tile5={m_vis['tile_top5']:.3f} l2={m_vis['mean_tile_l2']:.2f}")

        history_log.append({
            "epoch": epoch,
            "train_loss": train_loss,
            "val_sim": m_sim,
            "val_vision": m_vis,
        })

        if score < best_score:
            best_score = score
            best_tau = m_vis["calibrated_tau"]
            torch.save(
                {**{f"net.{k}": v.detach().cpu() for k, v in net.state_dict().items()}, "tau": best_tau},
                args.out_ckpt,
            )
            print(f"  -> Saved new best checkpoint to {args.out_ckpt} (score={best_score:.4f}, tau={best_tau:.4f})")

    peak_vram_mb = (torch.cuda.max_memory_allocated() / (1024 ** 2)) if device.type == "cuda" else 0.0
    summary = {
        "device": str(device),
        "peak_vram_mb": round(peak_vram_mb, 1),
        "elapsed_s": round(time.time() - t0, 2),
        "base_tau": base_tau,
        "best_tau": best_tau,
        "history": history_log,
    }
    args.metrics_out.parent.mkdir(parents=True, exist_ok=True)
    args.metrics_out.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"Done in {summary['elapsed_s']}s, peak VRAM: {summary['peak_vram_mb']} MB")


if __name__ == "__main__":
    main()
