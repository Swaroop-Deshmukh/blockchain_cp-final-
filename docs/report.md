# PaperGuard: Final Engineering & Security Report

**System Positioning**: **PaperGuard** is a **leak-resistant and leak-traceable** online (CBT) and offline (print) examination platform combining deterministic smart-contract quorum governance (`n=5` custodians, `t=3` threshold, `4/5` emergency abort), BN254 Feldman verifiable secret sharing, authenticated X25519 ECIES transport, RAM-only centre decryption, and multi-layer forensic watermarking with immutable pre-distribution codeword commitments.

---

## 1. Executive Summary

- **Pre-Distribution Confidentiality**: Exam sections are sealed in RAM by `board-node` with fresh CSPRNG `AES-256-GCM` keys `K(c,s)` per `(centre, section)`. No plaintext, AES key, or Feldman share is stored on-chain, in PostgreSQL, on relay disks, or in API logs.
- **Accountable Release**: Custodians approve only within the on-chain release window (`ExamRelease`). Once `3 of 5` approve (`Released`), approving custodians ECIES-re-encrypt their Feldman share directly to each centre's on-chain X25519 key (`deliveryHash` anchored on-chain). Absent or non-delivering custodians forfeit stake via `slashNonDelivery`.
- **In-Memory Delivery & Print Auditing**: `centre-node` verifies shares against BN254 commitments and `CommitmentMerkleTree`, rebuilds `K(c,s)` in volatile RAM only, serves `apps/exam-client` (`POST /cbt/login..submit`, auto-scoring, batched `AuditLog` anchors), and feeds offline `pdf-lib` booklet generation (`apps/print-station`).
- **Post-Exam Leak Tracing & Anti-Framing**: Only after `Closed` and `block.timestamp >= endTime` can `forensics` decrypt the encrypted tracing reference in memory, score leaks empirically (`SCORE`, never calibrated "confidence") across 5 watermark layers, and verify the accused codeword leaf on `MerkleVerifier.verifyLeaf` against the immutable `codewordMerkleRoot` committed before distribution.

---

## 2. Architecture & Protocol Contracts

- **Full Architecture**: See [`docs/architecture.md`](./architecture.md) and [`docs/contracts.md`](./contracts.md).
- **Smart Contracts (`Solidity 0.8.24`, OpenZeppelin `AccessControl`, `ReentrancyGuard`, `MerkleProof`)**:
  - `CustodyRegistry.sol` (X25519 keys, ETH stake lock, `slashNonDelivery` -> pull-payment `treasury`).
  - `ExamRegistry.sol` (`Draft -> Locked -> WindowOpen -> Released -> Running -> Closed -> Audited` + `Aborted`; immutable `codewordMerkleRoot`).
  - `ExamRelease.sol` (`3/5` threshold release, `4/5` abort, delivery hash log, slashing).
  - `AuditLog.sol` (low-gas rolling `keccak256` accumulators for session/print/custody batches).
  - `MerkleVerifier.sol` (`verifyLeaf`, `verifyCommitmentLeaf`).
- **Contract Quality**: `99.39%` statement coverage (`100.00%` functions, `93.23%` lines), `550`-action randomized invariant fuzzing passing (`seed 0x50473236`), and `0` High/Medium/Low Slither findings.

---

## 3. Real-Stack Attack Simulation Results (`15 / 15 PASS`)

All 15 adversarial simulations executed against the live multi-process stack in [`tests/src/phase6-attacks.test.ts`](../tests/src/phase6-attacks.test.ts) (auto-generated into [`docs/attack-results.md`](./attack-results.md)):

