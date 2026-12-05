"""Compare CNN crop choices using saved curator/gallery crops and human labels."""

from __future__ import annotations

import argparse
import base64
from collections import Counter, defaultdict
import json
from pathlib import Path

import cv2
import numpy as np

from rtrack import config as C
from rtrack.embed import embed
from rtrack.gallery_review import active_decisions, load_manifest


VARIANTS = (
    "superstructure",
    "full_color",
    "full_bumper_gray",
    "pad05_bumper_gray",
    "pad10_bumper_gray",
    "pad15_color",
    "pad15_bumper_gray",
    "pad45_color",
    "pad45_bumper_gray",
)


def normalized(a: np.ndarray) -> np.ndarray:
    return a / (np.linalg.norm(a, axis=1, keepdims=True) + 1e-9)


def decode_data_uri(uri: str) -> np.ndarray | None:
    try:
        raw = base64.b64decode(uri.split(",", 1)[1])
    except (ValueError, IndexError):
        return None
    return cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)


def clipped_box(box, shape):
    h, w = shape[:2]
    x1, y1, x2, y2 = (float(v) for v in box)
    return (max(0, min(w - 1, int(round(x1)))),
            max(0, min(h - 1, int(round(y1)))),
            max(1, min(w, int(round(x2)))),
            max(1, min(h, int(round(y2)))))


def crop_variant(img: np.ndarray, box, variant: str) -> np.ndarray:
    x1, y1, x2, y2 = clipped_box(box, img.shape)
    bw, bh = x2 - x1, y2 - y1
    if variant == "superstructure":
        a, b, c, d = x1, y1 + int(0.02 * bh), x2, y1 + int(0.58 * bh)
    elif variant.startswith("full_"):
        a, b, c, d = x1, y1, x2, y2
    elif variant.startswith(("pad05_", "pad10_", "pad15_")):
        padding = {"pad05": 0.05, "pad10": 0.10, "pad15": 0.15}[variant[:5]]
        a, b = x1 - int(padding * bw), y1 - int(padding * bh)
        c, d = x2 + int(padding * bw), y2 + int(padding * bh)
    elif variant.startswith("pad45_"):
        a, b, c, d = 0, 0, img.shape[1], img.shape[0]
    else:
        raise ValueError(variant)
    a, b = max(0, a), max(0, b)
    c, d = min(img.shape[1], c), min(img.shape[0], d)
    out = img[b:d, a:c].copy()
    if out.size == 0:
        return img.copy()
    if variant.endswith("bumper_gray"):
        # Preserve bumper luminance, number strokes, number position and width while
        # removing the red/blue hue that changes when a team switches alliance.
        bx1, by1 = max(0, x1 - a), max(0, y1 - b)
        bx2, by2 = min(out.shape[1], x2 - a), min(out.shape[0], y2 - b)
        bumper_y = by1 + int(0.55 * max(1, by2 - by1))
        if bx2 > bx1 and by2 > bumper_y:
            region = out[bumper_y:by2, bx1:bx2]
            gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
            out[bumper_y:by2, bx1:bx2] = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    return out


