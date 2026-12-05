# QM15 route instability: root cause and change plan

This document records the investigation baseline for `2026mawor_qm15`. It is the
starting point for implementation work; `ROUTE_QUALITY.md` remains the general
route-debugging procedure, and `ROUTE_QUALITY_REVIEW.md` contains the broader MAWOR
audit.

## Conclusion

The unstable `qm15` routes are primarily an identity-history failure, not an export or
rendering problem. The current pipeline destructively joins weak tracker fragments,
then repeatedly splits and renumbers them using evidence that is still keyed to the
pre-join track IDs. By the time the global solver runs, it is choosing among more than
one hundred short, internally mixed fragments rather than six coherent robot histories.

The working MAWOR calibration is also unsafe for hard geometric decisions. It amplifies
fragmentation and invalid kinematic decisions, but it does not by itself explain the
observed team swaps.

## Evidence from QM15

The reconstructed pre-solve stage counts are:

| Stage | Live tracks | Detections | Change |
|---|---:|---:|---|
| Raw stitched input | 77 | 22,238 | — |
| Field filtering | 42 | 11,331 | 10,907 detections dropped |
| Geometric duplicate merge | 42 | 11,331 | no merges |
| Occluder rebind | 33 | 11,331 | 9 destructive merges |
| Alliance split | 35 | 11,331 | 2 new fragments |
| Appearance split | 79 | 11,331 | 44 live fragments added |
| Vote/chimera split | 127 | 11,331 | 48 live fragments added |
| Curator cuts | 129 | 11,331 | 2 cuts |
| Final exported solve | 134 | — | further deconfliction cuts |

At least three of the nine occluder rebinds are disproved directly by curator labels:

- track `22` (`2168`) absorbed track `32` (`237`);
- track `13` (`2168`) absorbed track `38` (`237`);
- track `42` (`10393`) absorbed track `65` (`237`).

Some stitched inputs are already chimeric before rebind. For example, track `17`
contains curator labels for `2168` and `157`; track `18` contains `10393` and `237`;
track `28` changes from `190` to `157` across a long internal gap. Rebind therefore
operates on evidence that is not guaranteed to describe one robot.

The final six groups each contain 17–27 fragments and heavily mixed vote pools. The
group assigned to `1027`, for example, includes votes for all six teams. The reported
second-solution uncertainty identifies only two tracks, so the current uncertainty
metric materially understates semantic route instability.

## Root issues

### 1. Rebind uses an incompatible appearance space

`out/stage3/2026mawor_head.npz` does not exist. MAWOR rebind therefore compares raw CNN
embeddings, while `REBIND_MAX_COS = 0.70` was calibrated for whitened embeddings from a
different event. Raw and whitened cosine distances have different distributions and
quality. On `qm15`, different robots consequently appear to be extremely strong matches
at distances such as `0.059` and `0.080`.

The optional join checker has the same model-compatibility problem and made no cuts in
the reconstructed run, including on curator-confirmed chimeras.

### 2. Rebind destroys track identity before downstream evidence is consumed

`occluder_rebind()` rewrites an absorbed track ID to the keeper ID. Appearance caches
remain keyed to original stitched IDs, so descriptors and cut points for absorbed tracks
become unreachable. The identity structure merges `tally` and `voteList` but not every
timeline/provenance field used by later splitters. Later retallying repairs only some of
this state, depending on whether another splitter happens to cut the affected track.

This creates hidden, order-dependent coupling between rebind, appearance splitting,
vote splitting, curator cuts, and deconfliction.

### 3. Repeated mutation turns six histories into a fragment-assignment problem

After rebind reduces the input from 42 to 33 tracks, heuristic splitters expand it to
127 tracks before curator cuts and 134 by final output. The appearance stage reports 94
cuts/new IDs but produces only 44 additional live tracks, evidence that many proposed
cuts target IDs or time ranges no longer present after earlier mutations.

The global solver can remove simultaneous same-team conflicts, but it cannot reconstruct
identity evidence that was lost or attached to the wrong fragment. Zero final custody
conflicts therefore does not imply coherent routes.

