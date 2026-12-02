# PaperGuard v2 Design — Double-Lock Release & Leak Bounty

**Status**: Decided, ready to build · **Date**: 2026-12-01

PaperGuard v2 adds two things to the existing system:

1. **Double-Lock Release + On-Site Opening.** A sealed paper opens only when all three of these are true:
   - **The Board has declared release.** 3 of 5 board custodians have sent their unlock pieces.
   - **The release time has arrived.** The public time key for 09:00 exists.
   - **The centre's Opening Committee is present.** 3 of the 5 centre officials, one of whom must be the Board Observer, enter their personal key files.

   Nobody can open it a minute early, and no single person or group can do it alone: not the custodians, not the board's servers, not centre staff.
2. **Leak Bounty.** Anyone who finds a leaked paper can report it. The report gets an on-chain timestamp. If forensics traces the leak to a centre, that centre loses its security deposit and the reporter is paid automatically.

Everything is designed for **offline exam centres**. On exam morning a centre needs only one short code, the *time key*, which it can get by internet, SMS or a phone call. A fake code can't open anything.

---

## 1. Who is who (real world → system)

| Real-world party | Example | What they do in PaperGuard | Software |
|---|---|---|---|
| **Exam Board** | State or national exam authority | Sets the paper, seals it, registers centres, publishes the schedule | Portal (Board), `board-node` |
| **Custodians (5)** | Board chairman's office, Education Dept. secretary, an independent university, a government observer, the board's IT security officer | Each holds one *custodian key share*. 3 of 5 must send unlock pieces before a paper can open | Portal (Custodian), `custodian-node` |
| **Exam Centre** | A school or college, run by a centre superintendent | Receives the sealed paper days early, unlocks it on exam morning, prints booklets or runs CBT | Portal (Centre), `centre-node`, Print Station, Exam Client |
| **Centre Opening Committee (5)** | Centre Superintendent, Deputy Superintendent, **Board Observer** (appointed by the board, not the centre), 2 senior invigilators | Each holds a PIN-protected key file. **3 of 5, with the Observer required**, must be present to open the paper | Centre Vault / Print Station |
| **Candidate** | Student | Takes the exam | Exam Client / printed booklet |
| **Forensic Auditors (3)** | Independent forensic agency, CAG-style auditor, board vigilance cell | Trace leaks; **2 of 3** must sign each result | Portal (Forensics), `forensics` |
| **Grievance Committee (3)** | Board legal officer, retired judge, independent observer | Decide disputes from an accused centre; **2 of 3** must sign | Portal (Grievance) |
| **Public / Whistleblower** | Anyone | Reports a leaked paper and receives a reward | Public "Report a Leak" page |
| **Time Beacon** | Network of independent institutions publishing signed time codes | Publishes the *time key* for each release time | `beacon-node` |

---

## 2. Decisions (final)

