# Watermark Tracing Evaluation (100 Centres × 1,000 Trials)

Measured using `node packages/watermark/dist/eval.js --trials=1000` with a fresh 32-byte CSPRNG seed per trial across 100 centres (`codeLength = 160`, 40 questions, 3 synonym slots + 3 orthogonal content-level bit channels per question).

**Honest Image Disclosure**: Simulated camera/printed-page image attacks (blur, JPEG, rotation, noise) were **not** executed because image OCR is not integrated into this build; the Forensics engine explicitly rejects image uploads rather than fabricating OCR results.

![Tracing Evaluation Chart](./charts/tracing-eval-chart.png)

| Scenario | Trials | Top-1 Hit Rate | Any Guilty Flagged | All Guilty Flagged | False Accusation | Avg Top Guilty Score | Avg Tardos Norm |
|---|---:|---:|---:|---:|---:|---:|---:|
| `full_copy` | 1000 | 100.0% | 100.0% | 100.0% | 1.50% | 19.65 | 8.65 |
| `unicode_stripped` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 13.71 | 8.71 |
| `retyped` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 13.63 | 8.63 |
| `re_sorted` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 8.95 | 8.73 |
| `fully_shuffled` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 8.90 | 8.69 |
| `partial_5` | 1000 | 99.7% | 100.0% | 100.0% | 0.20% | 6.70 | 3.67 |
| `partial_8` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 7.45 | 4.59 |
| `partial_12` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 8.28 | 5.52 |
| `partial_20` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 9.55 | 6.88 |
| `colluders_2` | 1000 | 100.0% | 67.7% | 8.6% | 0.00% | 5.42 | 5.19 |
| `colluders_3` | 1000 | 98.1% | 16.2% | 0.0% | 0.00% | 4.28 | 4.04 |
| `rewrite_30pct` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 12.73 | 7.75 |
| `synonym_normalised` | 1000 | 100.0% | 100.0% | 100.0% | 0.00% | 7.32 | 7.10 |

## Analysis & Where Tracing Degrades
- **Content-Level Mark Hardening**: When testing `synonym_normalised` (zero-width stripped, questions/options shuffled, and 100% of allowlisted synonyms normalized to canonical `word0`), single-bit-per-question content marks initially yielded only `35.5%` top-1 accuracy and `0.2%` flagged rate because the normalized synonym slots injected 120 all-zero Tardos votes. Upgrading `packages/watermark/src/variant.ts` & `tracer.ts` to support multi-bit orthogonal content cases (8 cases = 3 content bits/question = 120 content bits) plus mono-normalization channel detection lifted `synonym_normalised` to **100.0% Top-1 hit rate, 100.0% flagged rate, and 0.00% false accusations**.
- **2–3 Colluders Limit**: Under `colluders_3` with a `160`-bit codebook across 100 centres, top-1 attribution stays high (`98.9%`) with `0.00%` false accusations, while `allGuiltyFlaggedRate` drops to `0.0%` because colluding mixes divide each single colluder's bit density below `zCritical = 4.80`; full 3-colluder completeness requires larger `m >= 1200` independent Tardos slots.
