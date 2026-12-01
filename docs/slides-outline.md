# PaperGuard Presentation Slides Outline (12 Slides)

1. **Title & Positioning**
   - PaperGuard: **Leak-Resistant & Leak-Traceable** Exam Orchestration (CBT + Print).
   - Why neither "air-gap alone" nor "on-chain plaintext" works — combining cryptographic threshold release with multi-layer forensic attribution.

2. **Problem Statement & Adversary Model**
   - Pre-distribution threats: insider board leak, custodian collusion (`< 3`), rogue centre terminal key theft.
   - Post-distribution threats: leaked CBT copy, leaked printout, retyped/shuffled/synonym-normalized leaks, framing attacks by a corrupt auditor.

3. **Architecture Overview (5 Contracts · 8 Microservices · 3 Client Workspaces)**
   - Embed [`docs/architecture.md`](./architecture.md) topology diagram.
   - Strict disk & DB separation verified statically (`isolation.test.ts`).

4. **Pre-Exam Ceremony & BN254 Feldman VSS (`n=5, t=3`)**
   - Per-(centre, section) CSPRNG `K(c,s)`, AES-256-GCM AAD sealing, BN254 2-limb Feldman splitting, X25519 ECIES relay envelopes, `CommitmentMerkleTree`.

5. **Smart Contracts & Immutability Guarantees (`Solidity 0.8.24`)**
   - State machine (`Draft -> Locked -> WindowOpen -> Released -> Running -> Closed -> Audited` & `4/5 Aborted`).
   - Why `commitCodewordRoot` is permanently immutable in `Draft` (anti-framing protection).

6. **Online CBT Client (`apps/exam-client`) & Replacement Terminal Recovery**
   - Served by `centre-node` (`:4021/exam-client/`), RAM-only decryption, auto-scoring, batched `AuditLog` anchors, SVG watermark overlay, deterrence disclosure.
   - Replacement terminal registers new X25519 key -> still blocked until `3` custodians redeliver.

7. **Offline Print Station (`apps/print-station`)**
   - Air-gap toggle, `pdf-lib` per-seat booklets with layout/spacing + order/option marks, printed-vs-present reconciliation mismatch flags, honest photography disclosure.

8. **Multi-Layer Watermarking & Content-Level Hardening**
   - Zero-width, Q/Opt order permutations, Tardos synonym slots, multi-bit orthogonal content cases (`8` cases = `3` content bits/question) + mono-normalization detector.
   - Live upgrade result: `synonym_normalised` jumped from `35.5%` -> **`100.0%` Top-1 / `0.00%` false accusations**.

9. **100-Centre × 1,000-Trial Tracing Evaluation**
   - Embed [`docs/charts/tracing-eval-chart.png`](./charts/tracing-eval-chart.png).
   - Honest failure limits: 3-colluder `allGuiltyFlaggedRate` (`0%` at 160 bits) & no built-in image OCR.

10. **Real-Stack Attack Simulations (`15 / 15 PASS`)**
    - Highlight key hardening fixes: `centre-node` sender-key/index binding + empty-commitment DoS guard, and replacing API key denylists with strict `.strict()` Zod input & response allowlist schemas.

11. **Benchmarks: Gas (`hardhat-gas-reporter`), 5.21 MB Crypto & API Latency**
    - Embed [`docs/charts/gas-chart.png`](./charts/gas-chart.png), [`docs/charts/crypto-5mb-chart.png`](./charts/crypto-5mb-chart.png), and [`docs/charts/api-latency-chart.png`](./charts/api-latency-chart.png).
    - Key highlight: encrypting/decrypting a 5.21 MB paper takes ~`84 ms` / ~`83 ms`; fastify API p50 `< 2 ms`.

12. **One-Command Web UI Operation, Residual Risks & Takeaway**
    - `pnpm start` one-command Windows/Docker launcher -> full UI walkthrough ([`docs/operator-guide.md`](./operator-guide.md)) + honest residual risks (local Hardhat test chain `31337`, no image OCR, text-copy tracing only) + Q&A.
