"""Known non-robots: fixed objects the curator keeps calling "not a robot" on one camera.

    uv run -m rtrack.static_prior build 2026gal          # cache the event's boxes
    uv run -m rtrack.static_prior show 2026gal_qm11      # what it would drop in a match

A fixed camera sees the same fixed objects in every match -- a cart against the barrier,
a field-side stand -- and the detector fires on some of them. On 2026gal the curator
answered "not a robot" 37 times across 12 matches on the one in the bottom-right corner,
and 97 times across 21 on its twin in the bottom-left. Those answers are evidence about
the CAMERA, not just the match they were given in, and until now each match had to be
told again.

Worse than the curation time: when a team's robot is out of view, the solver fills the
gap with whatever track is left, and a static object is a long, cheap-to-assign track.
2026gal_qm11 gave the bottom-right cart to 1768 for seven seconds of auto.

So a track that SITS STILL on a box the curator has called "not a robot" in at least
MIN_MATCHES other matches of the same camera gets an in-memory notrobot label, and the
existing correction path (cut and drop) handles the rest. Never a label written to disk,
and never on a track the curator gave a team: a person's answer about this match beats
a pattern from other ones.
"""

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

from . import config as C

IOU_MIN = 0.5            # a detection "is" a known box at this overlap
MIN_MATCHES = 3          # boxes from at least this many OTHER matches must agree
NOTROBOT_RATIO = 4       # ...and outnumber the matches where a team was named there
# Share of the track's detections that must sit on known boxes, at the looser COVER_IOU:
# a fixed object is often PART-hidden -- 2026gal_qm11's cart was a 24 px sliver at the
# frame edge while a referee walked off it, then 125 px wide for the rest of auto.
COVER_MIN = 0.7
COVER_IOU = 0.3
STATIC_PX = 60           # and the track's box centre must stay within this span
MIN_DETS = 10


def _iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


def _cache_path(camera: str) -> Path:
    return C.STAGE3_DIR / f"{camera}_static_prior.json"


