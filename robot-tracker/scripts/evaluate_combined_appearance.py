"""Evaluate two-crop fusion and short temporal pooling on the same MAWOR labels.

This is deliberately an evaluation utility, not a production cache migration.  It
reuses the existing dense superstructure embeddings and decodes only the full-box,
neutral-bumper crops needed within the requested pooling window of human labels.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path

import cv2
import numpy as np

from rtrack import config as C
from rtrack import corrections as CO
from rtrack.acquire import raw_path
from rtrack.appear import MIN_BOX, STRIDE
from rtrack.embed import embed
from rtrack.gallery_review import active_decisions, load_manifest
from rtrack.reid import appear_npz


def normalized(a: np.ndarray) -> np.ndarray:
    a = np.asarray(a, np.float32)
    return a / (np.linalg.norm(a, axis=-1, keepdims=True) + 1e-9)


def clipped_box(box, shape):
    h, w = shape[:2]
    x1, y1, x2, y2 = (float(v) for v in box)
    return (max(0, min(w - 1, int(round(x1)))),
            max(0, min(h - 1, int(round(y1)))),
            max(1, min(w, int(round(x2)))),
            max(1, min(h, int(round(y2)))))


def crop_pair(img: np.ndarray, box) -> tuple[np.ndarray, np.ndarray]:
    """Return the current superstructure and full box with neutral bumper hue."""
    x1, y1, x2, y2 = clipped_box(box, img.shape)
    bh = y2 - y1
    super_crop = img[y1 + int(0.02 * bh):y1 + int(0.58 * bh), x1:x2].copy()
    full_crop = img[y1:y2, x1:x2].copy()
    if full_crop.size:
        bumper_y = int(0.55 * full_crop.shape[0])
        region = full_crop[bumper_y:]
        if region.size:
            gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
            full_crop[bumper_y:] = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    return super_crop, full_crop


def team_winner(scores: np.ndarray, teams: np.ndarray, top: int = 3) -> str:
    best = None
    for team in sorted(set(teams.tolist())):
        values = np.sort(scores[teams == team])[-top:]
        item = (float(values.mean()), team)
        if best is None or item > best:
            best = item
    return best[1]


def pct(ok: int, n: int) -> float | None:
    return round(100.0 * ok / n, 2) if n else None


def summary(rows: list[dict], method: str) -> dict:
    return {"n": len(rows),
            "accuracyPct": pct(sum(r[method] == r["team"] for r in rows), len(rows))}


def grouped(rows: list[dict], method: str, key) -> dict:
    buckets = defaultdict(list)
    for row in rows:
        buckets[str(key(row))].append(row)
    return {k: summary(v, method) for k, v in sorted(buckets.items())}


def load_queries(event: str) -> list[dict]:
    queries = []
    for corr_p in sorted((C.TRACKER_ROOT / "corrections").glob(
            f"{event}_*_corrections.json")):
        stem = corr_p.name.removesuffix("_corrections.json")
        tracks_p = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        if not tracks_p.exists() or not appear_npz(stem, "cnn").exists():
            continue
        track_rows = [json.loads(line) for line in
                      tracks_p.read_text(encoding="utf-8").splitlines() if line]
        correction = json.loads(corr_p.read_text(encoding="utf-8"))
        human = [x for x in correction.get("labels", [])
                 if x.get("src") == "human" and x.get("team")]
        labels = [x for x in CO.resolve(track_rows, human) if x["ok"]]
        detections = {(int(row["f"]), int(det["tid"])): det
                      for row in track_rows for det in row["dets"]
                      if int(det["tid"]) >= 0}
        alliance_votes = defaultdict(Counter)
        pending = []
        for label in labels:
            det = detections.get((int(label["f"]), int(label["tid"])), {})
            team = str(label["team"])
            alliance = det.get("alliance")
            if alliance:
                alliance_votes[team][str(alliance)] += 1
            pending.append({"match": stem, "team": team,
                            "tid": int(label["tid"]),
                            "time": float(label["t"]),
                            "detAlliance": alliance})
        team_alliance = {team: votes.most_common(1)[0][0]
                         for team, votes in alliance_votes.items() if votes}
        match_teams = sorted({q["team"] for q in pending})
        for q in pending:
            q["teamAlliance"] = team_alliance
            q["matchTeams"] = match_teams
            queries.append(q)
    return queries


def load_gallery(season: int):
    records, super_crops, full_crops = [], [], []
    for decision in active_decisions(load_manifest(season)):
        source = decision.get("source", {})
        for crop_hash in decision.get("acceptedViewHashes", []):
            view = next((v for v in decision.get("views", [])
                         if v.get("cropHash") == crop_hash), {})
            box = view.get("detectionBox") or source.get("detectionBox")
            path = C.OUT_DIR / "gallery" / "objects" / f"{crop_hash}.jpg"
            if not box or not path.exists():
                continue
            image = cv2.imread(str(path))
            if image is None:
                continue
            super_crop, full_crop = crop_pair(image, box)
            if not super_crop.size or not full_crop.size:
                continue
            records.append({"team": str(decision.get("team")),
                            "match": str(source.get("match")),
                            "tid": int(source.get("sourceTrack", -1))})
            super_crops.append(super_crop)
            full_crops.append(full_crop)
    print(f"embedding {len(records)} reviewed gallery views", flush=True)
    return (records, normalized(embed(super_crops)), normalized(embed(full_crops)))


def appearance_plan(stem: str):
    tracks_p = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
    rows = [json.loads(line) for line in tracks_p.read_text(encoding="utf-8").splitlines()
            if line]
    rows.sort(key=lambda r: r["f"])
    seen, flat = {}, []
    for row in rows:
        for det in row["dets"]:
            tid = int(det["tid"])
            if tid < 0:
                continue
            n = seen.get(tid, 0)
            seen[tid] = n + 1
            if n % STRIDE or (det["xyxy"][2] - det["xyxy"][0]) < MIN_BOX:
                continue
            flat.append((int(row["f"]), tid, float(row["t"]), det["xyxy"]))
    return flat


def extract_full_features(stem: str, wanted: np.ndarray, cache_dir: Path,
                          rebuild: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """Return (appearance indexes, full-gray features) for the requested indexes."""
    out = cache_dir / f"{stem}_fullgray_pool.npz"
    if out.exists() and not rebuild:
        z = np.load(out, allow_pickle=False)
        cached_i = z["index"].astype(int)
        if set(wanted.tolist()).issubset(set(cached_i.tolist())):
            return cached_i, z["feat"]

    cnn = np.load(appear_npz(stem, "cnn"), allow_pickle=False)
    plan = appearance_plan(stem)
    if len(plan) != len(cnn["tid"]):
        raise RuntimeError(f"{stem}: plan/cache length mismatch {len(plan)} != "
                           f"{len(cnn['tid'])}")
    plan_tid = np.array([p[1] for p in plan], np.int32)
    plan_time = np.array([p[2] for p in plan], np.float32)
    if not (np.array_equal(plan_tid, cnn["tid"]) and
            np.allclose(plan_time, cnn["t"], atol=1e-3)):
        raise RuntimeError(f"{stem}: appearance plan does not align with CNN cache")

    wanted_set = set(int(x) for x in wanted)
    by_frame = defaultdict(list)
    for i in sorted(wanted_set):
        frame, _tid, _time, box = plan[i]
        by_frame[frame].append((i, box))
    last_frame = max(by_frame)
    crops, indexes = [], []
    cap = cv2.VideoCapture(str(raw_path(stem)))
    frame = 0
    while frame <= last_frame:
        ok = cap.grab()
        if not ok:
            break
        if frame in by_frame:
            ok, image = cap.retrieve()
            if not ok:
                break
            for index, box in by_frame[frame]:
                _super_crop, full_crop = crop_pair(image, box)
                if not full_crop.size:
                    raise RuntimeError(f"{stem}: empty crop at appearance index {index}")
                indexes.append(index)
                crops.append(full_crop)
        frame += 1
    cap.release()
    if len(indexes) != len(wanted_set):
        raise RuntimeError(f"{stem}: extracted {len(indexes)} of {len(wanted_set)} crops")
    print(f"{stem}: embedding {len(crops)} local full-gray crops", flush=True)
    feats = embed(crops)
    order = np.argsort(indexes)
    index_a = np.asarray(indexes, np.int32)[order]
    feat_a = feats[order]
    cache_dir.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out, index=index_a, feat=feat_a)
    return index_a, feat_a


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", required=True)
    ap.add_argument("--window", type=float, default=1.0)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--rebuild-features", action="store_true")
    args = ap.parse_args()
    season = int(args.event[:4])
    cache_dir = C.OUT_DIR / "investigations" / "combined_appearance_features"

    queries = load_queries(args.event)
    gallery, g_super, g_full = load_gallery(season)
    g_team = np.array([g["team"] for g in gallery])
    g_match = np.array([g["match"] for g in gallery])
    gallery_matches = {team: set(g_match[g_team == team].tolist())
                       for team in set(g_team.tolist())}

    by_match = defaultdict(list)
    for query in queries:
        by_match[query["match"]].append(query)

    evaluated = []
    for stem, match_queries in sorted(by_match.items()):
        cnn = np.load(appear_npz(stem, "cnn"), allow_pickle=False)
        tids, times, super_raw = cnn["tid"], cnn["t"], cnn["feat"]
        wanted = set()
        for query in match_queries:
            indexes = np.flatnonzero(tids == query["tid"])
            local = indexes[np.abs(times[indexes] - query["time"]) <= args.window]
            if not len(local):
                continue
            query["local"] = local
            query["single"] = int(indexes[np.argmin(np.abs(
                times[indexes] - query["time"]))])
            wanted.update(local.tolist())
        if not wanted:
            continue
        full_i, full_raw = extract_full_features(
            stem, np.array(sorted(wanted), int), cache_dir, args.rebuild_features)
        full_by_i = {int(i): full_raw[n] for n, i in enumerate(full_i)}

        for query in match_queries:
            if "local" not in query:
                continue
            alliance = query.get("detAlliance")
            expected = {team for team in query["matchTeams"]
                        if query["teamAlliance"].get(team) == alliance}
            keep = np.array([g_match[i] != stem and g_team[i] in expected
                             for i in range(len(gallery))], bool)
            if not keep.any() or set(g_team[keep]) != expected:
                continue
            local = query["local"]
            full_local = np.stack([full_by_i[int(i)] for i in local])
            single = query["single"]
            single_super = normalized(super_raw[single][None, :])[0]
            single_full = normalized(full_by_i[single][None, :])[0]
            pooled_super = normalized(super_raw[local].mean(0, keepdims=True))[0]
            pooled_full = normalized(full_local.mean(0, keepdims=True))[0]

            methods = {
                "superSingle": single_super @ g_super[keep].T,
                "superPool": pooled_super @ g_super[keep].T,
                "fusionSingle": (0.5 * (single_super @ g_super[keep].T) +
                                 0.5 * (single_full @ g_full[keep].T)),
                "fusionPool": (0.5 * (pooled_super @ g_super[keep].T) +
                               0.5 * (pooled_full @ g_full[keep].T)),
            }
            row = dict(query)
            row.pop("local", None)
            row["truthGalleryMatches"] = len(gallery_matches.get(query["team"], set()))
            row["truthAvailableMatches"] = len(
                gallery_matches.get(query["team"], set()) - {stem})
            row["truthQueryMatchUnseen"] = stem not in gallery_matches.get(
                query["team"], set())
            row["minimumCandidateAvailableMatches"] = min(
                len(gallery_matches.get(team, set()) - {stem}) for team in expected)
            for method, scores in methods.items():
                row[method] = team_winner(scores, g_team[keep], 3)
            evaluated.append(row)
        print(f"{stem}: evaluated {sum(r['match'] == stem for r in evaluated)} labels",
              flush=True)

    methods = ("superSingle", "superPool", "fusionSingle", "fusionPool")
    result = {"event": args.event, "poolWindowSeconds": args.window,
              "queries": len(evaluated), "methods": {}}
    for method in methods:
        exact_three = [r for r in evaluated if r["truthGalleryMatches"] == 3]
        unseen_three = [r for r in exact_three if r["truthQueryMatchUnseen"]]
        mature_alliance = [r for r in evaluated
                           if r["minimumCandidateAvailableMatches"] >= 3]
        result["methods"][method] = {
            "overall": summary(evaluated, method),
            "byTruthGalleryMatches": grouped(
                evaluated, method, lambda r: r["truthGalleryMatches"]),
            "byTruthAvailableMatches": grouped(
                evaluated, method, lambda r: r["truthAvailableMatches"]),
            "threeMatchTruthTeam": summary(exact_three, method),
            "threeMatchTruthTeamUnseenQuery": summary(unseen_three, method),
            "threeMatchTruthTeamUnseenQueryByTeam": grouped(
                unseen_three, method, lambda r: r["team"]),
            "threeMatchTruthTeamUnseenQueryByMatch": grouped(
                unseen_three, method, lambda r: r["match"]),
            "allAllianceCandidatesHaveThreeAvailableMatches": summary(
                mature_alliance, method),
        }

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(f"wrote {args.out}")
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
