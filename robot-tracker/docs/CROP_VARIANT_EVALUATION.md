# CNN crop variant evaluation

Date: 2026-09-24

## Question

Would the appearance model improve if it saw the full robot and the bumper-number
geometry, rather than only the current superstructure crop? Can that be done without
reintroducing the red/blue alliance-color failure that motivated the original crop?

## Method

The experiment uses the padded JPEG crops already retained by the curator and gallery
object stores. Their saved detector-box coordinates allow multiple inputs to be derived
from exactly the image the reviewer judged:

- current top 2%--58% superstructure crop;
- full detector box with bumper color intact;
- full detector box with only the lower bumper band desaturated;
- 5%, 10%, 15%, and 45% contextual padding;
- weighted two-crop fusion of the current superstructure and neutral-bumper full box.

Desaturation preserves bumper luminance, number strokes, number position, and number
width. It removes only the red/blue hue in the lower 45% of the detector box.

All variants use the same ResNet18, reviewed gallery, human labels, same-alliance
candidate set, top-three team scoring, and leave-match-out evaluation. The reconstructed
current crop scores 61.39%, close to the independent 60.89% audit, which validates the
saved-crop experiment. There are 2,294 human query crops; 1,966 have complete
cross-match accepted-gallery coverage.

## Results

| Crop representation | Reviewed gallery | Human-tracklet oracle |
|---|---:|---:|
| Current superstructure | 61.39% | 66.90% |
| Full box, bumper color retained | 55.49% | 62.13% |
| Full box, bumper band grayscale | 62.67% | 66.86% |
| 5% padding, bumper band grayscale | 60.12% | 64.02% |
| 10% padding, bumper band grayscale | 55.09% | 60.24% |
| 15% padding, bumper band grayscale | 49.14% | 55.89% |
| 45% curator padding, bumper band grayscale | 41.76% | 44.07% |
| 75% superstructure + 25% full-gray fusion | 64.34% | 69.03% |
| **50% superstructure + 50% full-gray fusion** | **66.48%** | **70.21%** |
| 25% superstructure + 75% full-gray fusion | 65.62% | 69.03% |

The full-color regression confirms that alliance hue remains disruptive. The
neutral-bumper result confirms that deleting the bumper entirely also discards useful
shape and number-layout evidence.

### Detection-size quartiles

| Representation | Smallest | Small | Large | Largest |
|---|---:|---:|---:|---:|
| Current superstructure | 56.80% | 61.36% | 64.29% | 63.30% |
| Full box, bumper grayscale | 61.34% | 59.71% | 65.10% | 64.54% |
| 50/50 two-crop fusion | **61.54%** | **64.05%** | **69.18%** | **71.34%** |

The full neutral crop helps the smallest detections by 4.5 points. Fusion improves the
overall result by 5.1 points and the largest quartile by eight points.

## Interpretation

Padding is valuable for people but harmful to this CNN. ResNet18 resizes every crop to
112x112; padding spends that fixed pixel budget on carpet, field structures, and nearby
robots while shrinking the subject. Even 5% padding regresses the result, and curator
padding is much worse. Padded crops should remain a review/UI representation, not the
identity-model input.

The best approach is two focused views:

1. the existing superstructure crop, retaining fine mechanism detail;
2. the exact full detector box, with the bumper band converted to grayscale so number
   geometry remains while alliance hue is removed.

Combining their cosine similarities 50/50 is equivalent to concatenating the two
normalized 512-dimensional embeddings with square-root weights. This can be stored as
one versioned 1024-dimensional descriptor or as two 512-dimensional descriptors scored
together.

## Production implementation

Implemented on 2026-09-24 as embedding space
`resnet18-imagenet-v1/super-fullgray-50-50-v1`. The UI crop remains unchanged and the
45%-padded image is not fed to the model.

The production implementation:

- extract both crops in the same video decode;
- desaturate only the bumper band of the full crop;
- batch both crops through the same network;
- persist explicit crop/representation metadata in every cache;
- invalidate gallery and vote caches when the representation changes;
- rejects incompatible old galleries, heads, votes, and appearance caches instead of
  mixing representations.

Voting now applies the measured one-second same-track query pool, top-three prototype
mean, and confidence-aware same-alliance gate. Unknown/low-confidence alliance calls
fall back to every scheduled team. Gallery compilation embeds the exact accepted object
and detection rectangle, so representation migrations do not require re-decoding old
match videos. The compiled gallery version includes the embedding space and compiler
revision, which invalidates dependent vote caches even when human decisions are
unchanged.

Experiment implementation and raw results:

- `scripts/evaluate_crop_variants.py`
- `out/investigations/crop_variant_eval.json`

## Combined fusion and temporal-pooling test

The fusion and pooling gains were subsequently measured together on the same dense
appearance samples. This test resolves each human label onto the stitched track, uses
the existing dense superstructure cache, decodes the full neutral-bumper crop for every
sample within one second, and compares only against reviewed prototypes from other
matches. All methods use the same inferred-alliance candidate set and top-three team
score.

| Query representation | Appearance-only accuracy | Gain vs current single crop |
|---|---:|---:|
| Current superstructure, single sample | 59.95% | -- |
| Current superstructure, one-second pool | 64.43% | +4.48 points |
| 50/50 crop fusion, single sample | 64.71% | +4.76 points |
| **50/50 crop fusion, one-second pool** | **69.90%** | **+9.95 points** |

The two gains are therefore mostly complementary rather than redundant.

Gallery depth matters strongly. For teams with exactly three reviewed source matches,
the combined method scores 77.19% over all queries. That number includes queries from
one of the gallery's own source matches; leave-match-out then has only two source
matches available. The deployment-like slice is a curated fourth match not represented
in the team's gallery. On that slice the combined method scores **107/124 = 86.29%**,
up from 77.42% for the current single crop. Its Wilson 95% interval is approximately
79.1%--91.3%, so the present evidence is compatible with 90% but does not establish it.

Only seven teams contribute to that fourth-match slice, and their accuracies range from
72.22% to 94.44%. There is no audited alliance in which all three candidate teams each
retain three source matches after leave-match-out. Treat 86.29% as encouraging evidence
for the free-run workflow, not a mature-gallery ceiling.

This is still appearance-only scoring. It does not apply continuity, route kinematics,
joint path flow, or match-level identity consistency. Those constraints may improve the
route result, but systematic appearance errors can survive aggregation and must be
tested at route level after the representation is implemented.

Combined experiment implementation and raw results:

- `scripts/evaluate_combined_appearance.py`
- `out/investigations/combined_appearance_eval.json`