| # | Topic | Decision | Why (real-world reasoning) |
|---|---|---|---|
| D1 | **Release model** | **One model for all v2 exams: deliver early, unlock at release time.** Sealed papers reach centres days ahead. Custodians send unlock pieces from T−24 h to T−2 h. The paper opens at **T−60 min** when the time key is published. | This is how real boards already distribute papers electronically, to avoid trucking printed papers. One model means no confusion for centres. The 60 minutes covers printing booklets at offline centres. The old v1 flow stays only so the existing tests and demo keep working. |
| D2 | **Time beacon** | Build **`beacon-node`** speaking the **drand quicknet** format. The project runs it locally, following chain time so "Skip time" works. A real deployment points the same code at a beacon network run by independent institutions, or at the public drand League of Entropy. Only configuration changes. | A national board shouldn't depend on one server for time. The drand format lets independent institutions run the beacon together, and anyone can verify a code. Locally it runs fully offline. |
| D3 | **Custodian key creation** | The 5 custodians create the shared key **together in a key ceremony** (DKG). The board never holds it. Repeat once per custodian term, or whenever a custodian is replaced. | Removes the "board is a single point of trust" problem for release. A ceremony per term is a normal real-world practice, like HSM key ceremonies. |
| D4 | **Centre security deposit** | Every centre posts a **security deposit (bond)** before it can be assigned an exam. Demo: **5 ETH**. Real deployment: a tokenised record of the INR security deposit the centre already gives the board. | Real boards already take security deposits and penalty agreements from private centres. v2 enforces them automatically. |
| D5 | **Penalties & rewards** | Fixed, published schedule (§5.4). The reward is **always smaller than the penalty**. | A published schedule is easy for centres to understand and for courts to uphold. Because the reward is smaller, reporting your own leak always loses money. |
| D6 | **Reporting** | **Free and anonymous.** The reporter's browser creates a secret *Report Key* and a printable *Report Receipt*. The board's API pays the gas. The reporter reveals their identity only when claiming the reward. | Whistleblowers won't have crypto wallets or want to pay fees. Anonymity until payout protects them. Anyone with a wallet can also report directly on-chain, so the board can't suppress reports about itself. |
| D7 | **Auditors** | **2-of-3 signatures** on every trace result. | One rogue auditor can't frame a centre. |
| D8 | **Disputes** | Accused centre gets a **72-hour challenge window**. The **Grievance Committee decides by 2-of-3 signatures**. | Matches real grievance processes. It uses the same signing helper as the auditors, so it adds no extra complexity. |
| D10 | **Opening at the centre** | The centre's decryption key is split among a **5-member Opening Committee**. Opening needs **3 of 5 with the Board Observer required** (Observer + any 2 staff). Each member signs the opening record, which is anchored on-chain. | Real boards already require the packet to be opened in front of the superintendent, an observer and witnesses, who all sign. v2 makes that rule cryptographic: one corrupt superintendent or a stolen centre PC can't open the paper, and the record shows exactly who opened it. |
| D11 | **Which clock decides** | The **time key** decides, never a centre's PC clock. | Centre clocks drift or can be changed. During development, a PC was 96 s ahead of real drand time. |
| D9 | **Old exams** | v1 exams keep working unchanged. | The existing 57 tests, 15 attacks and demo stay valid. |

Not included: question text on-chain, a custom token, NFTs, image/photo tracing (a separate work item).

---

## 3. Exam timeline (one exam, start time T = 10:00)

| When | Who | Action | On-chain |
|---|---|---|---|
| Start of term | 5 Custodians | Key ceremony (DKG) → shared **custodian public key** published | `CustodianDkg.finalize` |
| T−30 days | Centres | Post the security deposit. **Form the Opening Committee** in the Board Observer's presence: each of the 5 officials sets a PIN and takes away their own key file (USB stick). The centre public key goes on-chain | `depositCentreBond`, `setOpeningCommittee` |
| T−7 days | Board | Seal the paper in an **air-gapped room** (needs only public keys). Commit hashes and roots. Lock the exam | `createExam` … `setReleaseTimelock` → `lockExam` |
| T−7 → T−1 day | Board → Centres | Deliver the **sealed bundle** by download, or by USB courier for offline centres. It's useless without both locks | — |
| T−24 h → T−2 h | Custodians (≥3) | Each sends **unlock pieces** for every centre from their own office | `approveRelease`, `recordDelivery` |
| Any time before T−60 min | Centres | Sync unlock pieces whenever online. The vault shows **"Officials 3/3 ✓ · Time lock 🔒 09:00"** | — |
| **T−60 min (09:00)** | Beacon + Opening Committee | The **time key** for 09:00 is published, and the centre gets it by internet, SMS or phone call. **Board Observer + 2 staff** plug in their key files and enter their PINs → vault opens. All 3 sign the opening record | `recordOpening` (sent when online) |
| 09:00–10:00 | Centre | Print per-seat booklets (offline) or load CBT | Print log anchored when online |
| 10:00–13:00 | Candidates | Exam | Session log anchored |
| Any time after lock | Public | **Report a leak** | `commitLeak` |
| After 13:00 | Auditors, Committee | Trace reports → 72 h challenge → penalty and reward | `attestTrace` … `finalize` |

