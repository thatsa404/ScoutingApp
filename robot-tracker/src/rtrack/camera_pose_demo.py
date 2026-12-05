"""Render the calibrated camera's ground-plane projection beside the field.

The homography is converted back to a metric field-to-image homography and
decomposed with the calibrated lens focal length.  The resulting camera centre is
shown in field metres; it is expected to sit outside the field rectangle.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from . import config as C
from .autocal import load_layout
from .calibrate import load_field_ref
from .routes import draw_field


def _tag_camera_pose(tags: list[dict]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Fit camera pose and effective intrinsics from manually selected tag centres."""
    layout, _ = load_layout()
    usable = [t for t in tags
              if int(t.get("tagId", -1)) in layout
              and isinstance(t.get("video"), list) and len(t["video"]) == 2]
    if len(usable) < 6:
        raise ValueError(f"need at least 6 identified tags, got {len(usable)}")

    ids = [int(t["tagId"]) for t in usable]
    obj = np.array([[layout[i]["pose"]["translation"][k] for k in "xyz"]
                    for i in ids], dtype=float)
    img = np.array([t["video"] for t in usable], dtype=float)
    w, h = 1920.0, 1080.0

    from scipy.optimize import minimize

    def cost(p: np.ndarray) -> float:
        f, cx, cy = p
        if not (400.0 < f < 6000.0 and abs(cx - w / 2) < w / 3
                and abs(cy - h / 2) < h / 3):
            return 1e9
        K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=float)
        ok, rvec, tvec = cv2.solvePnP(
            obj, img, K, None, flags=cv2.SOLVEPNP_SQPNP)
        if not ok:
            return 1e9
        projected, _ = cv2.projectPoints(obj, rvec, tvec, K, None)
        return float(np.linalg.norm(projected.reshape(-1, 2) - img, axis=1).mean())

    best = None
    for f0 in range(500, 4001, 250):
        result = minimize(cost, [f0, w / 2, h / 2], method="Nelder-Mead",
                          options={"maxiter": 4000, "xatol": 0.1})
        if best is None or result.fun < best.fun:
            best = result
    f, cx, cy = [float(v) for v in best.x]
    K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=float)
    ok, rvec, tvec = cv2.solvePnP(obj, img, K, None, flags=cv2.SOLVEPNP_SQPNP)
    if not ok:
        raise ValueError("AprilTag pose solve failed")
    R, _ = cv2.Rodrigues(rvec)
    camera_xyz = (-R.T @ tvec).ravel()
    return camera_xyz[:2], camera_xyz, R