### 4. Calibration quality is allowed to drive hard decisions

The working `2026mawor` calibration reports mean reprojection error `0.619 m` and maximum
error `7.936 m`, with no lens model. The previous committed calibration reported mean
`0.0724 m`, maximum `0.229 m`, and included a lens model. Despite the outlier, the working
calibration feeds field filtering, projected positions, kinematic exclusions, and
impossible-step splitting.

Bad calibration can remove valid detections and manufacture impossible motion. It must
not silently participate in hard constraints.

### 5. Run provenance is insufficient for reliable comparisons

Outputs do not provide one durable manifest tying together the exact command, source
hashes, calibration, appearance-head identity, occluder definition, corrections,
stage counts, joins, cuts, and solver settings. This makes it too easy to compare routes
that were produced by materially different evidence.

## Recommended implementation order

### Phase 1: stop unsafe behavior and make failures visible

1. **Fail closed on appearance-model mismatch.** Store an embedding-space version and
   whitening-head identity in appearance caches. Disable appearance-based rebind and
   join thresholds unless their calibration metadata matches the cache exactly.
2. **Gate calibration before geometry is used.** Reject or quarantine calibrations with
   excessive maximum/percentile reprojection error, invalid outliers, or incompatible
   lens metadata. Do not use a failed calibration for field filtering or hard kinematic
   constraints.
3. **Add a route validator.** Treat physically impossible adjacent exported positions as
   a failed route segment and emit a gap plus a diagnostic. This is a safety net, not an
   identity fix.
4. **Write a run manifest.** Record input hashes, command/arguments, calibration and head
   IDs, occluder/correction hashes, per-stage counts, proposed joins/cuts, solver
   objective, alignment, custody, and route validation results.

### Phase 2: remove destructive identity coupling

5. **Keep immutable detection and source-track IDs.** Every derived segment should carry
   explicit provenance instead of replacing the original ID.
6. **Represent rebinds as continuation hypotheses.** An occluder/appearance join should
   be a scored edge available to the optimizer, not an irreversible pre-solver fusion.
   Curator contradictions must be able to reject the edge cleanly.
7. **Key all evidence to immutable IDs.** Appearance descriptors, positions, votes,
   timelines, corrections, and diagnostics must survive segmentation without ad-hoc
   remapping.

### Phase 3: simplify segmentation and solving

8. **Build one segmentation plan.** Collect alliance, appearance, vote, kinematic, and
   curator cut proposals against immutable tracks, reconcile them, and apply the plan
   once. Avoid repeated ID mutation and conditional retallying.
9. **Separate evidence generation from optimization.** Construct a segment graph whose
   nodes are immutable segments and whose typed edges carry temporal, geometric,
   appearance, occluder, and curator evidence. Solve continuity and team assignment from
   that graph.
10. **Make deconfliction deterministic.** Do not let solution-search order decide which
    new cuts are introduced. Candidate cuts should be generated before optimization and
    included in the manifest.

### Phase 4: improve quality metrics

11. **Report identity-history diagnostics.** Include mixed-vote entropy, contradictory
    curator spans, selected weak continuation edges, and fragment count per team. The
    current second-best-solution metric alone misses obvious instability.
12. **Make custody presence-aware.** Record known lineup/presence state so absent robots,
    such as two blue teams in `qm14`, do not depress route-quality summaries.

## First regression experiment

Before changing architecture, preserve this snapshot and run an isolated `qm15` A/B
with identical inputs and seed:

- baseline behavior;
- occluder rebind disabled;
- only then, a model-compatible rebind implementation.

Compare curator alignment first, then mean custody, longest gaps, impossible route
steps, false joins, fragment counts, vote mixture, and rendered routes around the known
jumps. Do not overwrite the current stage outputs while producing this comparison.

Known exported jump windows to retain as regression cases include:

- `1027`, match seconds `145.066–146.066`, `10.81 m`;
- `2168`, `149.600–149.800`, `9.32 m`;
- `190`, `130.800–131.066`, `8.12 m`;
- `157`, `130.866–131.133`, `7.99 m`;
- `190`, `160.866–161.133`, `7.52 m`;
- `157`, `79.066–79.533`, `7.42 m`.