**Emergency cancel:**
- **Before 3 custodians have sent pieces (up to T−2 h):** 4 of 5 custodians vote to abort and stop sending. The paper **can never be opened** (cryptographic guarantee).
- **After 3 pieces are delivered:** the abort is recorded on-chain and broadcast to centres. Any centre that still prints or anchors logs for an aborted exam leaves public evidence and loses its deposit. This is a procedural guarantee. It's stated honestly because no system can recall a key that has already been delivered.

---

## 4. Part A — Double-Lock Release (technical)

### 4.1 Names used in this design

| Plain name | Technical meaning |
|---|---|
| **Paper key** `K(c,s)` | AES-256-GCM key for centre `c`, section `s`. Never stored, never sent. |
| **Officials' secret** `K_c(c,s)` | 32 random bytes, encrypted to the custodian public key (threshold ElGamal on BN254) |
| **Time secret** `K_t` | 32 random bytes per exam, time-locked to beacon round `R` (drand `tlock`, Boneh–Franklin IBE on BLS12-381) |
| **Unlock piece** | One custodian's partial decryption `D_i` + correctness proof `π_i` + signature `σ_i` |
| **Time key** | Beacon signature for round `R` (48 bytes, shown as 96 hex characters or a QR code) |
| **Sealed bundle** | All ciphertexts + encrypted officials' secrets + time-locked time secret for one centre |

```
Paper key K(c,s) = HKDF-SHA256( K_c(c,s) || K_t,
                                salt = examId,
                                info = "paperguard:v2:doublelock:" || examId || ":" || c || ":" || s )
```