def build(camera: str, matches: list[str] | None = None) -> dict:
    """Every curator notrobot answer on this camera, as the detection box it was given on."""
    from . import corrections as CO
    corr_dir = C.TRACKER_ROOT / "corrections"
    keys = matches or sorted(p.name[:-len("_corrections.json")]
                             for p in corr_dir.glob(f"{camera}_*_corrections.json"))
    boxes = []
    for key in keys:
        lab = C.STAGE3_DIR / f"{key}_labeled.jsonl"
        cp = corr_dir / f"{key}_corrections.json"
        if not (lab.exists() and cp.exists()):
            continue
        # TEAM answers too: a spot where robots also get named (a corner robots park in)
        # is not a fixed object, however often something there was not a robot.
        labels = [l for l in json.loads(cp.read_text(encoding="utf-8"))["labels"]
                  if (l.get("notrobot") or l.get("team")) and l.get("src", "human") == "human"]
        if not labels:
            continue
        want = {int(l["f"]) for l in labels}
        rows = []
        with open(lab, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                if r["f"] in want:
                    rows.append(r)
        by_f = {r["f"]: r for r in rows}
        for l in labels:
            r = by_f.get(int(l["f"]))
            if not r:
                continue
            best = min(r["dets"], default=None, key=lambda d: math.dist(
                ((d["xyxy"][0] + d["xyxy"][2]) / 2, (d["xyxy"][1] + d["xyxy"][3]) / 2), l["xy"]))
            if best is None or math.dist(((best["xyxy"][0] + best["xyxy"][2]) / 2,
                                          (best["xyxy"][1] + best["xyxy"][3]) / 2),
                                         l["xy"]) > CO.MATCH_PX:
                continue
            boxes.append({"match": key, "xyxy": [round(float(v), 1) for v in best["xyxy"]],
                          "kind": "notrobot" if l.get("notrobot") else "team"})
    doc = {"camera": camera, "boxes": boxes,
           "matches": len({b["match"] for b in boxes if b["kind"] == "notrobot"})}
    _cache_path(camera).write_text(json.dumps(doc), encoding="utf-8")
    return doc


def load(camera: str) -> dict | None:
    p = _cache_path(camera)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def find(rows, match_key: str, camera: str, human_labels: list[dict],
         prior: dict | None = None) -> list[dict]:
    """Synthetic notrobot labels for the static known-object tracks of this match.

    Boxes from THIS match are ignored, so the prior only ever carries what other matches
    taught it -- which is also what makes it honest to evaluate on held-out labels."""
    from . import corrections as CO
    prior = prior or load(camera)
    if not prior:
        return []
    known = [b for b in prior["boxes"] if b["match"] != match_key]
    if not known:
        return []
    # Tracks a curator gave a team in this match: never overridden.
    teamed = {r["tid"] for r in CO.resolve(rows, [l for l in human_labels if l.get("team")])
              if r["ok"]}
    per = defaultdict(list)
    for r in rows:
        for d in r["dets"]:
            if d["tid"] >= 0:
                per[d["tid"]].append((r["f"], d["xyxy"]))
    out = []
    for tid, ds in per.items():
        if tid in teamed or len(ds) < MIN_DETS:
            continue
        cx = [(b[0] + b[2]) / 2 for _, b in ds]
        cy = [(b[1] + b[3]) / 2 for _, b in ds]
        if max(cx) - min(cx) > STATIC_PX or max(cy) - min(cy) > STATIC_PX:
            continue
        # Representative box, then the matches whose known boxes overlap it.
        mid = ds[len(ds) // 2][1]
        support = {b["match"] for b in known
                   if b.get("kind", "notrobot") == "notrobot" and _iou(mid, b["xyxy"]) >= IOU_MIN}
        robots = {b["match"] for b in known
                  if b.get("kind") == "team" and _iou(mid, b["xyxy"]) >= IOU_MIN}
        if len(support) < MIN_MATCHES or len(support) < NOTROBOT_RATIO * len(robots):
            continue
        near = [b["xyxy"] for b in known if b.get("kind", "notrobot") == "notrobot"
                and b["match"] in support and _iou(mid, b["xyxy"]) >= IOU_MIN * 0.6]
        on = sum(1 for _, b in ds if any(_iou(b, k) >= COVER_IOU for k in near))
        if on < COVER_MIN * len(ds):
            continue
        f, b = ds[len(ds) // 2]
        out.append({"f": int(f), "xy": [round((b[0] + b[2]) / 2, 1), round((b[1] + b[3]) / 2, 1)],
                    "notrobot": True, "src": "prior", "tid": int(tid),
                    "support": len(support), "dets": len(ds)})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Fixed objects the curator calls not-a-robot.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build"); b.add_argument("camera")
    s = sub.add_parser("show"); s.add_argument("match"); s.add_argument("--camera", default=None)
    a = ap.parse_args(argv)
    if a.cmd == "build":
        doc = build(a.camera)
        nr = sum(1 for b in doc["boxes"] if b["kind"] == "notrobot")
        print(f"[static_prior] {a.camera}: {nr} not-a-robot and {len(doc['boxes']) - nr} "
              f"team boxes from {doc['matches']} matches -> {_cache_path(a.camera)}")
        return 0
    cam = a.camera or a.match.split("_")[0]
    rows = [json.loads(l) for l in open(C.STAGE3_DIR / f"{a.match}_labeled.jsonl", encoding="utf-8")]
    cp = C.TRACKER_ROOT / "corrections" / f"{a.match}_corrections.json"
    labels = json.loads(cp.read_text(encoding="utf-8"))["labels"] if cp.exists() else []
    for x in find(rows, a.match, cam, labels):
        team = next((d.get("team") for r in rows for d in r["dets"] if d["tid"] == x["tid"]), None)
        print(f"  tid {x['tid']}: {x['dets']} dets at {x['xy']}, seen as not-a-robot in "
              f"{x['support']} other matches; currently assigned {team}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