- **Hardening Bugs Discovered & Fixed During Attack Testing**:
  1. In `services/centre-node/src/index.ts`, a Byzantine custodian sending `flatCommitments: []` caused an uncaught exception DoS inside `CommitmentMerkleTree.verifyEntry`, and replayed/spoofed `senderPubKeyHex` envelopes were not cross-checked against `parsed.share.index`. Added per-share `try/catch` isolation, sender-pubkey-to-share-index validation, and explicit duplicate rejection counting.
  2. Replaced `FORBIDDEN_SECRET_FIELDS` in `services/api/src/index.ts` with explicit `.strict()` Zod input schemas and Zod response allowlist schemas (`services/api/src/schemas.ts`) that strip any unrecognized or extra fields on every endpoint response.

See full tabular evidence in [`docs/attack-results.md`](./attack-results.md).

---

## 4. Watermark Tracing Evaluation (100 Centres × 1,000 Trials / Scenario)

Executed via `node packages/watermark/dist/eval.js --trials=1000` (`codeLength = 160`, 40 questions, fresh 32-byte CSPRNG seed per trial; full table in [`docs/tracing-evaluation.md`](./tracing-evaluation.md)).

![Tracing Evaluation Chart](./charts/tracing-eval-chart.png)

- **Equal Difficulty & Non-Numeric Content Marks**: All `contentCases` (`3` orthogonal bits/question = `120` content bits across `person`, `material`, `unit`) preserve identical question numbers, options, and `correctOptionId` (`ExamPaperSchema` rejects numeric changes or option flips). Paired with mono-normalization detection, this achieves **`100.0%` Top-1, `100.0%` flagged, and `0.00%` false accusations** under `synonym_normalised`.
- **Documented Bounds**: Under `colluders_3` (`160` bits, `100` centres), top-1 accuracy is `98.1%` (`0.00%` false accusation) while `allGuiltyFlaggedRate` drops to `0.0%` due to diluted bit density per colluder. Offline tracing works only on text copies; camera/image OCR is unsupported.

---

## 5. Benchmarks: Gas, 5.21 MB Crypto & API Latency

Detailed tables in [`docs/benchmarks.md`](./benchmarks.md) and [`docs/gas-report.txt`](./gas-report.txt).

![Contract Gas Chart](./charts/gas-chart.png)

![Crypto 5.21 MB Latency Chart](./charts/crypto-5mb-chart.png)

![API Latency Chart](./charts/api-latency-chart.png)

- **5.21 MB Paper Crypto**: `aes256GcmEncrypt` averages **84.1 ms**; `aes256GcmDecrypt` **83.0 ms**; `feldmanSplit (n=5,t=3)` **4.4 ms**; `feldmanVerifyShare` **29.8 ms**; `feldmanCombine (t=3)` **0.035 ms**.
- **API Latency (`50` req/endpoint)**: `/exams` p50 **1.14 ms** (p95 **1.65 ms**); `/public/status` p50 **1.01 ms**; `/events` p50 **1.68 ms**.

---

## 6. Residual Risks & Honest Boundaries

1. Local Test Chain: runs on a local Hardhat EVM (`chainId 31337`), not a live production blockchain.
2. Trusted dealer transiently sees unsplit plaintext in `board-node` RAM during sealing before `zeroise()`.
3. Collusion by `t = 3` custodians out-of-band before release can reconstruct `K(c,s)` outside `ExamRelease`.
4. Legitimate holders (candidates/operators) can photograph screens or printouts; browser anti-copy controls are explicitly deterrence only.
5. No built-in image OCR (`ocrSupported: false`); image uploads are rejected cleanly and offline tracing operates **only on text copies**.
6. Print layout/spacing marks are written into `pdf-lib` booklets **but are not machine-readable by the automated tracer in this build**.

---

## 7. Gap Check & Reproducibility

- Full Master Prompt feature-to-evidence, per-package test counts, coverage & gas table: [`docs/gap-check.md`](./gap-check.md).
- One-command launcher (`pnpm start`) and full Web UI operator flow: [`README.md`](../README.md), [`docs/operator-guide.md`](./operator-guide.md), and [`docs/troubleshooting.md`](./troubleshooting.md).
- Clean-clone Docker verification transcript: [`docs/fresh-clone-transcript.txt`](./fresh-clone-transcript.txt).
