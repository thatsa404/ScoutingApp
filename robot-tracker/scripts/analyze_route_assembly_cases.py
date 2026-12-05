"""Classify correct-appearance anchors that production parks or misassigns."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path

import numpy as np

from rtrack import config as C
from rtrack import continuity as CT
from rtrack import corrections as CO
from rtrack import solve as S
from rtrack.robots import conflicts, positions_by_det, track_info


ROOT = C.OUT_DIR / "investigations" / "route_solver_eval"


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def jsonl(path: Path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def nearest(rows_by_frame: dict[int, list[dict]], xy, frame: int,
            max_px: float = 90.0) -> tuple[dict | None, float | None]:
    best, best_d2 = None, None
    for det in rows_by_frame.get(int(frame), ()):
        x1, y1, x2, y2 = det["xyxy"]
        d2 = ((x1 + x2) / 2 - xy[0]) ** 2 + ((y1 + y2) / 2 - xy[1]) ** 2
        if best_d2 is None or d2 < best_d2:
            best, best_d2 = det, d2
    distance = best_d2 ** 0.5 if best_d2 is not None else None
    return (best if distance is not None and distance <= max_px else None, distance)


def local_tally(tid: int, track_sources: dict[int, dict[int, tuple[float, float]]],
                identity: dict) -> Counter:
    votes = []
    for source, (lo, hi) in track_sources.get(tid, {}).items():
        for time, team in identity.get("tracks", {}).get(str(source), {}).get(
                "voteList", ()):
            if lo <= float(time) <= hi:
                votes.append((float(time), str(team)))
    votes.sort()
    cap = int(identity.get("tallyVoteCap", 24))
    if cap > 0 and len(votes) > cap:
        picks = np.linspace(0, len(votes) - 1, cap).astype(int)
        votes = [votes[int(i)] for i in picks]
    return Counter(team for _time, team in votes)


def local_mean_scores(tid: int,
                      track_sources: dict[int, dict[int, tuple[float, float]]],
                      identity: dict) -> dict[str, float]:
    rows = []
    for source, (lo, hi) in track_sources.get(tid, {}).items():
        for time, values in identity.get("tracks", {}).get(str(source), {}).get(
                "scoreList", ()):
            if lo <= float(time) <= hi:
                rows.append((float(time), values))
    rows.sort(key=lambda item: item[0])
    cap = int(identity.get("tallyVoteCap", 24))
    if cap > 0 and len(rows) > cap:
        picks = np.linspace(0, len(rows) - 1, cap).astype(int)
        rows = [rows[int(i)] for i in picks]
    if not rows:
        return {}
    mean = np.asarray([values for _time, values in rows], np.float64).mean(axis=0)
    return {str(team): round(float(value), 6)
            for team, value in zip(identity.get("teams", ()), mean)}


def codetection_metrics(rows: list[dict], a: int, b: int) -> dict:
    values = []
    for row in rows:
        da = next((d for d in row["dets"] if int(d["tid"]) == a), None)
        db = next((d for d in row["dets"] if int(d["tid"]) == b), None)
        if da is None or db is None:
            continue
        ax1, ay1, ax2, ay2 = map(float, da["xyxy"])
        bx1, by1, bx2, by2 = map(float, db["xyxy"])
        iw = max(0.0, min(ax2, bx2) - max(ax1, bx1))
        ih = max(0.0, min(ay2, by2) - max(ay1, by1))
        area_a, area_b = (ax2 - ax1) * (ay2 - ay1), (bx2 - bx1) * (by2 - by1)
        union = area_a + area_b - iw * ih
        width = max(ax2 - ax1, bx2 - bx1, 1.0)
        height = max(min(ay2 - ay1, by2 - by1), 1.0)
        values.append((abs((ax1 + ax2) / 2 - (bx1 + bx2) / 2) / width,
                       ih / height, iw * ih / union if union > 0 else 0.0,
                       float(row["t"])))
    if not values:
        return {"sharedFrames": 0, "duplicateGeometry": False}
    dx, vov, iou, times = zip(*values)
    mdx, mvov, miou = map(float, (np.median(dx), np.median(vov), np.median(iou)))
    return {"sharedFrames": len(values), "firstSharedS": round(min(times), 3),
            "lastSharedS": round(max(times), 3), "medianDxWidths": round(mdx, 3),
            "medianVerticalOverlap": round(mvov, 3), "medianIou": round(miou, 3),
            "duplicateGeometry": bool(mdx < 0.6 and mvov > 0.25 and miou > 0.35)}


def kinematic_metrics(a: dict, b: dict, mult: float = 1.5) -> dict:
    worst = None
    for ta, xa, ya in a.get("path", ()):
        for tb, xb, yb in b.get("path", ()):
            dt = abs(float(tb) - float(ta))
            # Once the allowed distance exceeds the field diagonal this pair cannot
            # produce the hard exclusion and need not enter the report.
            allowed = mult * S.distance_budget(dt)
            if allowed >= 18.4:
                continue
            distance = float(np.hypot(xb - xa, yb - ya))
            ratio = distance / max(allowed, 1e-9)
            if worst is None or ratio > worst[0]:
                worst = (ratio, dt, distance, allowed, ta, tb)
    if worst is None:
        return {}
    ratio, dt, distance, allowed, ta, tb = worst
    return {"worstRatioToHardBound": round(ratio, 3),
            "deltaTimeS": round(dt, 3), "distanceM": round(distance, 3),
            "allowedDistanceM": round(allowed, 3),
            "timesS": [round(float(ta), 3), round(float(tb), 3)],
            "interleaved": not (a["t1"] <= b["t0"] or b["t1"] <= a["t0"])}


def direct_claim_score(tid: int, team: str, tally: Counter, info: dict,
                       team_alliance: dict[str, str]) -> int:
    """The fragment-local part of production's objective for claiming ``team``."""
    weights = S.Weights()
    score = weights.vote * int(tally.get(team, 0))
    track = info.get(tid, {})
    alliance = track.get("alliance")
    if alliance and alliance != team_alliance[team]:
        score -= int(round(weights.alli * track.get("alliConf", 1.0)))
    # Assigning the fragment avoids the parking cost. Pair terms are deliberately not
    # included: this number isolates whether the incumbent already wins locally.
    score += int(weights.park * math.log1p(track.get("n", 0)))
    return score


