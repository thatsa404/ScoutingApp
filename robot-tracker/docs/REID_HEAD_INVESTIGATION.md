# MAWOR ReID head investigation

Date: 2026-09-24

## Result

Do not activate the fitted `2026mawor` whitening head yet. It reduced both vote
consensus on uncurated matches and agreement with human correction labels.

The head was fitted from 525 non-chimeric, curator-labelled stitched tracks spanning
39 teams and 22 matches. This exceeds the existing 250-track safety gate. The fitted
artifact is archived under `out/investigations/head_ab_20260924/` and is not active in
`out/stage3`.

## Free-run A/B

The same reviewed gallery and cached detections were solved first with raw ResNet
embeddings and then with the fitted head. These six matches were not used as human
truth during the fit.

| Match | Raw tracks at >=80% agreement | Head tracks at >=80% agreement | Raw mean winning share | Head mean winning share |
|---|---:|---:|---:|---:|
| qm28 | 0 | 1 | 0.510 | 0.400 |
| qm31 | 3 | 2 | 0.500 | 0.420 |
| qm35 | 6 | 5 | 0.560 | 0.470 |
| qm42 | 2 | 1 | 0.470 | 0.390 |
| qm52 | 2 | 0 | 0.470 | 0.390 |
| qm75 | 7 | 3 | 0.520 | 0.440 |
| **Total/mean** | **20** | **12** | **0.505** | **0.418** |

The head also failed to remove the repeated vote changes within tracks. Large alternate
solutions remained in qm31 and qm42, so increased appearance weighting did not resolve
the underlying ambiguity.

## Human-label comparison

`scripts/evaluate_reid_head.py` compares the raw and transformed versions of the same
cached crop embeddings and reviewed prototypes against every resolvable human correction
label. All 2,476 labels resolved.

- Raw embedding: 55.7% correct.
- Fitted head: 53.0% correct.
- Paired change: -2.7 percentage points.

This is not an unbiased estimate of absolute generalization accuracy because the active
reviewed gallery can contain prototypes from the matches being scored. It is still a
valid paired diagnostic of the transform: the query crops, candidate teams, and gallery
are identical in both conditions. The head was worse in 12 matches, tied in two, and
better in eight.

## Interpretation

The missing event head was not the primary explanation for poor free-run auto-ID. The
current head-fitting distribution (one mean per pure stitched track) does not improve
the current reviewed-prototype/crop voting distribution. The next investigation should
focus on prototype quality and representation mismatch:

1. Audit accepted gallery prototypes by team and provenance, especially teams producing
   confident wrong votes across alliances.
2. Measure nearest-prototype accuracy by prototype source, camera geometry, field region,
   match, and crop scale.
3. Train/evaluate heads with strict leave-match-out or leave-team-out folds against the
   reviewed gallery representation, rather than relying on the historical 250-track gate
   tuned on another event/workflow.
4. Consider fitting from quality-controlled individual accepted crops or diverse
   per-track prototypes instead of only stitched-track means.

## Pipeline issue discovered

The vote cache currently depends on the appearance cache and gallery timestamp, but not
on the event head file. Creating, replacing, or removing a head therefore does not
automatically invalidate existing vote files. Any future head deployment needs the head
artifact/version included in vote cache invalidation and run provenance.

