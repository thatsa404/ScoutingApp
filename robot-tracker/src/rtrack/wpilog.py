"""Minimal WPILOG (.wpilog) reader -- AdvantageKit / DataLogManager logs.

Spec: wpilibNewCommands datalog.adoc. No dependency on wpiutil; numpy optional.

    log = WpiLog(path)
    log.entries                 # {name: Entry(id, name, type, metadata)}
    log.series("RealOutputs/Odometry/Robot")   # [(t_sec, value), ...]

Values are decoded for the scalar types, arrays, and struct:Pose2d/Pose3d/
Translation2d and Pose2d[]/Pose3d[]. Anything else comes back as raw bytes.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class Entry:
    id: int
    name: str
    type: str
    metadata: str
    records: list = field(default_factory=list)   # [(timestamp_us, payload bytes)]


_SCALAR = {
    "double": ("<d", 8), "float": ("<f", 4), "int64": ("<q", 8),
}


def decode(type_: str, b: bytes):
    if type_ in _SCALAR:
        fmt, n = _SCALAR[type_]
        return struct.unpack(fmt, b[:n])[0]
    if type_ == "boolean":
        return bool(b[0]) if b else None
    if type_ in ("string", "json"):
        return b.decode("utf-8", "replace")
    if type_ == "double[]":
        return list(struct.unpack(f"<{len(b)//8}d", b))
    if type_ == "float[]":
        return list(struct.unpack(f"<{len(b)//4}f", b))
    if type_ == "int64[]":
        return list(struct.unpack(f"<{len(b)//8}q", b))
    if type_ == "boolean[]":
        return [bool(x) for x in b]
    if type_ in ("struct:Pose2d", "struct:Translation2d", "struct:Pose3d"):
        return list(struct.unpack(f"<{len(b)//8}d", b))
    if type_ in ("struct:Pose2d[]", "struct:Pose3d[]"):
        n = 3 if type_ == "struct:Pose2d[]" else 7   # x y theta | x y z qw qx qy qz
        d = struct.unpack(f"<{len(b)//8}d", b)
        return [list(d[i:i + n]) for i in range(0, len(d), n)]
    return b


class WpiLog:
    def __init__(self, path: str | Path):
        data = Path(path).read_bytes()
        if data[:6] != b"WPILOG":
            raise ValueError(f"{path}: not a WPILOG file")
        extra_len = struct.unpack_from("<I", data, 8)[0]
        pos = 12 + extra_len
        self.extra_header = data[12:pos].decode("utf-8", "replace")
        by_id: dict[int, Entry] = {}
        self.entries: dict[str, Entry] = {}
        n = len(data)
        while pos < n:
            h = data[pos]
            idl = (h & 0x3) + 1
            szl = ((h >> 2) & 0x3) + 1
            tsl = ((h >> 4) & 0x7) + 1
            hdr = 1 + idl + szl + tsl
            if pos + hdr > n:
                break  # truncated tail (log cut off mid-record)
            p = pos + 1
            eid = int.from_bytes(data[p:p + idl], "little"); p += idl
            size = int.from_bytes(data[p:p + szl], "little"); p += szl
            ts = int.from_bytes(data[p:p + tsl], "little"); p += tsl
            if p + size > n:
                break
            payload = data[p:p + size]
            pos = p + size
            if eid == 0:
                if payload and payload[0] == 0:  # start
                    q = 1
                    new_id, = struct.unpack_from("<I", payload, q); q += 4
                    ln, = struct.unpack_from("<I", payload, q); q += 4
                    name = payload[q:q + ln].decode("utf-8", "replace"); q += ln
                    ln, = struct.unpack_from("<I", payload, q); q += 4
                    typ = payload[q:q + ln].decode("utf-8", "replace"); q += ln
                    ln, = struct.unpack_from("<I", payload, q); q += 4
                    meta = payload[q:q + ln].decode("utf-8", "replace")
                    e = Entry(new_id, name, typ, meta)
                    by_id[new_id] = e
                    self.entries[name] = e
                continue
            e = by_id.get(eid)
            if e is not None:
                e.records.append((ts, payload))

    def series(self, name: str):
        e = self.entries[name]
        return [(ts / 1e6, decode(e.type, b)) for ts, b in e.records]

    def find(self, *needles: str):
        """Entry names containing every needle (case-insensitive)."""
        ns = [x.lower() for x in needles]
        return sorted(k for k in self.entries if all(x in k.lower() for x in ns))
