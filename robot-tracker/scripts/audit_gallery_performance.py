"""Measure which gallery/re-identification factors limit MAWOR appearance accuracy."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path

import numpy as np

from rtrack import config as C
from rtrack import corrections as CO
from rtrack.gallery_review import active_decisions, load_manifest
from rtrack.reid import appear_npz


def norm(a: np.ndarray) -> np.ndarray:
    return a / (np.linalg.norm(a, axis=1, keepdims=True) + 1e-9)


def pct(ok: int, n: int) -> float | None:
    return round(100.0 * ok / n, 2) if n else None


def nearest_label(labels: list[tuple[float, str]], at: float):
    if not labels:
        return None, None
    t, team = min(labels, key=lambda x: abs(x[0] - at))
    return team, abs(t - at)


def team_winner(scores: np.ndarray, teams: np.ndarray, method: str = "max") -> str:
    best = None
    for team in sorted(set(teams.tolist())):
        values = scores[teams == team]
        if method == "max":
            value = float(values.max())
        elif method == "top3":
            value = float(np.sort(values)[-min(3, len(values)):].mean())
        elif method == "mean":
            value = float(values.mean())
        else:
            raise ValueError(method)
        if best is None or value > best[0]:
            best = value, team
    return best[1]


def grouped(rows: list[dict], key, pred="correct") -> dict:
    out = {}
    for row in rows:
        label = key(row)
        bucket = out.setdefault(str(label), [0, 0])
        bucket[1] += 1
        bucket[0] += int(row[pred])
    return {k: {"n": n, "accuracyPct": pct(ok, n)} for k, (ok, n) in out.items()}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", required=True)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    season = int(args.event[:4])

    latest = json.loads((C.OUT_DIR / "gallery" / str(season) /
                         "latest.json").read_text(encoding="utf-8"))
    z = np.load(Path(latest["path"]), allow_pickle=False)
    raw_embeddings = z["embedding"]
    embeddings = norm(raw_embeddings)
    proto_team = np.array([str(x).split(":", 1)[1] for x in z["seasonTeam"]])
    proto_match = z["sourceMatch"].astype(str)
    proto_tid = z["sourceTrack"].astype(int)
    proto_time = z["sourceTime"].astype(float)
    proto_id = z["prototypeId"].astype(str)

    tracklet_groups = defaultdict(list)
    for i, key in enumerate(zip(proto_team, proto_match, proto_tid)):
        tracklet_groups[(str(key[0]), str(key[1]), int(key[2]))].append(i)
    tracklet_keys = sorted(tracklet_groups)
    tracklet_team = np.array([key[0] for key in tracklet_keys])
    tracklet_match = np.array([key[1] for key in tracklet_keys])
    tracklet_embedding = norm(np.stack([
        raw_embeddings[tracklet_groups[key]].mean(0) for key in tracklet_keys]))

    manifest = load_manifest(season)
    decisions = active_decisions(manifest)
    decision_by_hash = {h: d for d in decisions
                        for h in d.get("acceptedViewHashes", [])}
    proto_meta = []
    for i, pid in enumerate(proto_id):
        d = decision_by_hash.get(pid, {})
        source = d.get("source", {})
        proto_meta.append({
            "prototypeId": pid, "team": proto_team[i],
            "sourceMatch": proto_match[i], "sourceTrack": int(proto_tid[i]),
            "sourceTime": float(proto_time[i]),
            "boxArea": float(source.get("boxArea") or 0),
            "imageX": float(((source.get("xyxy") or [0, 0, 0, 0])[0] +
                              (source.get("xyxy") or [0, 0, 0, 0])[2]) / 2),
            "imageY": float(((source.get("xyxy") or [0, 0, 0, 0])[1] +
                              (source.get("xyxy") or [0, 0, 0, 0])[3]) / 2),
            "fieldXY": source.get("fieldXY"),
            "reviewId": d.get("reviewId"),
        })

    # Resolve all human labels once. These serve both as evaluation queries and as an
    # independent check on accepted prototype provenance.
    resolved_by_match = {}
    det_by_match = {}
    for corr_p in sorted((C.TRACKER_ROOT / "corrections").glob(
            f"{args.event}_*_corrections.json")):
        stem = corr_p.name.removesuffix("_corrections.json")
        tracks_p = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        if not tracks_p.exists() or not appear_npz(stem, "cnn").exists():
            continue
        track_rows = [json.loads(line) for line in
                      tracks_p.read_text(encoding="utf-8").splitlines() if line]
        correction = json.loads(corr_p.read_text(encoding="utf-8"))
        human = [x for x in correction.get("labels", [])
                 if x.get("src") == "human" and x.get("team")]
        resolved_by_match[stem] = CO.resolve(track_rows, human)
        det_by_match[stem] = {(int(row["f"]), int(det["tid"])): det
                              for row in track_rows for det in row["dets"]
                              if int(det["tid"]) >= 0}

    labels_by_source = {}
    for stem, labels in resolved_by_match.items():
        by_tid = defaultdict(list)
        for label in labels:
            if label["ok"]:
                by_tid[int(label["tid"])].append((float(label["t"]),
                                                   str(label["team"])))
        labels_by_source[stem] = by_tid

    verified = np.zeros(len(proto_id), bool)
    verified_agree = np.zeros(len(proto_id), bool)
    verify_distance = np.full(len(proto_id), np.inf)
    for i, meta in enumerate(proto_meta):
        labels = labels_by_source.get(meta["sourceMatch"], {}).get(
            meta["sourceTrack"], [])
        team, distance = nearest_label(labels, meta["sourceTime"])
        if distance is not None:
            verify_distance[i] = distance
            verified[i] = distance <= 10.0
            verified_agree[i] = verified[i] and team == meta["team"]
        meta["nearestHumanTeam"] = team
        meta["nearestHumanSeconds"] = None if distance is None else round(distance, 3)
        meta["verifiedWithin10s"] = bool(verified[i])
        meta["agreesWithHuman"] = bool(verified_agree[i]) if verified[i] else None

    queries = []
    winner_stats = defaultdict(Counter)
    method_stats = Counter()
    method_total = Counter()
    geo_trials = {v: [0, 0] for v in (0.01, 0.025, 0.05, 0.1, 0.2)}
    combo_geo_trials = {v: [0, 0] for v in (0.025, 0.05, 0.1, 0.2)}

    for stem, labels in resolved_by_match.items():
        cache = np.load(appear_npz(stem, "cnn"), allow_pickle=False)
        tids, times, feats = cache["tid"], cache["t"], norm(cache["feat"])
        match_teams = sorted({str(x["team"]) for x in labels if x["ok"]})
        candidate = np.flatnonzero(np.isin(proto_team, match_teams))
        if not len(candidate):
            continue
        cand_team = proto_team[candidate]
        cand_match = proto_match[candidate]
        cand_tid = proto_tid[candidate]
        cand_emb = embeddings[candidate]
        cand_verified = verified_agree[candidate]
        tracklet_candidate = np.flatnonzero(np.isin(tracklet_team, match_teams))
        tc_team = tracklet_team[tracklet_candidate]
        tc_match = tracklet_match[tracklet_candidate]
        tc_emb = tracklet_embedding[tracklet_candidate]

        # Infer each team's bumper alliance from the labelled detections. This avoids a
        # network dependency while preserving the exact red/blue evidence seen by the
        # solver.
        alliance_votes = defaultdict(Counter)
        for label in labels:
            if not label["ok"]:
                continue
            det = det_by_match[stem].get((int(label["f"]), int(label["tid"])), {})
            if det.get("alliance"):
                alliance_votes[str(label["team"])][str(det["alliance"])] += 1
        team_alliance = {team: votes.most_common(1)[0][0]
                         for team, votes in alliance_votes.items() if votes}

        for label in labels:
            if not label["ok"]:
                continue
            indexes = np.flatnonzero(tids == int(label["tid"]))
            if not len(indexes):
                continue
            fi = int(indexes[np.argmin(np.abs(times[indexes] - float(label["t"])))])
            scores = feats[fi] @ cand_emb.T
            tracklet_scores = feats[fi] @ tc_emb.T
            truth = str(label["team"])
            best_local = int(np.argmax(scores))
            predicted = str(cand_team[best_local])
            winner_global = int(candidate[best_local])
            winner_stats[winner_global]["wins"] += 1
            winner_stats[winner_global]["correct"] += int(predicted == truth)

            det = det_by_match[stem].get((int(label["f"]), int(label["tid"])), {})
            box = det.get("xyxy") or [0, 0, 0, 0]
            area = max(0.0, (box[2] - box[0]) * (box[3] - box[1]))
            qx, qy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
            row = {"match": stem, "truth": truth, "prediction": predicted,
                   "correct": predicted == truth, "area": area, "imageX": qx,
                   "imageY": qy, "detAlliance": det.get("alliance"),
                   "truthAlliance": team_alliance.get(truth),
                   "winnerPrototype": proto_id[winner_global]}

            predictions = {
                "max": predicted,
                "top3Mean": team_winner(scores, cand_team, "top3"),
                "allMean": team_winner(scores, cand_team, "mean"),
            }
            cross = cand_match != stem
            if cross.any() and set(cand_team[cross]) == set(match_teams):
                predictions["leaveMatchOutMax"] = team_winner(scores[cross],
                                                                cand_team[cross])
                predictions["leaveMatchOutTop3"] = team_winner(
                    scores[cross], cand_team[cross], "top3")
            same_alliance = np.array([
                team_alliance.get(str(t)) == team_alliance.get(truth)
                for t in cand_team], bool)
            if same_alliance.any():
                predictions["allianceGatedMax"] = team_winner(scores[same_alliance],
                                                               cand_team[same_alliance])
                predictions["allianceGatedTop3"] = team_winner(
                    scores[same_alliance], cand_team[same_alliance], "top3")
            expected_alliance_teams = {t for t in match_teams
                                       if team_alliance.get(t) == team_alliance.get(truth)}
            tc_cross_alliance = np.array([
                tc_match[i] != stem and
                team_alliance.get(str(tc_team[i])) == team_alliance.get(truth)
                for i in range(len(tc_team))], bool)
            if (tc_cross_alliance.any() and
                    set(tc_team[tc_cross_alliance]) == expected_alliance_teams):
                predictions["leaveMatchOutAllianceTrackletMax"] = team_winner(
                    tracklet_scores[tc_cross_alliance], tc_team[tc_cross_alliance])
                predictions["leaveMatchOutAllianceTrackletTop3"] = team_winner(
                    tracklet_scores[tc_cross_alliance], tc_team[tc_cross_alliance],
                    "top3")
            cross_alliance = cross & same_alliance
            cross_alliance_complete = (cross_alliance.any() and
                set(cand_team[cross_alliance]) == expected_alliance_teams)
            if cross_alliance_complete:
                predictions["leaveMatchOutAllianceMax"] = team_winner(
                    scores[cross_alliance], cand_team[cross_alliance])
                predictions["leaveMatchOutAllianceTop3"] = team_winner(
                    scores[cross_alliance], cand_team[cross_alliance], "top3")
            if cand_verified.any() and set(cand_team[cand_verified]) == set(match_teams):
                predictions["humanVerified10sMax"] = team_winner(
                    scores[cand_verified], cand_team[cand_verified])

            # Test whether source/query viewpoint should influence prototype selection.
            p_x = np.array([proto_meta[i]["imageX"] for i in candidate])
            p_y = np.array([proto_meta[i]["imageY"] for i in candidate])
            p_a = np.array([proto_meta[i]["boxArea"] for i in candidate])
            geometry = np.sqrt(((p_x - qx) / 1920.0) ** 2 +
                               ((p_y - qy) / 1080.0) ** 2)
            geometry += 0.20 * np.abs(np.log((p_a + 100) / (area + 100)))
            for penalty, result in geo_trials.items():
                gp = team_winner(scores - penalty * geometry, cand_team)
                result[1] += 1
                result[0] += int(gp == truth)
            for penalty, result in combo_geo_trials.items():
                if cross_alliance_complete:
                    gp = team_winner((scores - penalty * geometry)[cross_alliance],
                                     cand_team[cross_alliance], "top3")
                    result[1] += 1
                    result[0] += int(gp == truth)

            # Short pooling tests whether crop noise, rather than systematic viewpoint
            # drift, is the immediate limit. Keep the window local because stitched
            # tracks are known to contain identity changes.
            raw_features = cache["feat"]
            for window in (1.0, 3.0):
                local = indexes[np.abs(times[indexes] - float(label["t"])) <= window]
                if not len(local) or not cross_alliance_complete:
                    continue
                pooled = raw_features[local].mean(0, keepdims=True)
                pooled = norm(pooled)[0]
                pooled_scores = pooled @ cand_emb.T
                predictions[f"leaveMatchOutAllianceTop3Pool{int(window)}s"] = team_winner(
                    pooled_scores[cross_alliance], cand_team[cross_alliance], "top3")

            for method, value in predictions.items():
                method_total[method] += 1
                method_stats[method] += int(value == truth)
                row[method] = value
                row[f"{method}Correct"] = value == truth
            queries.append(row)

    areas = np.array([q["area"] for q in queries])
    area_edges = np.quantile(areas, [0.25, 0.5, 0.75]) if len(areas) else []
    def area_bin(q):
        return ["smallest", "small", "large", "largest"][int(np.searchsorted(
            area_edges, q["area"], side="right"))]

    methods = {name: {"n": method_total[name],
                      "accuracyPct": pct(method_stats[name], method_total[name]),
                      "deltaVsMaxPoints": round(100 * (method_stats[name] /
                          method_total[name] - method_stats["max"] /
                          method_total["max"]), 2)}
               for name in method_total}
    methods["geometryPenaltySweep"] = {
        str(k): {"n": n, "accuracyPct": pct(ok, n)}
        for k, (ok, n) in geo_trials.items()}
    methods["leaveMatchOutAllianceTop3GeometrySweep"] = {
        str(k): {"n": n, "accuracyPct": pct(ok, n)}
        for k, (ok, n) in combo_geo_trials.items()}

    team_counts = Counter(proto_team.tolist())
    diversity = {}
    for team in sorted(team_counts):
        indexes = np.flatnonzero(proto_team == team)
        diversity[team] = {
            "images": len(indexes),
            "tracklets": len({(proto_match[i], int(proto_tid[i])) for i in indexes}),
            "matches": len(set(proto_match[indexes].tolist())),
        }

    worst = []
    for i, stats in winner_stats.items():
        if stats["wins"] < 5:
            continue
        item = dict(proto_meta[i])
        item.update({"wins": stats["wins"], "correctWins": stats["correct"],
                     "wrongWins": stats["wins"] - stats["correct"],
                     "winPrecisionPct": pct(stats["correct"], stats["wins"])})
        worst.append(item)
    worst.sort(key=lambda x: (-x["wrongWins"], x["winPrecisionPct"]))

    verification = {}
    for seconds in (2, 5, 10, 20, 40):
        mask = verify_distance <= seconds
        verification[str(seconds)] = {
            "covered": int(mask.sum()),
            "agree": int((mask & np.array([
                m.get("nearestHumanTeam") == m["team"] for m in proto_meta])).sum()),
            "agreementPct": pct(int((mask & np.array([
                m.get("nearestHumanTeam") == m["team"] for m in proto_meta])).sum()),
                                    int(mask.sum()))}

    result = {
        "event": args.event,
        "galleryVersion": latest["version"],
        "gallery": {"prototypes": len(proto_id), "teams": len(team_counts),
                    "trackletPrototypes": len(tracklet_keys),
                    "minPerTeam": min(team_counts.values()),
                    "maxPerTeam": max(team_counts.values()),
                    "medianPerTeam": float(np.median(list(team_counts.values()))),
                    "perTeam": dict(sorted(team_counts.items())),
                    "diversity": diversity},
        "prototypeHumanVerification": verification,
        "queries": len(queries),
        "methods": methods,
        "factors": {
            "queryBoxAreaQuartile": grouped(queries, area_bin),
            "imageYThird": grouped(queries, lambda q: min(2, int(q["imageY"] / 360))),
            "imageXThird": grouped(queries, lambda q: min(2, int(q["imageX"] / 640))),
            "detectorAlliance": grouped(queries, lambda q: q["detAlliance"] or "unknown"),
            "team": grouped(queries, lambda q: q["truth"]),
            "match": grouped(queries, lambda q: q["match"]),
            "leaveMatchOutByArea": grouped(
                [q for q in queries if "leaveMatchOutMaxCorrect" in q], area_bin,
                "leaveMatchOutMaxCorrect"),
            "leaveMatchOutByTeam": grouped(
                [q for q in queries if "leaveMatchOutMaxCorrect" in q],
                lambda q: q["truth"], "leaveMatchOutMaxCorrect"),
        },
        "worstWinningPrototypes": worst[:40],
    }
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(f"wrote {args.out} ({len(queries)} queries, {len(proto_id)} prototypes)")
    else:
        print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
