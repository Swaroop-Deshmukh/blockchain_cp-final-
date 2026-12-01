# PaperGuard Progress Log

## Phase 1 — Foundation, Cryptography, Watermarking & Design System

**Status**: Complete  
**Security Positioning**: Leak-resistant and leak-traceable (never "leak-proof").

### Implemented Modules
- **Monorepo & Tooling**: `pnpm` + Turborepo, strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`), ESLint, Prettier, Husky pre-commit hook, GitHub Actions CI (`.github/workflows/ci.yml`), `docker-compose.yml` (PostgreSQL 16, Redis 7, Hardhat node), `scripts/dev-all.mjs`.
- **`packages/shared`**: Product roles (`board_admin`, `custodian`, `centre_admin`, `candidate`, `print_operator`, `auditor`, `public`), lifecycle states (`draft` → `locked` → `window_open` → `released` → `running` → `closed` → `audited`), fixed protocol constants (`n=5, t=3`, abort `4/5`, `3` centres, `12+` seats).
- **`packages/crypto`**:
  - AES-256-GCM with fresh CSPRNG 96-bit nonces and AAD binding (`aes-gcm.ts`).
  - SHA-256, keccak256, HKDF-SHA256, constant-time comparison (`hash.ts`).
  - X25519 ECIES with ephemeral ECDH, low-order shared secret rejection, and AAD-bound keys (`ecies.ts`).
  - Password keystore (`keystore.ts`) supporting PBKDF2-SHA256 (`>= 600,000` iterations) and scrypt (`N >= 16,384`) with AAD-protected KDF parameters.
  - Zeroisation helpers (`zeroise`, `withZeroised`) and unbiased CSPRNG sampling (`randomBigIntBelow`, `randomNonZeroScalar`) via rejection sampling (`zeroise.ts`).
  - Feldman VSS over BN254 (`feldman.ts`): scalar & lossless 16-byte-limb byte-key splitting (`n=5, t=3`), G1 commitment verification, Lagrange reconstruction rejecting duplicate/zero/out-of-range/insufficient/inconsistent shares.
  - OpenZeppelin `MerkleProof`-compatible `StandardMerkleTree` and `CommitmentMerkleTree` (`merkle.ts`), cross-verified on-chain by `contracts/contracts/MerkleVerifier.sol`.
- **`packages/watermark`**:
  - Zod-validated `ExamPaperSchema` (`schema.ts`).
  - Multi-layer variant generator (`variant.ts`): zero-width Unicode (`\u200B`/`\u200C`/`\u200D`), option order permutation, question order permutation, strictly allowlisted synonyms, and content-level number/name cases with verified per-variant answer keys.
  - Symmetric Tardos fingerprinting (`tardos.ts`) + per-seat codeword derivation via HKDF.
  - Multi-layer tracer (`tracer.ts`) returning ranked suspects, per-layer breakdown, and an uncalibrated forensic `score`.
  - AES-256-GCM encrypted `TracingReference` (`reference.ts`) decrypted and zeroised in memory only.
- **`packages/ui` & `apps/portal`**:
  - 21 themed components (`Button`, `Card`, `Badge`, `SeededBadge`, `Stepper`, `Countdown`, `DataTable`, `Tabs`, `Dialog`, `Toast`, `Skeleton`, `EmptyState`, `CommandPalette`, `CodeHash`, `ChainBadge`, `Timeline`, `HoldToConfirmButton`, `ProgressRing`, `Heatmap`, `StatTile`, `LiveFeed`) in Dark (`#0B0D0F` / `#12161A`) and Warm Off-White Light (`#FAF8F4`).
  - `apps/portal` shell with role-based sidebar, exam selector, live Hardhat RPC `ChainBadge` (with `Disconnected` + `Retry` state), lifecycle stepper, notifications popover, `Ctrl+K` command palette, theme toggle, responsive mobile layout, `Coming in Phase N` placeholders, and `/styleguide` page.

