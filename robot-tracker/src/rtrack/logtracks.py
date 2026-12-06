"""Our robot's own pose logs (AdvantageKit .wpilog) as routes, and as the clock check
for every route the video pipeline publishes.

    uv run -m rtrack.logtracks scan                # data/wpilog/**  ->  out/wpilog/<key>.json
    uv run -m rtrack.logtracks publish [--event 2026necmp1] [--dry-run]

WHAT A LOG GIVES US. 1768 logs `/RealOutputs/Odometry/Robot` (fused odometry + three
AprilTag cameras) at ~35 Hz, and the DriverStation enable edge that IS auto start.
Measured against the curated video routes on ten matches: ~0.2 m median agreement once
the clocks agree. So where a log exists it is better than the video on both axes that
matter -- position and time -- and `publish` uses it for both:

1. TIME. The video route of 1768 is fitted to the log (`fit_offset`) and the WHOLE
   match file is shifted by the result, so every robot in it inherits the log's clock.
   This is the only place the pipeline's auto start is measured against ground truth.
2. POSITION. 1768's samples are replaced by the log's, resampled to the file's output
   rate. The video samples stay on the robot as `videoSamples` so the two can still be
   compared (scripts/compare_wpilog.py reads them).

Where only the log exists, `publish` writes a route file holding just 1768.

THE POSE IS CORRECTED, NOT RAW. The fused pose drifts when the wheels slip (driving into
a wall: up to ~0.5 m past it, sometimes metres) until vision pulls it back.
`anchor_to_vision` re-anchors it to the log's own accepted tag fixes on both sides of
each slip, keeps the centre half a robot inside the walls, and turns poses that are
plainly off the field, or that jump (resets), into gaps rather than routes.

FRAME. Logs are WPILib blue-origin. Routes are in the app's field frame -- the same
metres rotated 180 deg (red wall at x=0), matching public/field/2026-field.png. The
routes are the reference; logs are rotated into them (`to_track_frame`), never the
other way round.

IDEMPOTENT. A file records what was done to it in `timing` and `robots[].source`, so
`publish` can run after every export, and export.build calls `overlay` itself.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from . import config as C

TEAM = "1768"
LOG_DIR = C.DATA_DIR / "wpilog"
CACHE_DIR = C.OUT_DIR / "wpilog"
TRACKS_DIR = C.REPO_ROOT / "public" / "tracks"
POSE = "/RealOutputs/Odometry/Robot"
VISION = "/RealOutputs/Vision/Summary/RobotPosesAccepted"   # all cameras, Pose3d[]
CACHE_VERSION = 3           # 2: pose anchored to vision + wall clamp; 3: vision latency
FIELD_M = (16.541, 8.069)   # calib/field_ref_2026.json fieldSizeM; what every route carries

# FMS event codes that are not "2026" + lowercase on TBA. BattleCry at WPI ran as
# MAWOR1 (May) and MAWOR2 (June) in FMS; TBA lists them as 2026bc / 2026bc2.
EVENT_ALIASES = {"MAWOR1": "2026bc", "MAWOR2": "2026bc2"}
STATIONS = {1: ("red", 1), 2: ("red", 2), 3: ("red", 3),
            4: ("blue", 1), 5: ("blue", 2), 6: ("blue", 3)}
MT_QUAL, MT_ELIM = 2, 3

OUTPUT_HZ = 5.0
PAD_S = 5.0                 # same window export.py keeps: [-PAD, MATCH_SPAN + PAD]
LOG_GAP_S = 0.25            # log dropout this long is drawn as a break
RESET_JUMP_M = 0.5          # pose reset at auto start (auto routine sets its start pose)

# Vision anchoring (`anchor_to_vision`). The fused pose drifts when the wheels slip --
# most visibly when 1768 drives into a wall, where odometry keeps counting and the route
# runs up to ~0.5 m (occasionally metres) past it until the next tag fix pulls it back.
# The accepted vision fixes never do. Offline we can see fixes on BOTH sides of a slip,
# so the residual (vision - fused) is smoothed per bin and interpolated across the match.
ANCHOR_BIN_S = 0.5
# A fix is logged when it arrives, ~0.1 s after the frame it came from (measured: the
# fixes agree best with the fused pose 0.08-0.1 s earlier). Without this the correction
# drags the route ~0.1 s behind the robot, and the clock fit then "corrects" for it.
VISION_LATENCY_S = 0.1
ANCHOR_MIN_FIXES = 3
ANCHOR_MAX_SPREAD_M = 0.25  # median abs deviation inside a bin; noisier bins are skipped
# Last resort: a robot centre cannot be closer to a wall than half the robot. 0.35 m is
# under half of any legal 2026 robot with bumpers, so it only ever removes impossibility.
WALL_INSET_M = 0.35
# ...but only for small overshoots. A pose further out than this is not "the robot
# against the wall", it is the robot's localisation being wrong (week-0 logs especially),
# and clamping would draw it as a convincing wall-hugging route. Those stretches, and
# any single log step longer than POSE_JUMP_M (a pose reset; at ~35 Hz a robot covers
# ~0.15 m per step, and ordinary vision corrections are ~0.2 m), become gaps instead.
CLAMP_MAX_M = 0.5
POSE_JUMP_M = 0.75

# Offset fit: track t + offset = robot-clock t. Searched over +-OFFSET_RANGE_S.
# Wide on purpose: 2026mawor_qm30's video clock was 22.5 s late (motion detection took
# teleop for auto start), and only a search this wide finds it -- at 0.17 m median.
OFFSET_RANGE_S = 30.0
OFFSET_STEP_S = 0.1
FIT_MIN_SAMPLES = 40
FIT_MAX_MEDIAN_M = 0.75     # worse than this, the video "1768" is not trusted as 1768
APPLY_MIN_S = 0.05          # a re-run measures ~0; do not nudge files by noise


# ---- reading logs --------------------------------------------------------------------

def to_track_frame(x, y, th=None):
    L, W = FIELD_M
    x, y = L - np.asarray(x, float), W - np.asarray(y, float)
    if th is None:
        return x, y
    th = np.asarray(th, float) + math.pi
    return x, y, np.arctan2(np.sin(th), np.cos(th))


def _at(series, t):
    v = None
    for ts, x in series:
        if ts > t:
            break
        v = x
    return v


def auto_start(log) -> float | None:
    """Robot-clock seconds of the first enable while Autonomous (= FMS auto start)."""
    en = log.series("/DriverStation/Enabled")
    au = log.series("/DriverStation/Autonomous")
    prev = False
    for t, v in en:
        if v and not prev and _at(au, t):
            return t
        prev = v
    return None


def match_key(event_name: str, match_type: int, number: int) -> str | None:
    """TBA key for an FMS (event, type, number); None for practice/test."""
    if not event_name:
        return None
    ev = EVENT_ALIASES.get(event_name.upper(), f"{C.YEAR}{event_name.lower()}")
    if match_type == MT_QUAL:
        return f"{ev}_qm{number}"
    if match_type == MT_ELIM:   # double elimination: 13 upper/lower rounds, then finals
        return f"{ev}_sf{number}m1" if number <= 13 else f"{ev}_f1m{number - 13}"
    return None


def read_log(path: Path) -> dict | None:
    """Identity + match-relative pose (track frame) from one .wpilog, or None."""
    from .wpilog import WpiLog
    log = WpiLog(path)
    ds = lambda k: (log.series("/DriverStation/" + k) or [(0, None)])[-1][1]  # noqa: E731
    key = match_key(ds("EventName"), ds("MatchType"), ds("MatchNumber"))
    if key is None or POSE not in log.entries:
        return None
    t0 = auto_start(log)
    if t0 is None:
        return None
    raw = np.array([(t - t0, *v[:3]) for t, v in log.series(POSE)])
    raw = raw[(raw[:, 0] >= -PAD_S - 1) & (raw[:, 0] <= C.MATCH_SPAN_S + PAD_S + 1)]
    # A pose reset at auto start (the routine seeding its starting pose) teleports the
    # pre-match pose; everything before the last such jump is not where the robot was.
    pre = np.where((raw[:, 0] <= 1.0))[0]
    if len(pre) > 1:
        step = np.hypot(np.diff(raw[pre, 1]), np.diff(raw[pre, 2]))
        jumps = np.where(step > RESET_JUMP_M)[0]
        if len(jumps):
            raw = raw[pre[jumps[-1] + 1]:]
    x, y, th = to_track_frame(raw[:, 1], raw[:, 2], raw[:, 3])
    fixes = [(t - t0 - VISION_LATENCY_S, *to_track_frame(p[0], p[1]))
             for t, arr in log.series(VISION) if isinstance(arr, list) for p in arr]
    x, y, anchor = anchor_to_vision(raw[:, 0], x, y, fixes)
    alliance, station = STATIONS.get(ds("AllianceStation"), (None, None))
    hz = (len(raw) - 1) / max(raw[-1, 0] - raw[0, 0], 1e-6) if len(raw) > 1 else 0.0
    return {"version": CACHE_VERSION, "key": key, "team": TEAM, "file": path.name,
            "folder": path.parent.name, "eventName": ds("EventName"),
            "replay": ds("ReplayNumber"), "alliance": alliance, "station": station,
            "autoStartLogSec": round(t0, 4), "nativeHz": round(hz, 1), "anchor": anchor,
            "pose": [[round(float(a), 4), round(float(b), 4), round(float(c), 4),
                      round(float(d), 4)] for a, b, c, d in zip(raw[:, 0], x, y, th)]}


def scan(force: bool = False) -> list[dict]:
    """Cache every identifiable log under out/wpilog/<matchKey>.json."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    done = []
    by_src = {json.dumps(c.get("_src"), sort_keys=True): c for c in _cached()}
    for p in sorted(LOG_DIR.rglob("*.wpilog")):
        stamp = {"src": p.relative_to(LOG_DIR).as_posix(), "size": p.stat().st_size}
        hit = by_src.get(json.dumps(stamp, sort_keys=True))
        if hit and not force:
            done.append(hit)
            continue
        try:
            d = read_log(p)
        except Exception as e:
            print(f"[logtracks] {p.name}: unreadable ({type(e).__name__}: {e})")
            continue
        if d is None:
            print(f"[logtracks] {p.name}: practice/test or no pose -- skipped")
            continue
        d["_src"] = stamp
        out = CACHE_DIR / f"{d['key']}.json"
        if out.exists():   # a replay: keep the later one
            old = json.loads(out.read_text(encoding="utf-8"))
            if (old.get("replay") or 0) > (d.get("replay") or 0):
                print(f"[logtracks] {p.name}: older replay of {d['key']} -- skipped")
                continue
        out.write_text(json.dumps(d, separators=(",", ":")), encoding="utf-8")
        print(f"[logtracks] {p.name} -> {d['key']} ({d['alliance']}{d['station']}, "
              f"{len(d['pose'])} poses)")
        done.append(d)
    return done


