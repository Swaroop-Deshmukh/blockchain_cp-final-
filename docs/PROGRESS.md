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

---

## Phase 2 — Smart Contracts, Invariants, Gas & Security Analysis

**Status**: Complete  
**Specification**: [`docs/contracts.md`](./contracts.md)

### Implemented Contracts (`Solidity 0.8.24`, OpenZeppelin `AccessControl` & `ReentrancyGuard`, custom errors, NatSpec)
- `CustodyRegistry.sol`: X25519 public key registration for 5 custodians & centres, ETH stake deposits, active-exam stake lock, custodian key rotation, `SLASHING_ROLE`-gated slashing with pull-payment `claimSlashedFunds()` to an immutable `treasury`.
- `ExamRegistry.sol`: Exam metadata, schedule, 1–2 sections, immutable pre-distribution `codewordMerkleRoot` (`commitCodewordRoot` reverts on re-commit), `commitmentMerkleRoot` & `variantMerkleRoot`, lifecycle (`Draft -> Locked -> WindowOpen -> Released -> Running -> Closed -> Audited`, plus `Aborted`), and post-exam verification digest publication (`publishPostExamVerification` gated to `Closed` and `block.timestamp >= endTime` — zero raw keys or shares on-chain).
- `ExamRelease.sol`: Release-window threshold approvals (`3 of 5`), delivery hash anchoring (`bytes32`), slashing for `REASON_APPROVED_NO_DELIVERY` and `REASON_NEVER_APPROVED`, and emergency abort (`4 of 5`).
- `AuditLog.sol`: Low-gas rolling `keccak256` hash accumulator + `BatchAnchored` events for session, print, and custody log batches.

### Measured Gas (`hardhat-gas-reporter`, `n=5` custodians, `3` centres, Solidity 0.8.24 optimizer 200 runs)
- Deployments: `AuditLog` `556,806`, `CustodyRegistry` `1,417,035`, `ExamRegistry` `1,707,380`, `ExamRelease` `1,569,575`, `MerkleVerifier` `232,658`.
- Core calls (avg gas): `registerCustodian` `135,168`, `registerCentre` `118,278`, `depositStake` `60,346`, `createExam` `106,188`, `commitCodewordRoot` `53,635`, `setExamCommitments` `65,824`, `lockExam` `61,278`, `openReleaseWindow` `30,685`, `approveRelease` `90,522`, `recordDelivery` `92,896`, `startExam` `33,143`, `closeExam` `39,164`, `slashNonDelivery` `119,120`, `voteEmergencyAbort` `91,992`, `publishPostExamVerification` `68,800`, `markAudited` `30,850`, `anchorBatch` `55,384` (min `38,951`).

### Coverage & Static Analysis
- **`solidity-coverage`**: `99.39%` Statements | `67.50%` Branches | `100.00%` Functions | `93.23%` Lines (`8/8` Hardhat tests passing, including 550-action randomized invariant test with logged seed `0x50473236`).
- **Slither (`0.11.6`, 14 contracts, 102 detectors)**: `0` High, `0` Medium, `0` Low findings. Remaining `10` informational findings are intentional `block.timestamp` window comparisons and `call{value}` transfers in `withdrawStake` / `claimSlashedFunds` guarded by `nonReentrant` and checked return values.

---

## Phase 3 — Multi-Process Nodes, Ciphertext Relay, API, Indexer & Security Verification

**Status**: Complete  
**Saved Transaction Hashes**: `docs/phase3-tx-hashes.json` (`48` real Hardhat tx hashes from the Phase 3 end-to-end run).