These cases are mostly cross-track handoffs. A successful change should improve route
continuity without merely hiding the jumps through smoothing or increased gap filling.

## Implementation status and QM15 regression (2026-09-21)

The first implementation pass is complete. It changes the unsafe boundaries without
pretending that a full joint-continuity optimiser has already been delivered:

- CNN appearance caches now declare their embedding space and newly fitted whitening
  heads declare their input/output spaces. Existing heads remain usable for ordinary
  re-identification votes, but a cache/head pair without matching provenance cannot
  drive rebind or stitch-join cuts.
- `occluder_rebind()` no longer rewrites track IDs or mutates identity evidence. It
  emits continuation hypotheses, retains immutable `source_tid` provenance through
  later segmentation, and can resolve those hypotheses to optional soft solver edges
  (`--rebind-weight`; default `0` pending event-specific calibration).
- Calibration admission now requires at least eight points/inliers, mean reprojection
  error at most `0.25 m`, and maximum reprojection error at most `0.75 m`. A rejected
  calibration cannot field-filter detections or drive kinematic constraints in
  `robots`; `project` and `export` refuse it unless an explicit diagnostic override is
  passed.
- Every solve writes `<stem>_run.json`: input hashes, arguments, calibration decision,
  per-stage row counts, continuation candidates/edges, and solver metadata.
- Export identifies physically impossible adjacent route samples and records an
  explicit `reason: "teleport"` gap so the app will not draw a fabricated connecting
  segment.

The isolated `qm15` comparison used the existing stitched tracks, CNN votes, corrections,
seed `0`, and `--no-hint`. The **safe** run quarantined the MAWOR calibration and disabled
rebind because `2026mawor_head.npz` is absent; it reached **92% curator alignment**
(`93/101`) and **69% mean custody** without using geometry. The controlled **diagnostic**
run explicitly allowed the known-bad calibration so it could be compared to the current
geometry path. It retained the same field filtering and kinematics but still disabled raw
rebind; it reached **95% curator alignment** (`96/101`) and **59% mean custody**, with one
deterministic deconfliction round (148 -> 151 tracks, 3 parked). This is direct evidence
that raw-embedding rebind was reducing identity correctness without buying coverage.

The diagnostic export finds 20 teleport gaps; the committed route triggers the same
validator 19 times. The new exporter makes those discontinuities honest gaps, but does
not yet reduce their count. That is expected: source tracks and vote/appearance split
fragmentation still dominate the remaining failures. The next implementation phase is
therefore the planned segment-graph/joint continuity solve, followed by a recalibrated
MAWOR camera; it should not be replaced by smoothing or a larger rebind weight.

## Joint-continuity graph spike (2026-09-21)

An opt-in prototype now builds a graph over immutable post-segmentation tracks.  A local
edge requires ordered, non-overlapping, alliance-compatible segments with projected
endpoints inside a measured transit budget. CP-SAT chooses those edges jointly with team
assignment, limits every segment to one selected predecessor and successor, and export
breaks a route at an unselected track handoff. The production default remains unchanged
(`--continuity-weight 0`).

The first `qm15` graph experiment used a correctly keyed stitched preprojection. Because
that projection uses the rejected MAWOR calibration, it ran strictly as a mechanics test
with geometric duplicate merging and hard kinematic exclusions disabled. It proposed 236
local edges and selected 97 at a 100-point edge reward. Against an otherwise identical
assignment-only control:

| Metric | Control | Graph spike |
|---|---:|---:|
| Curator alignment | 95% (96/101) | 95% (96/101) |
| Mean custody | 58.86% | 58.46% |
| Teleport detections | 5 | 10 |
| Explicit unlinked handoff gaps | 0 | 32 |

The spike therefore validates the mechanics—not the current objective. The graph makes
unsupported handoffs explicit, but its geometry-only edge reward is not selective enough
to improve identity and can pull assignments toward convenient local links. Do not enable
it for production.