def _cached():
    for p in sorted(CACHE_DIR.glob("*.json")):
        try:
            yield json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue


def load_cached(key: str) -> dict | None:
    p = CACHE_DIR / f"{key}.json"
    if not p.exists():
        return None
    d = json.loads(p.read_text(encoding="utf-8"))
    return d if d.get("version") == CACHE_VERSION else None


def anchor_to_vision(t, x, y, fixes):
    """Fused pose corrected by its smoothed residual to the accepted vision fixes, then
    kept WALL_INSET_M inside the field. Returns (x, y, stats)."""
    t, x, y = (np.asarray(a, float) for a in (t, x, y))
    stats = {"fixes": len(fixes), "anchors": 0, "medianShiftM": 0.0, "maxShiftM": 0.0}
    if fixes:
        F = np.asarray([(a, float(b), float(c)) for a, b, c in fixes])
        F = F[(F[:, 0] >= t[0]) & (F[:, 0] <= t[-1])]
        rx = F[:, 1] - np.interp(F[:, 0], t, x)
        ry = F[:, 2] - np.interp(F[:, 0], t, y)
        bins = np.floor(F[:, 0] / ANCHOR_BIN_S).astype(int)
        A = []
        for b in np.unique(bins):
            m = bins == b
            if m.sum() < ANCHOR_MIN_FIXES:
                continue
            mx, my = np.median(rx[m]), np.median(ry[m])
            if np.median(np.hypot(rx[m] - mx, ry[m] - my)) > ANCHOR_MAX_SPREAD_M:
                continue
            A.append((float(np.median(F[m, 0])), mx, my))
        if A:
            A = np.asarray(A)
            cx, cy = np.interp(t, A[:, 0], A[:, 1]), np.interp(t, A[:, 0], A[:, 2])
            shift = np.hypot(cx, cy)
            x, y = x + cx, y + cy
            stats.update(anchors=len(A), medianShiftM=round(float(np.median(shift)), 3),
                         maxShiftM=round(float(shift.max()), 3))
    L, W = FIELD_M
    k = WALL_INSET_M
    cx, cy = np.clip(x, k, L - k), np.clip(y, k, W - k)
    excess = np.hypot(x - cx, y - cy)
    bad = excess > CLAMP_MAX_M          # off the field: a gap, not a wall-hugging route
    n = max(len(x), 1)
    stats["clampedFrac"] = round(float(((excess > 0) & ~bad).sum() / n), 4)
    stats["offFieldFrac"] = round(float(bad.sum() / n), 4)
    cx[bad] = np.nan
    cy[bad] = np.nan
    return cx, cy, stats