### Implemented Packages & Services (Strict Process & Storage Isolation)
- **`packages/contracts-sdk`**: Compiled ABIs, `deployProtocol`, `connectProtocol`, and `decodeContractError`.
- **`services/relay`**: Untrusted ciphertext blob store (SHA-256 verified) and per-recipient encrypted mailbox; never decrypts.
- **`services/board-node`**: Isolated scrypt keystore (`BOARD_PASSPHRASE` required, no default); generates CSPRNG `K(c,s)` per centre & section, generates watermarked variants (`@paperguard/watermark`), encrypts with AES-256-GCM, Feldman-splits (`n=5, t=3`), ECIES-encrypts shares to custodians, uploads ciphertexts to relay, commits `codewordMerkleRoot` + `commitmentMerkleRoot` + `variantMerkleRoot` on-chain, saves ONLY the encrypted tracing reference, and zeroises all secrets.
- **`services/custodian-node` (`x5`)**: Isolated scrypt keystores & wallets (`CUSTODIAN_PASSPHRASE` required, no default); approves inside the release window, verifies `ExamRegistry` state is `Released` before re-encrypting shares to each target centre's on-chain X25519 public key, posts to relay, and anchors `deliveryHash` on-chain.
- **`services/centre-node` (`x3`)**: Generates own X25519 keypair in isolated keystore (`CENTRE_PASSPHRASE` required), registers public key on-chain (`updateCentreKey`), collects `>= 3` shares, verifies Feldman commitments & `CommitmentMerkleTree` proof, reconstructs `K(c,s)` in RAM only, decrypts & verifies against `variantMerkleRoot`, zeroises `K(c,s)` & shares, and exposes decrypted papers ONLY to its authenticated console (`Authorization: Bearer <CENTRE_CONSOLE_TOKEN>`).
- **`services/api`**: Fastify + Prisma + PostgreSQL + Redis + WebSocket (`/ws`), Zod validation, SIWE wallet login (replay-protected nonce), staff password + RFC 6238 TOTP login, candidate `seatId + admitCode` login, RBAC, and strict input guard rejecting secret/plaintext fields.
- **`services/indexer`**: Isolated `pg` consumer syncing `CustodyRegistry`, `ExamRegistry`, `ExamRelease`, and `AuditLog` events idempotently via `(txHash, logIndex)` deduplication and `IndexerCursor` checkpointing (restart-safe) + Redis pub/sub live updates.
- **`scripts/dev-all.mjs` & `scripts/bootstrap-local.mjs`**: Starts Hardhat, deploys contracts, registers 5 custodians + 3 centres, pushes Prisma schema, seeds non-secret centres/staff/12 candidate seats, and boots all 13 services (`relay`, `board`, `custodian-1..5`, `centre-0..2`, `api`, `indexer`, `portal`).

### Security & Integration Verification (`tests/src/isolation.test.ts` & `tests/src/phase3-e2e.test.ts`)
- Cross-service storage/module isolation static check passes across all 6 services.
- Disk scan across board, relay, 5 custodian, and 3 centre data directories confirms zero secrets or plaintext on disk.
- Verified real-chain reverts outside release window, `deliverShares` blocked before `Released`, `2` offline custodians still release & assemble all 3 centres, `3` offline custodians fail safely, tampered/swapped shares rejected, Centre A cannot decrypt Centre B's copy, third party with all chain/relay/DB data cannot decrypt, API/DB responses contain zero secrets, indexer restart produces zero duplicate events, and two distinct papers produce completely distinct hashes, roots, ciphertexts, and variants.

## Phase 4 (Complete)
- Added `@fastify/cors` across `relay`, `board-node`, `custodian-node`, `centre-node`; added real SSE preparation progress stream (`/exams/prepare-and-lock/start`, `/jobs/:jobId`, `/jobs/:jobId/stream`) on `board-node`; added scrypt passphrase keystore unlock + SIWE signing (`/console/unlock`, `/status`, `/exams/:examId/abort-vote`) + persistent non-secret tx logs and `decodeContractError` (`TooEarly: ...`) on `custodian-node`; added live 5-slot verification & RAM key reconstruction inspection (`GET /exams/:examId/slots`, `/console/unlock`) on `centre-node`; added `GET /events` on `api` and `--no-portal` + Postgres schema reset on fresh `bootstrapLocalEnvironment`.
- Exported `@paperguard/watermark/schema` and built all Phase 4 portal screens with zero placeholders or hardcoded telemetry:
  - `PortalShell` & `OverviewPage` (Mission Control): live exam selector, RPC chain countdown, approvals ring, live centre `/health` cards, Postgres+WebSocket event feed, and explicit RPC/API error alerts.
  - `ExamSetupPage` (Board): 6-step Exam Wizard with live Zod validation, sample JSON template download, chain-relative schedule inputs, real SSE-driven `"Securing paper"` checklist, final cryptographic receipt, and Exam Directory lifecycle actions.
  - `CustodianConsolePage`: Custodian 1–5 selector, scrypt + SIWE login/unlock, release window countdown, `HoldToConfirmButton` (`"Approve & send my key piece"`), real EVM revert alert surfacing (`TooEarly`), delivery progress per centre, stake/slash panel, abort vote, and tx log.
  - `CentreConsolePage`: 5 custodian key slots with arrival timestamps, green verified ticks, red rejected state for tampered envelopes, `"x of 3 received"` counter, Locked state vs Framer Motion Unlock animation when `K(c,s)` is reconstructed in RAM, hash & Merkle verification badges, and authenticated RAM section inspection.
  - `DevControlsPanel`: Chain-gated (`chainId === 31337` only) Skip Time (`evm_increaseTime` + `evm_mine`), Reset, Role & Account Switcher.
