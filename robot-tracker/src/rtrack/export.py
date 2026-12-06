"""Stage 3b -- emit `rtrack-tracks v1`, the one file the scouting app consumes.

    uv run -m rtrack.export GSxbsE42o5o --match 2026necmp_f1m3 --publish

This is the handoff point between the Python pipeline and the Vite app, so the file is
deliberately self-contained: given only this JSON and the field PNG that ships in the
app's `public/`, a consumer can draw every robot's route without reading anything from
`calib/`, `out/`, or TBA. Nothing under robot-tracker/ is deployed.

Four decisions worth defending, because each one was wrong in an earlier draft:

1. FIELD SIZE COMES FROM calib/field_ref_2026.json AND IS NEVER RE-DERIVED. The
   authoritative WPILib k2026RebuiltWelded layout is 16.541 x 8.069 m, aspect 2.0499.
   The commonly quoted 54x27 ft gives 16.4592 x 8.2296 and aspect 2.0000 -- a 2% width
   error. An earlier version of the reference file forced the nominal figure and then
   "verified" it against field structures, which was circular and wrong.

2. THE METRE -> IMAGE-PIXEL MAPPING TRAVELS IN THE FILE. The app has no access to the
   calibration, so `fieldRectPx` and `pxPerMeter` ship here. Consumers map with

       px_x = fieldRectPx.x0 + X * pxPerMeter
       px_y = fieldRectPx.y1 - Y * pxPerMeter        (image +y is field -y)

   which is exact: 8.069 * 174.74 = 1410 = y1-y0, and 16.541 * 174.74 = 2890.6 = x1-x0.

3. `t` IS MATCH-RELATIVE, 0 = AUTO START, derived from the raw-detection match window
   recorded by `rtrack.robots` rather than from projected-position noise. Scouting data
   in this app is keyed by match phase (auto / shift1-4 / endgame), not by video
   timestamp, so match-relative time is what makes the two joinable at all.
   `source.matchStartVideoSec` maps back to the video for seeking.

4. OUTPUT IS DECIMATED, THE TRACKER IS NOT. Measured on f1m3: 15 Hz native is 359 KB
   raw / 72 KB gzipped, 5 Hz is 120 KB / 26 KB. Route plots do not need 15 Hz. The
   inverse -- sampling the TRACKER coarsely -- breaks IoU association and is refused in
   rtrack.track for that reason; see its `--sample-hz` note.
"""

from __future__ import annotations

import argparse
import json
import shutil
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from . import config as C
from . import smooth as _SM
from .acquire import video_id
from . import tba as tba_mod

# Seconds either side of the match kept in the export. Enough for the run-up to the
# starting line and the moment after the buzzer; not enough for field reset.
EXPORT_PAD_S = 5.0

SCHEMA_VERSION = 1
GENERATOR_VERSION = "0.1.0"
DEFAULT_HZ = 5.0
TRACK_HZ = 15.0
# A gap longer than this is reported in `gaps` so a consumer can break the polyline
# rather than drawing a straight line through a period nobody observed.
GAP_S = 1.0
# A line segment is a claim of continuous robot motion.  This deliberately generous
# multiplier sits above normal projection noise but below the known 7-11 m qm15 jumps.
ROUTE_JUMP_MULT = 1.5


def _load(p: Path, what: str) -> dict:
    if not p.exists():
        raise SystemExit(f"[export] {p} not found -- {what}")
    return json.loads(p.read_text(encoding="utf-8"))


def _route_jump_gaps(samples: list[dict]) -> list[dict]:
    """Return explicit polyline breaks for physically impossible adjacent samples."""
    from .solve import distance_budget

    gaps = []
    for a, b in zip(samples, samples[1:]):
        dt = float(b["t"] - a["t"])
        if dt <= 0:
            continue
        dist = float(((b["x"] - a["x"]) ** 2 + (b["y"] - a["y"]) ** 2) ** 0.5)
        limit = ROUTE_JUMP_MULT * distance_budget(dt)
        if dist > limit:
            gaps.append({"tStart": a["t"], "tEnd": b["t"], "reason": "teleport",
                         "distanceM": round(dist, 3), "limitM": round(limit, 3)})
    return gaps


SPEED_WIN_S = 1.0     # the app's route inspector: speed = displacement over 1 s
SPEED_STEP_S = 0.2
SPEED_GAP_S = 0.45    # samples further apart than this bracket an unseen stretch


def max_speed(robots: list[dict]) -> dict | None:
    """The fastest 1 s average speed any robot's route implies, and whose and when.

    Same method as the app's route inspector (main.js inspectSeries): positions filled
    LINEARLY across gaps, so a route that vanishes at one spot and reappears at another
    still has a speed -- the speed a swap there would have required. Shipped with the
    route (and in the manifest and relay index) so the Tracks table can rank matches by
    it without downloading every route.
    """
    import bisect
    best = None
    for r in robots:
        S = sorted(r.get("samples") or [], key=lambda s: s["t"])
        if len(S) < 2:
            continue
        T = [s["t"] for s in S]

        def pos(t):
            if t < T[0] or t > T[-1]:
                return None
            k = max(0, bisect.bisect_right(T, t) - 1)
            a, b = S[k], S[min(k + 1, len(S) - 1)]
            span = b["t"] - a["t"]
            f = (t - a["t"]) / span if span > 0 else 0.0
            return a["x"] + (b["x"] - a["x"]) * f, a["y"] + (b["y"] - a["y"]) * f, span > SPEED_GAP_S

        t = T[0] + SPEED_WIN_S / 2
        while t <= T[-1] - SPEED_WIN_S / 2:
            p, q = pos(t - SPEED_WIN_S / 2), pos(t + SPEED_WIN_S / 2)
            if p and q:
                v = ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) ** 0.5 / SPEED_WIN_S
                if best is None or v > best["mps"]:
                    best = {"mps": round(v, 2), "team": str(r["team"]), "t": round(t, 1),
                            "acrossGap": bool(p[2] or q[2])}
            t += SPEED_STEP_S
    return best