# ---- time alignment ------------------------------------------------------------------

def _pose_arr(cache: dict, keep_off_field: bool = False) -> np.ndarray:
    P = np.asarray(cache["pose"], float)
    return P if keep_off_field else P[~np.isnan(P[:, 1:3]).any(axis=1)]


def fit_offset(samples: list[dict], pose: np.ndarray) -> dict | None:
    """Best constant offset (s) to ADD to the route's t to land on the robot clock,
    from the route's in-match samples of our robot. None if it cannot be trusted."""
    S = np.array([(s["t"], s["x"], s["y"]) for s in samples])
    if len(S) < FIT_MIN_SAMPLES:
        return None

    def med(d):
        t = S[:, 0] + d
        ok = (t >= pose[0, 0]) & (t <= pose[-1, 0])
        if ok.sum() < FIT_MIN_SAMPLES:
            return np.inf
        e = np.hypot(S[ok, 1] - np.interp(t[ok], pose[:, 0], pose[:, 1]),
                     S[ok, 2] - np.interp(t[ok], pose[:, 0], pose[:, 2]))
        return float(np.median(e))

    grid = np.arange(-OFFSET_RANGE_S, OFFSET_RANGE_S + 1e-9, OFFSET_STEP_S)
    errs = np.array([med(d) for d in grid])
    i = int(np.argmin(errs))
    # refine to 0.01 s around the coarse minimum
    fine = np.arange(grid[i] - OFFSET_STEP_S, grid[i] + OFFSET_STEP_S + 1e-9, 0.01)
    ferr = np.array([med(d) for d in fine])
    j = int(np.argmin(ferr))
    best, err = float(fine[j]), float(ferr[j])
    zero = med(0.0)
    if not math.isfinite(err) or err > FIT_MAX_MEDIAN_M:
        return None
    return {"offsetS": round(best, 2), "medianM": round(err, 3),
            "medianAtZeroM": round(zero, 3) if math.isfinite(zero) else None,
            "n": int(len(S))}


