"""Solve uncurated matches from reviewed appearance and post proposal galleries.

This is an audit workflow, not an automatic learning path.  The solver proposes the
team for each exact source detection; only images explicitly selected in the Tracks UI
are admitted to the persistent season gallery.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time

from rtrack.gallery_review import prepare


def run_match(match: str, *, event: str, season: int, calib: str,
              lock_retries: int = 30) -> bool:
    pipeline = [sys.executable, "-m", "rtrack.pipeline", match,
                "--match", match, "--event", event, "--calib-from", calib,
                "--from", "votes", "--no-curate"]
    for attempt in range(lock_retries + 1):
        result = subprocess.run(pipeline)
        if result.returncode == 0:
            break
        if result.returncode != 3 or attempt == lock_retries:
            print(f"[free-run] {match}: solve failed ({result.returncode})", flush=True)
            return False
        print(f"[free-run] {match}: event lock busy; retry {attempt + 1}/"
              f"{lock_retries} in 20s", flush=True)
        time.sleep(20)

    try:
        bundle = prepare(match, season=season, calib_stem=calib,
                         solver_proposals=True)
    except (OSError, SystemExit, ValueError) as exc:
        print(f"[free-run] {match}: gallery preparation failed: {exc}", flush=True)
        return False
    pushed = subprocess.run([sys.executable, "-m", "rtrack.relay",
                             "push-gallery-bundle", bundle.stem,
                             "--file", str(bundle)])
    if pushed.returncode != 0:
        print(f"[free-run] {match}: relay upload failed ({pushed.returncode})", flush=True)
        return False
    print(f"[free-run] {match}: posted {bundle.stem}", flush=True)
    return True


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("matches", nargs="+")
    parser.add_argument("--event", required=True)
    parser.add_argument("--season", type=int, required=True)
    parser.add_argument("--calib-from", required=True)
    args = parser.parse_args()
    failures = []
    for index, match in enumerate(args.matches, 1):
        print(f"\n[free-run] {index}/{len(args.matches)} {match}", flush=True)
        if not run_match(match, event=args.event, season=args.season,
                         calib=args.calib_from):
            failures.append(match)
    print(f"\n[free-run] complete: {len(args.matches) - len(failures)}/"
          f"{len(args.matches)} posted; failures={failures}", flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