def team_winner(scores: np.ndarray, teams: np.ndarray, top: int = 3) -> str:
    best = None
    for team in sorted(set(teams.tolist())):
        values = np.sort(scores[teams == team])[-top:]
        item = (float(values.mean()), team)
        if best is None or item > best:
            best = item
    return best[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", required=True)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    season = int(args.event[:4])

    items: list[dict] = []
    queries: list[dict] = []
    alliances_by_match: dict[str, dict[str, str]] = {}

    # Human-labelled query crops. The curation bundle stores the same padded JPEG the
    # user judged and the detector rectangle inside it.
    for corr_p in sorted((C.TRACKER_ROOT / "corrections").glob(
            f"{args.event}_*_corrections.json")):
        stem = corr_p.name.removesuffix("_corrections.json")
        frames_p = C.STAGE3_DIR / f"{stem}_curate_frames.json"
        if not frames_p.exists():
            continue
        correction = json.loads(corr_p.read_text(encoding="utf-8"))
        labels = [x for x in correction.get("labels", [])
                  if x.get("src") == "human" and x.get("team")]
        bundle = json.loads(frames_p.read_text(encoding="utf-8"))
        by_frame = {int(frame["f"]): frame for frame in bundle.get("frames", [])}
        alliance_votes = defaultdict(Counter)
        pending = []
        for label in labels:
            frame = by_frame.get(int(label["f"]))
            if frame is None:
                continue
            lx, ly = (float(v) for v in label["xy"])
            candidates = [d for d in frame.get("dets", []) if d.get("crop")]
            if not candidates:
                continue
            det = min(candidates, key=lambda d:
                      (float(d["xy"][0]) - lx) ** 2 +
                      (float(d["xy"][1]) - ly) ** 2)
            distance = ((float(det["xy"][0]) - lx) ** 2 +
                        (float(det["xy"][1]) - ly) ** 2) ** 0.5
            if distance > 90 or not det.get("cropBox"):
                continue
            image = decode_data_uri(det["crop"])
            if image is None:
                continue
            team = str(label["team"])
            if det.get("alliance"):
                alliance_votes[team][str(det["alliance"])] += 1
            item_index = len(items)
            items.append({"image": image, "box": det["cropBox"]})
            display_box = det.get("box") or [0, 0, 0, 0]
            box_area = max(0.0, (float(display_box[2]) - float(display_box[0])) *
                           (float(display_box[3]) - float(display_box[1])))
            pending.append({"item": item_index, "match": stem, "team": team,
                            "tid": int(det.get("tid", -1)),
                            "time": float(frame.get("t", 0)),
                            "detAlliance": det.get("alliance"),
                            "boxArea": box_area})
        team_alliance = {team: votes.most_common(1)[0][0]
                         for team, votes in alliance_votes.items() if votes}
        alliances_by_match[stem] = team_alliance
        match_teams = sorted({q["team"] for q in pending})
        for q in pending:
            q["matchTeams"] = match_teams
            q["teamAlliance"] = team_alliance
            queries.append(q)

    # Accepted reviewed gallery crops. prototypeId is the content hash of the saved
    # padded JPEG, and the manifest preserves the detection rectangle within it.
    gallery: list[dict] = []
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
            item_index = len(items)
            items.append({"image": image, "box": box})
            gallery.append({"item": item_index, "team": str(decision.get("team")),
                            "match": str(source.get("match")),
                            "tid": int(source.get("sourceTrack", -1))})

    print(f"loaded {len(queries)} human queries and {len(gallery)} gallery images")
    features = {}
    for variant in VARIANTS:
        print(f"embedding {variant}...", flush=True)
        crops = [crop_variant(item["image"], item["box"], variant) for item in items]
        features[variant] = normalized(embed(crops))
        del crops

    # Multi-crop fusion lets the existing superstructure representation keep its pixel
    # budget while adding the neutralized bumper/number cue. Concatenating weighted,
    # normalized embeddings makes cosine similarity the corresponding weighted sum of
    # the two crop similarities.
    for full_weight in (0.25, 0.50, 0.75):
        super_weight = 1.0 - full_weight
        key = f"fusion_super{int(super_weight * 100)}_fullgray{int(full_weight * 100)}"
        features[key] = np.concatenate([
            np.sqrt(super_weight) * features["superstructure"],
            np.sqrt(full_weight) * features["full_bumper_gray"],
        ], axis=1)

    result = {"event": args.event, "queries": len(queries),
              "galleryImages": len(gallery), "variants": {}}
    g_team = np.array([g["team"] for g in gallery])
    g_match = np.array([g["match"] for g in gallery])
    g_item = np.array([g["item"] for g in gallery], int)
    area_edges = np.quantile([q["boxArea"] for q in queries], [0.25, 0.5, 0.75])
    area_names = ("smallest", "small", "large", "largest")

    for variant, feat in features.items():
        accepted_ok = accepted_n = 0
        area_stats = {name: [0, 0] for name in area_names}
        # Accepted reviewed gallery, realistic cross-match same-alliance comparison.
        for q in queries:
            alliance = q.get("detAlliance")
            expected = {team for team in q["matchTeams"]
                        if q["teamAlliance"].get(team) == alliance}
            keep = np.array([g_match[i] != q["match"] and g_team[i] in expected
                             for i in range(len(gallery))], bool)
            if not keep.any() or set(g_team[keep]) != expected:
                continue
            scores = feat[q["item"]] @ feat[g_item[keep]].T
            prediction = team_winner(scores, g_team[keep], 3)
            accepted_n += 1
            accepted_ok += int(prediction == q["team"])
            area_name = area_names[int(np.searchsorted(area_edges, q["boxArea"],
                                                       side="right"))]
            area_stats[area_name][1] += 1
            area_stats[area_name][0] += int(prediction == q["team"])

        # Oracle: one centroid per human-labelled (match, team, track), evaluated on
        # another match. This separates crop representation from gallery coverage.
        groups = defaultdict(list)
        for q in queries:
            groups[(q["match"], q["team"], q["tid"])].append(q["item"])
        keys = sorted(groups)
        o_match = np.array([k[0] for k in keys])
        o_team = np.array([k[1] for k in keys])
        o_feat = normalized(np.stack([feat[groups[k]].mean(0) for k in keys]))
        oracle_ok = oracle_n = 0
        for q in queries:
            alliance = q.get("detAlliance")
            expected = {team for team in q["matchTeams"]
                        if q["teamAlliance"].get(team) == alliance}
            keep = np.array([o_match[i] != q["match"] and o_team[i] in expected
                             for i in range(len(keys))], bool)
            if not keep.any() or set(o_team[keep]) != expected:
                continue
            scores = feat[q["item"]] @ o_feat[keep].T
            prediction = team_winner(scores, o_team[keep], 3)
            oracle_n += 1
            oracle_ok += int(prediction == q["team"])

        result["variants"][variant] = {
            "acceptedGallery": {"n": accepted_n,
                                "accuracyPct": round(100 * accepted_ok / accepted_n, 2),
                                "bySize": {name: {
                                    "n": n, "accuracyPct": round(100 * ok / n, 2)}
                                    for name, (ok, n) in area_stats.items()}},
            "humanTrackletOracle": {"n": oracle_n,
                                    "accuracyPct": round(100 * oracle_ok / oracle_n, 2)},
        }
        print(f"  accepted {accepted_ok}/{accepted_n}={accepted_ok/accepted_n:.2%}; "
              f"oracle {oracle_ok}/{oracle_n}={oracle_ok/oracle_n:.2%}")

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