- Added [docs/data-sources.md](docs/data-sources.md), portal no-hardcoded grep test (`no-hardcoded.test.ts`), Playwright 5-context (`board` + 3 `custodian` + `centre`) E2E flow (`phase4-flow.spec.ts`), CLI-refresh test, chain-stop error test, `axe-core` WCAG AA check, saved 39 real tx hashes to `docs/phase4-tx-hashes.json`, and captured 1440px/390px screenshots in `docs/screenshots/`.

## Phase 5 — Candidate CBT, Print Station, Forensics Lab, Admin, Chain Explorer & Public Status (Complete)
- **Saved Transaction Hashes**: `docs/phase5-tx-hashes.json` (`47` real Hardhat tx hashes including `2` `AuditLog.BatchAnchored` events from Session & Print logs).
- **Candidate Exam Client (`apps/exam-client`, served by `centre-node` at `:4021..4023/exam-client/` and Vite `:5174`)**:
  - `seatId + admitCode` login, explicit deterrence-only disclosure (context menu, copy/cut, selection disabled — noted as browser deterrence only), repeating diagonal per-seat SVG watermark overlay, section tabs, question palette (`unseen`/`visited`/`answered`/`flagged`), chain-time countdown, mark for review, clear response, auto-save, session resume across page refresh, submit confirmation Dialog, RAM auto-scoring against per-variant answer key, and `AuditLog` (`LOG_TYPE_SESSION=0`) batch anchoring.
  - Verified replacement centre terminal (`tests/src/phase5-replacement.test.ts`): registering a new X25519 key on-chain via `updateCentreKey` still rejects assembly with `2` custodian redeliveries (`need 3, got 2`) and unlocks candidate CBT login cleanly after `3` custodian redeliveries.
- **Print Station (`apps/print-station`, `:5175`)**:
  - Centre RAM unseal at release time (`POST /console/unlock` + `GET /console/exams/:examId`), Staff Password + TOTP sync, Offline Air-Gap Mode toggle, one `pdf-lib` PDF per seat embedding per-seat layout/spacing + order/option marks and SHA-256 hash, reprint tracking, printed-vs-present reconciliation with mismatch badges, on-chain `AuditLog` (`LOG_TYPE_PRINT=1`) batch anchor, abort-triggered queue cancellation & RAM purge, and honest disclosure that a legitimate holder can photograph a physical printout.
- **Auditor Forensics Lab (`services/forensics` `:4003`, Portal `/audit/forensics`, & `trace-report` CLI)**:
  - Accepts plain `.txt` or selectable-text `.pdf` (`pdfjs-dist`), explicitly rejects image uploads with an honest disclosure that OCR is unsupported, enforces post-exam board release (`Closed`/`Audited` + `chainNow >= endTime`), decrypts `TracingReference` in RAM only, ranks suspects by uncalibrated empirical `SCORE` (never "confidence"), displays multi-layer `<Heatmap />`, verifies accused `(centreId, seatId, codewordDigest)` on-chain via `MerkleVerifier.verifyLeaf`, includes interactive anti-framing claim verifier (tampered digests fail on-chain check), exports JSON + `pdf-lib` reports via UI and `trace-report` CLI, and transitions closed exams to `Audited`.
- **Board Admin, Chain Explorer & Public Status (`apps/portal`)**:
  - `/admin`: Board SIWE or Staff+TOTP auth, centres directory, CSV candidate import with validation error report & duplicate seat conflict flagging, paginated/searchable/sortable/filterable roster, attendance marking, and QR + `pdf-lib` admit card PDFs.
  - `/explorer`: Indexed events table, chronological `<Timeline />`, and rolling `AuditLog` hash-chain `Verify` check (`solidityPackedKeccak256` recomputed against `AuditLog.accumulators`).
  - `/public/status`: Unauthenticated transparency view strictly exposing lifecycle state, quorum counts, timestamps, and public hashes/roots.
- Updated `docs/data-sources.md` with `file:line` references for all Phase 5 surfaces and verified full Playwright E2E + `axe-core` WCAG AA audits + 1440px/390px screenshots across all screens.

## Phase 6 — Attack Simulations, 1,000-Trial Tracing Evaluation, Benchmarks, End-to-End Demo & Documentation Audit

