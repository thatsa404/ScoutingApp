# QM15 route render provenance

## Route source used for the comparison

The route data shown in the provenance render is the same artifact the app reads:

```text
public/tracks/2026mawor_qm15.json
```

It is byte-for-byte identical to the pipeline export:

```text
robot-tracker/out/stage3/2026mawor_qm15.json
```

Both files currently have SHA-256
`D4CFA595BEE2FC377059464179D9E7CFB7AFF600A5A308E760AD7A09B508FB25`.

There is also an older committed snapshot at commit `5746496`. It is not the same
route answer: it has 2,771 samples, 14 calibration points, and a much larger recorded
calibration residual. The current render is based on the working-tree/public snapshot
because that is the artifact used by the app during this investigation. A matching
render of the older committed snapshot is also available as
`out/stage2/2026mawor_qm15_committed_route_provenance_042m.png`.

The route document records this chain:

```text
YouTube video 2026mawor_qm15 (match-start video time 33.0 s)
  -> stage1/2026mawor_qm15_tracks_stitched.jsonl
  -> stage2/2026mawor_qm15_prepos.json
  -> stage3 final solve / 2026mawor_qm15.json
  -> public/tracks/2026mawor_qm15.json
  -> app Routes renderer
```

The final export contains six team routes, 3,115 samples, and `cameraSide: "low-y"`.
The samples are still the exported near-face floor-contact positions; no positional
shift has been written into the route JSON.

## Why the recent images appeared vertically reversed

The app maps a field sample `(x, y)` to image pixels as:

```text
pixel_x = fieldRectPx.x0 + x * pxPerMeter
pixel_y = fieldRectPx.y1 - y * pxPerMeter
```

For this match the app renders `cameraSide: "low-y"` without rotating the field
composite. The recent `anchor_demo` A/B images were generated with `--flip-y`, which
flipped the image and route overlay for a diagnostic “camera-above” view. That was a
presentation transform, not a change to the route data, and it is the source of the
top/bottom discrepancy.

## Reproducible comparison

The corrected demonstration keeps the original route samples in panel A, marks the
AprilTag-derived camera ground projection, and applies a 0.540 m radial shift away
from that camera only in panel B:

```powershell
cd robot-tracker
$env:PYTHONPATH = 'src'
.\.venv\Scripts\python.exe scripts/anchor_demo.py `
  --routes ..\public\tracks\2026mawor_qm15.json `
  --camera-stem 2026mawor `
  --shift-m 0.54 `
  --out out\stage2\2026mawor_qm15_route_provenance_054m.png
```

The camera fit used for the marker is:

```text
WPILib pose:       (8.55, -11.56) m
render coordinates: (7.99, 19.63) m
```

The second coordinate is outside the field because it is the ground-plane projection
of the elevated camera, not a point on the field. The shift remains a render-only
experiment; custody, identity, route samples, and the published JSON are unchanged.

## Robust route-envelope demonstration

The three-panel comparison adds a render-only similarity fit after the 0.540 m
camera correction. It trims 0.5% from each side of the exported-sample distribution,
then fits one uniform scale and a translation to the field interior at a 0.42 m
buffer. For QM15 the fitted residual is:

```text
scale:       1.0460
translation: (-0.502, -0.127) m
```

The close-up render is generated with:

```powershell
.\.venv\Scripts\python.exe scripts/anchor_demo.py `
  --routes ..\public\tracks\2026mawor_qm15.json `
  --camera-stem 2026mawor `
  --shift-m 0.54 `
  --envelope-buffer-m 0.42 `
  --envelope-quantile-pct 0.5 `
  --field-closeup `
  --out out\stage2\2026mawor_qm15_route_envelope_3way_closeup.png
```

`--field-closeup` preserves field readability and marks the camera direction at the
near edge. Omitting it produces the companion true-scale camera overview at
`out/stage2/2026mawor_qm15_route_envelope_3way.png`.

## Fixed-transform event test

The QM15-derived parameters were held fixed and applied to all 15 available
qualification-match route exports. No match was refitted. Compared with the 0.54 m
camera correction alone:

```text
held-out matches (QM1-QM14): robust boundary MAE 0.224 -> 0.175 m
held-out mean samples inside the physical field: 99.19%
materially improved matches: 9
approximately neutral matches: 1
worse matches: 4 (QM1, QM2, QM5, QM13)
```

The result supports an event-level residual scale/translation, but it also confirms
that a single match's route envelope cannot be treated as ground truth. The four
regressions are matches whose sampled routes already reached or exceeded parts of the
buffered boundary, so the fixed expansion overshoots those sides. The next fit should
therefore use explicit, multi-match wall-contact evidence with equal team/match
weighting rather than fitting every match envelope independently.

The batch diagnostic is reproducible with:

```powershell
.\.venv\Scripts\python.exe scripts/route_transform_batch.py
```

It writes `out/stage2/2026mawor_fixed_transform_matches.png` and the machine-readable
per-match metrics in `out/stage2/2026mawor_fixed_transform_report.json`.

## Automatic multi-match occupancy fit

The wall-event hypothesis was also tested without asking users to label wall
contacts. The experiment pools pre-solver detections from all 15 available matches,
applies the fixed 0.54 m camera-direction correction, and converts each match to
binary 0.15 m occupancy cells. A cell must occur in at least two matches, so parked
robots, repeated frames, and isolated projection errors cannot dominate the fit.
The supported occupancy envelope is then fitted to the 0.42 m field inset with one
uniform scale and translation.

The 15-match event fit is:

```text
scale:       1.020818
translation: (-0.227810, -0.023252) m
x/y scale estimates before enforcing uniformity: 1.016246 / 1.025390
leave-one-match-out mean boundary MAE: 0.122 m
leave-one-match-out mean detections inside field: 99.79%
```

The cumulative fit has its major change at match 8 and reaches its final value at
match 12. This supports fitting during the early event and freezing the transform
once several successive updates remain within a small tolerance. The automatic fit
is materially less aggressive than the QM15-only route-envelope fit (`1.0208` versus
`1.0460` scale), confirming that a single match does not provide reliable support on
all four sides.

This remains a diagnostic: it does not change calibration or published routes. It is
reproducible with:

```powershell
.\.venv\Scripts\python.exe -m rtrack.occupancy_fit
```

It writes `out/stage2/2026mawor_occupancy_fit.png` and
`out/stage2/2026mawor_occupancy_fit_report.json`. The green dashed field inset should
remain in any production review view as a visual check on the inferred support.

### Future occupancy visualization capability

The occupancy plot produced by this experiment is useful beyond calibration fitting
and should become a reusable application/reporting capability. It should support the
same field-oriented visualization at several scopes:

- one team within a match;
- one team across selected matches or an entire event;
- all robots within one match;
- all available detections across an event;
- comparisons between raw projection, camera-offset correction, and the frozen
  event transform.

Useful controls should include filtering by team, match, alliance, confidence,
source track, and processing stage; switching between sample density and binary
spatial coverage; and overlaying the physical field boundary, the buffered green
inset, camera position/direction, and route output. The view should also expose the
number of matches supporting each occupied region so repeated frames from one match
cannot be mistaken for independent event-level evidence.

This is a future development effort rather than part of the current calibration
experiment. The existing `rtrack.occupancy_fit` output provides a useful prototype
for both its visual design and its underlying aggregation model.
