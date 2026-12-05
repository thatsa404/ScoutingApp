"""Fit an event-level route correction from multi-match detection occupancy.

The fit is intentionally identity-free and curation-free. It pools projected detector
positions from several matches recorded by one fixed camera, removes time-density and
duplicate-box bias through occupancy cells, and fits one uniform scale plus translation
to a buffered field interior. Strict field rejection is not used while fitting: points
within a generous margin remain available as evidence of projection overshoot.

This module is diagnostic. It never rewrites calibration or published routes.
"""

from __future__ import annotations

import argparse
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from . import config as C
from .calibrate import load_field_ref
from .camera_pose_demo import camera_pose


def _match_number(path: Path) -> int:
    m = re.search(r"_qm(\d+)", path.stem)
    return int(m.group(1)) if m else 10**9


def _radial(points: np.ndarray, camera_xy: np.ndarray, shift_m: float) -> np.ndarray:
    away = points - camera_xy[None, :]
    norm = np.linalg.norm(away, axis=1, keepdims=True)
    unit = np.divide(away, norm, out=np.zeros_like(away), where=norm > 1e-9)
    return points + shift_m * unit


def _apply(points: np.ndarray, scale: float, translation: np.ndarray) -> np.ndarray:
    return points * scale + translation[None, :]


def _route_start(route_path: Path) -> float:
    if not route_path.exists():
        return 0.0
    doc = json.loads(route_path.read_text(encoding="utf-8"))
    # CLIP time. matchStartVideoSec is YouTube time since rtrack.vsource -- hours into a
    # livestream for a cut clip -- so prefer clipMatchStartSec, falling back for older
    # exports, where the two were the same number.
    src = doc.get("source", {})
    return float(src.get("clipMatchStartSec", src.get("matchStartVideoSec", 0.0)) or 0.0)


def load_match_cloud(prepos_path: Path, route_path: Path, camera_xy: np.ndarray,
                     field_size: tuple[float, float], shift_m: float,
                     match_span_s: float, confidence: float, margin_m: float,
                     frame_cell_m: float, occupancy_cell_m: float,
                     min_track_samples: int, min_track_span_m: float) -> dict:
    """Load one match and return radially corrected, deduplicated detection evidence."""
    doc = json.loads(prepos_path.read_text(encoding="utf-8"))
    fl, fw = field_size
    t0 = _route_start(route_path)
    t1 = t0 + match_span_s

    by_track: dict[int, list[dict]] = defaultdict(list)
    for sample in doc.get("samples", []):
        tid = int(sample.get("tid", -1))
        t = float(sample.get("t", -1))
        x = float(sample.get("x", math.nan))
        y = float(sample.get("y", math.nan))
        conf = float(sample.get("conf", 0.0))
        if tid < 0 or not (t0 <= t <= t1) or conf < confidence:
            continue
        if not (math.isfinite(x) and math.isfinite(y)):
            continue
        if not (-margin_m <= x <= fl + margin_m
                and -margin_m <= y <= fw + margin_m):
            continue
        by_track[tid].append(sample)

    kept_tracks: dict[int, list[dict]] = {}
    for tid, samples in by_track.items():
        if len(samples) < min_track_samples:
            continue
        points = np.array([[float(s["x"]), float(s["y"])] for s in samples])
        lo = np.percentile(points, 5, axis=0)
        hi = np.percentile(points, 95, axis=0)
        span = float(np.linalg.norm(hi - lo))
        inside = ((points[:, 0] >= 0) & (points[:, 0] <= fl)
                  & (points[:, 1] >= 0) & (points[:, 1] <= fw))
        if span < min_track_span_m or float(inside.mean()) < 0.25:
            continue
        kept_tracks[tid] = samples

    # First collapse duplicate detections in the same frame and spatial cell.
    per_frame: dict[tuple[int, int, int], dict] = {}
    for samples in kept_tracks.values():
        for sample in samples:
            x, y = float(sample["x"]), float(sample["y"])
            key = (int(sample["f"]), int(round(x / frame_cell_m)),
                   int(round(y / frame_cell_m)))
            old = per_frame.get(key)
            if old is None or float(sample["conf"]) > float(old["conf"]):
                per_frame[key] = sample

    raw = np.array([[float(s["x"]), float(s["y"])]
                    for s in per_frame.values()], dtype=float)
    shifted = _radial(raw, camera_xy, shift_m) if len(raw) else raw
    cells = {(int(round(x / occupancy_cell_m)),
              int(round(y / occupancy_cell_m))) for x, y in shifted}
    centers = np.array([[ix * occupancy_cell_m, iy * occupancy_cell_m]
                        for ix, iy in cells], dtype=float)
    return {
        "match": prepos_path.stem.replace("_prepos", ""),
        "t0": t0,
        "tracksIn": len(by_track),
        "tracksKept": len(kept_tracks),
        "detections": int(len(raw)),
        "points": shifted,
        "cells": cells,
        "centers": centers,
    }