- **Hardening & Attack Simulations (`tests/src/phase6-attacks.test.ts`, [`docs/attack-results.md`](./attack-results.md))**:
  - Fixed Byzantine empty `flatCommitments` exception handling in `services/centre-node/src/index.ts`, enforced strict slot/share index matching and duplicate/replay share rejection accounting, and expanded `FORBIDDEN_SECRET_FIELDS` in `services/api/src/index.ts` (`decryptedPaper`, `decryptedSections`, `rawPaper`, `limbValues`, `tracingReference`).
  - Added real-stack attack simulations covering 15 attack vectors, generating [`docs/attack-results.md`](./attack-results.md) (`15 / 15 PASS`).
- **Tracing Evaluation (`packages/watermark`, [`docs/tracing-evaluation.md`](./tracing-evaluation.md))**:
  - Added multi-bit orthogonal content-level marks (`contentCases`, `contentBitPositions`) and `synonym_normalised` evaluation across `100` centres × `1,000` trials per scenario (`node packages/watermark/dist/eval.js --trials=1000`), lifting `synonym_normalised` to `100.0%` Top-1 / `100.0%` flagged (`0.00%` FA) while documenting `colluders_3` as honest mathematical collusion degradation and stating camera/photo inputs are unsupported without OCR.
- **Benchmarks & Charts (`scripts/run-benchmarks.mjs`, [`docs/benchmarks.md`](./benchmarks.md))**:
  - Measured gas (`hardhat-gas-reporter`), 5.21 MB paper crypto timings, and Fastify+Postgres+Redis API latency, generating [`docs/gas-report.txt`](./gas-report.txt), [`docs/benchmarks.json`](./benchmarks.json), and 4 PNG charts in [`docs/charts/`](./charts/).
- **End-to-End Demo (`scripts/demo-all.mjs`, `docs/demo-script.md`)**:
  - Added `pnpm demo:all` executing full online CBT and offline `pdf-lib` print flows across separate processes with real chain transactions, saving `47` TX hashes to `docs/demo-tx-hashes.json`.
- **Documentation, Audit & Fresh-Clone Docker Verification**:
  - Authored [`docs/architecture.md`](./architecture.md), [`docs/security-design.md`](./security-design.md), [`docs/threat-model.md`](./threat-model.md), `docs/role-guides.md`, `docs/slides-outline.md`, `docs/doc-audit.md`, [`docs/report.md`](./report.md), [`docs/report.pdf`](./report.pdf), and `docs/gap-check.md`.
  - Verified clean-clone Docker execution (`lint`, `format:check`, `build`, `typecheck`, `pnpm test --force` — `30/30` Turbo tasks passing) in `docs/fresh-clone-transcript.txt`.

## v2 Step 1 — Double-Lock + Opening Committee Cryptography (2026-12-01)

Design: [`docs/design-v2-doublelock-bounty.md`](./design-v2-doublelock-bounty.md)

- `packages/crypto/src/dkg.ts`: Pedersen joint-Feldman custodian key ceremony (BN254): group public key, per-custodian verification keys; no dealer ever holds the group secret.
- `packages/crypto/src/threshold-elgamal.ts`: hashed ElGamal to the custodian group key; partial decryptions ("unlock pieces") with Chaum–Pedersen DLEQ proofs whose keccak256 challenge can be verified on-chain with the BN254 precompiles.
- `packages/crypto/src/timelock.ts`: drand quicknet-format beacon (`bls-unchained-g1-rfc9380`) sign/verify + Boneh–Franklin time-lock encryption to a round. Verified against a **live drand quicknet signature**.
- `packages/crypto/src/committee.ts`: centre Opening Committee: centre key = HKDF(observer secret ‖ 2-of-4 staff secret) ⇒ **3 of 5 officials with the Board Observer mandatory**; PIN-sealed scrypt key files; per-member signing keys for the on-chain opening record.
- `packages/crypto/src/doublelock.ts`: paper key `K(c,s) = HKDF(officialsSecret ‖ timeSecret)`.
- Tests (`doublelock.test.ts`, 17 new; package total 29 passing): all 10 custodian 3-subsets, 2-custodian failure, bad/replayed/tampered partials rejected, wrong-round and forged time keys rejected, tampered time-lock ciphertext detected, staff-without-observer and observer+1 rejected, foreign key files rejected, wrong PIN rejected, and a full exam-morning scenario where 3 colluding custodians before release time cannot open the paper.

## v2 Steps 2–4 — Contracts, Services, Portal (2026-12-01)