def refine_t0(match_key: str, samples: list[dict], t0: float, how: str
              ) -> tuple[float, str]:
    """Auto start in clip seconds, corrected by our log BEFORE export clips to the match.
    `samples` are rtrack.project positions (clip time, team-labelled). Fixing the clock
    here rather than in `overlay` matters when it is far off: 2026mawor_qm30 was 22.5 s
    late, and a shift after clipping cannot bring back an auto that was cut as pre-match.
    """
    cache = load_cached(match_key)
    if cache is None:
        return t0, how
    mine = [{"t": s["t"] - t0, "x": s["x"], "y": s["y"]} for s in samples
            if str(s.get("team")) == cache["team"] and "x" in s]
    fit = fit_offset(mine, _pose_arr(cache))
    if fit is None:
        print(f"[logtracks] {match_key}: video {cache['team']} does not fit its log; "
              f"keeping {how} start")
        return t0, how
    off = fit["offsetS"]
    print(f"[logtracks] {match_key}: auto start from robot log; the {how} start was "
          f"{abs(off):.2f}s {'late' if off > 0 else 'early'} (median {fit['medianM']} m)")
    return t0 - fit["offsetS"], "wpilog"


def shift_doc(doc: dict, dt: float) -> None:
    """Add dt to every match-relative time in a route file, in place, and move the
    video anchor so t=0 still seeks to the same moment of the match."""
    r3 = lambda v: round(v + dt, 3)  # noqa: E731
    for r in doc.get("robots") or []:
        for key in ("samples", "videoSamples"):
            for s in r.get(key) or []:
                s["t"] = r3(s["t"])
        for g in r.get("gaps") or []:
            g["tStart"], g["tEnd"] = r3(g["tStart"]), r3(g["tEnd"])
    for lab in doc.get("curatorLabels") or []:
        lab["t"] = r3(lab["t"])
    for c in doc.get("labelConflicts") or []:
        for side in ("a", "b"):
            if isinstance(c.get(side), dict) and c[side].get("t") is not None:
                c[side]["t"] = r3(c[side]["t"])
    q = doc.get("quality") or {}
    for k in ("maxSpeed", "labelConflicts"):
        if isinstance(q.get(k), dict) and q[k].get("t") is not None:
            q[k]["t"] = round(q[k]["t"] + dt, 1)
    src = doc.get("source") or {}
    for k in ("matchStartVideoSec", "clipMatchStartSec"):
        if src.get(k) is not None:
            src[k] = round(src[k] - dt, 3)
    _clip(doc)


