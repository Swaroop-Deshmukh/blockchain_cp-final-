# PaperGuard Threat Model

---

## 1. Trust Boundaries & Adversaries

| Adversary | Capabilities | Primary Protections | Verified Outcome |
|---|---|---|---|
| **External Network Attacker / Untrusted Relay** | Reads/modifies relay blobs, mailboxes, API traffic, or Postgres snapshots. | AES-256-GCM + X25519 ECIES end-to-end encryption; SHA-256 blob addressing; AAD binding; strict Zod input (`.strict()`) and allowlisted Zod response schemas (`services/api/src/schemas.ts`). | Relay/DB/API contain zero plaintext or keys; extra response fields stripped; tampered ciphertexts fail AEAD auth (`attack-results.md #2, #8`). |
| **Rogue Board Insider / Admin** | Triggers contract calls early, retries `commitCodewordRoot`, accesses disk backups, calls admin APIs. | `ExamRegistry` state & timestamp locks; immutable codeword root; `endTime` tracing gate; disk zeroisation. | Reverts early release, second commit, premature tracing release, and secret API payloads (`attack-results.md #1, #2, #3`). |
| **Colluding Custodian Minority (`t - 1 = 2`)** | Combines `2` valid shares prior to window or without 3rd approval. | Fixed `t=3` on-chain quorum + Lagrange threshold check (`feldmanCombineBytes` rejects `< 3`). | Cannot advance `WindowOpen -> Released`, cannot deliver, cannot reconstruct `K(c,s)` (`attack-results.md #6`). |
| **Byzantine / Faulty Custodian** | Goes offline (`2` or `3` down), submits fake Feldman limbs, replays/swaps shares, sends empty commitment arrays. | `CommitmentMerkleTree`, BN254 `g^{s_i}` check, sender-pubkey-to-index check, defensive exception isolation, `slashNonDelivery`. | `2` offline tolerated + slashed; `3` offline fails closed; bad shares rejected without DoS (`attack-results.md #7, #10, #14`). |
| **Compromised Auditor / Framer** | Alters candidate codeword table or accuses innocent centre after leak. | Immutable pre-distribution `codewordMerkleRoot` + `MerkleVerifier.verifyLeaf` on-chain. | Altered digest / wrong centre claim fails verification (`verified=false`) (`attack-results.md #12, #13`). |
| **Station Intruder (Centre / Key Theft)** | Queries centre `/console/exams/:id` without auth, brute-forces keystore, hijacks `updateCentreKey`. | Bearer session + scrypt KDF keystore (`N >= 16384`), per-centre `msg.sender` contract check. | Unauth `401`, wrong passphrase `401`, cross-account key update reverts (`attack-results.md #4`). |
| **Leaking Candidate / Invigilator / Operator** | Strips Unicode, shuffles questions/options, normalizes allowlisted synonyms, partially leaks 5–20 questions. | 5-layer watermark + non-numeric multi-bit orthogonal content marks (equal difficulty preserved) + mono-normalization detector; Print & Session `AuditLog` chains. | `98.1–100%` Top-1 trace accuracy across 13,000 text-copy trials (`tracing-evaluation.md`, `attack-results.md #11`). Offline tracing works on text copies only; no image OCR. |

---

## 2. Residual Risks Summary

See [`docs/security-design.md`](./security-design.md#3-residual-risks--honest-boundaries): local Hardhat test chain (`31337`), trusted dealer RAM window during split, `>= 3` out-of-band custodian collusion, legitimate holder photography, **no built-in image OCR** (text copies only), **non-machine-read print layout marks**, pre-ingestion leaks, and 3-colluder completeness bounds on short papers.
