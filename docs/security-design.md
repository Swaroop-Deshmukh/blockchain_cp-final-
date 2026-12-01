# PaperGuard Security Design & Residual Risks

**Positioning**: PaperGuard provides a **leak-resistant and leak-traceable** pipeline. It enforces cryptographic release thresholds before distribution and forensic attributability after distribution while candidly documenting boundaries where cryptography cannot eliminate physical or threshold threats.

---

## 1. Fixed Protocol Constants

- **Custodians**: Fixed `n = 5` registered custodians with release threshold **`t = 3`** and emergency abort threshold **`4 of 5`**. Random sub-committees, distributed key generation (DKG), and staggered per-section release are deliberately excluded to keep state transitions deterministic and auditable.
- **Centres & Sections**: `3` registered exam centres, `1–2` sections per exam, `12+` seats per exam.

---

## 2. Cryptographic & Watermarking Controls

1. **Symmetric Confidentiality (`AES-256-GCM`)**:
   - Every `(centreIndex, sectionIndex)` packet is encrypted by `board-node` using an independent CSPRNG 256-bit key `K(c,s)` and fresh 96-bit nonce.
   - Authenticated Additional Data (AAD) binds `examId`, `centreIndex`, and `sectionIndex` (`paperguard:paper:v1:${examId}:${centreIndex}:${sectionIndex}`).
2. **Verifiable Threshold Key Splitting (BN254 Feldman VSS, `n=5, t=3`)**:
   - `K(c,s)` is split across two 16-byte big-endian field limbs over BN254 using unbiased CSPRNG polynomial coefficients (`randomNonZeroScalar` / `randomBigIntBelow` via rejection sampling).
   - Commitments `C_j = g^{a_j}` are packed into a `CommitmentMerkleTree` whose root is anchored on `ExamRegistry` (`setExamCommitments`) before locking.
   - Reconstructing shares rejects duplicate/zero/out-of-range indices, fewer than `t = 3` shares, commitment mismatches (`g^{s_i} != prod C_j^{i^j}`), and empty commitment arrays.
3. **Authenticated Transport (`X25519 ECIES`)**:
   - Shares travel via `services/relay` wrapped in ephemeral X25519 ECDH + HKDF-SHA256 + AES-256-GCM envelopes. Low-order / zero shared secrets are rejected.
   - Centre delivery AAD binds recipient centre, section, exam ID, and custodian index (`paperguard:c2c:${examId}:${centreIndex}:${sectionIndex}:${custodianIndex}`).
   - `centre-node` enforces that the relay sender's registered X25519 public key matches the decrypted share's `index`, thwarting impersonation/replay across custodian slots.
4. **Memory Hygiene & Keystores**:
   - Secret buffers (`masterSeed`, `K(c,s)`, reconstructed shares, ephemeral keys, tracing reference key) are wiped with `zeroise()` (`Uint8Array.fill(0)` / `withZeroised`) immediately after use.
   - Node keystores encrypt EVM + X25519 keys with `scrypt` (`N >= 16384`) or PBKDF2-SHA256 (`>= 600,000` iterations) with user-supplied passphrases (`resolvePassphraseFromEnvOrPrompt`, never falling back to defaults).
5. **Pre-Distribution Immutable Codeword Commitment**:
   - Before distribution or locking, `board-node` commits the `StandardMerkleTree` root of `(examId, centreId, seatId, codewordDigest)` via `ExamRegistry.commitCodewordRoot()`. Once set in `Draft`, any modification reverts with `CodewordRootAlreadyCommitted()`.
6. **Multi-Layer Leak Watermarking**:
   - **Zero-width Unicode (`\u200B`/`\u200C`/`\u200D`)** stem markers + CBT per-seat zero-width payload.
   - **Deterministic Question & Option Permutations** per centre (preserving correct answer index in `answerKey`).
   - **Allowlisted Synonyms** encoding Tardos fingerprint bits without breaking domain semantics.
   - **Multi-Bit Orthogonal Content-Level Marks & Equal Difficulty Guarantee** (`contentCases`, 1–3 bits/question): Embeds Tardos bits strictly in non-numeric entity/material/unit tokens (`person`, `material`, `unit`). `ExamPaperSchema` (`packages/watermark/src/schema.ts`) explicitly **rejects any `contentCase` that alters digits (`/\d/`) in substitutions/options or changes `correctOptionId`**, guaranteeing identical mathematics, identical answer keys, and equal question difficulty across every centre variant. Hardened with mono-normalization detection so stripping all synonyms cannot drown out content bits.
   - **Visual & Layout Marks**: Tiled diagonal SVG per-seat overlay in `apps/exam-client`; deterministic per-seat micro-spacing (`leftMargin`, `stemSpacingBase`, `optSpacingBase`) and footer/watermark placement written into `apps/print-station` (`pdf-lib`) booklets (note: print layout/spacing marks are written for manual verification and are **not machine-readable by the automated tracer**).

---

## 3. Residual Risks & Honest Boundaries

1. **Local Test Chain Scope**: Smart contracts currently run on a local Hardhat EVM (`chainId 31337`) for development and verification; production deployment requires real institutional RPC keys, HSM-backed keystores, and live block finality.
2. **Trusted Dealer During Preparation**: `board-node` holds the unsplit plaintext and generated `K(c,s)` transiently in RAM before Feldman splitting and calling `zeroise()`. A compromised `board-node` host at exact preparation time is outside the threshold boundary (though no secrets are ever persisted to disk or Postgres).
3. **Threshold Collusion (`t = 3` Custodians Offline Together)**: If `3` or more custodians maliciously pool and exchange their X25519-decrypted shares out-of-band before `releaseWindowStart`, they can reconstruct `K(c,s)` without waiting for `ExamRelease.approveRelease()`.
4. **Legitimate Holder Photography / Analog Re-Recording**: Once a paper is legitimately rendered for an examinee (on a CBT display) or printed (on paper via `print-station`), **no software can stop a human with a camera**. Browser context-menu/copy/print locks in `apps/exam-client` are explicitly documented as **deterrence only**. PaperGuard addresses this through per-centre/per-seat watermark traceability rather than impossible copy prevention.
5. **No Image OCR & Print Layout Marks Not Machine-Read**: Offline tracing works **only on text copies** (`.txt` leaks or selectable-text `.pdf` documents). Image/camera-photo OCR tracing is **not supported** (`ocrSupported: false`; image uploads are explicitly rejected), and print layout/spacing marks in `pdf-lib` booklets are written to the PDF but **not machine-readable by the tracer here**.
6. **Pre-Ingestion Authoring Leaks**: Any paper leak before upload into `board-node` happens outside PaperGuard's cryptographic boundary.
7. **High Colluder Coalition Above Codeword Capacity**: In 100-centre benchmarks with a 160-bit Tardos codeword, 3 colluding centres remain top-1 ranked (`98.1%`), but per-colluder normalization drops `allGuiltyFlaggedRate` to `0.0%`; larger collusion sets require longer multi-section papers (`m >= 1200` slots).
