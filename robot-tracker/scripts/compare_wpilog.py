"""Compare a published rtrack route for our robot against the robot's own pose log.

    python scripts/compare_wpilog.py data/wpilog/DCMP/*necmp1_q*.wpilog [--team 1768]
        [--event 2026necmp1] [--tracks ../public/tracks] [--plot out/wpilog_cmp]

Ground truth is /RealOutputs/Odometry/Robot (the robot's fused odometry+vision
pose). The log is in WPILib blue-origin metres; the tracks are in the app's field
frame, which is that rotated 180 deg (red wall at x=0, matching the field
illustration). The tracks are the reference: load_log() rotates the log pose into
the track frame, never the other way round. Match t=0 is the first rising edge of
DriverStation/Enabled while Autonomous is true, which is the same instant the
track's t=0 denotes (FMS auto start).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from rtrack.wpilog import WpiLog  # noqa: E402

STATIONS = {1: ("red", 1), 2: ("red", 2), 3: ("red", 3), 4: ("blue", 1), 5: ("blue", 2), 6: ("blue", 3)}
POSE = "/RealOutputs/Odometry/Robot"
FIELD_M = (16.541, 8.069)  # 2026 field; same sizeM the track files carry


def to_track_frame(pose):
    """WPILib blue-origin (t, x, y, theta) rows -> the track/app field frame.

    A 180 deg rotation about the field centre: (x, y, th) -> (L-x, W-y, th+pi).
    Applied in place and returned.
    """
    pose[:, 1] = FIELD_M[0] - pose[:, 1]
    pose[:, 2] = FIELD_M[1] - pose[:, 2]
    pose[:, 3] = np.arctan2(np.sin(pose[:, 3] + np.pi), np.cos(pose[:, 3] + np.pi))
    return pose


def last(series):
    return series[-1][1] if series else None


def match_start(log: WpiLog) -> float:
    en = log.series("/DriverStation/Enabled")
    au = log.series("/DriverStation/Autonomous")

    def at(series, t):
        v = None
        for ts, x in series:
            if ts > t:
                break
            v = x
        return v

    prev = False
    for t, v in en:
        if v and not prev and at(au, t):
            return t
        prev = v
    raise ValueError("no auto enable edge")


def load_log(path: Path):
    log = WpiLog(path)
    ds = lambda k: last(log.series("/DriverStation/" + k))  # noqa: E731
    t0 = match_start(log)
    pose = to_track_frame(np.array([(t - t0, *v[:3]) for t, v in log.series(POSE)]))
    return {
        "matchNumber": ds("MatchNumber"), "matchType": ds("MatchType"),
        "station": STATIONS.get(ds("AllianceStation")), "t0": t0, "pose": pose,
    }


def interp_pose(pose, t):
    return np.interp(t, pose[:, 0], pose[:, 1]), np.interp(t, pose[:, 0], pose[:, 2])


def errors(track, pose, dt=0.0):
    t = track[:, 0] + dt
    ok = (t >= pose[0, 0]) & (t <= pose[-1, 0])
    lx, ly = interp_pose(pose, t[ok])
    return track[ok, 0], np.hypot(track[ok, 1] - lx, track[ok, 2] - ly), track[ok, 1] - lx, track[ok, 2] - ly


def stats(e):
    if len(e) == 0:
        return "n=0"
    return (f"n={len(e):4d} mean={e.mean():.2f} med={np.median(e):.2f} "
            f"p90={np.percentile(e, 90):.2f} max={e.max():.2f} m")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("logs", nargs="+")
    ap.add_argument("--team", default="1768")
    ap.add_argument("--event", default="2026necmp1")
    ap.add_argument("--tracks", default=str(Path(__file__).resolve().parents[2] / "public" / "tracks"))
    ap.add_argument("--plot", default=None, help="directory for per-match PNGs")
    a = ap.parse_args()

    summary = []
    for lp in map(Path, a.logs):
        L = load_log(lp)
        if L["matchType"] != 2:  # 2 = qualification
            print(f"skip {lp.name}: matchType {L['matchType']}")
            continue
        key = f"{a.event}_qm{L['matchNumber']}"
        tp = Path(a.tracks) / f"{key}.json"
        if not tp.exists():
            print(f"skip {lp.name}: no track {tp.name}")
            continue
        T = json.loads(tp.read_text())
        robot = next((r for r in T["robots"] if r["team"] == a.team), None)
        if robot is None:
            print(f"skip {key}: team {a.team} not in track")
            continue
        auto_end = T.get("phases", {}).get("autoEndT", 20.0)
        # Once rtrack.logtracks has run, `samples` IS the log; what the video saw is kept
        # as `videoSamples`, and that is what this compares.
        tr = np.array([(s["t"], s["x"], s["y"]) for s in robot.get("videoSamples") or robot["samples"]])
        print(f"\n=== {key}  log station {L['station']}  track {robot['alliance']}{robot['station']}  "
              f"custody {robot.get('custody')}  samples {len(tr)}")

        # Best constant time offset (track clock vs robot clock), searched over auto+teleop.
        offs = np.arange(-3.0, 3.01, 0.05)
        med = [np.median(errors(tr, L["pose"], d)[1]) for d in offs]
        best = float(offs[int(np.argmin(med))])

        row = {"key": key, "bestOffset": best}
        for label, dt in (("as published", 0.0), (f"offset {best:+.2f}s", best)):
            t, e, ex, ey = errors(tr, L["pose"], dt)
            auto = (t >= 0) & (t <= auto_end)
            tele = t > auto_end
            pre = t < 0
            print(f"  [{label}]")
            print(f"    pre-match {stats(e[pre])}")
            print(f"    auto      {stats(e[auto])}  bias dx={ex[auto].mean():+.2f} dy={ey[auto].mean():+.2f}" if auto.any() else "    auto      n=0")
            print(f"    teleop    {stats(e[tele])}")
            row[label.split()[0]] = {"auto_med": float(np.median(e[auto])) if auto.any() else None,
                                     "tele_med": float(np.median(e[tele])) if tele.any() else None}
        # Auto coverage: how much of auto the track actually holds 1768.
        ta = tr[(tr[:, 0] >= 0) & (tr[:, 0] <= auto_end), 0]
        print(f"  auto coverage: {len(ta)} samples ~ {len(ta) / (auto_end * T['sampling']['outputHz']):.0%} of {auto_end:.0f}s")
        summary.append(row)

        if a.plot:
            plot(Path(a.plot), key, tr, L["pose"], auto_end, T, best)

    print("\nsummary:", json.dumps(summary, indent=1))


def plot(outdir: Path, key, tr, pose, auto_end, T, dt=0.0):
    tr = tr.copy(); tr[:, 0] += dt  # put the track on the robot clock
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    outdir.mkdir(parents=True, exist_ok=True)
    fx, fy = T["field"]["sizeM"]
    img_path = Path(__file__).resolve().parents[2] / "public" / T["field"]["imageRef"]
    fig, axes = plt.subplots(1, 2, figsize=(18, 5.5))
    for ax, (lo, hi, title) in zip(axes, ((-1, auto_end, "auto"), (auto_end, 1e9, "teleop"))):
        if img_path.exists():
            im = plt.imread(img_path)
            r = T["field"]["fieldRectPx"]
            h, w = im.shape[:2]
            ppm = T["field"]["pxPerMeter"]
            ax.imshow(im, extent=(-r["x0"] / ppm, (w - r["x0"]) / ppm, -(h - r["y1"]) / ppm, r["y1"] / ppm), alpha=0.45)
        p = pose[(pose[:, 0] >= lo) & (pose[:, 0] <= hi)]
        t = tr[(tr[:, 0] >= lo) & (tr[:, 0] <= hi)]
        ax.plot(p[:, 1], p[:, 2], "-", color="tab:green", lw=1.5, label="robot log")
        ax.scatter(t[:, 1], t[:, 2], c=t[:, 0], cmap="plasma", s=9, label="video track", zorder=3)
        if len(t):
            lx, ly = interp_pose(pose, t[:, 0])
            for i in range(0, len(t), 3):
                ax.plot([t[i, 1], lx[i]], [t[i, 2], ly[i]], "-", color="0.4", lw=0.5)
        ax.set_xlim(0, fx); ax.set_ylim(0, fy); ax.set_aspect("equal")
        ax.set_title(f"{key} {title}  (track shifted {dt:+.2f}s)"); ax.legend(loc="lower right", fontsize=8)
    fig.tight_layout()
    fig.savefig(outdir / f"{key}.png", dpi=110)
    plt.close(fig)


if __name__ == "__main__":
    main()