def _source_block(stem: str, t0: float) -> dict:
    """Which YouTube video this route's clip is, and where auto starts in it."""
    from . import vsource
    vs = vsource.load(stem)
    if not vs:
        print(f"[export] no video source for {stem} -- run rtrack.vsource backfill; "
              f"the route will not link to video")
        return {"provider": "youtube", "videoId": None, "kind": None,
                "matchStartVideoSec": None, "clip": stem, "clipMatchStartSec": round(float(t0), 3)}
    return {"provider": "youtube", "videoId": vs["youtubeId"], "kind": vs["kind"],
            "matchStartVideoSec": round(float(vs["clipStartSec"]) + float(t0), 3),
            "clip": stem, "clipMatchStartSec": round(float(t0), 3),
            "sourceMethod": vs.get("method")}


# AUTO START, MEASURED AGAINST GROUND TRUTH. Robots move a little after FMS enables
# them, so a motion detector reads late by their reaction time. Both lags below are the
# median (detected - true) over ten matches where 1768's robot log gives the true start
# (rtrack.logtracks; 2026necmp1 qm7/17/22/34/42/49, 2026mawor qm1/10/14/26).
#   fine onset (curate.motion_onset):     +0.06..+0.50 s on 8/10, median 0.42
#   coarse window (curate.match_window):  -0.63..+1.75 s,        median 1.0
# Before this, the PADDED window start was exported as t0: 1.25-3.63 s early.
MOTION_ONSET_LAG_S = 0.42
MOTION_WINDOW_LAG_S = 1.0


def auto_start(stem: str, robots_doc: dict, positions: dict | None = None
               ) -> tuple[float, str]:
    """(auto start in clip seconds, how it was found). A robot log, where one exists,
    then corrects this further -- see rtrack.logtracks.overlay."""
    win = robots_doc.get("custodyWindow")
    src = robots_doc.get("custodyWindowSource", "match")
    if isinstance(win, (list, tuple)) and len(win) >= 2:
        if src == "raw-motion":
            from .curate import WINDOW_PAD_S, motion_onset
            coarse = float(win[0]) + WINDOW_PAD_S   # undo the curation pad
            lab = C.STAGE3_DIR / f"{stem}_labeled.jsonl"
            onset = None
            if lab.exists():
                rows = [json.loads(l) for l in lab.read_text(encoding="utf-8").splitlines()
                        if l.strip()]
                onset = motion_onset(rows, coarse)
            if onset is not None:
                t0 = onset - MOTION_ONSET_LAG_S
                print(f"[export] auto start t0={t0:.2f}s (motion onset {onset:.2f}s "
                      f"- {MOTION_ONSET_LAG_S}s lag)")
                return t0, "motion-onset"
            t0 = coarse - MOTION_WINDOW_LAG_S
            print(f"[export] auto start t0={t0:.2f}s (coarse motion window; no fine onset)")
            return t0, "motion-window"
        print(f"[export] using recorded {src} window start t0={float(win[0]):.2f}s")
        return float(win[0]), src
    try:
        from .routes import detect_auto_window
        t0, _t1 = detect_auto_window(positions or {"samples": []})
        print(f"[export] using legacy projected-position window start t0={t0:.2f}s")
        return t0, "projected-motion"
    except (Exception, SystemExit):
        print("[export] auto-window detection failed; using t0=0")
        return 0.0, "none"


CAM_IMAGE_W = 1280      # published still; samples stay in 1920x1080 video pixels
VIDEO_WH = (1920, 1080)


def camera_still(cam: str) -> Path | None:
    """public/tracks/cams/<camera>.jpg: the calibration's reference frame, written once.

    The CALIBRATION frame specifically, not any frame of this match: it is the image the
    homography was fitted on, so a route projected back through it lands where the
    calibration says it should."""
    dest = C.REPO_ROOT / "public" / "tracks" / "cams" / f"{cam}.jpg"
    if dest.exists():
        return dest
    try:
        import cv2
        from .acquire import raw_path
        cal = json.loads((C.CALIB_DIR / f"{cam}.json").read_text(encoding="utf-8"))
        cap = cv2.VideoCapture(str(raw_path(cal.get("video") or cam)))
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(cal.get("refFrame") or 0))
        ok, img = cap.read()
        cap.release()
        if not ok:
            return None
        if img.shape[1] != VIDEO_WH[0]:
            print(f"[export] calibration video for {cam} is {img.shape[1]}x{img.shape[0]}, "
                  f"not 1920x1080; no camera view")
            return None
        img = cv2.resize(img, (CAM_IMAGE_W, round(CAM_IMAGE_W * img.shape[0] / img.shape[1])),
                         interpolation=cv2.INTER_AREA)
        dest.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(dest), img, [cv2.IMWRITE_JPEG_QUALITY, 82])
        print(f"[export] camera still -> {dest} ({dest.stat().st_size // 1024} KB)")
        return dest
    except Exception as e:
        print(f"[export] camera still for {cam} not written ({type(e).__name__}: {e})")
        return None


