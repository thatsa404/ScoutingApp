"""Explain where held-out route-solver anchor coverage is being lost."""

from __future__ import annotations

from collections import Counter, defaultdict
import json
from pathlib import Path

import numpy as np

from rtrack import config as C
from rtrack import corrections as CO
from rtrack.robots import drop_offfield, drop_offview


ROOT = C.OUT_DIR / "investigations" / "route_solver_eval"
MATCHES = (17, 18, 19, 24, 25)
FIELDS = ("production", "pathFlow50")


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def jsonl(path: Path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def gallery_matches() -> dict[str, set[str]]:
    meta = read(C.OUT_DIR / "gallery" / "2026" / "latest.json")
    z = np.load(Path(meta["path"]), allow_pickle=False)
    result = defaultdict(set)
    for season_team, match in zip(z["seasonTeam"].astype(str),
                                  z["sourceMatch"].astype(str)):
        result[season_team.split(":", 1)[-1]].add(match)
    return result


def closest_status(by_frame: dict[int, list[dict]], anchor: dict) -> str:
    # The evaluation already used 90 px to associate an anchor. A prediction of None
    # means either a nearby parked detection or no surviving nearby detection; split
    # those cases here because they imply very different remedies.
    if "xy" not in anchor:
        return "anchor-not-found"
    lx, ly = anchor["xy"]
    best, d2 = None, None
    for det in by_frame.get(int(anchor["frame"]), ()):
        x1, y1, x2, y2 = det["xyxy"]
        value = ((x1 + x2) / 2 - lx) ** 2 + ((y1 + y2) / 2 - ly) ** 2
        if d2 is None or value < d2:
            best, d2 = det, value
    if best is None or d2 ** 0.5 > 90:
        return "removed-or-no-nearby-detection"
    if not best.get("team"):
        return "parked"
    return "correct" if str(best["team"]) == anchor["truth"] else "wrong"


def has_nearby(by_frame: dict[int, list[dict]], anchor: dict,
               max_px: float = 90.0) -> bool:
    if "xy" not in anchor:
        return False
    lx, ly = anchor["xy"]
    return any((((d["xyxy"][0] + d["xyxy"][2]) / 2 - lx) ** 2 +
                ((d["xyxy"][1] + d["xyxy"][3]) / 2 - ly) ** 2) ** 0.5 <= max_px
               for d in by_frame.get(int(anchor["frame"]), ()))


def transition(anchor: dict, field: str, status: str) -> str:
    appearance = "appearance-correct" if anchor["appearanceSample"] == anchor["truth"] \
        else "appearance-wrong"
    return f"{appearance}->{status}"


def main() -> int:
    current = read(ROOT / "summary.json")
    docs = ([current] if set(current.get("matches", ())) >= set(MATCHES)
            else [read(ROOT / "summary_qm17.json"), current])
    anchors = [a for doc in docs for a in doc["anchors"]]
    for stem in sorted({a["match"] for a in anchors}):
        original = jsonl(C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl")
        correction = read(C.TRACKER_ROOT / "corrections" /
                          f"{stem}_corrections.json")
        human = [x for x in correction.get("labels", [])
                 if x.get("src") == "human" and x.get("team")]
        resolved = [x for x in CO.resolve(original, human) if x.get("ok")]
        xy_by_key = {(int(x["f"]), int(x["tid"]), str(x["team"])): x["xy"]
                     for x in resolved}
        for anchor in (a for a in anchors if a["match"] == stem):
            xy = xy_by_key.get((anchor["frame"], anchor["sourceTrack"],
                                anchor["truth"]))
            if xy is not None:
                anchor["xy"] = xy
        view_rows, _n_view, _n_total = drop_offview(original, stem)
        field_rows, _n_field, _n_after_view = drop_offfield(
            view_rows, stem, calib_stem="2026mawor")
        original_by_frame = {int(r["f"]): r["dets"] for r in original}
        view_by_frame = {int(r["f"]): r["dets"] for r in view_rows}
        field_by_frame = {int(r["f"]): r["dets"] for r in field_rows}
        for anchor in (a for a in anchors if a["match"] == stem):
            if not has_nearby(original_by_frame, anchor):
                anchor["preprocessRemovalStage"] = "unresolved-original"
            elif not has_nearby(view_by_frame, anchor):
                anchor["preprocessRemovalStage"] = "view-filter"
            elif not has_nearby(field_by_frame, anchor):
                anchor["preprocessRemovalStage"] = "field-filter"
            else:
                anchor["preprocessRemovalStage"] = "survived-field-filter"
    gmatches = gallery_matches()
    output_rows = {}
    for field in FIELDS:
        for n in MATCHES:
            stem = f"2026mawor_qm{n}"
            path = ROOT / field / stem / f"{stem}_labeled.jsonl"
            output_rows[(field, stem)] = {
                int(row["f"]): row["dets"] for row in jsonl(path)}

    transitions = {field: Counter() for field in FIELDS}
    preprocessing = Counter(a.get("preprocessRemovalStage", "unknown") for a in anchors)
    status_by_match = {field: defaultdict(Counter) for field in FIELDS}
    status_by_depth = {field: defaultdict(Counter) for field in FIELDS}
    for anchor in anchors:
        stem = anchor["match"]
        depth = len(gmatches.get(anchor["truth"], set()) - {stem})
        anchor["availableGalleryMatches"] = depth
        for field in FIELDS:
            status = closest_status(output_rows[(field, stem)], anchor)
            anchor[f"{field}Status"] = status
            transitions[field][transition(anchor, field, status)] += 1
            status_by_match[field][stem][status] += 1
            status_by_depth[field][str(depth)][status] += 1

    route_health = {}
    aggregate = {}
    for field in FIELDS:
        counts = Counter(a[f"{field}Status"] for a in anchors)
        assigned = counts["correct"] + counts["wrong"]
        aggregate[field] = {
            **dict(counts),
            "assignedAccuracyPct": round(100 * counts["correct"] / assigned, 2),
            "anchorCoveragePct": round(100 * assigned / len(anchors), 2),
            "effectiveCorrectPct": round(100 * counts["correct"] / len(anchors), 2),
        }
        route_health[field] = {}
        for n in MATCHES:
            stem = f"2026mawor_qm{n}"
            robot = read(ROOT / field / stem / f"{stem}_robots.json")
            labeled = output_rows[(field, stem)]
            detections = [d for dets in labeled.values() for d in dets]
            named = sum(bool(d.get("team")) for d in detections)
            custody = robot.get("custody", {})
            route_health[field][stem] = {
                "namedDetectionPct": round(100 * named / len(detections), 2),
                "parkedTracks": len(robot.get("parked", [])),
                "meanCustodyPct": round(sum(x["pct"] for x in custody.values()) /
                                        len(custody), 2) if custody else None,
                "meanLongestGapS": round(sum(x["longestGapS"] for x in custody.values()) /
                                         len(custody), 2) if custody else None,
                "worstLongestGapS": max((x["longestGapS"] for x in custody.values()),
                                        default=None),
                "selectedContinuityEdges": len(
                    robot.get("continuity", {}).get("selected", [])),
            }

    result = {
        "anchors": len(anchors),
        "preprocessing": dict(preprocessing),
        "aggregate": aggregate,
        "transitions": {k: dict(v) for k, v in transitions.items()},
        "statusByMatch": {field: {m: dict(c) for m, c in values.items()}
                          for field, values in status_by_match.items()},
        "statusByGalleryDepth": {field: {d: dict(c) for d, c in values.items()}
                                 for field, values in status_by_depth.items()},
        "routeHealth": route_health,
    }
    out = ROOT / "coverage_diagnosis.json"
    out.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