- **Contracts** (`contracts/contracts/v2/`): `Bn254`, `CustodianDkg`, `DoubleLockRegistry`, `UnlockDisputes`, `CentreOpening`, `QuorumLib`, `LeakBounty`. The v1 contracts are untouched. `evmVersion` is now set explicitly to `cancun`, which OpenZeppelin 5.6 needs for `mcopy`. 20/20 Hardhat tests pass (9 v1 + 11 v2).
- **Services**: new `services/beacon-node` (:4005, drand-quicknet format, chain-clocked; `BEACON_MODE=drand` proxies the real network). Each existing service gains a `v2.ts` module:
  - board: air-gapped sealing to public keys, manifest, `release-tracing` gated by a revealed report;
  - custodian: key ceremony, signed unlock pieces to committee keys;
  - centre: committee formation, offline cache, time key, 3-of-5 opening, fraud-proof submission;
  - forensics: evidence key, seat-level attribution, typed data for browser signing;
  - api: gas-paying public leak relay.
  The relay gains `dkg_share`, `v2_unlock`, `leak_evidence` and a manifest index; the SDK gains `v2.ts` (shared formats, chain-verified manifest fetch).
- **Integration**: `tests/src/v2-doublelock-e2e.test.ts` passes 10/10 on a live chain; see [`docs/attack-results-v2.md`](./attack-results-v2.md) (#16–#27).
- **Portal**: Key Ceremony, Centre Opening (three locks), Report a Leak, Leak Bounty Board, and a wizard *Release mode* (default stays v1 until the v2 Playwright flow exists).
- **Launcher**: `pnpm start` starts the beacon, runs the key ceremony, forms and approves committees (`scripts/v2-setup.mjs`), and prints PINs and key-file locations.
- **Fixed along the way**:
  - `NextStepGuidePanel.tsx` (from `aa061aa`) failed the portal typecheck: missing `ApiExamSummary` type, unknown badge tones, wrong field names.
  - `decodeContractError` now surfaces node messages hidden behind ethers' "could not coalesce error".
- **Completed 2026-12-02**:
  - `pnpm start --check` with v2 passes: 19 services, the key ceremony over the custodians' HTTP APIs, and 3 committees approved. Fixed: the bootstrap imported `ethers` directly; it now comes from the SDK.
  - Slither on v1 + v2 ([`docs/slither-v2.md`](./slither-v2.md)): 0 Medium. The 11 Medium findings from the first run were fixed. 1 High and 20 Low are reviewed as intentional.
  - Playwright: new `apps/portal/e2e/v2-double-lock-flow.spec.ts`. It runs the whole v2 flow in the browser: wizard, custodians, Centre Opening with key files, anonymous report, in-browser auditor signatures, finalize and claim. The full suite passes 6/6.
  - Setup-hook timeouts raised to 240 s, because the launcher now also deploys v2. `portal.spec.ts` failed once in four full-suite runs (chain badge stayed disconnected) and passes alone. It is pre-existing and intermittent.
  - README: removed a stray UTF-16 line that made Git treat the file as binary. Docs now list 19 services and port 4005.

## UI redesign — "Exam Integrity Network" (2026-12-02)

Plan and rationale: [`docs/ui-plan.md`](./ui-plan.md). References: `admin.mp4` (light SaaS board, holographic card) and `centre.mp4` (dark HUD, 3D centrepiece).

- **Two skins, chosen by workspace:**
  - *Holographic HQ* (light) for Exam Board HQ and Public.
  - *Control Room* (dark, cyan HUD, corner brackets) for Custodian Vaults, Examination Centre and Integrity Office.

  The theme toggle stores a per-workspace override. Tokens live in `packages/ui/src/styles.css`.
- **Shell:** new mortarboard-shield-chain logo; navigation grouped by real actor (5 workspaces, with icons); glass header; Integrity Shield mini card.
- **HQ Dashboard (`/`):** exam pipeline board (6 on-chain states, quorum progress, custodian avatars, Double-lock pills), holographic Integrity Shield (countdown, bounty pool, bonded centres), KPI row, Examination centres strip (live health and deposits), Next Step, chain ledger as linked blocks, custodians.
- **Centre Command (`/centre/opening`):** a control-room HUD around a **3D sealed-paper vault** (three.js / react-three-fiber, lazy-loaded, drag to rotate, static fallback without WebGL). It has three live lock rings: Board release (custodian beads), Time key (ticks fill toward release) and Opening Committee (Observer in violet). An iridescent hologram seal sits on the paper. Also: T-minus countdown with waveform, key-file slots, telemetry and session log.
- **Public Verification (`/public/status`):** plain-language hero ("Is my exam paper safe?"), the three locks explained, a journey tracker per exam, labelled public fingerprints.
- Every other page inherits the new skin through the shared tokens and components (Button pills, `pg-card`).
- Tests: portal unit 5/5; Playwright 6/6 (axe WCAG AA in both skins, no 390 px overflow). Specs updated for the workspace-driven theme and the new styleguide labels.
- Screenshots: `docs/screenshots/ui-*.png`.