def field_to_video(cam: str, ref: dict):
    """f(xs, ys) -> (N, 2) video pixels, NaN where the lens model cannot reach. Exactly
    rtrack.project.project_points run backwards: metres -> field px -> H^-1 ->
    distort. Fed UNCORRECTED metres, which is what the homography produced."""
    import numpy as np
    import cv2
    from .project import load_calib
    from . import lens as _lens
    H, lens = load_calib(cam)
    Hi = np.linalg.inv(H)
    r, ppm = ref["fieldRectPx"], ref["pxPerMeter"]

    def f(xs, ys):
        fp = np.stack([r["x0"] + np.asarray(xs, float) * ppm,
                       r["y1"] - np.asarray(ys, float) * ppm], axis=1)
        und = cv2.perspectiveTransform(fp.reshape(-1, 1, 2), Hi).reshape(-1, 2)
        return _lens.distort_points(und, lens) if lens else und
    return f


def build(stem: str, match_key: str, hz: float = DEFAULT_HZ,
          calib_stem: str | None = None, allow_stale: bool = False,
          allow_unsafe_calibration: bool = False,
          route_correction: bool = True, clean_routes: bool = False,
          smooth_routes: bool = True) -> dict:
    # IDENTITY PROVENANCE. Appearance is an enhancement, not a gate, so a route can be
    # produced with a full gallery behind it or with nothing but the curator's anchors --
    # and those two are not the same claim about the route's reliability. Reading the votes
    # document is the only way to tell after the fact, so the answer ships with the route.
    identity = {"evidence": "anchors-only", "galleryVersion": None,
                "teamsVoted": None, "embeddingSpace": None, "backend": None}
    for _sfx in ("_cnn", ""):
        _vp = C.STAGE3_DIR / f"{stem}_reid{_sfx}.json"
        if not _vp.exists():
            continue
        try:
            _vd = json.loads(_vp.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        _teams = _vd.get("teams") or []
        if not _teams:
            continue          # the file exists but carried no votes: anchors only
        _cur, _rev = bool(_vd.get("curatedGallery")), bool(_vd.get("reviewedGallery"))
        identity = {
            "evidence": ("curated+reviewed-gallery" if _cur and _rev
                         else "curated-gallery" if _cur
                         else "reviewed-gallery" if _rev
                         else "legacy-gallery"),
            "galleryVersion": _vd.get("galleryVersion"),
            "teamsVoted": len(_teams),
            "embeddingSpace": _vd.get("embeddingSpace"),
            "backend": _vd.get("backend"),
        }
        break

    positions = _load(C.STAGE2_DIR / f"{stem}_positions.json",
                      "run rtrack.project against the LABELLED track file first")
    robots_doc = _load(C.STAGE3_DIR / f"{stem}_robots.json",
                       "run rtrack.robots first")
    ref = _load(C.CALIB_DIR / "field_ref_2026.json", "field reference missing")
    calib = _load(C.CALIB_DIR / f"{calib_stem or stem}.json",
                  "this camera has no calibration -- run rtrack.calibrate")
    cal_status = (positions.get("quality") or {}).get("calibration")
    if cal_status is None:
        from .project import calibration_status
        cal_status = calibration_status(calib)
    if not cal_status.get("usable") and not allow_unsafe_calibration:
        detail = "; ".join(cal_status.get("reasons") or ["unknown calibration failure"])
        raise SystemExit(
            f"[export] REFUSING unsafe calibration {calib_stem or stem}: {detail}.\n"
            "         Recalibrate before publishing, or pass --allow-unsafe-calibration "
            "only for a diagnostic export.")
    if not cal_status.get("usable"):
        print("[export] WARNING: diagnostic export using unsafe calibration: "
              + "; ".join(cal_status.get("reasons") or []))

    # STALENESS IS THE FAILURE MODE THIS PIPELINE ACTUALLY HAS. positions.json is
    # derived from labeled.jsonl by rtrack.project, and nothing re-derives it when the
    # labelling changes. Measured: the first published f1m3 export was built on a
    # positions.json 19 HOURS older than its labelling, so it predated the grayscale
    # descriptor, the CP-SAT determinism fix, the field filter and the alliance-
    # confidence fix -- and still showed 6329 parked in the centre fuel pile, an
    # artifact that had already been fixed upstream. It looked like a tracker defect
    # and was a freshness bug. Refuse rather than warn: a warning scrolls past.
    lab = C.STAGE3_DIR / f"{stem}_labeled.jsonl"
    pos = C.STAGE2_DIR / f"{stem}_positions.json"
    if (not allow_stale and lab.exists()
            and pos.stat().st_mtime < lab.stat().st_mtime - 1):
        raise SystemExit(
            f"[export] STALE: {pos.name} is older than {lab.name}.\n"
            f"         The labelling changed after positions were computed, so this "
            f"export would publish outdated routes.\n"
            f"         Fix: uv run -m rtrack.project {stem} --tracks {lab}"
            + (f" --calib-from <video>" if calib_stem else "")
            + "\n         Override with --allow-stale if you really mean it.")

    samples = positions["samples"]
    if not any(s.get("team") for s in samples):
        raise SystemExit(
            "[export] no sample carries a team. rtrack.project was run against the "
            "raw tracks; re-run it with --tracks out/stage3/<stem>_labeled.jsonl")

    # Match-relative time. Fall back to the custody window's start, which robots.py
    # already derived, rather than silently exporting video time as if it were match
    # time -- that would look right and join wrongly.
    # Auto START is measured (it moves with the match); auto DURATION comes from the
    # rulebook via C.AUTO_S. Prefer the window recorded by robots.py, whose raw-motion
    # detector is also what scopes custody and curation. The projected-position
    # detector is only a fallback for older robot outputs; it can mistake a short
    # staging/calibration burst for the start, as happened on qm15 at 7 s.
    auto_end = C.AUTO_S
    t0, t0_source = auto_start(stem, robots_doc, positions)
    from . import logtracks
    t0, t0_source = logtracks.refine_t0(match_key, positions["samples"], t0, t0_source)

    m = tba_mod.match_by_key(match_key)
    alliance_of, station_of = {}, {}
    for side in ("red", "blue"):
        for i, t in enumerate(m[side], start=1):
            alliance_of[str(t)] = side
            station_of[str(t)] = i

    # CLIP TO THE MATCH. A slice is cut with generous padding and can run for minutes
    # either side -- 2026necmp1_qm13 is 678 s around a ~166 s match, so 48% of its
    # exported samples were staging and post-match milling about. Harmless to the
    # numbers and ruinous to the UI: the route slider's range is set by the data, so
    # dragging it spent most of its travel outside the match.
    #
    # Bounds are match-relative because `t` already is: auto starts at 0 and the match
    # is over by C.MATCH_SPAN_S. The pad keeps the approach to the starting line and
    # the moment after the buzzer, both of which are worth seeing.
    lo, hi = -EXPORT_PAD_S, C.MATCH_SPAN_S + EXPORT_PAD_S

    step = max(1.0 / max(hz, 0.1), 1e-6)
    by_team: dict[str, list] = defaultdict(list)
    n_clipped = 0
    for s in samples:
        team = s.get("team")
        fl = s.get("flags", [])
        if not (lo <= s["t"] - t0 <= hi):
            n_clipped += 1
            continue
        # `viewmoved` is excluded for the same reason as `offfield`: these are metres
        # the homography could not have produced correctly. The gap it leaves is
        # honest, and `gaps` below already describes gaps, so a route that stops while
        # the broadcast was on another camera reads as missing rather than as wrong.
        if not team or "offfield" in fl or "viewmoved" in fl:
            continue
        by_team[str(team)].append(s)

    if n_clipped:
        print(f"[export] clipped {n_clipped} sample(s) outside the match "
              f"(t {lo:.0f}..{hi:.0f} s relative to auto start)")

    # IDENTITY AND BOX CLEANING, on the full-rate samples and after clipping, so bumper
    # colour is judged on the match alone -- pre-match staging put 44% blue detections on
    # red 1768 in 2026necmp1_qm17 and would swamp the in-match signal. See route_clean.
    clean_stats, clean_breaks = {}, []
    if clean_routes:
        from . import route_clean as _cl
        _full_alliance = {t: a for t, a in alliance_of.items()}
        by_team, clean_stats, clean_breaks = _cl.clean(
            by_team, _full_alliance, _cl.load_boxes(lab))
        by_team = defaultdict(list, by_team)
        if clean_stats:
            print(f"[export] route cleaning: {clean_stats}")

    # ROUTE CORRECTION, keyed by the same camera stem as the calibration and occluders.
    # Applied here and nowhere upstream: see rtrack.route_correction for why the solver
    # must keep seeing uncorrected projections. Without a frozen file, the 0.54 m shift
    # comes from this camera's own calibrated pose; with neither, samples publish
    # uncorrected -- a correction fitted at one venue says nothing about another.
    from . import route_correction as _rc
    corr = _rc.load(calib_stem or stem) if route_correction else None
    if corr:
        _sim = next((st for st in corr["steps"] if st["op"] == "similarity"), {})
        _sh = next((st for st in corr["steps"] if st["op"] == "radialShift"), {})
        print(f"[export] route correction for {corr.get('camera')} "
              f"({corr.get('source', 'frozen-file')}): radial "
              f"{_sh.get('meters', 0):.2f} m from {_sh.get('fromXY')}"
              + (f", then scale {_sim.get('scale', 1):.6f} + translation "
                 f"{_sim.get('translationM')}" if _sim else ", no scale step"))
    elif route_correction:
        print(f"[export] no route correction for {calib_stem or stem}; publishing "
              f"uncorrected samples")

    # CAMERA VIEW. Same camera stem as the calibration and the correction.
    camera_view, to_video = None, None
    _cam = calib_stem or stem
    try:
        if camera_still(_cam):
            to_video = field_to_video(_cam, ref)
            camera_view = {"image": f"tracks/cams/{_cam}.jpg", "camera": _cam,
                           "videoSize": list(VIDEO_WH)}
    except Exception as e:
        print(f"[export] camera view not built ({type(e).__name__}: {e})")
        camera_view, to_video = None, None

    custody = robots_doc.get("custody") or {}
    continuity_doc = robots_doc.get("continuity") or {}
    continuity_enabled = bool(continuity_doc.get("enabled"))
    selected_edges = {(int(e["a"]), int(e["b"]))
                      for e in continuity_doc.get("selected", [])
                      if e.get("a") is not None and e.get("b") is not None}
    out_robots = []
    for team in sorted(by_team, key=lambda t: (alliance_of.get(t, "z"),
                                               station_of.get(t, 9))):
        ss = sorted(by_team[team], key=lambda z: z["t"])
        # SMOOTHED BEFORE THINNING, at the full 15 Hz, and never across a gap or a
        # teleport -- see rtrack.smooth. Each point gains `sd`, its uncertainty (m).
        if smooth_routes:
            ss = _SM.smooth(ss)
        picked, last_t, raw_xy = [], None, []
        for s in ss:
            t = round(s["t"] - t0, 3)
            if last_t is not None and t - last_t < step:
                continue
            last_t = t
            raw_xy.append((float(s["x"]), float(s["y"])))
            px, py = (_rc.apply_xy(float(s["x"]), float(s["y"]), corr) if corr
                      else (float(s["x"]), float(s["y"])))
            pt = {"t": t, "x": round(px, 3), "y": round(py, 3),
                  "conf": round(float(s.get("conf") or 0.0), 3), "_tid": int(s["tid"])}
            if "sd" in s:
                pt["sd"] = round(float(s["sd"]), 3)
            picked.append(pt)
        # One flat [u0, v0, u1, v1, ...] list per robot, parallel to `samples`, rather
        # than u/v keys on every sample: the key names alone were half the cost (+22% on
        # a route as keys, ~+11% as a list). null pairs where the lens model cannot reach.
        uv_flat = None
        if to_video and raw_xy:
            import math as _m
            uv_flat = []
            for u, v in to_video([p[0] for p in raw_xy], [p[1] for p in raw_xy]):
                ok = _m.isfinite(u) and _m.isfinite(v)
                uv_flat += [int(round(u)), int(round(v))] if ok else [None, None]
        gaps = [{"tStart": a["t"], "tEnd": b["t"], "reason": "unobserved"}
                for a, b in zip(picked, picked[1:]) if b["t"] - a["t"] > GAP_S]
        gaps.extend(_route_jump_gaps(picked))
        if continuity_enabled:
            gaps.extend({"tStart": a["t"], "tEnd": b["t"], "reason": "unlinked"}
                        for a, b in zip(picked, picked[1:])
                        if a["_tid"] != b["_tid"]
                        and (a["_tid"], b["_tid"]) not in selected_edges)
        # Cleaning breaks: a stretch removed for belonging to another robot, or a
        # handover whose next position the robot could not have reached from its
        # heading. Either way the polyline must not join across it.
        gaps.extend({"tStart": round(b_["tStart"] - t0, 3), "tEnd": round(b_["tEnd"] - t0, 3),
                     "reason": b_["reason"]}
                    for b_ in clean_breaks if b_["team"] == team)
        gaps.sort(key=lambda g: (g["tStart"], g["tEnd"]))
        out_robots.append({
            "team": team,
            "alliance": alliance_of.get(team) or (ss[0].get("alliance") or "unknown"),
            "station": station_of.get(team),
            "custody": round((custody.get(team, {}).get("pct") or 0.0) / 100.0, 4),
            "samples": [{k: v for k, v in s.items() if k != "_tid"} for s in picked],
            **({"uv": uv_flat} if uv_flat is not None else {}),
            "gaps": gaps,
        })

    q = positions.get("quality") or {}
    cur = robots_doc.get("curator") or {}
    n_labels = len(cur.get("pinned") or {}) + len(cur.get("flags") or {})
    label_marks = curator_label_marks(match_key, positions, t0)
    # Curator labels that contradict each other (rtrack.robots.label_conflicts), in match
    # time. `serious` are the ones where at least one label must be wrong.
    conflicts = [{**c, "a": {**c["a"], "t": round(c["a"]["t"] - t0, 3)},
                  "b": {**c["b"], "t": round(c["b"]["t"] - t0, 3)}}
                 for c in (cur.get("conflicts") or [])]
    serious = [c for c in conflicts if c["kind"] in ("impossible", "same-moment")]
    # Visibility depends only on the camera pose, so it is a property of the
    # CALIBRATION and identical for every match sharing one. Computed here rather than
    # stored in calib/ so an older calibration file gains it without being re-fitted.
    vis_poly = vis_frac = cam_side = None
    try:
        from .project import load_calib, visible_region
        _H, _lens = load_calib(calib_stem or stem)
        vis_poly, vis_frac, cam_side = visible_region(_H, ref, _lens)
    except Exception as e:
        print(f"[export] visibility not computed ({type(e).__name__}); "
              f"the app will draw no visibility overlay")

    # OCCLUDERS, projected onto the floor plane. Also a property of the CALIBRATION, so
    # every match on this camera ships the same shapes.
    #
    # These are SHADOWS, not footprints, and the difference matters to anyone reading
    # the plot. An occluder is drawn as a silhouette in the IMAGE -- the outline of a
    # structure robots pass behind. Projecting that outline onto the floor gives the
    # region of floor whose contact point the structure hides, which is what a route
    # reader wants. But a silhouette's upper edge lies well beyond the structure's base,
    # so the projected wedge is larger than the hub and runs off the near edge of the
    # field entirely: on 2026mawor the two hubs reach y = -3.5 m and -4.6 m. Consumers
    # must clip to the field rather than assume these sit inside it.
    #
    # Forward projection only. The image polygon goes THROUGH the homography the same
    # way a detection does; nothing is inverted.
    occ_polys = None
    try:
        import numpy as _np
        from .occluders import load as _occ_load, to_pixels as _occ_px
        from .project import project_points as _pp
        _cam = calib_stem or stem
        _doc = _occ_load(_cam)
        if _doc:
            _H2, _lens2 = load_calib(_cam)
            occ_polys = []
            for _r in _occ_px(_doc, (1920, 1080)):
                if not _r.get("closed"):
                    continue          # an edge is a line robots cross, not an area
                _XY = _pp(_np.asarray(_r["poly"], _np.float32), _H2, ref, _lens2)
                occ_polys.append({
                    "name": _r["name"],
                    "poly": [[round(float(x), 3), round(float(y), 3)] for x, y in _XY]})
            print(f"[export] {len(occ_polys)} occluder region(s) projected for {_cam}")
    except Exception as e:
        print(f"[export] occluders not projected ({type(e).__name__}); "
              f"the app will draw no occluder overlay")

    doc = {
        "schemaVersion": SCHEMA_VERSION,
        "generator": {"name": "rtrack", "version": GENERATOR_VERSION,
                      "createdAt": datetime.now(timezone.utc)
                      .isoformat(timespec="seconds").replace("+00:00", "Z")},
        "match": {"key": match_key, "eventKey": match_key.split("_")[0],
                  "compLevel": m.get("compLevel"), "setNumber": m.get("setNumber"),
                  "matchNumber": m.get("matchNumber")},
        # videoId is the REAL YouTube video and matchStartVideoSec is auto start in
        # THAT video's time -- for a clip cut from a livestream, hours into the stream.
        # Before rtrack.vsource this held the local clip's name, which no player can
        # open; a route whose clip has no known source now says so with videoId null.
        "source": _source_block(stem, t0),
        # The camera's own view: a still from the calibration, and on each robot `uv`,
        # where it stands in that view at each sample ([u0, v0, u1, v1, ...] in
        # 1920x1080 video pixels, parallel to samples). Lets a route be drawn in the same
        # perspective as the video beside it. Null when unavailable.
        "cameraView": camera_view,
        "field": {"year": C.YEAR, "units": "meters", "convention": "wpilib-2026",
                  "sizeM": ref["fieldSizeM"],          # authoritative; see docstring
                  "imageRef": "field/2026-field.png",
                  "imageSize": ref["imageSize"],
                  "fieldRectPx": ref["fieldRectPx"],
                  "pxPerMeter": ref["pxPerMeter"],
                  # What this camera can actually SEE, so a route that stops at a far
                  # corner reads as unobservable rather than as lost tracking. Null
                  # when it cannot be computed; consumers must treat that as "unknown
                  # visibility" and draw nothing, never as "all visible".
                  "visiblePolyM": vis_poly,
                  "visibleFrac": vis_frac,
                  # "low-y" or "high-y": which touchline the camera sits behind. A
                  # renderer should put that side at the BOTTOM, so the plot matches
                  # what someone watching the video saw. null = unknown, draw as-is.
                  "cameraSide": cam_side,
                  # Structures robots pass BEHIND, as floor shadows in field metres.
                  # See the note above build(): larger than the structure and not
                  # necessarily inside the field, so clip before drawing. Null when the
                  # camera has none drawn -- which is not the same as "nothing occludes".
                  "occluderPolysM": occ_polys},
        "calibration": {"mode": calib.get("mode", "static-homography"),
                        "pointCount": calib.get("pointCount"),
                        "reprojErrorM": calib.get("reprojErrorM"),
                        "status": cal_status,
                        # Whether these samples were corrected, and exactly how. A corrected
                        # and an uncorrected route of the same match differ by ~0.5 m, so a
                        # consumer must be able to tell which one it holds -- and after a
                        # rollout, old uncorrected routes coexist with new corrected ones.
                        "routeCorrection": (_rc.summary(corr) if corr
                                            else {"applied": False})},
        "sampling": {"trackHz": TRACK_HZ, "outputHz": hz},
        # Sample times are relative to auto start, so auto is t in [0, autoEndT].
        # null when motion detection could not find the window -- consumers should then
        # not draw a phase split rather than guess one.
        "phases": {"autoEndT": auto_end},
        # How t=0 was found. rtrack.logtracks.overlay replaces it with "wpilog" (and
        # records the shift) when 1768's robot log for this match is available.
        "timing": {"t0Source": t0_source},
        "robots": out_robots,
        # Scheduled teams judged NOT ON THE FIELD (no curator label on a well-curated
        # match; see corrections.absent_teams). They have no entry in `robots`, and that
        # is a finding, not missing data -- consumers should say so rather than imply a
        # route failed.
        "absent": list(robots_doc.get("absent") or []),
        # Where the curator labelled what, in match time: lets the route inspector show
        # which moments are already answered, so a re-review can target the exact frame
        # an old label sits on. [] when uncurated.
        "curatorLabels": label_marks,
        # Pairs of those labels that cannot both be right: impossible (one team on two
        # tracks no robot could travel between), same-moment (one team on two boxes at
        # once), disagree (one tracker track, two different answers -- informational).
        "labelConflicts": conflicts,
        "quality": {
            "samplesIn": q.get("samples"),
            "samplesOut": sum(len(r["samples"]) for r in out_robots),
            "tracks": q.get("tracks"),
            "offField": q.get("offField"),
            # Whether the camera-pose check ran at all is reported alongside its result,
            # so a zero here can be read as "none found" rather than "never looked".
            "viewChecked": q.get("viewChecked", False),
            "viewMoved": q.get("viewMoved", 0),
            "kinematicViolations": q.get("kinematicViolations"),
            "teleportGaps": sum(sum(1 for g in r["gaps"]
                                      if g.get("reason") == "teleport")
                                for r in out_robots),
            "unlinkedGaps": sum(sum(1 for g in r["gaps"]
                                     if g.get("reason") == "unlinked")
                                for r in out_robots),
            "meanCustody": round(
                sum(r["custody"] for r in out_robots) / max(len(out_robots), 1), 4),
            "custodyConflicts": len(robots_doc.get("custodyConflicts") or []),
            # Highest 1 s average speed on any route: a cheap "look here" signal for
            # identity swaps between robots far apart (see max_speed).
            "maxSpeed": max_speed(out_robots),
            # Labels that contradict each other -- a re-curation target the speeds may
            # not show. {n, t: first one} over impossible + same-moment pairs.
            "labelConflicts": {"n": len(serious),
                               "t": serious[0]["a"]["t"] if serious else None},
            # What rtrack.route_clean changed, so a route is never silently different
            # from the solver's answer. {"applied": false} unless run with --clean.
            "cleaning": ({"applied": True, **clean_stats} if clean_routes
                         else {"applied": False}),
            # Kalman (RTS) smoothing of each route before thinning; see rtrack.smooth.
            "smoothing": ({"applied": True, "model": "constant-velocity RTS",
                           "sigmaAccel": _SM.SIGMA_A,
                           "sigmaPos": _SM.SIGMA_Z}
                          if smooth_routes else {"applied": False}),
            "curated": bool(n_labels),
            "curatorLabels": n_labels,
            # "reviewed-gallery" | "legacy-gallery" | "anchors-only". See the note where
            # this is built: a route solved without appearance is a weaker claim than one
            # solved with it, and the app says which.
            "identity": identity,
        },
    }
    # OUR ROBOT'S LOG, WHEN WE HAVE IT, OUTRANKS THE VIDEO on both clock and position
    # (~0.2 m once aligned). A no-op for every match without one.
    from . import logtracks
    logtracks.overlay(doc)
    return doc


def curator_label_marks(match_key: str, positions: dict, t0: float) -> list[dict]:
    """[{t, f, team | flag, round}] for every curator label, t in match time. Frame
    times come from the projected samples, which cover every frame with a detection --
    and a label always sits on one."""
    p = C.TRACKER_ROOT / "corrections" / f"{match_key}_corrections.json"
    if not p.exists():
        return []
    try:
        labels = json.loads(p.read_text(encoding="utf-8")).get("labels") or []
    except (OSError, json.JSONDecodeError):
        return []
    t_of = {int(s["f"]): float(s["t"]) for s in positions.get("samples") or []}
    out = []
    for l in labels:
        f = int(l.get("f", -1))
        if f not in t_of:
            continue
        flag = next((k for k in ("notrobot", "mixed", "unknown") if l.get(k)), None)
        out.append({"t": round(t_of[f] - t0, 3), "f": f,
                    **({"flag": flag} if flag else {"team": str(l.get("team") or "")}),
                    **({"round": int(l["round"])} if l.get("round") is not None else {})})
    out.sort(key=lambda m: m["t"])
    return out


def validate(doc: dict) -> list[str]:
    """Cheap invariants. A consumer that trusts this file deserves them checked."""
    bad = []
    FL, FW = doc["field"]["sizeM"]
    slack = 1.0
    n = len(doc["robots"])
    if n != 6:
        bad.append(f"{n} robots, expected 6")
    for r in doc["robots"]:
        if not r["samples"]:
            bad.append(f"{r['team']}: no samples")
            continue
        ts = [s["t"] for s in r["samples"]]
        if ts != sorted(ts):
            bad.append(f"{r['team']}: samples not sorted by t")
        off = sum(1 for s in r["samples"]
                  if not (-slack <= s["x"] <= FL + slack
                          and -slack <= s["y"] <= FW + slack))
        if off:
            bad.append(f"{r['team']}: {off} sample(s) outside the field +-{slack} m")
    return bad


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Stage 3b: emit rtrack-tracks v1.")
    ap.add_argument("video")
    ap.add_argument("--match", required=True, help="TBA match key, e.g. 2026necmp_f1m3")
    ap.add_argument("--hz", type=float, default=DEFAULT_HZ,
                    help=f"output sample rate (default {DEFAULT_HZ}); the TRACKER rate "
                         f"is unaffected and must not be lowered -- see rtrack.track")
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--allow-stale", action="store_true",
                    help="export even when positions.json predates the labelling "
                         "(see build(); this published wrong routes once already)")
    ap.add_argument("--allow-unsafe-calibration", action="store_true",
                    help="write a route despite failed calibration admission checks. "
                         "Diagnostic use only; publishing still requires --publish.")
    ap.add_argument("--no-route-correction", action="store_true",
                    help="publish uncorrected samples even if calib/<camera>_route_"
                         "correction.json exists. For A/B checks; see rtrack.route_correction.")
    ap.add_argument("--no-smooth", action="store_true",
                    help="publish raw positions (thinned, not smoothed); see rtrack.smooth")
    ap.add_argument("--clean", action="store_true",
                    help="EXPERIMENTAL, off by default: apply rtrack.route_clean "
                         "(alliance-conflict, handover-momentum and partial-box fixes). "
                         "Not for publishing yet -- its colour check misreads robots "
                         "behind people and hub ramps, and it can drop curator-confirmed "
                         "data. See the module docstring.")
    ap.add_argument("--calib-from", default=None, metavar="VIDEO",
                    help="reuse another video's calibration (same camera)")
    ap.add_argument("--no-relay", action="store_true",
                    help="publish to public/tracks/ only, skipping the relay push. The "
                         "relay is how routes reach the app without a commit; this is "
                         "the escape hatch for rebuilding a back catalogue without "
                         "filling it.")
    ap.add_argument("--publish", action="store_true",
                    help="also copy into ../public/tracks/ so the app can fetch it")
    args = ap.parse_args(argv)

    C.ensure_dirs()
    stem = video_id(args.video)
    doc = build(stem, args.match, args.hz,
                # A CALIBRATION STEM IS NOT A VIDEO ID. video_id() resolves a YouTube id or a file in
                # data/raw/, and a calibration is named after the CAMERA -- which may have no video of
                # its own at all. 2026necmp1's calibration was clicked on qm1's footage and is now named
                # for the event, so `--calib-from 2026necmp1` raised "2026necmp1.mp4 does not exist" and
                # killed the export. load_calib only ever reads calib/<stem>.json, so the validation was
                # never buying anything.
                calib_stem=args.calib_from or None,
                allow_stale=args.allow_stale,
                allow_unsafe_calibration=args.allow_unsafe_calibration,
                route_correction=not args.no_route_correction,
                clean_routes=args.clean, smooth_routes=not args.no_smooth)

    problems = validate(doc)
    for p in problems:
        print(f"[export] WARNING: {p}")

    out = args.out or (C.STAGE3_DIR / f"{args.match}.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    kb = out.stat().st_size / 1024
    print(f"[export] {len(doc['robots'])} robots, "
          f"{doc['quality']['samplesOut']} samples at {args.hz} Hz, "
          f"{kb:.0f} KB -> {out}")

    if args.publish:
        dest = C.REPO_ROOT / "public" / "tracks" / f"{args.match}.json"
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(out, dest)
        print(f"[export] published -> {dest}")
        n = write_manifest(dest.parent)
        print(f"[export] manifest lists {n} match(es)")

        # AND TO THE RELAY, because writing public/tracks/ only reaches an app someone
        # has since committed and deployed. The watcher runs unattended: it curated,
        # solved, projected and exported ten 2026mawor matches that stayed invisible in
        # the app for exactly that reason. Pushing here makes the live path automatic
        # and leaves git as the durable one for past events and their archives.
        #
        # Never fatal. A relay that is unreachable, unconfigured or full must not fail
        # an export whose real output is already safely on disk.
        if not args.no_relay:
            try:
                from . import relay as _relay
                res = _relay.put("tracks", args.match, doc)
                print(f"[export] relay -> tracks/{args.match} "
                      f"({res.get('bytes', 0) / 1024:.0f} KB)")
            except Exception as e:
                print(f"[export] relay push skipped ({type(e).__name__}: {e}); "
                      f"public/tracks/ still needs committing for this one")
    return 1 if problems else 0


def write_manifest(tracks_dir: Path) -> int:
    """Rebuild public/tracks/index.json by scanning the directory.

    The app needs this because it CANNOT discover tracks any other way. Probing
    <matchKey>.json for every match of an event would be dozens of requests for files
    that usually do not exist, and a miss is indistinguishable from a hit without
    inspecting content-type (this host serves 200 + SPA HTML for absent files).

    More importantly it decouples the routes UI from `db.matches`, which holds
    QUALIFICATION MATCHES ONLY -- main.js:4173 skips anything with comp_level != 'qm'.
    Every playoff match, including the two finals exported so far, is invisible to the
    app through the normal schedule path. The manifest carries its own match metadata
    and team list so a consumer can find and load a match the schedule never lists, and
    can filter by team without downloading anything.

    Rebuilt by scanning rather than appended to, so deleting a file cleans up after
    itself.
    """
    rows = []
    for p in sorted(tracks_dir.glob("*.json")):
        if p.name == "index.json":
            continue
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            if d.get("schemaVersion") != 1:
                continue
            m, q = d.get("match") or {}, d.get("quality") or {}
            rows.append({
                "key": m.get("key") or p.stem,
                "eventKey": m.get("eventKey") or p.stem.split("_")[0],
                "compLevel": m.get("compLevel"),
                "setNumber": m.get("setNumber"),
                "matchNumber": m.get("matchNumber"),
                "videoId": (d.get("source") or {}).get("videoId"),
                "teams": [str(r.get("team")) for r in d.get("robots") or []],
                # Scheduled but not on the field: listed so a team's page can show the
                # match as a no-show instead of not showing it at all.
                "absent": [str(t) for t in d.get("absent") or []],
                "curated": bool(q.get("curated")),
                # So the Tracks tab can tell a gallery-backed route from an
                # anchors-only one without downloading every route document.
                "identityEvidence": ((q.get("identity") or {}).get("evidence")
                                     or "anchors-only"),
                "meanCustody": q.get("meanCustody"),
                # computed here when the route predates it, so no re-export is needed
                "maxSpeed": q.get("maxSpeed") or max_speed(d.get("robots") or []),
                "labelConflicts": q.get("labelConflicts"),
                # Routes from our robot's own log (rtrack.logtracks): the teams whose
                # route is the log, and whether the whole file is (no video at all).
                "robotLog": q.get("robotLog") or [],
                "logOnly": (d.get("source") or {}).get("provider") == "wpilog",
                "bytes": p.stat().st_size,
                # When this export was produced, so a consumer can tell a FINISHED
                # match from one whose curator answers arrived after it was last built.
                # Without it, "an answer exists on the relay" is indistinguishable from
                # "an answer is still waiting to be applied" -- answers are not deleted
                # when consumed, so a published match reads as pending forever.
                "exportedAt": (d.get("generator") or {}).get("createdAt"),
            })
        except Exception as e:
            print(f"[export] manifest: skipping {p.name} ({e})")
    # Per-event appearance-gallery coverage, so the app can show whether a match can be
    # auto-identified before anyone curates it. `reid` needs a team in the gallery to
    # vote for it at all; a match where all six are known should come back ~84% correct
    # (measured), one where none are is back to geometry alone (~13%).
    gallery = {}
    for ev in sorted({r["eventKey"] for r in rows if r.get("eventKey")}):
        gp = C.STAGE3_DIR / f"{ev}_gallery.npz"
        if not gp.exists():
            continue
        try:
            import numpy as np
            z = np.load(gp, allow_pickle=False)
            gallery[ev] = {str(t): int(c) for t, c in zip(z["teams"], z["count"])}
        except Exception as e:
            print(f"[export] manifest: could not read {gp.name} ({e})")
    for r in rows:
        known = gallery.get(r.get("eventKey"), {})
        teams = r.get("teams") or []
        r["galleryKnown"] = sum(1 for t in teams if t in known)
        r["galleryTotal"] = len(teams)

    doc = {"schemaVersion": 1,
           "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")
           .replace("+00:00", "Z"),
           "gallery": gallery,
           "matches": rows}
    (tracks_dir / "index.json").write_text(json.dumps(doc, indent=1), encoding="utf-8")
    return len(rows)


if __name__ == "__main__":
    raise SystemExit(main())