def _clip(doc: dict) -> None:
    """Keep [-PAD, MATCH_SPAN + PAD], as export.py does, after a shift moved the edge.
    `uv` is parallel to `samples` and is cut with it."""
    lo, hi = -PAD_S, C.MATCH_SPAN_S + PAD_S
    for r in doc.get("robots") or []:
        S, uv = r.get("samples") or [], r.get("uv")
        keep = [k for k, s in enumerate(S) if lo <= s["t"] <= hi]
        if len(keep) != len(S):
            if isinstance(uv, list) and len(uv) == 2 * len(S):
                r["uv"] = [uv[2 * k + j] for k in keep for j in (0, 1)]
            r["samples"] = [S[k] for k in keep]
        if r.get("videoSamples"):
            r["videoSamples"] = [s for s in r["videoSamples"] if lo <= s["t"] <= hi]
        if r.get("gaps"):
            r["gaps"] = [g for g in r["gaps"] if g["tEnd"] >= lo and g["tStart"] <= hi]


# ---- building log routes ---------------------------------------------------------------

def log_samples(cache: dict, hz: float = OUTPUT_HZ):
    """Resampled samples + dropout gaps for our robot, match-relative, track frame."""
    P = _pose_arr(cache, keep_off_field=True)
    lo, hi = max(-PAD_S, P[0, 0]), min(C.MATCH_SPAN_S + PAD_S, P[-1, 0])
    step = 1.0 / hz
    ts = np.round(np.arange(math.ceil(lo / step) * step, hi + 1e-9, step), 3)
    # break the route wherever the log went quiet, the pose left the field (NaN from
    # anchor_to_vision), or it jumped (a pose reset) -- never interpolate
    # across any of them
    off = np.isnan(P[:, 1]) | np.isnan(P[:, 2])
    holes = []
    for i in np.where(np.diff(off.astype(int)) == 1)[0]:          # runs of off-field
        j = i + 1 + int(np.argmax(~off[i + 1:])) if (~off[i + 1:]).any() else len(P) - 1
        holes.append((P[i, 0], P[j, 0], "log-off-field"))
    if off[0]:
        j = int(np.argmax(~off)) if (~off).any() else len(P) - 1
        holes.append((P[0, 0] - step, P[j, 0], "log-off-field"))
    P = P[~off]
    dt = np.diff(P[:, 0])
    d = np.hypot(np.diff(P[:, 1]), np.diff(P[:, 2]))
    for i in np.where(dt > LOG_GAP_S)[0]:
        if not any(a <= P[i, 0] and P[i + 1, 0] <= b for a, b, _ in holes):
            holes.append((P[i, 0], P[i + 1, 0], "log-dropout"))
    for i in np.where((d > POSE_JUMP_M) & (dt <= LOG_GAP_S))[0]:
        holes.append((P[i, 0], P[i + 1, 0], "log-pose-jump"))
    # widen each hole to the output ticks around it: the app breaks a line only where a
    # gap covers both of its drawn ends (field-render.js), and a 30 ms pose jump between
    # two 5 Hz samples would otherwise still be drawn as one straight segment
    holes = sorted((math.floor(a / step + 1e-6) * step, math.ceil(b / step - 1e-6) * step, why)
                   for a, b, why in holes)
    xs = np.interp(ts, P[:, 0], P[:, 1])
    ys = np.interp(ts, P[:, 0], P[:, 2])
    hs = np.interp(ts, P[:, 0], np.unwrap(P[:, 3]))
    out = []
    for t, x, y, h in zip(ts, xs, ys, hs):
        if any(a < t < b for a, b, _ in holes):
            continue
        out.append({"t": float(t), "x": round(float(x), 3), "y": round(float(y), 3),
                    "conf": 1.0, "sd": 0.05,
                    "h": round(float(math.atan2(math.sin(h), math.cos(h))), 3)})
    gaps = [{"tStart": round(float(a), 3), "tEnd": round(float(b), 3), "reason": why}
            for a, b, why in holes if b >= lo and a <= hi]
    return out, gaps


