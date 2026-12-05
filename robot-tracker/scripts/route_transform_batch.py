"""Evaluate one fixed route-position transform across an event's published matches.

This is a diagnostic, not a production export step.  It applies the camera-aware
near-face correction followed by one fixed similarity transform, draws the same
buffered field boundary on every match, and records before/after envelope metrics.
No parameter is fitted per match.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import numpy as np

from rtrack import config as C
from anchor_demo import _colour
from rtrack.calibrate import load_field_ref
from rtrack.camera_pose_demo import camera_pose
from rtrack.routes import segments, smooth


def _match_number(path: Path) -> int:
    m = re.search(r"_qm(\d+)$", path.stem)
    return int(m.group(1)) if m else 10**9


def _transform(points: np.ndarray, camera_xy: np.ndarray, shift_m: float,
               scale: float = 1.0,
               translation: np.ndarray | None = None) -> np.ndarray:
    away = points - camera_xy[None, :]
    norm = np.linalg.norm(away, axis=1, keepdims=True)
    unit = np.divide(away, norm, out=np.zeros_like(away), where=norm > 1e-9)
    out = (points + shift_m * unit) * scale
    if translation is not None:
        out += translation[None, :]
    return out


def _weighted_quantile(values: np.ndarray, weights: np.ndarray,
                       quantiles: tuple[float, ...]) -> np.ndarray:
    order = np.argsort(values)
    values = values[order]
    weights = weights[order]
    cumulative = np.cumsum(weights) - 0.5 * weights
    cumulative /= weights.sum()
    return np.interp(np.asarray(quantiles), cumulative, values)


def _balanced_support(robots: list[dict], camera_xy: np.ndarray, shift_m: float,
                      scale: float, translation: np.ndarray,
                      quantile_pct: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    points, weights = [], []
    for robot in robots:
        p = np.array([[float(s["x"]), float(s["y"])]
                      for s in robot.get("samples", [])], dtype=float)
        if not len(p):
            continue
        q = _transform(p, camera_xy, shift_m, scale, translation)
        points.append(q)
        weights.append(np.full(len(q), 1.0 / len(q)))
    p = np.vstack(points)
    w = np.concatenate(weights)
    qlo = quantile_pct / 100.0
    qhi = 1.0 - qlo
    lo = np.array([_weighted_quantile(p[:, k], w, (qlo,))[0]
                   for k in range(2)])
    hi = np.array([_weighted_quantile(p[:, k], w, (qhi,))[0]
                   for k in range(2)])
    return p, lo, hi


def evaluate(doc: dict, camera_xy: np.ndarray, shift_m: float, scale: float,
             translation: np.ndarray, buffer_m: float,
             quantile_pct: float) -> dict:
    fl, fw = [float(v) for v in doc["field"]["sizeM"]]
    target_lo = np.array([buffer_m, buffer_m])
    target_hi = np.array([fl - buffer_m, fw - buffer_m])
    identity_translation = np.zeros(2)
    shifted, shifted_lo, shifted_hi = _balanced_support(
        doc["robots"], camera_xy, shift_m, 1.0, identity_translation,
        quantile_pct)
    final, final_lo, final_hi = _balanced_support(
        doc["robots"], camera_xy, shift_m, scale, translation, quantile_pct)

    def summary(points: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> dict:
        residual = np.array([
            lo[0] - target_lo[0], target_hi[0] - hi[0],
            lo[1] - target_lo[1], target_hi[1] - hi[1],
        ])
        inside_field = ((points[:, 0] >= 0) & (points[:, 0] <= fl)
                        & (points[:, 1] >= 0) & (points[:, 1] <= fw))
        inside_buffer = ((points[:, 0] >= target_lo[0])
                         & (points[:, 0] <= target_hi[0])
                         & (points[:, 1] >= target_lo[1])
                         & (points[:, 1] <= target_hi[1]))
        return {
            "supportLo": np.round(lo, 4).tolist(),
            "supportHi": np.round(hi, 4).tolist(),
            "sideResidualM": np.round(residual, 4).tolist(),
            "boundaryMaeM": round(float(np.abs(residual).mean()), 4),
            "insideFieldFrac": round(float(inside_field.mean()), 5),
            "insideBufferFrac": round(float(inside_buffer.mean()), 5),
        }

    return {
        "match": doc.get("match", {}).get("key"),
        "teams": len(doc.get("robots", [])),
        "samples": int(len(final)),
        "shiftOnly": summary(shifted, shifted_lo, shifted_hi),
        "fixedTransform": summary(final, final_lo, final_hi),
    }


def render(matches: list[tuple[Path, dict]], results: list[dict], dest: Path,
           camera_xy: np.ndarray, shift_m: float, scale: float,
           translation: np.ndarray, buffer_m: float, columns: int = 3) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.image as mpimg
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    ref = load_field_ref()
    fl, fw = [float(v) for v in ref["fieldSizeM"]]
    image = mpimg.imread(str(C.REPO_ROOT / ref["image"]))
    r = ref["fieldRectPx"]
    crop = image[int(r["y0"]):int(r["y1"]), int(r["x0"]):int(r["x1"])]

    rows = int(np.ceil(len(matches) / columns))
    fig, axes = plt.subplots(rows, columns, figsize=(6 * columns, 3.4 * rows),
                             dpi=110)
    axes = np.atleast_1d(axes).ravel()
    result_of = {r["match"]: r for r in results}
    for ax, (_path, doc) in zip(axes, matches):
        ax.imshow(crop, extent=[0, fl, 0, fw], origin="upper", alpha=0.85,
                  interpolation="bilinear")
        ax.add_patch(Rectangle(
            (buffer_m, buffer_m), fl - 2 * buffer_m, fw - 2 * buffer_m,
            fill=False, edgecolor="#22c55e", linewidth=1.8,
            linestyle="--", zorder=7))
        for robot in doc.get("robots", []):
            samples = sorted(robot.get("samples", []), key=lambda s: s["t"])
            if len(samples) < 2:
                continue
            t = np.array([float(s["t"]) for s in samples])
            p = smooth(np.array([[float(s["x"]), float(s["y"])]
                                 for s in samples], dtype=float))
            q = _transform(p, camera_xy, shift_m, scale, translation)
            for _ts, path in segments(t, q, 1.0):
                ax.plot(path[:, 0], path[:, 1], color=_colour(robot.get("alliance")),
                        linewidth=1.15, alpha=0.78)
        key = doc.get("match", {}).get("key", _path.stem)
        metrics = result_of[key]["fixedTransform"]
        ax.set_title(
            f"{key.replace('2026mawor_', '')}  "
            f"inside field {100 * metrics['insideFieldFrac']:.1f}%  "
            f"boundary MAE {metrics['boundaryMaeM']:.2f} m",
            fontsize=10, color="white", pad=5)
        ax.set_xlim(0, fl)
        ax.set_ylim(0, fw)
        ax.set_aspect("equal")
        ax.set_xticks([])
        ax.set_yticks([])
    for ax in axes[len(matches):]:
        ax.axis("off")
    tx, ty = translation
    fig.suptitle(
        "2026mawor fixed QM15-derived route transform\n"
        f"{shift_m:.2f} m away from camera, scale {scale:.4f}, "
        f"translation ({tx:+.3f}, {ty:+.3f}) m; green = {buffer_m:.2f} m inset",
        fontsize=15, weight="bold", color="white")
    fig.patch.set_facecolor("#111827")
    fig.tight_layout(rect=(0, 0, 1, 0.95))
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, bbox_inches="tight", facecolor="#111827")
    plt.close(fig)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--event", default="2026mawor")
    ap.add_argument("--routes-dir", type=Path, default=C.REPO_ROOT / "public" / "tracks")
    ap.add_argument("--camera-stem", default="2026mawor")
    ap.add_argument("--shift-m", type=float, default=0.54)
    ap.add_argument("--scale", type=float, default=1.046033129315937)
    ap.add_argument("--tx", type=float, default=-0.50174795)
    ap.add_argument("--ty", type=float, default=-0.12748968)
    ap.add_argument("--buffer-m", type=float, default=0.42)
    ap.add_argument("--quantile-pct", type=float, default=0.5)
    ap.add_argument("--out", type=Path,
                    default=C.STAGE2_DIR / "2026mawor_fixed_transform_matches.png")
    ap.add_argument("--report", type=Path,
                    default=C.STAGE2_DIR / "2026mawor_fixed_transform_report.json")
    args = ap.parse_args(argv)

    paths = sorted(args.routes_dir.glob(f"{args.event}_qm*.json"),
                   key=_match_number)
    matches = [(p, json.loads(p.read_text(encoding="utf-8"))) for p in paths]
    if not matches:
        raise SystemExit(f"no {args.event}_qm*.json routes in {args.routes_dir}")

    ref = load_field_ref()
    fl, fw = [float(v) for v in ref["fieldSizeM"]]
    camera_wp_xy, _camera_xyz, _rotation = camera_pose(args.camera_stem)
    camera_xy = np.array([fl - camera_wp_xy[0], fw - camera_wp_xy[1]])
    translation = np.array([args.tx, args.ty], dtype=float)
    results = [evaluate(doc, camera_xy, args.shift_m, args.scale, translation,
                        args.buffer_m, args.quantile_pct)
               for _path, doc in matches]
    report = {
        "event": args.event,
        "sourceTransformMatch": "2026mawor_qm15",
        "transform": {
            "cameraStem": args.camera_stem,
            "shiftM": args.shift_m,
            "scale": args.scale,
            "translationM": translation.tolist(),
            "bufferM": args.buffer_m,
            "quantilePct": args.quantile_pct,
        },
        "matches": results,
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    render(matches, results, args.out, camera_xy, args.shift_m, args.scale,
           translation, args.buffer_m)
    before = np.mean([r["shiftOnly"]["boundaryMaeM"] for r in results])
    after = np.mean([r["fixedTransform"]["boundaryMaeM"] for r in results])
    inside = np.mean([r["fixedTransform"]["insideFieldFrac"] for r in results])
    print(f"[route-transform] matches={len(results)} boundary MAE "
          f"{before:.3f}->{after:.3f} m; mean inside field={inside:.3%}")
    print(f"[route-transform] -> {args.out}")
    print(f"[route-transform] -> {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
