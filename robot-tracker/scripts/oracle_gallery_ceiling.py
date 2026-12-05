"""Estimate the raw embedding ceiling using human-labelled cross-match tracklets."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json

import numpy as np

from rtrack import config as C
from rtrack import corrections as CO
from rtrack.reid import appear_npz


def norm(a: np.ndarray) -> np.ndarray:
    return a / (np.linalg.norm(a, axis=1, keepdims=True) + 1e-9)


def winner(scores: np.ndarray, teams: np.ndarray, top: int) -> str:
    ranked = []
    for team in sorted(set(teams.tolist())):
        values = np.sort(scores[teams == team])[-top:]
        ranked.append((float(values.mean()), team))
    return max(ranked)[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", required=True)
    args = ap.parse_args()

    queries = []
    for corr_p in sorted((C.TRACKER_ROOT / "corrections").glob(
            f"{args.event}_*_corrections.json")):
        stem = corr_p.name.removesuffix("_corrections.json")
        tracks_p = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        cache_p = appear_npz(stem, "cnn")
        if not tracks_p.exists() or not cache_p.exists():
            continue
        track_rows = [json.loads(line) for line in
                      tracks_p.read_text(encoding="utf-8").splitlines() if line]
        correction = json.loads(corr_p.read_text(encoding="utf-8"))
        labels = CO.resolve(track_rows, [x for x in correction.get("labels", [])
            if x.get("src") == "human" and x.get("team")])
        dets = {(int(row["f"]), int(det["tid"])): det
                for row in track_rows for det in row["dets"] if int(det["tid"]) >= 0}
        z = np.load(cache_p, allow_pickle=False)
        tids, times, raw = z["tid"], z["t"], z["feat"]
        match_teams = sorted({str(x["team"]) for x in labels if x["ok"]})
        alliance_votes = defaultdict(Counter)
        for label in labels:
            if label["ok"]:
                det = dets.get((int(label["f"]), int(label["tid"])), {})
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
            at = float(label["t"])
            i = int(indexes[np.argmin(np.abs(times[indexes] - at))])
            local = indexes[np.abs(times[indexes] - at) <= 1.0]
            if not len(local):
                local = np.array([i])
            queries.append({
                "match": stem, "team": str(label["team"]),
                "tid": int(label["tid"]), "feature": raw[i],
                "pool1": raw[local].mean(0), "teams": match_teams,
                "alliance": team_alliance.get(str(label["team"])),
                "teamAlliance": team_alliance,
            })

    # One clean prototype per human-labelled team/stitched-track/match. This gives
    # repeated views within a track one vote while retaining true cross-match variety.
    groups = defaultdict(list)
    for q in queries:
        groups[(q["match"], q["team"], q["tid"])].append(q["feature"])
    keys = sorted(groups)
    p_match = np.array([x[0] for x in keys])
    p_team = np.array([x[1] for x in keys])
    p_feat = norm(np.stack([np.mean(groups[x], axis=0) for x in keys]))

    stats = {"singleMax": [0, 0], "singleTop3": [0, 0],
             "pool1Max": [0, 0], "pool1Top3": [0, 0]}
    for q in queries:
        expected = {team for team in q["teams"]
                    if q["teamAlliance"].get(team) == q["alliance"]}
        keep = np.array([p_match[i] != q["match"] and p_team[i] in expected
                         for i in range(len(keys))], bool)
        if not keep.any() or set(p_team[keep]) != expected:
            continue
        single = norm(np.asarray(q["feature"])[None, :])[0] @ p_feat[keep].T
        pooled = norm(np.asarray(q["pool1"])[None, :])[0] @ p_feat[keep].T
        for name, scores, top in (("singleMax", single, 1),
                                  ("singleTop3", single, 3),
                                  ("pool1Max", pooled, 1),
                                  ("pool1Top3", pooled, 3)):
            prediction = winner(scores, p_team[keep], top)
            stats[name][1] += 1
            stats[name][0] += int(prediction == q["team"])

    print(f"human queries={len(queries)}; oracle tracklets={len(keys)}")
    for name, (ok, n) in stats.items():
        print(f"{name}: {ok}/{n} = {ok/n:.2%}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