The next graph iteration needs calibrated, typed edge likelihoods (compatible appearance,
motion, occluder, and curator evidence) and a path/flow objective that prices *both*
choosing a weak edge and leaving a segment disconnected. A repaired MAWOR calibration is
also a prerequisite for using geometric candidate eligibility or hard exclusions as more
than a diagnostic signal.

## Curation contract: valid region and robot presence (2026-09-22)

Valid-area filtering and lineup presence should be made explicit parts of curation, not
left as implicit solver assumptions:

- A match bundle must inherit its event camera calibration explicitly (for example,
  `2026mawor_qm15` uses `2026mawor`) and apply the approved field/visibility mask before
  choosing frames or tracks. Calibration admission should judge the RANSAC inlier fit;
  a correspondence rejected by RANSAC should be reported for correction, but should not
  by itself disable a sound field mask. The bundle and returned answer must record the
  calibration/mask identity so the solve can reproduce the same detection population.
- The curation UI must ask whether each scheduled team is **present**, **absent**, or
  **unknown**, and persist that state in the correction document. `absent` removes that
  team from solver assignment and route/custody expectations; `unknown` preserves the
  current behavior. For `qm15`, team `1027` is curator-confirmed absent.
- Bundle generation, feedback resolution, and the solve must consume one shared prepared
  detection set. If their calibration or mask identities differ, fail visibly rather
  than resolving labels against a different population.

Together these changes address the first two priorities from the expanded `qm15` audit:
off-field false detections do not enter segmentation/assignment, and any remaining false
positive cannot be used to manufacture a route for a curator-confirmed absent team.

## Joint path/flow implementation and audit regression (2026-09-22)

Priority 3 is now implemented behind the existing opt-in `--continuity-weight` flag.
The earlier spike did not represent a selectable path: assigning both endpoints to one
team forced their candidate edge on, so competing candidates collided with the degree
constraints. The replacement is a team-specific path cover solved jointly with identity:

- an edge can be selected only when both endpoint fragments have the same team;
- every assigned fragment has exactly one selected predecessor **or** a path start;
- every assigned fragment has exactly one selected successor **or** a path end;
- every path start/end pays `--continuity-weight`, while a selected edge pays a
  geometry-scaled cost based on normalized gap and transit distance;
- selected edges and path endpoints are retained in solver metadata for inspection.

This makes the tradeoff explicit: a weak handoff must be cheaper than leaving two route
endpoints disconnected, and the optimiser chooses one coherent history rather than
collecting independent pair bonuses. The production default remains `0`.

The isolated `qm15` regression used the prior correction set as solver input and the
later route audit as held-out truth. All arms used the same formerly approved field
filter and stitched preprojection; the unsafe-calibration override was limited to this
diagnostic comparison. Results on the 32 in-field audit labels not represented by a hard
pin or preference were:

| Endpoint weight | Correct | Wrong | Parked | Selected edges | Paths |
|---:|---:|---:|---:|---:|---:|
| 0 | 19 | 13 | 0 | 0 | n/a |
| 50 | 20 | 12 | 0 | 78 | 39 |
| 100 | 20 | 11 | 1 | 78 | 38 |
| 200 | 20 | 11 | 1 | 77 | 37 |

Weight 50 is the best tested tradeoff: held-out agreement improves from 59.4% to 62.5%
without parking an audited fragment. The principal 156.9--161.5 s failure is unchanged
(14 correct, 4 wrong in every arm), and larger weights mainly park extra tracks. This
validates the joint-flow structure but not production enablement. Geometry-only candidate
costs still cannot distinguish the identity swap in the difficult cluster; the next
useful improvement is typed edge likelihood from appearance, motion, occluder, and
curator evidence, evaluated after the valid-region and presence contract is implemented.

## Audit-oracle ceiling for path flow (2026-09-22)

Two deliberately leaky oracle experiments separate solver expressiveness from missing
evidence. They are ceiling measurements, not honest accuracy estimates.

First, the later route audit was used only as a perfect compatibility classifier over
the local edges already proposed by the graph. A candidate joining two audited fragments
of the same team was made free; one joining known-different teams was made prohibitively
expensive; edges with an unaudited endpoint retained their geometric cost. The audit
identified 81 of 121 final fragments. Of 136 candidate edges, 62 were known-same, 12
known-different, and 62 had at least one unaudited endpoint.