def aggregate_cells(clouds: list[dict], occupancy_cell_m: float,
                    min_match_support: int) -> tuple[np.ndarray, np.ndarray]:
    counts: Counter[tuple[int, int]] = Counter()
    for cloud in clouds:
        counts.update(cloud["cells"])
    kept = [(cell, count) for cell, count in counts.items()
            if count >= min_match_support]
    centers = np.array([[cell[0] * occupancy_cell_m,
                         cell[1] * occupancy_cell_m]
                        for cell, _count in kept], dtype=float)
    support = np.array([count for _cell, count in kept], dtype=float)
    return centers, support


def _weighted_quantile(values: np.ndarray, weights: np.ndarray,
                       quantile: float) -> float:
    order = np.argsort(values)
    v = values[order]
    w = weights[order]
    cumulative = np.cumsum(w) - 0.5 * w
    cumulative /= w.sum()
    return float(np.interp(quantile, cumulative, v))


def fit_similarity(cells: np.ndarray, support: np.ndarray,
                   field_size: tuple[float, float], buffer_m: float,
                   quantile_pct: float) -> dict:
    if len(cells) < 20:
        raise ValueError(f"insufficient supported occupancy cells: {len(cells)}")
    # Repeat evidence matters, but cap it so a common parking cell cannot dominate.
    weights = np.sqrt(np.minimum(support, 4.0))
    qlo = quantile_pct / 100.0
    qhi = 1.0 - qlo
    lo = np.array([_weighted_quantile(cells[:, k], weights, qlo)
                   for k in range(2)])
    hi = np.array([_weighted_quantile(cells[:, k], weights, qhi)
                   for k in range(2)])
    fl, fw = field_size
    target_lo = np.array([buffer_m, buffer_m])
    target_hi = np.array([fl - buffer_m, fw - buffer_m])
    axis_scale = (target_hi - target_lo) / (hi - lo)
    scale = float(axis_scale.mean())
    translation = (target_lo + target_hi) / 2.0 - scale * (lo + hi) / 2.0
    return {
        "lo": lo,
        "hi": hi,
        "axisScale": axis_scale,
        "scale": scale,
        "translation": translation,
        "axisScaleDisagreement": float(abs(axis_scale[0] - axis_scale[1])),
    }


def evaluate_clouds(clouds: list[dict], scale: float, translation: np.ndarray,
                    field_size: tuple[float, float], buffer_m: float,
                    occupancy_cell_m: float, quantile_pct: float) -> dict:
    fl, fw = field_size
    target_lo = np.array([buffer_m, buffer_m])
    target_hi = np.array([fl - buffer_m, fw - buffer_m])
    rows = []
    for cloud in clouds:
        p = _apply(cloud["points"], scale, translation)
        c = _apply(cloud["centers"], scale, translation)
        if not len(c):
            continue
        lo = np.percentile(c, quantile_pct, axis=0)
        hi = np.percentile(c, 100.0 - quantile_pct, axis=0)
        residual = np.array([lo[0] - target_lo[0], target_hi[0] - hi[0],
                             lo[1] - target_lo[1], target_hi[1] - hi[1]])
        inside_field = ((p[:, 0] >= 0) & (p[:, 0] <= fl)
                        & (p[:, 1] >= 0) & (p[:, 1] <= fw))
        rows.append({
            "match": cloud["match"],
            "tracksKept": cloud["tracksKept"],
            "detections": cloud["detections"],
            "boundaryMaeM": round(float(np.abs(residual).mean()), 4),
            "sideResidualM": np.round(residual, 4).tolist(),
            "insideFieldFrac": round(float(inside_field.mean()), 5),
        })
    return {
        "matches": rows,
        "meanBoundaryMaeM": round(float(np.mean([r["boundaryMaeM"] for r in rows])), 4),
        "meanInsideFieldFrac": round(float(np.mean([r["insideFieldFrac"] for r in rows])), 5),
    }