def _robot_from_log(cache: dict, alliance=None, station=None) -> dict:
    samples, gaps = log_samples(cache)
    return {"team": cache["team"], "alliance": alliance or cache["alliance"],
            "station": station or cache["station"], "custody": 1.0,
            "source": "wpilog", "log": cache["file"],
            "samples": samples, "gaps": gaps}


def _uv_for(doc: dict, samples: list[dict]):
    """Camera-view pixels for log samples, through the route's own calibration.
    The homography maps where the pipeline SEES a robot; a log position is where it IS,
    so this is ~the route-correction distance (~0.5 m) off in the far corners. Good
    enough to draw; None when the calibration is not available here."""
    cam = (doc.get("cameraView") or {}).get("camera")
    if not cam or not samples:
        return None
    try:
        from .export import field_to_video
        ref = json.loads((C.CALIB_DIR / "field_ref_2026.json").read_text(encoding="utf-8"))
        f = field_to_video(cam, ref)
        uv = []
        for u, v in f([s["x"] for s in samples], [s["y"] for s in samples]):
            ok = math.isfinite(u) and math.isfinite(v)
            uv += [int(round(u)), int(round(v))] if ok else [None, None]
        return uv
    except Exception as e:
        print(f"[logtracks] no camera-view points for {cam} ({type(e).__name__}: {e})")
        return None


