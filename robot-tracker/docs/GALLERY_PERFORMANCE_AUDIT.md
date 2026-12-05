# MAWOR appearance/gallery performance audit

Date: 2026-09-24

## Executive result

The reviewed gallery is not broadly poisoned. The limiting factors, in priority order,
are:

1. cross-match representation and gallery diversity;
2. failure to use high-confidence alliance information as a hard appearance constraint;
3. noisy single-frame/single-prototype scoring;
4. small and incomplete robot crops;
5. the remaining ImageNet embedding/crop representation ceiling.

The event-specific whitening head is not included below because its paired evaluation
regressed human-label accuracy from 55.7% to 53.0%. See
`REID_HEAD_INVESTIGATION.md`.

## Audit population

- 720 accepted gallery images covering 39 teams.
- Only 269 distinct `(match, track)` sources.
- Mean per team: 18.5 images, 6.9 tracklets, and 2.36 matches.
- 2,476 resolvable human correction labels across 22 matches.
- Current gallery version:
  `0a6983dec36f7ef7ab7dda04f0731778ed93fda711972e99cfb1d0fbee0f732e`.

The repeatable measurements are implemented in:

- `scripts/audit_gallery_performance.py`
- `scripts/oracle_gallery_ceiling.py`
- `out/investigations/gallery_factor_audit.json`

## What is not wrong

Gallery labels are not the main problem. Of the accepted prototypes that could be
checked against nearby independent route curation:

| Maximum time to a human label | Checked | Team agreement |
|---:|---:|---:|
| 2 seconds | 335 | 100% |
| 5 seconds | 595 | 100% |
| 10 seconds | 685 | 100% |
| 40 seconds | 716 | 100% |

This does not prove every crop is visually useful. It does show that reviewer selections
are attached to the intended robot. Many correctly labelled prototypes are
non-discriminative: one valid 2168 prototype won 27 audited queries but was correct only
six times. Removing "bad labels" will therefore not solve the problem; prototype
quality must mean discriminative quality, not merely label correctness.

Explicit image-to-field geometry weighting is also not a priority. It improved the
same-match-contaminated baseline by about three points, but reduced the realistic
leave-match-out, alliance-gated, top-three result. Geometry diversity should be used to
choose gallery coverage, not as a strong similarity penalty with the present model.

## Measured ceilings and recoverable gains

The ordinary 55.7% result is optimistic because the query match can contribute its own
gallery prototypes. Excluding every prototype from the query match drops raw nearest
prototype accuracy to 41.8%.

| Configuration | Accuracy | Interpretation |
|---|---:|---|
| Reviewed gallery, raw max, leave match out | 41.8% | Realistic uncurated-match baseline |
| + same-alliance candidates, max | 59.4% | Alliance is the largest cheap constraint |
| + top-three prototype mean | 60.9% | Reduces domination by one ambiguous image |
| + one-second local query pooling | 66.4% | Suppresses frame/crop noise |
| Human-labelled cross-match tracklet oracle, same scoring | 73.6% | Observed ceiling with much better gallery coverage |

Counts differ slightly where a team has no prototype outside the query match. These are
diagnostic estimates, not a leaderboard. The direction and magnitude are stable enough
to prioritize the work.

The decomposition is approximately:

- 24 points recoverable from known alliance plus better vote aggregation;
- another 7 points recoverable from gallery diversity/coverage;
- about 26 points still missing with an oracle gallery under the current raw embedding.

Track/route aggregation can exceed single-label accuracy, so 73.6% is not a route-level
ceiling. It is the observed crop-level ceiling of this representation and experiment.

## Tier 0: implement before collecting substantially more reviews

### 1. High-confidence alliance gating

Appearance currently votes among all six teams, while alliance is only a competing
solver term. Restrict appearance candidates to the three teams on the detected alliance
when bumper/alliance confidence is high; retain the six-team fallback for unknown or
low-confidence samples.

This is worth about 13 points on all audited labels and roughly 18 points in the
leave-match-out experiment. It also prevents red/blue errors from consuming identity
vote mass that should distinguish the three same-alliance robots.

### 2. Pool queries briefly in time

Average raw CNN embeddings over approximately one second within a source track before
voting. Do not average whole stitched tracks: they are known to contain identity changes.

One-second pooling plus top-three scoring raised the realistic alliance-gated result
from 60.9% to 66.4%. Three seconds was slightly worse, consistent with crossing pose,
occlusion, or track-identity boundaries.

### 3. Aggregate several prototypes per team

