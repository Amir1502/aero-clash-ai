"""Export fine-tuned RoyaleFish NetB to ONNX (FP32 + dynamic INT8) and benchmark latency/parity."""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
import torch.nn as nn

from royalefish12m.load import load_model


class NetBOnnxWrapper(nn.Module):
    """Single-pass ONNX wrapper returning action_logits [B, 8] and pos_logits_all [B, 4, 576]."""

    def __init__(self, net: nn.Module) -> None:
        super().__init__()
        self.net = net

    def forward(
        self,
        E: torch.Tensor,
        N: torch.Tensor,
        G: torch.Tensor,
        H: torch.Tensor,
        M: torch.Tensor,
        ready: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        B = E.shape[0]
        ent = self.net.ent(
            torch.cat(
                [
                    self.net.name(E[..., 0].long()),
                    self.net.unit(E[..., 1].long()),
                    self.net.form(E[..., 2].long().clamp(0, 2)),
                    E[..., 3:],
                ],
                dim=-1,
            )
        )
        hand = (
            self.net.hand(
                torch.cat(
                    [
                        self.net.hand_name(H[..., 0].long()),
                        self.net.hand_form(H[..., 1].long().clamp(0, 2)),
                        H[..., 2:3].to(ent.dtype) / 100.0,
                    ],
                    dim=-1,
                )
            )
            + self.net.slot.weight[None]
        )
        mem = self.net.mem(
            torch.cat(
                [
                    self.net.mem_name(M[..., 0].long()),
                    self.net.mem_form(M[..., 1].long().clamp(0, 2)),
                    M[..., 2:6],
                ],
                dim=-1,
            )
        )
        mem = mem + self.net.mem_slot.weight[None, : M.shape[1]]
        tok = torch.cat(
            [self.net.cls.expand(B, 1, 384) + self.net.glob(G)[:, None], hand, mem, ent],
            dim=1,
        )
        ent_mask = torch.arange(E.shape[1], device=E.device)[None] >= N[:, None]
        mask = torch.cat(
            [
                torch.zeros(B, 9, dtype=torch.bool, device=E.device),
                M[..., 6] < 0.5,
                ent_mask,
            ],
            dim=1,
        )
        h = self.net.norm(self.net.enc(tok, src_key_padding_mask=mask))
        card = self.net.card_head(h[:, 0]).float()
        ab = (
            self.net.ability_head(
                torch.cat([h[:, 0, None].expand(-1, 3, -1), h[:, 6:9]], dim=-1)
            )
            .squeeze(-1)
            .float()
        )
        rm = torch.stack(
            [((torch.div(ready, 1 << k, rounding_mode="floor")) % 2) for k in range(3)],
            dim=1,
        ).bool()
        action_logits = torch.cat([card, ab.masked_fill(~rm, -1e4)], dim=1)

        cls_tok = h[:, 0]
        pos_list = [
            self.net.pos_head(torch.cat([cls_tok, h[:, 1 + slot]], dim=-1))
            for slot in range(4)
        ]
        pos_all = torch.stack(pos_list, dim=1)
        return action_logits, pos_all


def _dummy_inputs(B: int = 1, N_ent: int = 10, N_mem: int = 6):
    E = torch.zeros((B, N_ent, 20), dtype=torch.float32)
    E[:, :, 0] = 4.0
    E[:, :, 1] = 1.0
    E[:, :, 4] = 0.5
    E[:, :, 5] = 0.25
    E[:, :, 6] = 1.0
    N = torch.full((B,), N_ent, dtype=torch.long)
    G = torch.zeros((B, 25), dtype=torch.float32)
    G[:, 0] = 0.6
    G[:, 3:9] = 1.0
    H = torch.zeros((B, 8, 3), dtype=torch.long)
    H[:, 0:4, 0] = torch.tensor([4, 5, 6, 7])
    M = torch.zeros((B, N_mem, 7), dtype=torch.float32)
    M[:, :, 0] = 4.0
    M[:, :, 6] = 1.0
    ready = torch.zeros((B,), dtype=torch.long)
    return E, N, G, H, M, ready


def _benchmark_ort(sess: ort.InferenceSession, feed: dict[str, np.ndarray], runs: int = 50) -> float:
    for _ in range(5):
        sess.run(None, feed)
    t0 = time.perf_counter()
    for _ in range(runs):
        sess.run(None, feed)
    return (time.perf_counter() - t0) * 1000.0 / runs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", type=Path, default=Path("checkpoints/royalefish_vision_ft.pt"))
    ap.add_argument("--out-dir", type=Path, default=Path("exports"))
    args = ap.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = args.out_dir / "royalefish_vision_fp32.onnx"
    int8_path = args.out_dir / "royalefish_vision_int8.onnx"
    meta_path = args.out_dir / "royalefish_vision_meta.json"

    net, tau = load_model(str(args.ckpt), device="cpu")
    net.eval()
    wrapper = NetBOnnxWrapper(net).eval()

    E, N, G, H, M, ready = _dummy_inputs(B=1, N_ent=64, N_mem=160)
    with torch.no_grad():
        pt_act, pt_pos = wrapper(E, N, G, H, M, ready)

    torch.onnx.export(
        wrapper,
        (E, N, G, H, M, ready),
        str(fp32_path),
        input_names=["E", "N", "G", "H", "M", "ready"],
        output_names=["action_logits", "pos_logits_all"],
        dynamic_axes={
            "E": {0: "B"},
            "N": {0: "B"},
            "G": {0: "B"},
            "H": {0: "B"},
            "M": {0: "B"},
            "ready": {0: "B"},
            "action_logits": {0: "B"},
            "pos_logits_all": {0: "B"},
        },
        opset_version=17,
        do_constant_folding=True,
    )

    onnx_model = onnx.load(str(fp32_path))
    onnx.checker.check_model(onnx_model)

    feed = {
        "E": E.numpy(),
        "N": N.numpy(),
        "G": G.numpy(),
        "H": H.numpy(),
        "M": M.numpy(),
        "ready": ready.numpy(),
    }
    sess_fp32 = ort.InferenceSession(str(fp32_path), providers=["CPUExecutionProvider"])
    ort_act, ort_pos = sess_fp32.run(None, feed)
    max_diff_act = float(np.max(np.abs(pt_act.numpy() - ort_act)))
    max_diff_pos = float(np.max(np.abs(pt_pos.numpy() - ort_pos)))
    lat_fp32_ms = _benchmark_ort(sess_fp32, feed)

    report = {
        "tau": float(tau),
        "fp32_path": str(fp32_path),
        "fp32_mb": round(fp32_path.stat().st_size / (1024 ** 2), 2),
        "fp32_max_diff_act": max_diff_act,
        "fp32_max_diff_pos": max_diff_pos,
        "fp32_cpu_ms": round(lat_fp32_ms, 2),
    }

    try:
        from onnxruntime.quantization import QuantType, quantize_dynamic

        quantize_dynamic(str(fp32_path), str(int8_path), weight_type=QuantType.QUInt8)
        sess_int8 = ort.InferenceSession(str(int8_path), providers=["CPUExecutionProvider"])
        int8_act, int8_pos = sess_int8.run(None, feed)
        lat_int8_ms = _benchmark_ort(sess_int8, feed)
        report.update({
            "int8_path": str(int8_path),
            "int8_mb": round(int8_path.stat().st_size / (1024 ** 2), 2),
            "int8_cpu_ms": round(lat_int8_ms, 2),
            "int8_act_argmax_match": bool(np.argmax(ort_act) == np.argmax(int8_act)),
            "int8_pos_argmax_match": bool(
                np.all(np.argmax(ort_pos, axis=-1) == np.argmax(int8_pos, axis=-1))
            ),
        })
    except Exception as exc:
        report["int8_error"] = f"{type(exc).__name__}: {exc}"

    meta_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
