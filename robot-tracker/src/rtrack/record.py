"""Record a live YouTube stream to disk as it happens, so matches can be cut from it.

    uv run -m rtrack.record f8kXT0sOO1w               # runs until the stream ends
    uv run -m rtrack.record f8kXT0sOO1w --status      # what is on disk

WHY. rtrack.replay cuts matches out of a stream ARCHIVE by seeking into it. During a
live event there is no archive yet, and how far back a live stream can be seeked is
YouTube's choice, not ours. So the stream is recorded locally from the moment it starts,
and replay cuts from the recording instead (see cut()).

HOW. YouTube serves live video as HLS: a playlist of ~5 s segments, refreshed as the
stream advances. Each segment is saved as its own file named by its WALL-CLOCK start,
read from the playlist's #EXT-X-PROGRAM-DATE-TIME plus the durations before it. That
makes the mapping from a TBA match time (unix seconds) to video exact, with no guessing
about stream latency, and a restart or dropped connection shows up as a gap in the file
names rather than as silently shifted time.

Layout: data/live/<videoId>/seg/<unix_ms>_<dur_ms>.ts, plus meta.json holding the stream's
own start (its first segment's wall clock), which is what YouTube's archive time 0 is.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import time
import urllib.request
from pathlib import Path
from datetime import datetime

from . import config as C

LIVE_DIR = C.DATA_DIR / "live"
POLL_S = 4.0
URL_TTL_S = 3 * 3600        # re-resolve the playlist URL well before YouTube's expiry
MAX_HEIGHT = 1080


def _dir(vid: str) -> Path:
    d = LIVE_DIR / vid / "seg"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _meta_path(vid: str) -> Path:
    return LIVE_DIR / vid / "meta.json"


def load_meta(vid: str) -> dict:
    p = _meta_path(vid)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def _save_meta(vid: str, **kw) -> dict:
    m = {**load_meta(vid), **kw}
    _meta_path(vid).write_text(json.dumps(m, indent=1), encoding="utf-8")
    return m


def _resolve(vid: str) -> tuple[str | None, dict]:
    import yt_dlp
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True}) as y:
        info = y.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
    fm = [f for f in info.get("formats") or []
          if f.get("height") and f["height"] <= MAX_HEIGHT and "m3u8" in (f.get("protocol") or "")]
    if not fm:
        return None, info
    return max(fm, key=lambda f: f["height"])["url"], info


def _parse(text: str) -> list[tuple[float, float, str]]:
    """[(wall_start_s, duration_s, url)] for every segment in a media playlist."""
    t = None
    out, dur = [], None
    for line in text.splitlines():
        if line.startswith("#EXT-X-PROGRAM-DATE-TIME:"):
            t = datetime.fromisoformat(line.split(":", 1)[1].strip().replace("Z", "+00:00")).timestamp()
        elif line.startswith("#EXTINF:"):
            dur = float(line[8:].split(",")[0])
        elif line and not line.startswith("#") and dur is not None and t is not None:
            out.append((t, dur, line.strip()))
            t += dur
            dur = None
    return out


def record(vid: str) -> int:
    seg = _dir(vid)
    have = {p.name.split("_")[0] for p in seg.glob("*.ts")}
    url, resolved_at, idle = None, 0.0, 0
    print(f"[record] {vid}: recording to {seg}", flush=True)
    while True:
        if url is None or time.time() - resolved_at > URL_TTL_S:
            try:
                url, info = _resolve(vid)
            except Exception as e:
                print(f"[record] resolve failed ({type(e).__name__}); retrying", flush=True)
                time.sleep(30)
                continue
            resolved_at = time.time()
            if url is None:
                if info.get("live_status") in ("was_live", "not_live", "post_live"):
                    print(f"[record] stream is {info.get('live_status')}: stopping", flush=True)
                    return 0
                time.sleep(30)
                continue
            if info.get("release_timestamp") and "streamStart" not in load_meta(vid):
                _save_meta(vid, releaseTimestamp=info["release_timestamp"], title=info.get("title"))
        try:
            text = urllib.request.urlopen(url, timeout=30).read().decode()
        except Exception as e:
            print(f"[record] playlist read failed ({type(e).__name__}); re-resolving", flush=True)
            url = None
            time.sleep(5)
            continue
        segs = _parse(text)
        new = 0
        for t, d, su in segs:
            key = str(int(round(t * 1000)))
            if key in have:
                continue
            try:
                data = urllib.request.urlopen(su, timeout=60).read()
            except Exception as e:
                print(f"[record] segment fetch failed ({type(e).__name__})", flush=True)
                continue
            tmp = seg / f"{key}_{int(round(d * 1000))}.part"
            tmp.write_bytes(data)
            tmp.rename(tmp.with_suffix(".ts"))
            have.add(key)
            new += 1
        if segs and "streamStart" not in load_meta(vid) and "#EXT-X-MEDIA-SEQUENCE:0" in text:
            # The playlist still begins at segment 0: its first segment IS the stream start,
            # i.e. archive time 0. Recorded once; later playlists may have slid past it.
            _save_meta(vid, streamStart=segs[0][0])
        if new:
            idle = 0
            last = max(int(k) for k in have) / 1000
            print(f"[record] +{new} segment(s), {len(have)} on disk, latest "
                  f"{datetime.fromtimestamp(last).strftime('%H:%M:%S')}", flush=True)
        else:
            idle += 1
            if idle * POLL_S > 600 and "#EXT-X-ENDLIST" in text:
                print("[record] playlist ended", flush=True)
                return 0
        time.sleep(POLL_S)


def segments(vid: str) -> list[tuple[float, float, Path]]:
    out = []
    for p in sorted(_dir(vid).glob("*.ts")):
        m = re.fullmatch(r"(\d+)_(\d+)\.ts", p.name)
        if m:
            out.append((int(m.group(1)) / 1000, int(m.group(2)) / 1000, p))
    return sorted(out)


def cut(vid: str, t0: float, t1: float, dest: Path, max_gap_s: float = 6.0) -> dict | None:
    """Write wall-clock window [t0, t1] (unix s) to dest. None unless it is all on disk.

    Returns {"clipStartWall": wall time of dest's first frame, "gaps": [...]}. The clip
    starts at a segment boundary at or before t0, so callers record where it REALLY
    starts rather than assuming t0."""
    segs = [s for s in segments(vid) if s[0] + s[1] > t0 and s[0] < t1]
    if not segs or segs[0][0] > t0 + 1 or segs[-1][0] + segs[-1][1] < t1 - 1:
        return None
    gaps = [(a[0] + a[1], b[0]) for a, b in zip(segs, segs[1:]) if b[0] - (a[0] + a[1]) > 0.5]
    if any(b - a > max_gap_s for a, b in gaps):
        return None
    from .replay import ffmpeg_bin
    lst = dest.with_suffix(".concat.txt")
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for _, _, p in segs), encoding="utf-8")
    dest.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run([ffmpeg_bin(), "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0",
                        "-i", str(lst), "-c", "copy", "-movflags", "+faststart", "-y", str(dest)],
                       capture_output=True, text=True, timeout=600)
    lst.unlink(missing_ok=True)
    if r.returncode != 0 or not dest.exists():
        print(f"[record] cut failed: {r.stderr[-300:]}", flush=True)
        dest.unlink(missing_ok=True)
        return None
    return {"clipStartWall": segs[0][0], "gaps": gaps}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Record a live YouTube stream for slicing.")
    ap.add_argument("video")
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args(argv)
    if a.status:
        s = segments(a.video)
        if not s:
            print("nothing recorded"); return 0
        tot = sum(d for _, d, _ in s)
        print(f"{len(s)} segments, {tot / 60:.1f} min, {datetime.fromtimestamp(s[0][0]):%H:%M:%S} -> "
              f"{datetime.fromtimestamp(s[-1][0] + s[-1][1]):%H:%M:%S}, meta {load_meta(a.video)}")
        return 0
    return record(a.video)


if __name__ == "__main__":
    raise SystemExit(main())