Score a team from its best few independent prototypes instead of the single maximum.
Top-three mean improved the leave-match-out result by 2.7 points without alliance gating
and by 1.5 points after alliance gating. Averaging every prototype was worse, so this
must remain a local-best aggregation rather than a team centroid.

Prefer independent tracklet prototypes in this aggregation. Until gallery depth is
sufficient, fall back from top three to however many independent tracklets exist.

### 4. Fix appearance cache invalidation

Vote cache provenance must include the gallery version, head version/absence, crop
representation version, alliance-gating policy, pooling window, and prototype aggregator.
The current pipeline does not invalidate votes when an event head is created or removed.

## Tier 1: change gallery maturity and candidate generation

### 1. Count matches and tracklets, not images

Current galleries look larger than they are: 720 accepted images collapse to 269 source
tracklets. Four teams are represented by only one match. Their mean audited accuracy is
27%, versus 56.5% for two-match teams and 61.3% for three-match teams. This is a
correlation—some robots are inherently harder—but it is large and agrees with the
leave-match-out result.

Gallery maturity should require, at minimum:

- multiple source matches;
- both alliance colors where available;
- several independent tracklets;
- varied field/image regions and robot orientations;
- a minimum useful detection size.

Once a track or match is already well represented, new review candidates from it should
be strongly deprioritized in favor of unseen matches and geometries.

### 2. Compile tracklet-level prototypes as specified

The design says accepted views within one tracklet should be averaged into one prototype,
but the current compiler emits each accepted image independently. This gives repeated
views from one track repeated chances to win.

Collapsing 720 images to 269 tracklet centroids improved leave-match-out,
alliance-gated max scoring from 59.4% to 60.5%. Tracklet top-three was worse because many
teams do not yet have three cross-match tracklets. Implement the structural correction,
but make aggregation depth conditional on available independent tracklets.

### 3. Rank prototypes by discriminative value

A crop can be correctly labelled and still resemble several other robots. Record how
close each accepted prototype is to prototypes of the other scheduled teams and flag
low-margin views for replacement or downweighting. Do not automatically revoke them
using results from the same audit labels; validate any pruning rule leave-match-out.

## Tier 2: improve crops and the embedding model

### 1. Weight or suppress very small query crops

Leave-match-out accuracy by detection-size quartile was:

| Query size | Accuracy |
|---|---:|
| Smallest quartile | 36.7% |
| Small quartile | 37.6% |
| Large quartile | 44.6% |
| Largest quartile | 48.1% |

Large detections should contribute more identity evidence. Small detections can still
support geometry/continuity, but should not cast equal-strength appearance votes.

### 2. Revisit what the CNN sees

The review UI shows a padded, human-readable crop, but `appear.py` embeds only the top
2%--58% of the detector box—the superstructure—and resizes it to 112x112. This was an
intentional bumper-exclusion choice for the older descriptor, but it has not been shown
optimal for the CNN workflow. It can omit distinctive lower mechanisms and magnifies
errors when the detector box clips the robot.

Test, from the same cached frames and labels:

- current superstructure crop;
- full detector box with the bumper masked or desaturated;
- modest padded whole-robot crop;
- multi-crop fusion of superstructure and whole robot.

Evaluate leave-team-out and leave-match-out. Do not select a crop on same-match accuracy.

### 3. Replace or train the representation

Even the human-tracklet oracle reaches only 73.6% per crop. The ImageNet ResNet18 feature
is not trained to distinguish small FRC robots under severe viewpoint changes. The event
WCCN head did not generalize and should remain inactive.

After the Tier 0 scoring changes establish a stronger baseline, compare a modern
self-supervised embedding and robot-specific metric learning. Split evaluation by team,
not by crop, so the model cannot memorize a robot that appears in both train and test.

## Secondary observations

- Accuracy rises from 50.5% on the left image third to 61.6% on the right. Team and
  schedule composition confound this result, but it supports continued field/viewpoint
  diversity rather than a hard coordinate correction.
- Unknown bumper alliance scores worse than known red or blue. This reinforces the need
  for confidence-aware fallback rather than unconditional gating.
- Several accepted prototypes have very poor historical win precision despite correct
  provenance. These are useful examples for a future "ambiguous prototype" review mode.

## Recommended implementation order

1. Add confidence-aware alliance gating, one-second pooling, and independent-prototype
   top-k scoring behind an evaluation flag.
2. Re-run the fixed human-label audit and a small set of free-run gallery bundles.
3. Change gallery compilation/maturity to match/tracklet coverage and conditional
   tracklet aggregation.
4. Run the crop-representation experiment.
5. Only then invest in replacing or fine-tuning the embedding network.