### 100-Centre × 1,000-Trial Tracing Evaluation (`codeLength = 160`, 40 questions, 4 Tardos slots/question)
Measured via `node packages/watermark/dist/eval.js --trials=1000` (fresh 32-byte CSPRNG seed per trial):

| Scenario | Top-1 Hit | Any Guilty Flagged | All Guilty Flagged | False Accusation | Avg Top Guilty Score |
|---|---:|---:|---:|---:|---:|
| `full_copy` | 100.0% | 100.0% | 100.0% | 0.4% | 19.64 |
| `unicode_stripped` | 100.0% | 100.0% | 100.0% | 0.0% | 13.66 |
| `retyped` | 100.0% | 100.0% | 100.0% | 0.0% | 13.58 |
| `re_sorted` | 100.0% | 100.0% | 100.0% | 0.0% | 8.89 |
| `fully_shuffled` | 100.0% | 100.0% | 100.0% | 0.0% | 8.85 |
| `partial_5` | 98.3% | 100.0% | 100.0% | 0.1% | 6.05 |
| `partial_8` | 100.0% | 100.0% | 100.0% | 0.0% | 6.74 |
| `partial_12` | 100.0% | 100.0% | 100.0% | 0.0% | 7.49 |
| `partial_20` | 100.0% | 100.0% | 100.0% | 0.0% | 8.78 |
| `colluders_2` | 99.8% | 63.2% | 5.2% | 0.0% | 5.36 |
| `colluders_3` | 97.5% | 13.4% | 0.0% | 0.0% | 4.19 |
| `rewrite_30pct` | 100.0% | 100.0% | 100.0% | 0.0% | 12.56 |

- **Where tracing degrades**: Under 3 colluders (`colluders_3`) with 160-bit paper capacity, per-colluder normalized Tardos score averages `3.94` vs the `4.80` (`N=100, eps=1e-3`) flagging threshold, so `allGuiltyFlaggedRate` drops to `0%` even though `top1HitRate` remains `97.5%`. Full 3-colluder Tardos guarantees require `m ≈ 12 * 3^2 * ln(10^5) ≈ 1244` independent slots across longer/multi-section papers. Under `partial_5` (20 Tardos bits), Tardos alone averages `3.05 < 4.80`, so attribution relies on surviving `optionOrder` permutations (`5/5` exact matches).
- **Layer score differentiation**: No scenarios share identical scores because `full_copy` scores all 5 layers (`zeroWidth` +6.0, `questionOrder` +2.5, `optionOrder` +2.5, Tardos ~8.64), `unicode_stripped`/`retyped` lose `zeroWidth`, `re_sorted`/`fully_shuffled` lose `questionOrder` & `optionOrder`, `partial_*` scale with question count, and `rewrite_30pct` loses ~30% of option/synonym slots.

### Design Critique vs `docs/design-refs/`
- `docs/design-refs/` contains 3 references: `refr_image1.jpeg` (dark void + stark high-contrast display hero), `refr_image2.jpeg` (light warm editorial aesthetic + top pill header), and `refr_image3.webp` (technical gridlines + chamfered/bordered security panels + pixel/monospace stat callouts).
- **Alignment**: PaperGuard adopts the `#0B0D0F` / `#12161A` dark technical depth (`refr_image1`) + `.pg-grid-bg` technical grid and crisp bordered stat/telemetry modules (`refr_image3`) + `#FAF8F4` warm off-white light theme (`refr_image2`), while enforcing strict WCAG AA contrast and functional Mission Control density instead of marketing 3D illustrations.
- **Gaps to refine in Phase 2+**: Add subtle corner/chamfer micro-accents on hero/status panels and tighter mobile top-bar spacing where the exam selector truncates on `390px`.

### Residual Security Risks (Always Documented)
1. Trusted dealer during initial paper split before shares are sealed.
2. Legitimate holder (candidate/invigilator/print operator) can photograph a rendered screen or sheet.
3. Threshold collusion (`t=3` custodians combining shares off-chain before release window).
4. Early off-chain sharing by `t` custodians prior to on-chain delivery.
5. Leaks occurring prior to encrypted ingestion/upload.
