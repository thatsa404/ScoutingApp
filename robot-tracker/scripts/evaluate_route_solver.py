"""Held-out comparison of appearance votes and route-level constraints.

The query match is removed from the reviewed gallery before voting. Human curation
labels are read only after solving and are used exclusively as scoring anchors.
"""

from __future__ import annotations

import argparse
from contextlib import redirect_stderr, redirect_stdout
import json
from pathlib import Path
import subprocess
import sys

from rtrack import appear
from rtrack import config as C
from rtrack import corrections as CO
from rtrack.embed import EMBEDDING_SPACE
from rtrack.reid import MAX_VOTES, appear_npz, vote_tracks


DEFAULT_MATCHES = (17, 18, 19, 24, 25)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def rows(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def roster(stem: str) -> tuple[list[str], list[str]]:
    doc = read_json(C.STAGE3_DIR / f"{stem}_robots.json")
    return ([str(x) for x in doc["teams"]["red"]],
            [str(x) for x in doc["teams"]["blue"]])


def cache_is_current(stem: str) -> bool:
    path = appear_npz(stem, "cnn")
    if not path.exists():
        return False
    try:
        import numpy as np
        z = np.load(path, allow_pickle=False)
        return str(z["embeddingSpace"].item()) == EMBEDDING_SPACE
    except (KeyError, OSError, TypeError, ValueError):
        return False


def nearest_vote(identity: dict, tid: int, time: float) -> str | None:
    track = identity.get("tracks", {}).get(str(tid))
    if not track or not track.get("voteList"):
        return None
    return str(min(track["voteList"], key=lambda item: abs(float(item[0]) - time))[1])


def nearest_solved(solved_by_frame: dict[int, list[dict]], label: dict,
                   max_px: float = 90.0) -> str | None:
    lx, ly = label["xy"]
    best, best_d2 = None, None
    for det in solved_by_frame.get(int(label["f"]), ()):
        x1, y1, x2, y2 = det["xyxy"]
        d2 = ((x1 + x2) / 2.0 - lx) ** 2 + ((y1 + y2) / 2.0 - ly) ** 2
        if best_d2 is None or d2 < best_d2:
            best, best_d2 = det, d2
    if best is None or best_d2 ** 0.5 > max_px:
        return None
    return str(best.get("team")) if best.get("team") else None


def human_labels(stem: str, input_rows: list[dict]) -> list[dict]:
    doc = read_json(C.TRACKER_ROOT / "corrections" / f"{stem}_corrections.json")
    human = [x for x in doc.get("labels", [])
             if x.get("src") == "human" and x.get("team")]
    return [x for x in CO.resolve(input_rows, human) if x.get("ok")]


def score(stem: str, identity: dict, solved_paths: dict[str, Path]) -> list[dict]:
    input_rows = rows(C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl")
    labels = human_labels(stem, input_rows)
    solved = {}
    for arm, path in solved_paths.items():
        by_frame = {}
        for row in rows(path):
            by_frame[int(row["f"])] = row["dets"]
        solved[arm] = by_frame

    result = []
    for label in labels:
        track = identity.get("tracks", {}).get(str(label["tid"]), {})
        item = {"match": stem, "frame": int(label["f"]),
                "time": float(label["t"]), "sourceTrack": int(label["tid"]),
                "truth": str(label["team"]),
                "appearanceSample": nearest_vote(identity, int(label["tid"]),
                                                  float(label["t"])),
                "appearanceTrack": (str(track["team"]) if track.get("team") else None)}
        for arm, by_frame in solved.items():
            item[arm] = nearest_solved(by_frame, label)
        result.append(item)
    return result


def metric(records: list[dict], field: str) -> dict:
    answered = [r for r in records if r.get(field) is not None]
    correct = sum(r[field] == r["truth"] for r in answered)
    total = len(records)
    return {"correct": correct, "answered": len(answered), "anchors": total,
            "accuracyPct": round(100 * correct / len(answered), 2) if answered else None,
            "coveragePct": round(100 * len(answered) / total, 2) if total else None,
            "effectiveCorrectPct": round(100 * correct / total, 2) if total else None}


def run_solver(stem: str, identity_path: Path, output: Path, red: list[str],
               blue: list[str], continuity_weight: int, time_limit: float,
               deconflict: int, strict_continuity: bool = False,
               normalize_votes: bool = False) -> Path:
    tracks = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
    positions = C.STAGE2_DIR / f"{stem}_prepos.json"
    args = [sys.executable, "-m", "rtrack.robots", stem,
            "--tracks", str(tracks), "--identity", str(identity_path),
            "--positions", str(positions), "--match", stem,
            "--calib-from", "2026mawor", "--output-dir", str(output),
            "--red", *red, "--blue", *blue,
            "--continuity-weight", str(continuity_weight),
            "--deconflict", str(deconflict),
            "--time-limit", str(time_limit)]
    if strict_continuity:
        args += ["--continuity-max-score", "0.25",
                 "--continuity-same-appearance"]
    if normalize_votes:
        args.append("--normalize-fragment-votes")
    output.mkdir(parents=True, exist_ok=True)
    log_path = output / f"{stem}.log"
    with log_path.open("w", encoding="utf-8") as log:
        completed = subprocess.run(args, cwd=C.TRACKER_ROOT, stdout=log,
                                   stderr=subprocess.STDOUT, check=False)
    if completed.returncode:
        tail = log_path.read_text(encoding="utf-8", errors="replace")[-4000:]
        raise RuntimeError(f"{stem} solver failed ({completed.returncode}):\n{tail}")
    return output / f"{stem}_labeled.jsonl"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--event", default="2026mawor")
    parser.add_argument("--matches", nargs="*", type=int, default=DEFAULT_MATCHES)
    parser.add_argument("--time-limit", type=float, default=15.0)
    parser.add_argument("--deconflict", type=int, default=3,
                        help="blocked-track cut/re-solve rounds")
    parser.add_argument("--max-votes", type=int, default=MAX_VOTES,
                        help="temporal appearance opinions retained per stitched track")
    parser.add_argument("--arms", nargs="+",
                        choices=("production", "pathFlow50", "pathFlowStrict50",
                                 "normalizedVotes"),
                        default=("production", "pathFlow50"))
    parser.add_argument("--rebuild-appearance", action="store_true")
    parser.add_argument("--identity-only", action="store_true",
                        help="write held-out identity evidence without running solves")
    parser.add_argument("--include-scores", action="store_true",
                        help="retain continuous per-team similarities for diagnostics")
    parser.add_argument("--out", type=Path,
                        default=C.OUT_DIR / "investigations" / "route_solver_eval")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    all_records = []
    for number in args.matches:
        stem = f"{args.event}_qm{number}"
        tracks = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        red, blue = roster(stem)
        print(f"\n=== {stem}: {red} / {blue} ===", flush=True)
        if args.rebuild_appearance or not cache_is_current(stem):
            appear.run(stem, tracks, C.STAGE3_DIR / f"{stem}_appearance.npz",
                       backend="both")

        identity = vote_tracks(stem, tracks, args.event, red + blue,
                               max_votes=args.max_votes,
                               npz_path=appear_npz(stem, "cnn"), backend="cnn",
                               exclude_gallery_match=stem,
                               include_scores=args.include_scores)
        if identity is None:
            raise RuntimeError(f"{stem}: held-out gallery has no roster coverage")
        identity_dir = args.out / "identity"
        identity_dir.mkdir(parents=True, exist_ok=True)
        identity_path = identity_dir / f"{stem}.json"
        identity_path.write_text(json.dumps(identity, indent=2), encoding="utf-8")

        if args.identity_only:
            print(f"{stem}: wrote identity evidence only", flush=True)
            continue

        outputs = {}
        for arm, weight, strict, normalize in (
                ("production", 0, False, False),
                ("pathFlow50", 50, False, False),
                ("pathFlowStrict50", 50, True, False),
                ("normalizedVotes", 0, False, True)):
            if arm not in args.arms:
                continue
            print(f"{stem}: solving {arm}", flush=True)
            outputs[arm] = run_solver(stem, identity_path, args.out / arm / stem,
                                      red, blue, weight, args.time_limit,
                                      args.deconflict, strict, normalize)
        match_records = score(stem, identity, outputs)
        all_records.extend(match_records)
        print({field: metric(match_records, field) for field in
               ("appearanceSample", "appearanceTrack", *args.arms)},
              flush=True)

    if args.identity_only:
        print(f"Wrote held-out identities under {args.out / 'identity'}")
        return 0

    fields = ("appearanceSample", "appearanceTrack", *args.arms)
    result = {"event": args.event, "matches": list(args.matches),
              "protocol": {"queryMatchGalleryExcluded": True,
                           "curationUsedForSolving": False,
                           "curationUsedForScoringOnly": True,
                           "deconflictRounds": args.deconflict,
                           "productionContinuityWeight": 0,
                           "pathFlowContinuityWeight": 50},
              "overall": {field: metric(all_records, field) for field in fields},
              "byMatch": {}, "anchors": all_records}
    for stem in sorted({r["match"] for r in all_records}):
        subset = [r for r in all_records if r["match"] == stem]
        result["byMatch"][stem] = {field: metric(subset, field) for field in fields}
    summary_path = args.out / "summary.json"
    summary_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"\nWrote {summary_path}")
    print(json.dumps(result["overall"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