| Attacker holds | Can open the paper? |
|---|---|
| 3 colluding custodians, before 09:00 | **No.** They have no time secret |
| The time key (it's public after 09:00), but no unlock pieces | **No.** Pieces are encrypted to each centre |
| A stolen sealed bundle + time key | **No.** Also needs the centre's private key and 3 pieces |
| All 4 centre staff, no Board Observer, at 09:00 | **No.** They can't rebuild the centre key, so they can't even read the unlock pieces |
| A stolen centre PC | **No.** The centre key isn't on the PC; it exists only when the committee meets |
| Board Observer + 2 staff + 3 pieces + time key, at 09:00 | **Yes.** This is the intended path, and it's recorded |

### 4.2 Key ceremony (DKG, once per custodian term)

Pedersen joint-Feldman over BN254 G1 reuses `packages/crypto/src/feldman.ts`. The EVM has BN254 precompiles, so the contract can do the curve maths itself.

```mermaid
sequenceDiagram
    participant Ci as Custodian i (x5)
    participant Relay
    participant DKG as CustodianDkg.sol
    Ci->>Ci: random polynomial f_i (degree 2)
    Ci->>DKG: postCommitments(3 curve points)
    Ci->>Relay: encrypted share f_i(j) for every other custodian j
    Ci->>Ci: check every share received
    alt a share is wrong
        Ci->>DKG: complain(j)  → j must publish that share on-chain or is disqualified
    end
    DKG->>DKG: finalize(): custodian public key = sum of first commitments (computed on-chain)
    Ci->>Ci: own key share = sum of shares received (kept in its keystore)
```

- **Public result:** the custodian public key `PK`, plus each custodian's verification key `PK_i`. Anyone can derive `PK_i` from the commitments.
- **Nobody, ever, holds the full secret.**
- **Documented caveat:** in joint-Feldman a dishonest participant can slightly bias `PK`. That doesn't weaken encryption.

### 4.3 Sealing (board, air-gapped)

Inputs are all public: `PK`, the beacon's public key, and the centres' public keys.

1. `R = round at (startTime − 60 min)`, and `K_t ← random`, so `TL = tlockEncrypt(R, K_t)`.
2. For each centre and section:
   - `K_c ← random`
   - ElGamal: `U = r·G`, `V = K_c ⊕ H(r·PK)`
   - Derive the paper key, encrypt the variant, zeroise the secrets.
3. Write one **sealed bundle** per centre: a zip with a manifest and hashes.
4. On-chain:
   - `setExamCommitments`: the commitment root now covers the `U`, `V` and `TL` hashes.
   - **`setReleaseTimelock(examId, R, beaconId)`**, then `lockExam`.

### 4.4 Sending unlock pieces (custodians)

The existing on-chain `approveRelease` (3 of 5) and `recordDelivery` stay the same. The time window moves to T−24 h → T−2 h. The payload changes:

```
D_i      = sk_i · U                                      (partial decryption)
π_i      = proof that D_i was made with the same key as PK_i   (Chaum–Pedersen DLEQ)
σ_i      = custodian's EIP-712 signature over (examId, c, s, D_i, π_i)
envelope = ECIES(centre public key, D_i || π_i || σ_i)   → relay;  keccak(envelope) → recordDelivery
```

**Bad piece = provable fraud:** a centre that receives a piece failing its check calls `ExamRelease.disputePartial(...)`. The contract verifies the custodian's signature and checks the proof using the BN254 precompiles (~35k gas). If the proof is false, the custodian is **slashed** (`REASON_INVALID_PARTIAL`). Publishing one piece is harmless because it's below the threshold. The contract refuses a dispute once 2 pieces for the same `(exam, centre, section)` have been published.

### 4.5 Unlocking (centre)

```mermaid
sequenceDiagram
    participant Cust as Custodians (≥3)
    participant Relay
    participant Centre as centre-node
    participant Beacon as Time key source (internet / SMS / phone)
    Cust->>Relay: unlock pieces (T−24h … T−2h)
    Centre->>Relay: fetch pieces whenever online (or import from USB)
    Centre->>Centre: check each proof; combine 3 → officials' secret
    Note over Centre: Vault: Officials 3/3 ✓ · Time lock 🔒 until 09:00
    Beacon-->>Centre: time key for round R (09:00)
    Centre->>Centre: verify time key signature → open time lock → paper key
    Centre->>Centre: decrypt in RAM → print booklets / CBT; zeroise
```

The centre has three ways to enter the time key: automatic fetch, paste or QR scan, or typing the 96 hex characters (with a checksum to catch typos). A wrong or forged key fails verification, and nothing opens.

**Trust statement (for the report):** opening a paper early requires collusion of **≥ 3 of 5 custodians and the beacon operators' threshold**. Everything else is covered by cryptography.

**Verified against the real network:** a live drand quicknet signature (round 34,447,063) verified with `beaconVerifyRound`, and a ciphertext time-locked to that round opened with it. A real deployment needs only a configuration change.

### 4.6 The third lock: Opening Committee at the centre

The unlock pieces are encrypted to the **centre public key**. The matching private key is never stored anywhere. It is split when the committee is formed:

```
centre private key = HKDF( observerSecret || staffSecret )
observerSecret → Board Observer's key file (whole)
staffSecret    → split 2-of-4: Superintendent, Deputy, Invigilator A, Invigilator B
```

So opening needs **Observer + any 2 staff = 3 of 5**. Each key file is a scrypt keystore protected by that member's own PIN (minimum 6 characters).

**Opening procedure (09:00, at the centre PC, offline is fine):**
1. The PC already holds the sealed bundle and the unlock pieces it synced earlier. The vault shows *Officials 3/3 ✓ · Time lock 🔒 · Committee 0/3*.
2. Enter the time key. The vault shows *Time lock ✓*.
3. The Board Observer and 2 staff each insert a key file and type their PIN. The vault shows *Committee 3/3 ✓*.
4. The PC rebuilds the centre key in RAM, reads the unlock pieces, checks their proofs, opens both locks, and decrypts the paper. Every key is wiped from memory.
5. The 3 members each sign the **opening record** `{examId, centre, round R, openedAt, members}` with the signing key in their key file. The record is anchored on-chain via `recordOpening` once the centre is online, and the contract checks the signatures against the registered committee.

**If the Observer falls ill:** the board appoints a reserve observer and the committee is re-formed (the centre proposes, the board approves). Re-forming gives the centre a new public key. Unlock pieces already sent were encrypted to the old key and are useless to the new committee, so custodians re-send them (`/exams/:id/redeliver/:centre`). Re-form before custodians deliver (T−24 h) to avoid re-delivery.

### 4.7 Contracts (as built)

All v2 logic lives in **new contracts** in `contracts/contracts/v2/`; the four v1 contracts are unchanged, so every v1 test, attack and demo still runs. A v2 release window is simply `createExam` with `releaseWindowStart = T−24 h` and `releaseWindowEnd = T−2 h`.

| Contract | What it does |
|---|---|
| `Bn254.sol` (library) | BN254 `ecAdd`/`ecMul` precompile wrappers and the Chaum–Pedersen DLEQ verifier (same keccak challenge as `threshold-elgamal.ts`). |
| `CustodianDkg.sol` | Key ceremony: `openEpoch`, `postCommitments`, `complain`, `answerComplaint`, `acknowledgeShares` (fast path: 5 posts + 5 acknowledgements finalize at once), `finalize` (group key computed **on-chain**, disqualified dealers slashed), views `groupPublicKey`, `verificationKey`. |
| `DoubleLockRegistry.sol` | Registers beacons (`registerBeacon`, `roundAt`, `roundTime`) and each v2 exam's double lock (`configureExam`: Draft only, once; ceremony must be finalized; round time must fall after the custodian window and no later than the start; **every centre must hold its security deposit**). |
| `UnlockDisputes.sol` | `disputePiece`: verifies the custodian's EIP-712 signature and the DLEQ proof on-chain; a false piece slashes the custodian (`REASON_INVALID_PARTIAL`); at most 2 disclosures per (exam, centre, section). |
| `CentreOpening.sol` | `proposeCommittee` (centre account) → `approveCommittee` (board); `committeeKey`; `recordOpening` (≥ 3 member signatures **including the Observer**, correct round, opened at/after release time, exam released, once). |

## 5. Part B — Leak Bounty (technical)

### 5.1 Report flow

```mermaid
stateDiagram-v2
    [*] --> Committed: commitLeak (timestamp fixed)
    Committed --> Revealed: revealLeak
    Revealed --> Attested: 2-of-3 auditors sign trace
    Revealed --> Rejected: 2-of-3 auditors sign "no match"
    Attested --> Challenged: accused centre challenges (within 72h)
    Challenged --> Attested: Committee upholds (2-of-3)
    Challenged --> Rejected: Committee overturns (2-of-3)
    Attested --> Finalized: 72h passed → penalty + reward
    Finalized --> [*]
    Rejected --> [*]
```

1. **Report** (public page):
   - The browser creates a *Report Key* and computes `commitment = keccak256(examId, sha256(leakFile), salt, reportKeyAddress)`.
   - The board API submits `commitLeak` and pays the gas. The page shows a **Report Receipt** with the report ID, a QR code holding the Report Key, and the tx hash. **The timestamp is now fixed on-chain.**
2. **Hand over evidence:** the leaked file is encrypted to the auditors' key and stored on the relay. The leak text is **never public and never on-chain**.
3. **Reveal:** `revealLeak(reportId, leakDigest, salt, evidenceBlobHash)`, signed by the Report Key. Nobody can copy someone else's report, because the commitment binds the Report Key.
4. **Trace:** forensics checks the file hash and runs the existing multi-layer tracer.
5. **Attest:** 2 of 3 auditors sign `{reportId, centreIndex, seatHash, codewordDigest, score}`. The contract **checks the seat against the codeword root committed before the exam**, so an innocent centre can't be framed.
6. **Challenge (72 h):** the accused centre gets the evidence and the tracing reference, which is published after the exam, and can **re-run the tracer itself**. The Grievance Committee decides by 2 of 3.
7. **Finalize:** anyone may call it. The centre's deposit is slashed and the reward is recorded for the Report Key. If several reports trace to the same centre, only the **earliest** report is paid.
8. **Claim:** the reporter signs with the Report Key. In the demo, ETH goes to any address. In a real deployment, the board pays INR after an identity check at this step only.

### 5.2 Seat record format (required change for v2 exams)

Today's leaf is JSON, which a contract can't read. v2 uses:

```
leaf     = keccak256(bytes.concat(keccak256(abi.encode(examId, centreIndex, seatHash, codewordDigest))))
seatHash = keccak256(abi.encode(examId, seatId, codewordDigest))   // seat IDs never go on-chain
```

### 5.3 The report time decides who is responsible

A leak's **watermark** shows *which copy* leaked. The on-chain **report time** shows *when*. Together they show *who could have done it*:

| Report committed | Who could have held that copy | Result |
|---|---|---|
| **Before 09:00** (release time) | **No centre.** The double lock makes it impossible | No centre penalty. **Breach alert**: points to the board's sealing room or custodian + beacon collusion. Custodians are prompted to vote an emergency abort. |
| **09:00 – 10:00** | Centre staff / print operator. The on-chain opening record names the 3 officials who opened it | **Full deposit slashed.** The named officials are referred for action. Abort prompt if before 10:00 |
| **10:00 – 13:00** | Candidate or invigilator at the traced seat | **Partial slash** (the centre failed to supervise). The seat is flagged for disqualification |
| **After 13:00** | Paper is public | Nothing (the paper is no longer secret) |

### 5.4 Penalty & reward schedule (demo values in ETH; real deployment in INR)

| Case | Centre penalty | Reporter reward | Paid from |
|---|---|---|---|
| Leak before release (breach alert) | 0 | **1.5** | Bounty pool |
| Leak before exam start | **5.0** (full deposit) | **1.5** | The penalty |
| Leak during exam | **1.5** (30% of deposit) | **0.5** | The penalty |
| Report rejected as fake | — | 0 | — |

The rest of each penalty goes to the board treasury, and 20% of it tops up the bounty pool. The reward is always smaller than the penalty, so a centre that reports its own leak loses money, and a candidate who reports their own leak is disqualified. **Every buyer of a leaked paper becomes a potential informant**, so selling papers stops being safe.

Custodian stake (existing, minimum 1 ETH) and slashing stay as they are, plus `REASON_INVALID_PARTIAL`.

### 5.5 Contracts (as built)

| Contract | What it does |
|---|---|
| `QuorumLib.sol` (library) | Counts distinct members of a fixed 3-member set who signed an EIP-712 digest (used for auditors and the Grievance Committee). |
| `LeakBounty.sol` | Holds centre security deposits (`depositCentreBond`, `withdrawCentreBond` blocked while exams are active or reports pending, `isBonded`) and the bounty pool; runs `commitLeak` → `revealLeak` → `attestTrace` / `rejectReport` → `challenge` → `resolveChallenge` → `finalize` → `claimReward`; emits `BreachAlert` / `AbortRecommended`. |

## 6. Software changes (as built)

Shared formats (EIP-712 types, seat leaf, manifest, AAD strings, chain-verified manifest fetch) live in `packages/contracts-sdk/src/v2.ts`. Every service keeps its v1 code and adds a `v2.ts` module. Auditors, Grievance Committee members and reporters sign **in their own browser** (encrypted key file / throw-away Report Key) — no server holds their keys.

| Component | Change |
|---|---|
| `packages/crypto` | `threshold-elgamal.ts` (encrypt, partial decrypt, DLEQ proof, combine), `dkg.ts`, `timelock.ts` (tlock + beacon verify) |
| `services/beacon-node` (new, :4005) | drand-format beacon following chain time: `/info`, `/public/latest`, `/public/:round` |
| `board-node` | v2 sealing; export sealed bundles |
| `custodian-node` | Key ceremony; send unlock pieces |
| `centre-node` | Combine pieces; enter time key; dispute a bad piece; import a bundle from USB |
| `forensics` | Read report evidence; produce the claim; collect auditor signatures |
| `api` / `indexer` | Gas-paying report relay (rate-limited); index new events; Zod allowlists |
| `portal` | **Key Ceremony** page · **Vault with two padlocks** (Officials 3/3 · Time lock countdown) · **Report a Leak** (public) · **Bounty Board** · **Grievance** page · Dev Controls "Simulate leak → auto-report" |

---

## 7. New attack simulations (#16–#24)

| # | Attack | Expected |
|---|---|---|
| 16 | 3 custodians combine pieces before 09:00 | Officials' secret recovered, paper **not** opened (no time secret) |
| 17 | Fake or wrong-time time key entered at centre | Rejected; vault stays locked |
| 18 | Custodian sends a bad unlock piece | Centre rejects it; dispute slashes the custodian |
| 19 | Abuse disputes to publish 3 pieces | Contract refuses after 2 |
| 20 | Custodian cheats in key ceremony | Complaint → must answer on-chain or is disqualified |
| 21 | Someone copies another person's report | Reverts (commitment binds the Report Key) |
| 22 | Auditors try to frame a seat that was never committed | Reverts (Merkle check) |
| 23 | One rogue auditor signs alone | Reverts (needs 2 of 3) |
| 24 | Leak reported before 09:00, traced to a centre | No centre penalty; `BreachAlert` emitted |
| 25 | All 4 centre staff try to open without the Board Observer | Fails; the unlock pieces can't even be read |
| 26 | Thief steals the centre PC (with bundle + pieces) | Fails; the centre key isn't on the PC |
| 27 | Committee key file from another centre, or wrong PIN | Rejected |

---

## 8. Build order

| Step | Deliverable | Done when |
|---|---|---|
| **1. Crypto** ✅ | `threshold-elgamal.ts`, `dkg.ts`, `timelock.ts`, `committee.ts`, `doublelock.ts` in `packages/crypto` + 17 tests in `doublelock.test.ts` | **Done 2026-12-01.** All 29 crypto tests pass. Real drand quicknet signature verified |
| **2. Contracts** ✅ | `contracts/contracts/v2/*` + `contracts/test/PaperGuardV2.test.ts` (11 tests using real ceremony data, proofs and committee keys) | **Done.** 20/20 contract tests pass (9 v1 + 11 v2). Slither: 0 Medium; 1 High + 20 Low reviewed ([slither-v2.md](./slither-v2.md)) |
| **3. Services** ✅ | `services/beacon-node`, `v2.ts` in board / custodian / centre / forensics, public leak relay in `api`, relay message kinds + manifest index, `pnpm start` wiring (`scripts/v2-setup.mjs`) | **Done.** `tests/src/v2-doublelock-e2e.test.ts`: 10/10 on a live chain across real services (results in `docs/v2-e2e-results.json`) |
| **4. UI + E2E** ✅ | Portal: Key Ceremony, Centre Opening (three locks), Report a Leak, Leak Bounty Board; wizard "Release mode"; attacks #16–#27 in the integration test (`docs/attack-results-v2.md`) | **Done.** `e2e/v2-double-lock-flow.spec.ts` passes; full Playwright suite 6/6; `pnpm start --check` passes with v2 |