def render_overview(cells: np.ndarray, support: np.ndarray, fit: dict,
                    field_size: tuple[float, float], buffer_m: float,
                    convergence: list[dict], dest: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.image as mpimg
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    ref = load_field_ref()
    fl, fw = field_size
    image = mpimg.imread(str(C.REPO_ROOT / ref["image"]))
    r = ref["fieldRectPx"]
    crop = image[int(r["y0"]):int(r["y1"]), int(r["x0"]):int(r["x1"])]
    transformed = _apply(cells, fit["scale"], fit["translation"])

    fig, axes = plt.subplots(3, 1, figsize=(15, 16), dpi=120)
    for ax, points, title in (
        (axes[0], cells, "A. Multi-match occupancy after 0.54 m camera correction"),
        (axes[1], transformed, "B. Same occupancy after automatic event fit"),
    ):
        ax.imshow(crop, extent=[0, fl, 0, fw], origin="upper", alpha=0.48,
                  interpolation="bilinear")
        ax.scatter(points[:, 0], points[:, 1], c=support, s=8,
                   cmap="viridis", alpha=0.72, edgecolors="none")
        ax.add_patch(Rectangle(
            (buffer_m, buffer_m), fl - 2 * buffer_m, fw - 2 * buffer_m,
            fill=False, edgecolor="#22c55e", linewidth=2.0,
            linestyle="--", zorder=7))
        ax.set_xlim(-0.7, fl + 0.7)
        ax.set_ylim(-0.7, fw + 0.7)
        ax.set_aspect("equal")
        ax.set_title(title, color="white", fontsize=13)
        ax.set_xlabel("field x (m)", color="white")
        ax.set_ylabel("field y (m)", color="white")
        ax.tick_params(colors="white")

    ax = axes[2]
    n = np.array([row["trainingMatches"] for row in convergence])
    scale = np.array([row["scale"] for row in convergence])
    tx = np.array([row["translationM"][0] for row in convergence])
    ty = np.array([row["translationM"][1] for row in convergence])
    ax.plot(n, scale, "o-", color="#60a5fa", label="scale")
    ax.plot(n, tx, "o-", color="#f87171", label="translation x (m)")
    ax.plot(n, ty, "o-", color="#fbbf24", label="translation y (m)")
    ax.axhline(1.0, color="#94a3b8", linewidth=1, alpha=0.6)
    ax.set_title("C. Parameter stability as matches accumulate",
                 color="white", fontsize=13)
    ax.set_xlabel("training matches", color="white")
    ax.set_ylabel("parameter value", color="white")
    ax.tick_params(colors="white")
    ax.grid(color="#475569", alpha=0.35)
    leg = ax.legend()
    for text in leg.get_texts():
        text.set_color("white")
    ax.set_facecolor("#111827")

    txv, tyv = fit["translation"]
    fig.suptitle(
        f"{dest.stem.replace('_occupancy_fit', '')} automatic detection-occupancy fit\n"
        f"scale {fit['scale']:.4f}, translation ({txv:+.3f}, {tyv:+.3f}) m; "
        f"green = {buffer_m:.2f} m robot-center inset",
        color="white", fontsize=16, weight="bold")
    fig.patch.set_facecolor("#111827")
    fig.tight_layout(rect=(0, 0, 1, 0.95))
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, bbox_inches="tight", facecolor=fig.get_facecolor())
    plt.close(fig)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--event", default="2026mawor")
    ap.add_argument("--camera-stem", default="2026mawor")
    ap.add_argument("--shift-m", type=float, default=0.54)
    ap.add_argument("--buffer-m", type=float, default=0.42)
    ap.add_argument("--quantile-pct", type=float, default=0.5)
    ap.add_argument("--confidence", type=float, default=0.5)
    ap.add_argument("--margin-m", type=float, default=2.0)
    ap.add_argument("--frame-cell-m", type=float, default=0.20)
    ap.add_argument("--occupancy-cell-m", type=float, default=0.15)
    ap.add_argument("--min-match-support", type=int, default=2)
    ap.add_argument("--min-track-samples", type=int, default=12)
    ap.add_argument("--min-track-span-m", type=float, default=0.35)
    ap.add_argument("--match-span-s", type=float, default=C.MATCH_SPAN_S)
    # Defaults follow --event. They used to be hard-coded to 2026mawor, so fitting any
    # other event would have overwritten the report calib/2026mawor_route_correction.json
    # cites as its provenance.
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--report", type=Path, default=None)
    ap.add_argument("--camera-xy", default=None, metavar="X,Y",
                    help="camera ground point in the ROUTE frame, used as given. Needed "
                         "for a camera without AprilTags -- see the frame note below.")
    args = ap.parse_args(argv)

    ref = load_field_ref()
    field_size = tuple(float(v) for v in ref["fieldSizeM"])
    fl, fw = field_size
    args.out = args.out or C.STAGE2_DIR / f"{args.event}_occupancy_fit.png"
    args.report = args.report or C.STAGE2_DIR / f"{args.event}_occupancy_fit_report.json"

    # FRAME TRAP. camera_pose() answers in two different frames depending on the path it
    # takes: from >= 6 AprilTags it returns WPILib coordinates, which need the 180-degree
    # (fl - x, fw - y) turn into the route frame; from the homography alone it returns the
    # ROUTE frame already. Applying the turn unconditionally, as this used to, puts a
    # tagless camera on the opposite side of the field -- 34 m away for 2026mawor when its
    # tags were removed as a test -- and fits every point shifted the wrong way. So a
    # tagless camera must be given its route-frame point explicitly.
    if args.camera_xy:
        camera_xy = np.array([float(v) for v in args.camera_xy.split(",")])
        print(f"[occupancy_fit] camera ground point given: {camera_xy.round(4).tolist()} "
              f"(route frame)")
    else:
        _cal = json.loads((C.CALIB_DIR / f"{args.camera_stem}.json").read_text(encoding="utf-8"))
        if not (isinstance(_cal.get("aprilTags"), list) and len(_cal["aprilTags"]) >= 6):
            raise SystemExit(f"[occupancy_fit] {args.camera_stem} has no AprilTag pose, so "
                             f"camera_pose() would answer in the route frame and the WPILib "
                             f"conversion here would flip it. Pass --camera-xy X,Y instead.")
        camera_wp, _camera_xyz, _rotation = camera_pose(args.camera_stem)
        camera_xy = np.array([fl - camera_wp[0], fw - camera_wp[1]])

    prepos_paths = sorted(C.STAGE2_DIR.glob(f"{args.event}_qm*_prepos.json"),
                          key=_match_number)
    clouds = []
    skipped = []
    for prepos in prepos_paths:
        route = C.REPO_ROOT / "public" / "tracks" / prepos.name.replace(
            "_prepos", "")
        # The route supplies the match's start time in the video. Without it, t0 fell back
        # to 0 and the 166 s window landed on pre-match staging -- harmless for 2026mawor,
        # where every prepos had a route, but 10 of 42 2026necmp1 matches would have been
        # fitted on the wrong stretch of footage.
        if not route.exists():
            skipped.append(prepos.name.replace("_prepos.json", ""))
            continue
        clouds.append(load_match_cloud(
            prepos, route, camera_xy, field_size, args.shift_m,
            args.match_span_s, args.confidence, args.margin_m,
            args.frame_cell_m, args.occupancy_cell_m,
            args.min_track_samples, args.min_track_span_m))
    if skipped:
        print(f"[occupancy_fit] skipped {len(skipped)} match(es) with no published route "
              f"(no start time): {', '.join(skipped)}")

    cells, support = aggregate_cells(
        clouds, args.occupancy_cell_m, args.min_match_support)
    fit = fit_similarity(cells, support, field_size, args.buffer_m,
                         args.quantile_pct)

    convergence = []
    for n in range(3, len(clouds) + 1):
        c, s = aggregate_cells(clouds[:n], args.occupancy_cell_m,
                               min(args.min_match_support, n))
        f = fit_similarity(c, s, field_size, args.buffer_m,
                           args.quantile_pct)
        validation = evaluate_clouds(
            clouds[n:], f["scale"], f["translation"], field_size,
            args.buffer_m, args.occupancy_cell_m, args.quantile_pct) \
            if n < len(clouds) else None
        convergence.append({
            "trainingMatches": n,
            "scale": round(f["scale"], 7),
            "translationM": np.round(f["translation"], 7).tolist(),
            "axisScale": np.round(f["axisScale"], 7).tolist(),
            "heldOut": validation,
        })

    # Leave-one-match-out checks whether any single match controls the fit.
    loo = []
    for held_i, held in enumerate(clouds):
        training = [c for i, c in enumerate(clouds) if i != held_i]
        c, s = aggregate_cells(training, args.occupancy_cell_m,
                               args.min_match_support)
        f = fit_similarity(c, s, field_size, args.buffer_m,
                           args.quantile_pct)
        validation = evaluate_clouds(
            [held], f["scale"], f["translation"], field_size,
            args.buffer_m, args.occupancy_cell_m, args.quantile_pct)
        loo.append({
            "heldOut": held["match"],
            "scale": round(f["scale"], 7),
            "translationM": np.round(f["translation"], 7).tolist(),
            "evaluation": validation["matches"][0],
        })

    report = {
        "event": args.event,
        "source": "pre-solver projected detections",
        "parameters": {
            "cameraStem": args.camera_stem,
            "shiftM": args.shift_m,
            "bufferM": args.buffer_m,
            "quantilePct": args.quantile_pct,
            "confidence": args.confidence,
            "marginM": args.margin_m,
            "frameCellM": args.frame_cell_m,
            "occupancyCellM": args.occupancy_cell_m,
            "minMatchSupport": args.min_match_support,
            "minTrackSamples": args.min_track_samples,
            "minTrackSpanM": args.min_track_span_m,
        },
        "matches": [{k: v for k, v in c.items()
                     if k not in ("points", "cells", "centers")} for c in clouds],
        "supportedCells": int(len(cells)),
        "fit": {
            "scale": round(fit["scale"], 7),
            "translationM": np.round(fit["translation"], 7).tolist(),
            "supportLoM": np.round(fit["lo"], 4).tolist(),
            "supportHiM": np.round(fit["hi"], 4).tolist(),
            "axisScale": np.round(fit["axisScale"], 7).tolist(),
            "axisScaleDisagreement": round(fit["axisScaleDisagreement"], 7),
        },
        "convergence": convergence,
        "leaveOneOut": loo,
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    render_overview(cells, support, fit, field_size, args.buffer_m,
                    convergence, args.out)

    loo_mae = np.mean([r["evaluation"]["boundaryMaeM"] for r in loo])
    loo_inside = np.mean([r["evaluation"]["insideFieldFrac"] for r in loo])
    tx, ty = fit["translation"]
    print(f"[occupancy-fit] matches={len(clouds)} cells={len(cells)} "
          f"scale={fit['scale']:.5f} translation=({tx:+.3f},{ty:+.3f})")
    print(f"[occupancy-fit] leave-one-out boundary MAE={loo_mae:.3f} m "
          f"inside-field={loo_inside:.3%}")
    print(f"[occupancy-fit] -> {args.out}")
    print(f"[occupancy-fit] -> {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