def overlay(doc: dict, cache: dict | None = None, verbose: bool = True) -> dict:
    """Apply our log to a video route file in place: fix its clock, then replace our
    robot's samples. No-op (returns doc) when there is no log or no robot to fit."""
    key = (doc.get("match") or {}).get("key")
    cache = cache or (load_cached(key) if key else None)
    if cache is None:
        return doc
    robot = next((r for r in doc.get("robots") or [] if str(r.get("team")) == cache["team"]), None)
    timing = doc.setdefault("timing", {})
    if robot is None:
        if verbose:
            print(f"[logtracks] {key}: {cache['team']} not in the video route; log not applied")
        return doc
    video = robot.get("videoSamples") or robot.get("samples") or []
    fit = fit_offset(video, _pose_arr(cache))
    if fit is None:
        if verbose:
            print(f"[logtracks] {key}: video {cache['team']} does not match its log "
                  f"(too few samples or >{FIT_MAX_MEDIAN_M} m); clock left as is, log not applied")
        timing["logFit"] = None
        return doc
    # Re-runs fit the already-shifted samples and measure ~0: only the first run moves.
    if abs(fit["offsetS"]) >= APPLY_MIN_S:
        shift_doc(doc, fit["offsetS"])
        timing["shiftS"] = round(timing.get("shiftS", 0.0) + fit["offsetS"], 3)
        video = robot.get("videoSamples") or robot.get("samples") or []
        timing["logFit"] = fit
    timing.update({"t0Source": "wpilog", "log": cache["file"]})
    if verbose:
        print(f"[logtracks] {key}: clock {fit['offsetS']:+.2f}s "
              f"(1768 median {fit['medianAtZeroM']} -> {fit['medianM']} m over {fit['n']} samples)")

    # replace our robot, keeping what the video saw
    new = _robot_from_log(cache, robot.get("alliance"), robot.get("station"))
    new["videoSamples"] = [dict(s) for s in video]
    new["videoCustody"] = robot.get("videoCustody", robot.get("custody"))
    uv = _uv_for(doc, new["samples"])
    if uv is not None:
        new["uv"] = uv
    doc["robots"][doc["robots"].index(robot)] = new
    _refresh_quality(doc)
    return doc


def _refresh_quality(doc: dict) -> None:
    from .export import max_speed
    q = doc.setdefault("quality", {})
    q["maxSpeed"] = max_speed(doc.get("robots") or [])
    q["robotLog"] = [r["team"] for r in doc.get("robots") or [] if r.get("source") == "wpilog"]