def camera_pose(stem: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (camera_center_xy, camera_center_xyz, rotation) in field metres."""
    cal = json.loads((C.CALIB_DIR / f"{stem}.json").read_text(encoding="utf-8"))
    tags = cal.get("aprilTags")
    if isinstance(tags, list) and len(tags) >= 6:
        return _tag_camera_pose(tags)

    ref = load_field_ref()
    r = ref["fieldRectPx"]
    ppm = float(ref["pxPerMeter"])
    H_video_to_fieldpx = np.asarray(cal["H_video_to_fieldpx"], dtype=float)
    # Field metres -> field-reference pixels.  The negative y scale is the
    # authoritative field_ref convention: image rows increase downward while
    # WPILib +y increases upward.
    A = np.array([[ppm, 0, r["x0"]],
                  [0, -ppm, r["y1"]],
                  [0, 0, 1]], dtype=float)
    H_field_to_video = np.linalg.inv(H_video_to_fieldpx) @ A

    lens = cal["lens"]
    f = float(lens["f"])
    K = np.array([[f, 0, float(lens["cx"])],
                  [0, f, float(lens["cy"])],
                  [0, 0, 1]], dtype=float)
    Hn = np.linalg.inv(K) @ H_field_to_video
    scale = (np.linalg.norm(Hn[:, 0]) + np.linalg.norm(Hn[:, 1])) / 2.0
    Hn /= scale

    # Hn is proportional to [r1 r2 t].  Orthonormalise the rotation and choose
    # the sign that puts the camera above the z=0 field plane.
    best = None
    for sign in (1.0, -1.0):
        M = Hn * sign
        raw = np.column_stack([M[:, 0], M[:, 1], np.cross(M[:, 0], M[:, 1])])
        U, _, Vt = np.linalg.svd(raw)
        R = U @ Vt
        t = M[:, 2]
        if np.linalg.det(R) < 0:
            R = -R
            t = -t
        Cxyz = -R.T @ t
        if best is None or Cxyz[2] > best[1][2]:
            best = (R, Cxyz, t)
    R, Cxyz, _t = best
    return Cxyz[:2], Cxyz, R


def render(stem: str, dest: Path) -> tuple[np.ndarray, np.ndarray]:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    ref = load_field_ref()
    cam_xy, cam_xyz, _R = camera_pose(stem)
    FL, FW = ref["fieldSizeM"]

    fig, ax = plt.subplots(figsize=(13, 10), dpi=150)
    draw_field(ax, ref)

    # The field illustration is mirrored relative to WPILib's metric axes. Keep
    # the camera in WPILib coordinates for the calculation, then mirror it into
    # the same display coordinates used by the rendered field.
    camera_xy = np.array([FL - cam_xy[0], FW - cam_xy[1]])
    ax.set_ylim(-0.25, max(FW + 0.25, float(camera_xy[1]) + 0.7))

    # The nearest point on the field boundary and rays to the field corners make
    # the camera-side geometry visible even though the optical centre is outside
    # the field rectangle.
    near_boundary = np.array([np.clip(camera_xy[0], 0, FL), FW])
    ax.plot([camera_xy[0], near_boundary[0]], [camera_xy[1], near_boundary[1]],
            "--", color="#dc2626", linewidth=2, alpha=0.8)
    for corner in ((0, FW), (FL, FW), (0, 0), (FL, 0)):
        ax.plot([camera_xy[0], corner[0]], [camera_xy[1], corner[1]],
                color="#dc2626", linewidth=0.8, alpha=0.22)
    ax.scatter([camera_xy[0]], [camera_xy[1]], marker="*", s=360, color="#dc2626",
               edgecolors="white", linewidths=1.4, zorder=8)
    ax.annotate(
        f"camera ground projection in render\n"
        f"({camera_xy[0]:.2f}, {camera_xy[1]:.2f}) m\n"
        f"WPILib ({cam_xy[0]:.2f}, {cam_xy[1]:.2f}) m",
        xy=camera_xy, xytext=(14, -82), textcoords="offset points", color="white",
        fontsize=10, weight="bold", zorder=9,
        bbox={"facecolor": "#991b1b", "alpha": 0.88, "pad": 5,
              "edgecolor": "white"})
    ax.set_title(f"{stem}: AprilTag camera ground-plane projection", fontsize=15)
    ax.text(0.02, 0.02,
            "Display coordinates mirror the WPILib field axes to match the illustration\n"
            "camera pose fitted from the identified AprilTag centres",
            transform=ax.transAxes, color="white", fontsize=10,
            bbox={"facecolor": "#111827", "alpha": 0.72, "pad": 4,
                  "edgecolor": "none"})
    fig.tight_layout()
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, bbox_inches="tight")
    plt.close(fig)
    return camera_xy, cam_xyz


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("stem", nargs="?", default="2026mawor")
    ap.add_argument("--out", type=Path,
                    default=C.STAGE2_DIR / "2026mawor_camera_projection.png")
    args = ap.parse_args(argv)
    xy, xyz = render(args.stem, args.out)
    print(f"[camera-pose] ground projection ({xy[0]:.3f}, {xy[1]:.3f}) m; "
          f"height {xyz[2]:.3f} m")
    print(f"[camera-pose] -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