This edge oracle produced exactly the same held-out result as ordinary weight-50 flow:
20/32 correct, 12 wrong, and the 156.9--161.5 s cluster remained 14 correct/4 wrong.
The result is important: tuning a scalar continuity weight cannot recover the answer.
The current edge variable says only "same physical history" and applies equally to every
team. It cannot provide an absolute identity, and sparse audited compatibility does not
connect every fragment to a correctly identified anchor. Geometry had also already made
most of the oracle-approved local links cheap, so perfect labels on those links add little.

Second, the complete audit was supplied as identity constraints to measure whether the
existing segmentation and hard constraints can represent the answer at all. The pipeline
reproduced 187/194 in-field team labels (96.4%). It corrected the entire 156.9--161.5 s
cluster, proving that the joint assignment model can express that local answer when it
receives absolute identity evidence. The remaining seven labels occupy three fragments
that preprocessing demoted from hard pins because each overlaps another fragment carrying
the same audited team:

- fragment 20: four labels for 190, but co-detected with pinned fragment 100;
- fragment 215: two labels for 2168, but co-detected with pinned fragment 206;
- fragment 108: one label for 10393, but co-detected with pinned fragment 259.

No assignment weight can satisfy both sides of those conflicts because same-team
co-detection is a hard constraint. They require better cutting/duplicate resolution (or
a corrected audit label), not a different flow objective. Team-presence handling will
also stop absent 1027 from absorbing fragment 20, but it cannot by itself make fragment
20 simultaneously compatible with the other 190 fragment.

The practical conclusion is mixed but actionable. The path-flow/assignment paradigm is
not the ceiling behind the main qm15 swap: with team-typed evidence it represents that
answer. The available edge signal is data-starved and semantically too weak, while a
small residual ceiling comes from fragment construction. Prioritize team-conditioned
edge/anchor likelihoods and repair the three overlapping fragments before considering a
different global solver.

## Appearance ceiling from the route audit (2026-09-22)

The 194 in-field team labels were resolved against the stitched-track CNN cache, and the
nearest cached embedding in the same stitched track was used as each query. All 194 had
an embedding (100% coverage; worst temporal separation 0.667 s), spanning 34 stitched
tracks. Each present team had 36--43 labels over 5--14 stitched tracks. The absent team
1027 had no positive audit labels. Therefore qm15's appearance shortfall is not caused
by missing crops or too few audited examples.

The historical raw-ResNet gallery vote at each audited time was correct on 77/194 labels
(39.7%). The currently accumulated full-event gallery, which is optimistic because it
contains matches after qm15, reaches 90/194 (46.4%), or 95/194 (49.0%) after removing
absent 1027. Restricting that gallery to the known alliance reaches 119/194 (61.3%).
Blindly accumulating thousands more crops has therefore not solved the domain/label
problem: the full-event gallery contains roughly 7,300--8,600 crops for each qm15 team
and still performs poorly.

An oracle gallery was then built from the audit itself. For every query, every example
from the same stitched track was excluded, preventing a track from identifying itself.
A raw-embedding team centroid reaches 143/194 (73.7%) across the five present teams and
161/194 (83.0%) when the query's alliance is known. Nearest-crop and nearest-track-
prototype galleries are worse (60.3% and 68.0%; 76.3% for track prototypes with alliance),
so the gain is not simple memorisation of one especially similar crop. Averaging several
correct, match-relevant examples is materially better than the current event centroid.

Finally, a 256-dimensional PCA/WCCN head was fitted in memory from 312 curated tracks,
39 teams, and 14 other MAWOR matches, with qm15 excluded. It hurt rather than helped:
the audited same-match centroid fell from 73.7% to 41.8%, and from 83.0% to 62.4% with
alliance known. This head was not installed. The existing linear adaptation recipe does
not generalize reliably to qm15 from the available MAWOR curation.

These measurements divide the opportunity:

