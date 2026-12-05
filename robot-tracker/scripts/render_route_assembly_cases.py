"""Render co-detection blocker pairs from a route-assembly case report."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np

from rtrack import config as C


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def jsonl(path: Path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def draw_box(image, det, color, label):
    x1, y1, x2, y2 = (int(round(x)) for x in det["xyxy"])
    cv2.rectangle(image, (x1, y1), (x2, y2), color, 4)
    cv2.putText(image, label, (x1, max(25, y1 - 8)), cv2.FONT_HERSHEY_SIMPLEX,
                0.8, color, 2, cv2.LINE_AA)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path,
                        default=C.OUT_DIR / "investigations" / "route_solver_eval_dense")
    parser.add_argument("--diagnosis",
                        default="codetected-incumbent-also-curated-as-truth")
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()

    report = read(args.root / "route_assembly_cases.json")
    unique = {}
    for case in report["cases"]:
        key = (case["match"], case["finalTrack"], case["truth"], case["status"])
        unique.setdefault(key, case)
    cases = [case for case in unique.values()
             if case["blockingDiagnosis"] == args.diagnosis]
    panels = []
    captures = {}
    rows_cache = {}
    try:
        for case in cases:
            stem = case["match"]
            blockers = [x for x in case["truthCompetitors"] if x["coDetected"]]
            if not blockers:
                continue
            blocker = next((x for x in blockers
                            if x.get("assignedTeam") == case["truth"]), blockers[0])
            if stem not in rows_cache:
                path = args.root / "production" / stem / f"{stem}_labeled.jsonl"
                rows_cache[stem] = jsonl(path)
            pair_rows = []
            for row in rows_cache[stem]:
                by_tid = {int(d["tid"]): d for d in row["dets"]}
                if (int(case["finalTrack"]) in by_tid and
                        int(blocker["track"]) in by_tid):
                    pair_rows.append((row, by_tid))
            if not pair_rows:
                continue
            row, by_tid = min(pair_rows,
                              key=lambda item: abs(float(item[0]["t"]) - case["time"]))
            if stem not in captures:
                captures[stem] = cv2.VideoCapture(str(C.RAW_DIR / f"{stem}.mp4"))
            cap = captures[stem]
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(row["f"]))
            ok, frame = cap.read()
            if not ok:
                continue
            target_tid, blocker_tid = int(case["finalTrack"]), int(blocker["track"])
            draw_box(frame, by_tid[target_tid], (0, 255, 0),
                     f"target {target_tid} app={case['localAppearanceTop']}")
            draw_box(frame, by_tid[blocker_tid], (255, 0, 255),
                     f"incumbent {blocker_tid} app={blocker['localAppearanceTop']}")
            title = (f"{stem} t={float(row['t']):.1f}s truth={case['truth']} "
                     f"target={case['status']} incumbent-as={blocker['assignedTeam']}")
            cv2.rectangle(frame, (0, 0), (frame.shape[1], 42), (0, 0, 0), -1)
            cv2.putText(frame, title, (12, 29), cv2.FONT_HERSHEY_SIMPLEX,
                        0.72, (255, 255, 255), 2, cv2.LINE_AA)
            scale = min(720 / frame.shape[1], 405 / frame.shape[0])
            panels.append(cv2.resize(frame, None, fx=scale, fy=scale,
                                     interpolation=cv2.INTER_AREA))
    finally:
        for cap in captures.values():
            cap.release()

    if not panels:
        raise SystemExit("No renderable co-detection cases")
    cell_h = max(panel.shape[0] for panel in panels)
    cell_w = max(panel.shape[1] for panel in panels)
    cols = 2
    rows = math.ceil(len(panels) / cols)
    sheet = np.zeros((rows * cell_h, cols * cell_w, 3), np.uint8)
    for i, panel in enumerate(panels):
        y, x = divmod(i, cols)
        sheet[y * cell_h:y * cell_h + panel.shape[0],
              x * cell_w:x * cell_w + panel.shape[1]] = panel
    out = args.out or args.root / f"{args.diagnosis}.jpg"
    out.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(out), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90]):
        raise SystemExit(f"Could not write {out}")
    print(f"Wrote {out} ({len(panels)} cases)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