def group_pair_penalty(tid: int, members: set[int], info: dict) -> int:
    """Production soft motion+gap cost against the rest of one current team group."""
    weights = S.Weights()
    total = 0
    if tid not in info:
        return total
    for other in members:
        if other == tid or other not in info:
            continue
        a, b = info[tid], info[other]
        if a["t1"] <= b["t0"]:
            lo, hi = a, b
        elif b["t1"] <= a["t0"]:
            lo, hi = b, a
        else:
            continue
        kin, gap = S._pair_cost(lo, hi, weights)
        total += kin + gap
    return total


def score_margin(scores: dict[str, float], truth: str,
                 team_alliance: dict[str, str]) -> float | None:
    if truth not in scores:
        return None
    peers = [scores[team] for team, alliance in team_alliance.items()
             if alliance == team_alliance[truth] and team != truth and team in scores]
    if not peers:
        return None
    return round(float(scores[truth] - max(peers)), 6)


def main() -> int:
    global ROOT
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--identity-dir", type=Path, default=None,
                        help="optional identities carrying diagnostic scoreList data")
    args = parser.parse_args()
    ROOT = args.root
    summary = read(ROOT / "summary.json")
    anchors = summary["anchors"]
    cases = []

    for stem in sorted({a["match"] for a in anchors}):
        original_path = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        original = jsonl(original_path)
        correction = read(C.TRACKER_ROOT / "corrections" /
                          f"{stem}_corrections.json")
        human = [x for x in correction.get("labels", [])
                 if x.get("src") == "human" and x.get("team")]
        resolved = [x for x in CO.resolve(original, human) if x.get("ok")]
        xy_by_key = {(int(x["f"]), int(x["tid"]), str(x["team"])): x["xy"]
                     for x in resolved}

        out_dir = ROOT / "production" / stem
        final_rows = jsonl(out_dir / f"{stem}_labeled.jsonl")
        by_frame = {int(row["f"]): row["dets"] for row in final_rows}
        robot = read(out_dir / f"{stem}_robots.json")
        identity_dir = args.identity_dir or (ROOT / "identity")
        identity = read(identity_dir / f"{stem}.json")
        final_human_tally = defaultdict(Counter)
        for label in CO.resolve(final_rows, human):
            if label.get("ok") and label.get("tid") is not None:
                final_human_tally[int(label["tid"])][str(label["team"])] += 1
        teams = [str(x) for x in robot["teams"]["red"] + robot["teams"]["blue"]]
        team_alliance = {team: ("red" if i < 3 else "blue")
                         for i, team in enumerate(teams)}
        team_tracks = defaultdict(set)
        track_team = {}
        for group in robot["groups"].values():
            team = str(group["team"])
            for tid in group["tracks"]:
                team_tracks[team].add(int(tid))
                track_team[int(tid)] = team

        track_sources = defaultdict(dict)
        for row in final_rows:
            for det in row["dets"]:
                tid = int(det["tid"])
                if tid < 0:
                    continue
                source = int(det.get("source_tid", det.get("orig_tid", tid)))
                span = track_sources[tid].get(source)
                track_sources[tid][source] = ((row["t"], row["t"]) if span is None
                                              else (min(span[0], row["t"]),
                                                    max(span[1], row["t"])))

        con = conflicts(final_rows)
        positions = read(C.STAGE2_DIR / f"{stem}_prepos.json")
        pos_at = positions_by_det(positions, original_path)
        info = track_info(final_rows, positions, pos_at=pos_at)
        continuity = CT.candidates(info, con, max_gap_s=3.0,
                                   max_per_successor=3, weight=50)
        continuity_by_track = defaultdict(list)
        for edge in continuity:
            continuity_by_track[int(edge["a"])].append(("out", edge, int(edge["b"])))
            continuity_by_track[int(edge["b"])].append(("in", edge, int(edge["a"])))

        for anchor in (a for a in anchors if a["match"] == stem):
            if anchor.get("appearanceSample") != anchor["truth"]:
                continue
            xy = xy_by_key.get((int(anchor["frame"]), int(anchor["sourceTrack"]),
                                str(anchor["truth"])))
            if xy is None:
                continue
            det, distance = nearest(by_frame, xy, int(anchor["frame"]))
            if det is None:
                continue
            status = ("parked" if not det.get("team") else
                      ("correct" if str(det["team"]) == anchor["truth"] else "wrong"))
            if status not in ("parked", "wrong"):
                continue
            tid = int(det["tid"])
            tally = local_tally(tid, track_sources, identity)
            mean_scores = local_mean_scores(tid, track_sources, identity)
            local_top = tally.most_common(1)[0][0] if tally else None
            blocks = {}
            for team in teams:
                members = team_tracks.get(team, set())
                co = sorted(con.get(tid, set()) & members)
                kin = sorted(other for other in members
                             if other in info and tid in info and other not in co
                             and S.pair_forbidden(info[tid], info[other], 1.5))
                blocks[team] = {"coDetection": co, "kinematic": kin,
                                "blocked": bool(co or kin)}

            truth_block = blocks[str(anchor["truth"])]
            if status == "parked":
                if truth_block["coDetection"]:
                    category = "parked:truth-blocked-by-codetection"
                elif truth_block["kinematic"]:
                    category = "parked:truth-blocked-by-kinematics"
                elif all(item["blocked"] for item in blocks.values()):
                    category = "parked:all-teams-hard-blocked"
                else:
                    category = "parked:truth-feasible-objective-choice"
            elif local_top == str(anchor["truth"]):
                category = "wrong:solver-overrode-correct-segment-tally"
            elif local_top is None:
                category = "wrong:no-local-votes"
            else:
                category = "wrong:segment-tally-not-truth"

            competitors = []
            truth_blockers = set(truth_block["coDetection"] +
                                 truth_block["kinematic"])
            target_pair_penalty = group_pair_penalty(
                tid, team_tracks[str(anchor["truth"])] - truth_blockers, info)
            for other in truth_block["coDetection"] + truth_block["kinematic"]:
                other_tally = local_tally(other, track_sources, identity)
                other_scores = local_mean_scores(other, track_sources, identity)
                co_detected = other in truth_block["coDetection"]
                kin_forbidden = other in truth_block["kinematic"]
                competitors.append({"track": other,
                                    "assignedTeam": track_team.get(other),
                                    "localAppearanceTop": (other_tally.most_common(1)[0][0]
                                                           if other_tally else None),
                                    "localTally": dict(other_tally),
                                    "meanTeamScores": other_scores,
                                    "truthSimilarity": other_scores.get(
                                        str(anchor["truth"])),
                                    "truthMargin": score_margin(
                                        other_scores, str(anchor["truth"]),
                                        team_alliance),
                                    "curatorTop": (final_human_tally[other].most_common(1)[0][0]
                                                   if final_human_tally[other] else None),
                                    "curatorTally": dict(final_human_tally[other]),
                                    "directTruthScore": direct_claim_score(
                                        other, str(anchor["truth"]), other_tally, info,
                                        team_alliance),
                                    "truthGroupPairPenalty": group_pair_penalty(
                                        other,
                                        team_tracks[str(anchor["truth"])] - {other},
                                        info),
                                    "coDetected": co_detected,
                                    "kinematicallyForbidden": kin_forbidden,
                                    "coDetectionMetrics": (codetection_metrics(
                                        final_rows, tid, other) if co_detected else None),
                                    "kinematicMetrics": (kinematic_metrics(
                                        info[tid], info[other]) if kin_forbidden else None)})

            co_comp = [x for x in competitors if x["coDetected"]]
            kin_comp = [x for x in competitors if x["kinematicallyForbidden"]]
            if any(x["curatorTop"] and x["curatorTop"] != str(anchor["truth"])
                   for x in co_comp):
                diagnosis = "known-wrong-codetection-incumbent"
            elif any(x["coDetectionMetrics"].get("duplicateGeometry") for x in co_comp):
                diagnosis = "unmerged-duplicate-geometry"
            elif any(x["curatorTop"] == str(anchor["truth"]) for x in co_comp):
                diagnosis = "codetected-incumbent-also-curated-as-truth"
            elif co_comp:
                diagnosis = "unlabelled-codetection-incumbent"
            elif any(x["curatorTop"] and x["curatorTop"] != str(anchor["truth"])
                     for x in kin_comp):
                diagnosis = "known-wrong-kinematic-incumbent"
            elif any(x["curatorTop"] == str(anchor["truth"]) for x in kin_comp):
                diagnosis = "kinematic-conflict-within-curated-truth"
            elif kin_comp:
                diagnosis = "unlabelled-kinematic-incumbent"
            else:
                diagnosis = "truth-team-not-hard-blocked"

            continuity_candidates = []
            for direction, edge, other in continuity_by_track.get(tid, ()):
                other_tally = local_tally(other, track_sources, identity)
                continuity_candidates.append({
                    "direction": direction, "track": other,
                    "score": edge["score"], "gapS": edge["gapS"],
                    "distanceM": edge["distanceM"],
                    "localAppearanceTop": (other_tally.most_common(1)[0][0]
                                           if other_tally else None),
                    "curatorTop": (final_human_tally[other].most_common(1)[0][0]
                                   if final_human_tally[other] else None),
                })

            cases.append({
                "match": stem, "frame": int(anchor["frame"]),
                "time": round(float(anchor["time"]), 3),
                "truth": str(anchor["truth"]), "status": status,
                "assignedTeam": str(det["team"]) if det.get("team") else None,
                "finalTrack": tid, "sourceTrack": int(anchor["sourceTrack"]),
                "localAppearanceTop": local_top, "localTally": dict(tally),
                "meanTeamScores": mean_scores,
                "truthSimilarity": mean_scores.get(str(anchor["truth"])),
                "truthMargin": score_margin(mean_scores, str(anchor["truth"]),
                                             team_alliance),
                "directTruthScore": direct_claim_score(
                    tid, str(anchor["truth"]), tally, info, team_alliance),
                "truthGroupPairPenalty": target_pair_penalty,
                "detections": info.get(tid, {}).get("n", 0),
                "fragmentCuratorTally": dict(final_human_tally[tid]),
                "trackAlliance": info.get(tid, {}).get("alliance"),
                "truthAlliance": team_alliance[str(anchor["truth"])],
                "truthBlocked": truth_block,
                "blockedTeamCount": sum(item["blocked"] for item in blocks.values()),
                "category": category, "truthCompetitors": competitors,
                "continuityCandidates": continuity_candidates,
                "blockingDiagnosis": diagnosis,
                "anchorDistancePx": round(float(distance), 2),
            })

    categories = Counter(case["category"] for case in cases)
    unique = {(x["match"], x["finalTrack"], x["truth"], x["status"]): x
              for x in cases}
    unique_categories = Counter(case["category"] for case in unique.values())
    blocking_diagnoses = Counter(case["blockingDiagnosis"] for case in unique.values())
    co_edges = [comp for case in unique.values() for comp in case["truthCompetitors"]
                if comp["coDetected"]]
    kin_edges = [comp for case in unique.values() for comp in case["truthCompetitors"]
                 if comp["kinematicallyForbidden"]]
    truth_continuity = sum(any(edge["curatorTop"] == case["truth"]
                               for edge in case["continuityCandidates"])
                           for case in unique.values())
    other_continuity = sum(any(edge["curatorTop"] and
                               edge["curatorTop"] != case["truth"]
                               for edge in case["continuityCandidates"])
                           for case in unique.values())
    by_match = defaultdict(Counter)
    by_team = defaultdict(Counter)
    for case in cases:
        by_match[case["match"]][case["category"]] += 1
        by_team[case["truth"]][case["category"]] += 1
    result = {"caseCount": len(cases), "uniqueFragmentCount": len(unique),
              "categories": dict(categories),
              "uniqueFragmentCategories": dict(unique_categories),
              "uniqueFragmentBlockingDiagnoses": dict(blocking_diagnoses),
              "constraintDiagnostics": {
                  "fragmentsWithCuratedTruthContinuityCandidate": truth_continuity,
                  "fragmentsWithCuratedOtherContinuityCandidate": other_continuity,
                  "coDetectionEdges": len(co_edges),
                  "duplicateGeometryEdges": sum(
                      bool(x["coDetectionMetrics"].get("duplicateGeometry"))
                      for x in co_edges),
                  "coDetectionBlockerCuratorEvidence": dict(Counter(
                      "truth" if comp["curatorTop"] == case["truth"] else
                      "other" if comp["curatorTop"] else "unlabelled"
                      for case in unique.values()
                      for comp in case["truthCompetitors"] if comp["coDetected"])),
                  "kinematicEdges": len(kin_edges),
                  "kinematicInterleavedEdges": sum(
                      bool(x["kinematicMetrics"].get("interleaved")) for x in kin_edges),
                  "kinematicBlockerCuratorEvidence": dict(Counter(
                      "truth" if comp["curatorTop"] == case["truth"] else
                      "other" if comp["curatorTop"] else "unlabelled"
                      for case in unique.values()
                      for comp in case["truthCompetitors"]
                      if comp["kinematicallyForbidden"])),
              },
              "byMatch": {k: dict(v) for k, v in by_match.items()},
              "byTeam": {k: dict(v) for k, v in by_team.items()},
              "cases": cases}
    out = ROOT / "route_assembly_cases.json"
    out.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k != "cases"}, indent=2))
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
