# PaperGuard System Architecture

**Security Positioning**: PaperGuard is a **leak-resistant and leak-traceable** platform for online (CBT) and offline (print) examinations.

---

## 1. Multi-Process Topology & Storage Isolation

Every cryptographic or operational role runs in an isolated OS process with its own keystore, data directory, and wallet. Cross-service storage imports are forbidden and enforced by automated static analysis ([`tests/src/isolation.test.ts`](../tests/src/isolation.test.ts)).

```mermaid
flowchart TB
    subgraph Chain["On-Chain Layer (Solidity 0.8.24 · Chain 31337)"]
        CR["CustodyRegistry\n(Keys, Stakes, Slashing)"]
        ER["ExamRegistry\n(State Machine & Roots)"]
        EL["ExamRelease\n(3/5 Approvals, 4/5 Abort)"]
        AL["AuditLog\n(Rolling Accumulators)"]
        MV["MerkleVerifier\n(verifyLeaf / verifyCommitmentLeaf)"]
    end

    subgraph Nodes["Isolated Keystore Nodes"]
        BN["board-node (:4002)\nEncrypts & Feldman-splits K(c,s)"]
        CN15["custodian-node 1..5 (:4011..4015)\nRe-encrypts shares at Released"]
        CTR["centre-node 0..2 (:4021..4023)\nRebuilds K(c,s) in RAM + serves CBT"]
        FOR["forensics (:4003)\nPost-exam trace & Merkle proof"]
    end

    REL["relay (:4001)\nSHA-256 blobs + mailboxes\nNever decrypts"]
    API["api (:4000)\nFastify + Postgres + Redis + WS\nStrict Zod allowlists"]
    IDX["indexer (:4004)\nChain events -> Postgres + Redis"]

    subgraph Apps["Operator & Exam Workstations"]
        PORTAL["apps/portal (:5173)\nMission Control, Wizard, Consoles, Admin, Forensics, Explorer"]
        CBT["apps/exam-client (:4021/exam-client/ & :5174)\nIn-RAM CBT UI + Watermark Overlay"]
        PRINT["apps/print-station (:5175)\nOffline pdf-lib Booklet Station"]
    end

    BN --> REL
    BN --> ER
    CN15 --> REL
    CN15 --> EL
    CTR --> REL
    CTR --> AL
    ER --> IDX
    EL --> IDX
    AL --> IDX
    IDX --> API
    PORTAL --> API
    PORTAL --> BN
    PORTAL --> CN15
    PORTAL --> CTR
    PORTAL --> FOR
    CBT --> CTR
    PRINT --> CTR
    PRINT --> API
    FOR --> BN
    FOR --> MV
```

---

## 2. Package & Service Inventory

| Workspace | Path | Responsibility |
|---|---|---|
| `@paperguard/shared` | `packages/shared` | Fixed roles, lifecycle state enum (`Draft`..`Audited`), protocol constants (`n=5, t=3`, abort `4`, `3` centres). |
| `@paperguard/crypto` | `packages/crypto` | AES-256-GCM, SHA-256/keccak256, HKDF, X25519 ECIES, PBKDF2 (`>= 600,000`)/scrypt keystores, BN254 Feldman VSS (`n=5,t=3`), `StandardMerkleTree`, `CommitmentMerkleTree`, `zeroise`. |
| `@paperguard/watermark` | `packages/watermark` | `ExamPaperSchema` (Zod), per-centre variants & per-seat codewords, Tardos codes, multi-layer marks (zero-width, question/option order, allowlisted synonyms, orthogonal content cases), tracer, encrypted `TracingReference`. |
| `@paperguard/contracts` | `contracts/` | Solidity `0.8.24` contracts + Hardhat tests, invariants, gas reporter, Slither checks. |
| `@paperguard/contracts-sdk` | `packages/contracts-sdk` | Synchronized ABIs, deployment helper (`deployProtocol`), typed ethers v6 connector, custom error decoder. |
| `@paperguard/ui` | `packages/ui` | 21 accessible dark/warm-light design system components (WCAG AA contrast). |
| `@paperguard/relay` | `services/relay` | Content-addressed ciphertext store & encrypted recipient mailboxes; zero decryption keys. |
| `@paperguard/board-node` | `services/board-node` | Prepares variants, encrypts sections, splits keys, commits roots on-chain, holds encrypted tracing reference, zeroises RAM. |
| `@paperguard/custodian-node` | `services/custodian-node` | Isolated scrypt keystore + EVM signer; approves release & ECIES re-encrypts shares to target centres. |
| `@paperguard/centre-node` | `services/centre-node` | Rebuilds `K(c,s)` strictly in RAM from `>= 3` verified shares, decrypts sections, serves `exam-client`, scores CBT & anchors `AuditLog`. |
| `@paperguard/api` | `services/api` | Postgres/Redis REST+WS API (SIWE, TOTP, candidate login, CSV import, QR/PDF admit cards, public status, audit chain verification, `/system/status` health/log tail). Enforces strict `.strict()` input validation and Zod allowlist response schemas (`services/api/src/schemas.ts`). |
| `@paperguard/indexer` | `services/indexer` | Idempotent chain event sync with `(txHash, logIndex)` dedup, block cursor persistence, and `/health` probe on `:4004`. |
| `@paperguard/forensics` | `services/forensics` | Post-exam leak tracer service (`:4003`) & `trace-report` CLI producing JSON + `pdf-lib` reports & on-chain Merkle proofs. Text/selectable PDF only (`ocrSupported: false`). |
| `@paperguard/portal` | `apps/portal` | Unified React/Vite web console (`:5173`) for Board, Admin, Custodians, Centres, Auditors, Chain Explorer, Public Status, System Status (`/system`), and `chainId 31337` Dev Controls (including `Simulate a leak`). |
| `@paperguard/exam-client` | `apps/exam-client` | Candidate CBT UI served directly from `centre-node` (`:4021..4023/exam-client/`) & dev port `:5174`. |
| `@paperguard/print-station` | `apps/print-station` | Offline air-gap printable station (`:5175`) generating per-seat watermarked `pdf-lib` booklets. |

---

## 3. Data Isolation Boundary

1. **On-Chain (`ExamRegistry`, `CustodyRegistry`, `ExamRelease`, `AuditLog`)**: Only commitments (`paperHash`, `codewordMerkleRoot`, `commitmentMerkleRoot`, `variantMerkleRoot`, `tracingReferenceHash`, `deliveryHashes`, `AuditLog` rolling `keccak256` accumulators), schedules, lifecycle states, stakes, and X25519 public keys. **Zero AES keys, zero Feldman shares, zero question text, zero candidate PII.** (Runs on local Hardhat test chain `chainId 31337`.)
2. **PostgreSQL (`services/api`)**: Non-secret exam schedules, centre directories, candidate seat mappings, admit code hashes (`scrypt`/hash), HMAC QR verify state, indexed chain events, and anonymized submission score totals. Protected by strict Zod input schemas (`.strict()`) rejecting unknown keys and explicit Zod response allowlists stripping any unrecognized/extra fields (`services/api/src/schemas.ts`).
3. **Ciphertext Relay (`services/relay`)**: Content-addressed ciphertext blobs (verified by SHA-256) and ECIES envelopes bound by AAD (`paperguard:b2c:...` and `paperguard:c2c:...`).
4. **Centre & Print Station RAM**: Decrypted sections (`K(c,s)` and plaintext JSON) exist solely in transient RAM after `Released` assembly (`assembleExam`) and are never serialized to Postgres, localStorage, or service disk directories.