def _field_block(event_key: str) -> dict:
    """The field as every route at this event draws it. An event route's block is
    reused for orientation (cameraSide), with visibility replaced: a log sees the whole
    field, and there is no camera to be occluded from."""
    ref = json.loads((C.CALIB_DIR / "field_ref_2026.json").read_text(encoding="utf-8"))
    L, W = ref["fieldSizeM"]
    side = None
    for p in sorted(TRACKS_DIR.glob(f"{event_key}_*.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if (d.get("source") or {}).get("provider") != "wpilog":
            side = (d.get("field") or {}).get("cameraSide")
            break
    return {"year": C.YEAR, "units": "meters", "convention": C.FIELD_CONVENTION,
            "sizeM": ref["fieldSizeM"], "imageRef": "field/2026-field.png",
            "imageSize": ref["imageSize"], "fieldRectPx": ref["fieldRectPx"],
            "pxPerMeter": ref["pxPerMeter"],
            "visiblePolyM": [[0.0, 0.0], [0.0, W], [L, W], [L, 0.0]], "visibleFrac": 1.0,
            "cameraSide": side, "occluderPolysM": None}


def log_only_doc(cache: dict) -> dict:
    key = cache["key"]
    ev = key.split("_")[0]
    comp = key.split("_")[1]
    import re
    m = re.match(r"(qm|sf|f)(\d+)(?:m(\d+))?$", comp)
    level, a, b = m.group(1), int(m.group(2)), m.group(3)
    set_no, match_no = (1, a) if level == "qm" else (a, int(b))
    robot = _robot_from_log(cache)
    doc = {
        "schemaVersion": 1,
        "generator": {"name": "rtrack.logtracks", "version": "0.1.0",
                      "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds")
                      .replace("+00:00", "Z")},
        "match": {"key": key, "eventKey": ev, "compLevel": level,
                  "setNumber": set_no, "matchNumber": match_no},
        "source": {"provider": "wpilog", "videoId": None, "kind": None,
                   "matchStartVideoSec": None, "log": cache["file"]},
        "cameraView": None,
        "field": _field_block(ev),
        "calibration": None,
        "sampling": {"trackHz": cache.get("nativeHz"), "outputHz": OUTPUT_HZ},
        "phases": {"autoEndT": C.AUTO_S},
        "timing": {"t0Source": "wpilog", "log": cache["file"]},
        "robots": [robot],
        "absent": [], "curatorLabels": [], "labelConflicts": [],
        "quality": {"curated": False, "identity": {"evidence": "robot-log"},
                    "samplesOut": len(robot["samples"]),
                    "meanCustody": None, "labelConflicts": {"n": 0, "t": None}},
    }
    _refresh_quality(doc)
    return doc


# ---- matches with no log: the motion-window start ------------------------------------

def retime_shift(doc: dict) -> tuple[float, str] | None:
    """(shift, source) that moves a published video route onto export.auto_start's
    clock -- exactly what re-exporting it would do, without re-running the export.
    None when the file already records how t0 was found, or its stage files are absent.
    """
    from .export import auto_start
    if (doc.get("timing") or {}).get("t0Source"):
        return None
    src = doc.get("source") or {}
    clip, old = src.get("clip"), src.get("clipMatchStartSec")
    rp = C.STAGE3_DIR / f"{clip}_robots.json"
    if not clip or old is None or not rp.exists():
        return None
    robots_doc = json.loads(rp.read_text(encoding="utf-8"))
    new, how = auto_start(clip, robots_doc)
    return round(float(old) - new, 3), how


# ---- CLI -----------------------------------------------------------------------------

def _same(a: dict, b: dict) -> bool:
    strip = lambda d: {k: v for k, v in d.items() if k != "generator"}  # noqa: E731
    return json.dumps(strip(a), sort_keys=True) == json.dumps(strip(b), sort_keys=True)


def _write(path: Path, doc: dict) -> bool:
    """Write unless only the timestamp would change: the app refetches a route whenever
    generator.createdAt moves, and an unchanged file should not cost every client that."""
    if path.exists():
        try:
            if _same(json.loads(path.read_text(encoding="utf-8")), doc):
                return False
        except (OSError, json.JSONDecodeError):
            pass
    path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    return True


def publish(event: str | None = None, dry_run: bool = False, retime: bool = True) -> int:
    from .export import write_manifest
    changed = 0
    have_log = set()
    for cache in _cached():
        key = cache["key"]
        if event and not key.startswith(event + "_"):
            continue
        have_log.add(key)
        path = TRACKS_DIR / f"{key}.json"
        if path.exists():
            doc = json.loads(path.read_text(encoding="utf-8"))
            if (doc.get("source") or {}).get("provider") == "wpilog":
                doc = log_only_doc(cache)       # rebuild: cheap and always current
            else:
                overlay(doc, cache)
        else:
            doc = log_only_doc(cache)
            print(f"[logtracks] {key}: log-only route ({len(doc['robots'][0]['samples'])} samples)")
        if dry_run or _write(path, doc):
            changed += 1
    if retime:
        for path in sorted(TRACKS_DIR.glob("*.json")):
            if path.name == "index.json" or path.stem in have_log:
                continue
            if event and not path.stem.startswith(event + "_"):
                continue
            doc = json.loads(path.read_text(encoding="utf-8"))
            got = retime_shift(doc)
            if got is None:
                if not (doc.get("timing") or {}).get("t0Source"):
                    print(f"[logtracks] {path.stem}: no stage files here; clock not changed")
                continue
            dt, how = got
            shift_doc(doc, dt)
            doc["timing"] = {"t0Source": how, "shiftS": dt}
            print(f"[logtracks] {path.stem}: no log, {how} start, shift {dt:+.2f}s")
            if dry_run or _write(path, doc):
                changed += 1
    if not dry_run and changed:
        write_manifest(TRACKS_DIR)
    print(f"[logtracks] {changed} route file(s) {'would change' if dry_run else 'written'}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="rtrack.logtracks")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scan", help="read data/wpilog/** into out/wpilog/")
    s.add_argument("--force", action="store_true")
    p = sub.add_parser("publish", help="apply logs to public/tracks/, write log-only routes")
    p.add_argument("--event")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--no-retime", action="store_true",
                   help="leave the clock of routes without a log alone")
    a = ap.parse_args(argv)
    if a.cmd == "scan":
        scan(a.force)
        return 0
    return publish(a.event, a.dry_run, not a.no_retime)


if __name__ == "__main__":
    sys.exit(main())
