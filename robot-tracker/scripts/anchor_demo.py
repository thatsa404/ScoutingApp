"""Render an A/B route plot for the near-face versus footprint-center anchor.

This is deliberately a demonstration tool, not a production projection change.
The exported routes remain the detector bottom-center (near-face) positions.  The
experimental panel applies a nominal half-depth correction away from the camera
in the field plane so the visual effect can be reviewed without changing custody,
association, or the published route data.

The default display orientation is the app orientation: exported field metres are
drawn with the same image mapping as ``main.js``.  ``--flip-y`` is retained only
for reproducing older diagnostic images; it is not the orientation to compare with
the Routes tab.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from rtrack import config as C
from rtrack.calibrate import load_field_ref
from rtrack.camera_pose_demo import camera_pose
from rtrack.routes import BLUE, GREY, RED, draw_field, segments, smooth


def _colour(alliance: str | None) -> str:
    return {"red": RED, "blue": BLUE}.get(alliance, GREY)


def _routes(doc: dict) -> list[dict]:
    out = []
    for robot in doc.get("robots", []):
        samples = sorted(robot.get("samples", []), key=lambda s: s["t"])
        if len(samples) < 2:
            continue
        raw_xy = np.array([[float(s["x"]), float(s["y"])]
                           for s in samples], dtype=float)
        out.append({
            "team": str(robot.get("team", "?")),
            "alliance": robot.get("alliance"),
            "t": np.array([float(s["t"]) for s in samples]),
            "raw_xy": raw_xy,
            "xy": smooth(raw_xy),
        })
    return out


def _draw_routes(ax, routes: list[dict], shift_m: float, camera_side: str,
                 max_gap: float, field_width_m: float, flip_y: bool,
                 camera_xy: np.ndarray | None = None, scale: float = 1.0,
                 translation: np.ndarray | None = None) -> None:
    direction = 1.0 if camera_side == "low-y" else -1.0
    for route in routes:
        xy = route["xy"].copy()
        if camera_xy is None:
            # Compatibility fallback for old route bundles without a matching
            # calibration. New renders use the camera-to-point vector below.
            xy[:, 1] += direction * shift_m
        else:
            # camera_xy is expressed in the same rendered field coordinates as
            # the route plot.  This intentionally keeps panel A byte-for-byte
            # faithful to the exported route samples while making panel B's
            # direction agree with the camera marker shown on the plot.
            away = xy - camera_xy[None, :]
            norm = np.linalg.norm(away, axis=1, keepdims=True)
            unit = np.divide(away, norm, out=np.zeros_like(away), where=norm > 1e-9)
            xy += shift_m * unit
        xy *= scale
        if translation is not None:
            xy += translation[None, :]
        if flip_y:
            xy[:, 1] = field_width_m - xy[:, 1]
        c = _colour(route["alliance"])
        paths = segments(route["t"], xy, max_gap)
        for _ts, path in paths:
            ax.plot(path[:, 0], path[:, 1], color=c, linewidth=2.2, alpha=0.82)
        if not paths:
            continue
        path = paths[0][1]
        ax.scatter(path[0, 0], path[0, 1], s=24, color=c, edgecolors="white",
                   linewidths=0.5, zorder=4)
        ax.text(path[0, 0] + 0.10, path[0, 1] + 0.06, route["team"],
                color="white", fontsize=7, weight="bold", zorder=5,
                bbox={"facecolor": "black", "alpha": 0.45, "pad": 1.5,
                      "edgecolor": "none"})


def _fit_envelope_similarity(routes: list[dict], shift_m: float,
                             camera_xy: np.ndarray, field_length: float,
                             field_width: float, buffer_m: float,
                             quantile_pct: float) -> dict:
    """Fit one scale and translation from robust route support to a field inset."""
    corrected = []
    for route in routes:
        # Fit against the exported samples rather than the display smoothing.
        # Smoothing is only cosmetic and must not alter calibration parameters.
        xy = route.get("raw_xy", route["xy"]).copy()
        away = xy - camera_xy[None, :]
        norm = np.linalg.norm(away, axis=1, keepdims=True)
        unit = np.divide(away, norm, out=np.zeros_like(away), where=norm > 1e-9)
        corrected.append(xy + shift_m * unit)
    points = np.vstack(corrected)
    lo = np.percentile(points, quantile_pct, axis=0)
    hi = np.percentile(points, 100.0 - quantile_pct, axis=0)
    target_lo = np.array([buffer_m, buffer_m], dtype=float)
    target_hi = np.array([field_length - buffer_m,
                          field_width - buffer_m], dtype=float)
    axis_scales = (target_hi - target_lo) / (hi - lo)
    scale = float(np.mean(axis_scales))
    source_center = (lo + hi) / 2.0
    target_center = (target_lo + target_hi) / 2.0
    translation = target_center - scale * source_center
    return {
        "lo": lo,
        "hi": hi,
        "target_lo": target_lo,
        "target_hi": target_hi,
        "axis_scales": axis_scales,
        "scale": scale,
        "translation": translation,
    }


def render(doc: dict, dest: Path, shift_m: float, max_gap: float,
           camera_side: str | None = None, flip_y: bool = False,
           camera_stem: str | None = None,
           envelope_buffer_m: float | None = None,
           envelope_quantile_pct: float = 0.5,
           camera_to_scale: bool = True) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import matplotlib.image as mpimg

    ref = load_field_ref()
    camera_side = camera_side or doc.get("field", {}).get("cameraSide") or "unknown"
    routes = _routes(doc)
    field_length, field_width = ref["fieldSizeM"]
    camera_wp_xy = None
    camera_plot_xy = None
    if camera_stem:
        try:
            camera_wp_xy, _camera_xyz, _rotation = camera_pose(camera_stem)
            # The field illustration is mirrored relative to the WPILib pose
            # axes, matching camera_pose_demo.py.  This is the display position
            # to use for the marker and the away-from-camera correction.
            camera_plot_xy = np.array([
                field_length - camera_wp_xy[0],
                field_width - camera_wp_xy[1],
            ], dtype=float)
            if flip_y:
                camera_plot_xy[1] = field_width - camera_plot_xy[1]
        except Exception as e:
            print(f"[anchor-demo] camera pose unavailable ({type(e).__name__}): {e}")

    envelope_fit = None
    if envelope_buffer_m is not None:
        if camera_plot_xy is None:
            raise ValueError("envelope comparison requires --camera-stem")
        envelope_fit = _fit_envelope_similarity(
            routes, shift_m, camera_plot_xy, field_length, field_width,
            envelope_buffer_m, envelope_quantile_pct)

    def draw_demo_field(ax):
        crop = mpimg.imread(str(C.REPO_ROOT / ref["image"]))
        r = ref["fieldRectPx"]
        crop = crop[int(r["y0"]):int(r["y1"]), int(r["x0"]):int(r["x1"])]
        if flip_y:
            crop = np.flipud(crop)
        ax.imshow(crop, extent=[0, field_length, 0, field_width], origin="upper",
                  alpha=0.85, interpolation="bilinear")
        ax.set_xlim(0, field_length)
        upper = field_width
        if camera_to_scale and camera_plot_xy is not None and not flip_y:
            upper = max(upper, float(camera_plot_xy[1]) + 0.75)
        ax.set_ylim(0, upper)
        ax.set_aspect("equal")
        ax.set_xticks([])
        ax.set_yticks([])

    def draw_camera(ax):
        if camera_plot_xy is None:
            return
        if not camera_to_scale:
            beyond = max(0.0, float(camera_plot_xy[1] - field_width))
            ax.scatter([camera_plot_xy[0]], [field_width - 0.08], marker="v",
                       s=90, color="#dc2626", edgecolors="white",
                       linewidths=0.8, zorder=8)
            ax.text(camera_plot_xy[0], field_width - 0.24,
                    f"camera projection {beyond:.2f} m beyond this edge",
                    color="white", fontsize=8, ha="center", va="top", zorder=9,
                    bbox={"facecolor": "#991b1b", "alpha": 0.88, "pad": 3,
                          "edgecolor": "white"})
            return
        nearest = np.array([
            np.clip(camera_plot_xy[0], 0, field_length),
            np.clip(camera_plot_xy[1], 0, field_width),
        ])
        ax.plot([camera_plot_xy[0], nearest[0]],
                [camera_plot_xy[1], nearest[1]],
                "--", color="#dc2626", linewidth=2, alpha=0.85, zorder=7)
        for corner in ((0, 0), (field_length, 0),
                       (0, field_width), (field_length, field_width)):
            ax.plot([camera_plot_xy[0], corner[0]],
                    [camera_plot_xy[1], corner[1]],
                    color="#dc2626", linewidth=0.8, alpha=0.20, zorder=6)
        ax.scatter([camera_plot_xy[0]], [camera_plot_xy[1]], marker="*", s=360,
                   color="#dc2626", edgecolors="white", linewidths=1.4, zorder=8)
        ax.annotate(
            f"camera ground projection\n"
            f"render ({camera_plot_xy[0]:.2f}, {camera_plot_xy[1]:.2f}) m\n"
            f"WPILib ({camera_wp_xy[0]:.2f}, {camera_wp_xy[1]:.2f}) m",
            xy=camera_plot_xy, xytext=(14, -82), textcoords="offset points",
            color="white", fontsize=9, weight="bold", zorder=9,
            bbox={"facecolor": "#991b1b", "alpha": 0.88, "pad": 5,
                  "edgecolor": "white"})

    panels = [
        ("Original posted routes: near-face floor contact", 0.0, 1.0, None),
        (f"Camera correction: {shift_m:.3f} m away", shift_m, 1.0, None),
    ]
    if envelope_fit is not None:
        panels.append((
            f"Camera correction + robust field-envelope fit",
            shift_m, envelope_fit["scale"], envelope_fit["translation"],
        ))

    fig, axes = plt.subplots(1, len(panels), figsize=(10 * len(panels), 8),
                             dpi=150, sharex=True,
                             sharey=True)
    axes = np.atleast_1d(axes)
    for panel_i, (ax, panel) in enumerate(zip(axes, panels)):
        title, applied_shift, scale, translation = panel
        draw_demo_field(ax)
        draw_camera(ax)
        _draw_routes(ax, routes, applied_shift, camera_side, max_gap,
                     field_width, flip_y, camera_xy=camera_plot_xy,
                     scale=scale, translation=translation)
        if envelope_fit is not None and panel_i == len(panels) - 1:
            from matplotlib.patches import Rectangle
            b = float(envelope_buffer_m)
            ax.add_patch(Rectangle(
                (b, b), field_length - 2 * b, field_width - 2 * b,
                fill=False, edgecolor="#22c55e", linewidth=2.0,
                linestyle="--", zorder=7))
        ax.set_title(title, color="white", fontsize=13, pad=10)
        detail = ""
        if envelope_fit is not None and panel_i == len(panels) - 1:
            tx, ty = envelope_fit["translation"]
            detail = (f"  |  scale={envelope_fit['scale']:.4f}"
                      f"  translate=({tx:+.3f},{ty:+.3f}) m"
                      f"  buffer={envelope_buffer_m:.2f} m")
        ax.text(0.02, 0.02,
                (f"camera render=({camera_plot_xy[0]:.2f},{camera_plot_xy[1]:.2f})"
                 if camera_plot_xy is not None else "camera side: " + camera_side) +
                ("  |  camera-above view" if flip_y else "") +
                ("  |  away-from-camera correction" if applied_shift else "") +
                detail,
                transform=ax.transAxes, color="white", fontsize=9,
                bbox={"facecolor": "black", "alpha": 0.55, "pad": 4,
                      "edgecolor": "none"})
    fig.patch.set_facecolor("#111827")
    fig.suptitle(
        f"{doc.get('match', {}).get('key', 'match')} route-anchor A/B test\n"
        "Same exported route samples; camera correction and robust envelope comparison",
        color="white", fontsize=15, weight="bold")
    fig.tight_layout(rect=(0, 0, 1, 0.93))
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, facecolor=fig.get_facecolor(), bbox_inches="tight")
    plt.close(fig)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--routes", type=Path,
                    default=C.STAGE3_DIR / "2026mawor_qm15.json")
    ap.add_argument("--out", type=Path,
                    default=C.STAGE2_DIR / "2026mawor_qm15_anchor_ab.png")
    ap.add_argument("--shift-m", type=float, default=C.ROBOT_DEPTH_M / 2.0,
                    help="nominal footprint-center shift away from the camera")
    ap.add_argument("--camera-side", choices=("low-y", "high-y"),
                    help="physical camera side; overrides exported metadata")
    ap.add_argument("--camera-stem", default=None,
                    help="calibration stem used to derive the camera-to-point shift")
    ap.add_argument("--flip-y", action="store_true",
                    help="display the field with the low-y camera edge at the top")
    ap.add_argument("--envelope-buffer-m", type=float,
                    help="add a third panel fitting robust route support to this field inset")
    ap.add_argument("--envelope-quantile-pct", type=float, default=0.5,
                    help="percent trimmed from each route-envelope side (default: 0.5)")
    ap.add_argument("--field-closeup", action="store_true",
                    help="keep the field full-size and mark only the camera direction")
    ap.add_argument("--max-gap", type=float, default=1.0)
    args = ap.parse_args(argv)
    doc = json.loads(args.routes.read_text(encoding="utf-8"))
    render(doc, args.out, args.shift_m, args.max_gap, args.camera_side,
           args.flip_y, args.camera_stem, args.envelope_buffer_m,
           args.envelope_quantile_pct, not args.field_closeup)
    camera_side = args.camera_side or doc.get("field", {}).get("cameraSide")
    print(f"[anchor-demo] camera={camera_side} "
          f"shift={args.shift_m:.3f}m routes={len(doc.get('robots', []))}")
    print(f"[anchor-demo] -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