- gallery construction/cleanliness and match relevance account for a large recoverable
  gap: 39.7% historical appearance accuracy can rise to 73.7% with the same embeddings;
- known presence and alliance are valuable closed-set information and lift the ideal
  raw gallery to 83.0%;
- the remaining 17.0% same-alliance error persists despite an oracle gallery, so it is a
  representation/viewpoint limit of the current raw ResNet embedding, not missing data;
- because the global solver can reach 96.4% when supplied audited identities, appearance
  is now the largest plausible source of recoverable identity evidence.

The next appearance experiment should preserve multiple clean, match/viewpoint-aware
centroids per team and evaluate them leave-match-out. In parallel, a representation
trained or adapted specifically for robot identity is justified; more unfiltered crops
in the current single-centroid gallery are not.

## Gallery integrity and human review (2026-09-22)

The current gallery is not an authoritative-curation gallery. `reid.build_gallery()`
walks the complete solver-labeled route and samples every third detection from every
named track. A human correction may pin only a small subset of fragments, but all other
solver assignments from that match are nevertheless accumulated as team truth. MAWOR's
CNN gallery currently contains 283,780 crops across 39 teams. For scale, the prior qm15
curation contains 101 human team labels while its CNN cache contains 10,712 crops.

The persisted `.npz` makes this contamination impossible to audit after the fact. It
stores only one count-weighted centroid and crop count per team—no source match, frame,
track/fragment, assignment confidence, human label, or representative crop. A bad match
contribution cannot be identified or removed; it has already been averaged into every
future vote. The current MAWOR gallery should therefore be treated as untrusted and
rebuilt from provenance-bearing sources rather than edited in place.

The replacement workflow should make a fragment/tracklet—not an individual crop—the
unit of review:

1. Generate a compact montage for each candidate tracklet, including early/middle/late
   views, match/time, alliance, proposed team, and the exact human evidence supporting
   that proposal.
2. Ask a reviewer to accept, relabel, reject, mark mixed, or request a split. Do not
   silently promote a solver-only assignment to authoritative gallery data.
3. Store each approved tracklet as a separate prototype with its source match, source
   track and time range, crop hashes, reviewer decision, and embedding-space version.
   Never collapse all history to one irreversible team centroid.
4. At vote time, compare against the relevant approved prototypes (present teams,
   alliance, camera/viewpoint and recency), with robust aggregation so one bad prototype
   cannot dominate a team.
5. Rebuild derived centroids deterministically from the approved manifest. Revoking one
   review decision must remove its contribution without replaying unrelated curation.

The first review bundle should cover qm15's five present teams plus every existing MAWOR
prototype currently attributed to them. It should deliberately include disagreements:
examples nearest the wrong team's centroid, source fragments whose solver assignment
conflicts with later audit labels, and diverse viewpoints. Reviewing thousands of nearly
duplicate crops would waste human effort; reviewing the small set of source tracklets and
their representative montages directly addresses gallery correctness.

### Expected gallery size

A bootstrap over the qm15 audit sampled gallery views only from other stitched tracklets
and balanced the source tracklets so adjacent labels from one long track did not count as
independent diversity. With alliance known, mean accuracy rose from 51.5% at one view per
team to 60.9% at four, 65.1% at eight, 69.3% at sixteen, 71.1% at twenty-four, and 71.5%
at thirty-two. The random-subsample curve is effectively flat by 24--32 independent views.
Using every clean audited example reaches the higher 83.0% oracle result above, but that
gain comes from complete viewpoint coverage, not from thousands of near-duplicate frames.

A practical initial budget is therefore 6--10 approved tracklets per team with 3--5
representative views from each: roughly 24--40 images per team. Allowing extra camera,
repair, and unusual-pose coverage, 50--100 retained images per team is a generous upper
range. For a 39-team event this implies about 1,000--4,000 reviewable images, not 283,780.
The detector comparison is not one-to-one—a detector learns the category "robot," while
re-identification must distinguish each robot across views—but both benefit from diverse
examples rather than adjacent-frame volume. Gallery growth should be capped by coverage
slots, not by every available detection.
