"""Compare raw and event-head appearance predictions against human corrections.

This deliberately scores the same reviewed gallery and cached crop embeddings in both
conditions.  It is a diagnostic of the linear head, not a leave-match-out gallery test.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from rtrack import config as C
from rtrack import corrections as CO
from rtrack.embed import load_head
from rtrack.reid import _reviewed_gallery, appear_npz


def normalized(a: np.ndarray) -> np.ndarray:
    return a / (np.linalg.norm(a, axis=1, keepdims=True) + 1e-9)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", required=True)
    args = ap.parse_args()
    season = int(args.event[:4])
    head = load_head(args.event)
    if head is None:
        raise SystemExit(f"no fitted head for {args.event}")

    total = raw_ok = head_ok = unresolved = 0
    rows_out = []
    for corr_p in sorted((C.TRACKER_ROOT / "corrections").glob(
            f"{args.event}_*_corrections.json")):
        stem = corr_p.name.removesuffix("_corrections.json")
        tracks_p = C.STAGE1_DIR / f"{stem}_tracks_stitched.jsonl"
        features_p = appear_npz(stem, "cnn")
        if not tracks_p.exists() or not features_p.exists():
            continue
        correction = json.loads(corr_p.read_text(encoding="utf-8"))
        human = [x for x in correction.get("labels", [])
                 if x.get("src") == "human" and x.get("team")]
        teams = sorted({str(x["team"]) for x in human})
        gallery = _reviewed_gallery(season, teams)
        if not human or gallery is None:
            continue

        track_rows = [json.loads(line) for line in
                      tracks_p.read_text(encoding="utf-8").splitlines() if line]
        resolved = CO.resolve(track_rows, human)
        z = np.load(features_p, allow_pickle=False)
        tids, times, features = z["tid"], z["t"], z["feat"]
        proto = gallery["embedding"]
        proto_teams = np.array([str(x).split(":", 1)[1]
                                for x in gallery["teams"]])
        raw_f, raw_p = normalized(features), normalized(proto)
        head_f, head_p = normalized(head(features)), normalized(head(proto))

        match_total = match_raw = match_head = 0
        for label in resolved:
            if not label["ok"]:
                unresolved += 1
                continue
            candidates = np.flatnonzero(tids == int(label["tid"]))
            if not len(candidates):
                unresolved += 1
                continue
            i = candidates[np.argmin(np.abs(times[candidates] - float(label["t"])))]
            truth = str(label["team"])
            raw_team = proto_teams[int(np.argmax(raw_f[i] @ raw_p.T))]
            head_team = proto_teams[int(np.argmax(head_f[i] @ head_p.T))]
            match_total += 1
            match_raw += int(raw_team == truth)
            match_head += int(head_team == truth)
        if match_total:
            total += match_total
            raw_ok += match_raw
            head_ok += match_head
            rows_out.append((stem, match_total, match_raw, match_head))

    for stem, n, raw, fitted in rows_out:
        print(f"{stem}: n={n:3d} raw={raw/n:6.1%} head={fitted/n:6.1%}")
    print(f"TOTAL: n={total} raw={raw_ok/total:.1%} head={head_ok/total:.1%} "
          f"delta={(head_ok-raw_ok)/total:+.1%}; unresolved={unresolved}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
