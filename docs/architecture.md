# PaperGuard — Architecture

PaperGuard is a blockchain-based system for **exam paper custody and leak tracing**, designed first for offline (printed) exams and also supporting computer-based tests.

It makes a paper **leak-resistant**: nobody can open it before the scheduled time, and no single person or group can open it alone. It also makes a paper **leak-traceable**: every copy is invisibly watermarked, so a leak is traced to its centre or seat, and the responsible centre is penalised automatically.

---

## 1. Who is who

| Real-world actor | Role in PaperGuard | Software |
|---|---|---|
| **Exam Board** | Uploads and seals the paper, registers centres, schedules exams. Never holds the key that opens a paper. | Portal (HQ), `board-node` |
| **Custodians (5)** | Independent senior officials from different organisations (e.g. board chair's office, education department, a university, a government observer, the IT security officer). Together they hold the release key: **any 3 of 5** must approve before a paper can open; **4 of 5** can cancel an exam. Each posts a deposit that is slashed if they misbehave. | Portal (Custodian Console), `custodian-node` ×5 |
| **Exam Centre** | School or college where the exam is held. Receives the sealed paper days early but cannot open it alone. | Portal (Centre Command), `centre-node` ×3 |
| **Opening Committee (5 per centre)** | Superintendent, Deputy, **Board Observer** (appointed by the board), 2 senior invigilators. Opening needs **3 of 5 present, including the Board Observer**. | Personal PIN-protected key files |
| **Time beacon** | Publishes a signed "time key" for each scheduled moment (drand-compatible). Nobody can produce it early. | `beacon-node` |
| **Auditors (3)** | Trace leaks; **2 of 3** must sign every accusation. | Portal (Leak Bounty Board), `forensics` |
| **Grievance Committee (3)** | Decides when an accused centre challenges (2 of 3). | Portal (Leak Bounty Board) |
| **Public / students** | Verify exam status; report leaks anonymously and receive a reward. | Portal (Public pages) |

---

## 2. How an exam flows (double-lock mode)

```
Days before            T−24h … T−2h              T−60 min (e.g. 09:00)              Exam
───────────            ─────────────             ─────────────────────              ────
BOARD uploads &   →    3 of 5 CUSTODIANS    →    TIME KEY published         →     candidates sit the exam
seals the paper;       approve and send          + OPENING COMMITTEE at the        (CBT or printed booklets)
encrypted copy         encrypted "unlock         centre (Observer + 2 staff)
reaches every centre   pieces" to each centre    → paper opens in memory
```

1. **Seal (board, can be offline).**
   - Each centre gets its own watermarked version of the paper.
   - Each version is encrypted with a key built from **two secrets**:
     - *officials' secret*: encrypted to the custodians' **group key** (3 of 5 needed);
     - *time secret*: **time-locked** to the beacon round at release time.
   - Only hashes and Merkle roots go on-chain.
2. **Declare release (custodians).** 3 of 5 custodians approve on-chain. Each sends an **unlock piece** (a partial decryption with a proof) encrypted to each centre's **committee key**. On its own, a piece reveals nothing.
3. **Open (centre, works offline once synced):**
   - **Lock 1:** ≥ 3 valid unlock pieces have arrived (each checked against the on-chain hash).
   - **Lock 2:** the time key for the scheduled round has been received and verified (internet, SMS or phone).
   - **Lock 3:** the Board Observer and 2 staff present their key files and PINs.

   The centre then rebuilds the paper key in RAM, decrypts the paper, and wipes the key. The officials' signatures are recorded on-chain (`PaperOpened`).
4. **Exam.** The CBT app and print station read the paper from the centre's memory only.
5. **If a paper leaks:**
   - Anyone reports it anonymously. The commit time on-chain proves *when* the leak existed.
   - Forensics traces it to the centre or seat using the invisible watermarks.
   - 2 of 3 auditors attest. The accused centre can challenge within 72 h.
   - The centre's deposit is slashed and the reporter is rewarded. The reward is always smaller than the penalty.

**Standard mode (v1)** also remains: the board splits each paper key into 5 shares, custodians forward them at release, and the centre rebuilds the key from any 3. No time lock and no opening committee.

---

## 3. System components

```mermaid
flowchart LR
    subgraph Chain["Local blockchain (Hardhat, chainId 31337)"]
        V1["v1: CustodyRegistry · ExamRegistry · ExamRelease · AuditLog · MerkleVerifier"]
        V2["v2: CustodianDkg · DoubleLockRegistry · UnlockDisputes · CentreOpening · LeakBounty"]
    end
    BOARD["board-node :4002"] -->|roots, schedule| Chain
    CUST["custodian-node ×5 :4011-4015"] -->|approve, delivery hash, key ceremony| Chain
    CTR["centre-node ×3 :4021-4023"] -->|opening record, audit logs| Chain
    BOARD -->|sealed papers, manifest| RELAY["relay :4001 (ciphertext only)"]
    CUST -->|unlock pieces| RELAY
    RELAY --> CTR
    BEACON["beacon-node :4005 (time key)"] --> CTR
    FOR["forensics :4003"] --> Chain
    IDX["indexer :4004"] -->|events| DB[("Postgres + Redis")]
    API["api :4000"] --> DB
    API -->|gas-paying leak relay| Chain
    PORTAL["portal :5173"] --> API & BOARD & CUST & CTR & FOR & BEACON
    CBT["exam-client"] --> CTR
    PRINT["print-station :5175"] --> CTR
```

Every node runs as its own process with its own encrypted keystore. No service can read another's storage, and an automated test enforces this.

---

## 4. Repository layout

| Path | What it is |
|---|---|
| `contracts/` | Solidity 0.8.24 contracts (`contracts/` v1, `contracts/v2/` double lock + bounty) and Hardhat tests |
| `packages/crypto` | AES-GCM, X25519 ECIES, Feldman VSS, Merkle trees, keystores; v2: threshold ElGamal + DLEQ proofs, key ceremony (DKG), time-lock (BLS12-381), opening committee |
| `packages/watermark` | Per-centre / per-seat watermarking (invisible characters, question/option order, synonyms, content variants) and the leak tracer |
| `packages/contracts-sdk` | ABIs, deploy helper, shared v2 message formats |
| `packages/ui`, `packages/shared` | Design system (two skins) and shared constants |
| `services/*` | `board-node`, `custodian-node`, `centre-node`, `beacon-node`, `relay`, `api`, `indexer`, `forensics` |
| `apps/portal` | The web portal (all roles; `?station=board|custodian|centre` shows one role per window) |
| `apps/exam-client`, `apps/print-station` | Candidate CBT app and offline print station |
| `tests/` | Multi-process integration and attack tests on a live chain |
| `scripts/` | `dev-all.mjs` (launcher), `bootstrap-local.mjs`, `v2-setup.mjs`, `demo-v2.mjs` |

---

## 5. Smart contracts

| Contract | Purpose |
|---|---|
| `CustodyRegistry` | Custodian and centre registration, X25519 keys, custodian stakes and slashing |
| `ExamRegistry` | Exam schedule, committed roots, lifecycle (Draft → Locked → WindowOpen → Released → Running → Closed → Audited / Aborted) |
| `ExamRelease` | 3-of-5 release approvals, delivery hashes, 4-of-5 emergency abort, slashing of non-delivering custodians |
| `AuditLog` | Rolling hash chain of session, print and custody log batches |
| `MerkleVerifier` | On-chain Merkle proof checks (e.g. the anti-framing seat check) |
| `CustodianDkg` (v2) | Custodians' key ceremony; the group key is computed on-chain from public commitments |
| `DoubleLockRegistry` (v2) | Registered time beacons and each exam's double-lock settings; every centre must hold a deposit |
| `UnlockDisputes` (v2) | Fraud proof: a provably false unlock piece slashes the custodian who signed it |
| `CentreOpening` (v2) | Centre committees (board-approved) and the signed opening record (≥ 3 including the Observer) |
| `LeakBounty` (v2) | Centre deposits, anonymous leak reports, 2-of-3 auditor attestations, challenges, slashing and rewards |

Details: [contracts.md](./contracts.md) (v1) and [design-v2-doublelock-bounty.md](./design-v2-doublelock-bounty.md) (v2).

---

## 6. Where data lives

| Place | What is stored | Never stored there |
|---|---|---|
| Blockchain | Hashes, Merkle roots, schedules, approvals, public keys, opening records, report commitments | Keys, questions, candidate data, leak text |
| Relay | Encrypted papers and encrypted unlock pieces / evidence | Anything readable |
| Postgres | Non-secret exam metadata, seats, indexed events | Keys, paper text |
| Centre machine | Sealed papers and pieces (ciphertext), public committee record | The centre key (exists only while the committee is present) and the plaintext paper (RAM only) |
| Officials' devices | Personal key files (PIN- or password-protected) | — |

---

## 7. Honest limits

- Runs on a **local test chain**. A real deployment needs a permissioned consortium chain and hardware key storage.
- Opening early would need **≥ 3 custodians and the beacon operators** to collude. Even then the leak is traced and attributed (tested in attack #24).
- Someone legitimately holding the paper can photograph it. PaperGuard **traces** such leaks rather than preventing them. Tracing works on text or text PDFs; there is no image OCR yet.
- After 3 custodians have delivered their pieces, an emergency abort is procedural, not cryptographic.

## 8. Further reading

| Document | For |
|---|---|
| [setup.md](./setup.md) | Installing and running on your laptop |
| [demo.md](./demo.md) | 12-minute live demo script |
| [design-v2-doublelock-bounty.md](./design-v2-doublelock-bounty.md) | Design decisions for the double lock, committee and leak bounty |
| [security-design.md](./security-design.md), [threat-model.md](./threat-model.md) | Security controls and adversaries |
| [attack-results.md](./attack-results.md), [attack-results-v2.md](./attack-results-v2.md), [slither-v2.md](./slither-v2.md) | Attack simulations and static analysis |
| [tracing-evaluation.md](./tracing-evaluation.md), [benchmarks.md](./benchmarks.md) | Watermark tracing accuracy and performance |
| [ui-plan.md](./ui-plan.md) | UI workspaces and visual design |
| [operator-walkthrough.md](./operator-walkthrough.md) | Standard-mode (v1) click-through |
| [report.md](./report.md) | Full engineering report |
| [PROGRESS.md](./PROGRESS.md) | Build history |
