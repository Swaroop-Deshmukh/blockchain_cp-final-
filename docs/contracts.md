# PaperGuard Smart Contracts Specification

**Version**: Phase 2  
**Solidity**: `0.8.24` (OpenZeppelin `AccessControl`, `ReentrancyGuard`, `MerkleProof`, custom errors, full NatSpec)  
**Scope**: Fixed protocol parameters — `5` custodians, release threshold `3`, emergency abort threshold `4`, `3` centres, `1–2` sections.

---

## 1. Architecture Overview

| Contract | Responsibility |
|---|---|
| `CustodyRegistry.sol` | Registers X25519 public keys for custodians and centres, manages custodian ETH stake deposits, active-exam stake lock, and `SLASHING_ROLE`-gated slashing. |
| `ExamRegistry.sol` | Stores exam schedule, section/centre counts, immutable pre-distribution `codewordMerkleRoot`, `commitmentMerkleRoot`, `variantMerkleRoot`, lifecycle state machine, and post-exam verification digests. |
| `ExamRelease.sol` | Enforces release-window threshold approvals (`3 of 5`), delivery hash anchoring (`bytes32`), emergency abort (`4 of 5`), and deterministic slashing for approved-but-undelivered or never-approved custodians. |
| `AuditLog.sol` | Gas-efficient rolling hash accumulator (`keccak256`) and event log for batched session, print, and custody audit anchors. |
| `MerkleVerifier.sol` | (Phase 1) On-chain OpenZeppelin `MerkleProof` verifier for `StandardMerkleTree` and `(centre, section)` commitment leaves. |

---

## 2. Exam Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> Draft: createExam()
    Draft --> Draft: commitCodewordRoot() [once, immutable]
    Draft --> Draft: setExamCommitments()
    Draft --> Locked: lockExam() [requires committed roots]
    Locked --> WindowOpen: openReleaseWindow() [ts in window]
    WindowOpen --> Released: approveRelease() [count >= 3, ts in window]
    Released --> Released: approveRelease() / recordDelivery() [ts <= windowEnd]
    Released --> Running: startExam() [ts >= startTime]
    Released --> Closed: closeExam() [ts >= endTime]
    Running --> Closed: closeExam() [ts >= endTime]
    Closed --> Audited: markAudited() [AUDITOR_ROLE]

    Locked --> Aborted: voteEmergencyAbort() [4 of 5]
    WindowOpen --> Aborted: voteEmergencyAbort() [4 of 5]
    Released --> Aborted: voteEmergencyAbort() [4 of 5]
    Running --> Aborted: voteEmergencyAbort() [4 of 5]
```

### Guardrails
1. **Immutable Codeword Root**: `commitCodewordRoot(examId, root)` may be called **at most once** while in `Draft`. Any subsequent call reverts with `CodewordRootAlreadyCommitted()`. `lockExam()` reverts with `CodewordRootNotCommitted()` if omitted.
2. **Release Window Enforcement**: `openReleaseWindow()` requires `releaseWindowStart <= block.timestamp <= releaseWindowEnd`. `approveRelease()` and `recordDelivery()` revert outside `[releaseWindowStart, releaseWindowEnd]`.
3. **No Release Without Threshold**: `ExamRegistry.setReleased()` is restricted to `LIFECYCLE_ROLE` (`ExamRelease`) and only fires once `approvalCount >= 3`.
4. **Honest Late Custodians**: Once `Released` is reached at 3 approvals, custodians 4 and 5 can still call `approveRelease()` and `recordDelivery()` until `releaseWindowEnd` so they are not penalized for normal network latency.
5. **Post-Exam Verification Only**: `publishPostExamVerification()` reverts unless `state == Closed` and `block.timestamp >= endTime`.

---

## 3. Roles & Permissions (`AccessControl`)

| Role | Contracts | Capabilities |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | All | Grants/revokes operational roles during deployment/ceremony setup. |
| `BOARD_ADMIN_ROLE` | `CustodyRegistry`, `ExamRegistry` | Register custodians & centres, create exams, commit roots, lock exams, start/close exams, publish post-exam verification digests. |
| `CUSTODIAN_ROLE` | `CustodyRegistry`, `ExamRelease` | Deposit/withdraw stake (when no active exam is open), rotate own X25519 key, approve release, record encrypted share delivery hashes, vote emergency abort. |
| `CENTRE_ROLE` | `CustodyRegistry` | Identifies registered exam centres and their X25519 public keys. |
| `LIFECYCLE_ROLE` | `ExamRegistry` | Held exclusively by `ExamRelease` to advance `WindowOpen -> Released` or `* -> Aborted`. |
| `SLASHING_ROLE` | `CustodyRegistry` | Held exclusively by `ExamRelease` to slash non-compliant custodians. |
| `AUDITOR_ROLE` | `ExamRegistry` | Publish post-exam verification digests and finalize `Closed -> Audited`. |
| `LOGGER_ROLE` | `AuditLog` | Anchor batched session, print, and custody Merkle roots into the rolling accumulator. |

---

## 4. Contract Storage, Functions & Events

### 4.1 `CustodyRegistry.sol`
- **Storage**:
  - `uint256 public immutable minStake` (e.g., `1 ether`)
  - `address public immutable treasury`
  - `uint256 public slashedTreasuryBalance`
  - `mapping(address => CustodianInfo) public custodians` (`x25519PublicKey`, `stake`, `totalSlashed`, `registered`, `active`)
  - `address[] private custodianList` (capped at `5` active custodians)
  - `mapping(uint16 => CentreInfo) public centres` (`account`, `x25519PublicKey`, `registered`)
  - `uint256 public activeExamLocks` (number of exams currently in `Locked`, `WindowOpen`, `Released`, or `Running` — stake withdrawal blocked while `> 0`)
- **Functions**: `registerCustodian`, `depositStake`, `withdrawStake`, `rotateCustodianKey`, `registerCentre`, `slashCustodian`, `claimSlashedFunds`, `incrementActiveLock`, `decrementActiveLock`, view helpers (`getCustodians`, `isRegisteredCustodian`, `isEligibleCustodian`).
- **Events**: `CustodianRegistered`, `StakeDeposited`, `StakeWithdrawn`, `CustodianKeyRotated`, `CentreRegistered`, `CustodianSlashed`, `SlashedFundsClaimed`.

### 4.2 `ExamRegistry.sol`
- **Storage**:
  - `mapping(uint256 => Exam) private exams` (`paperHash`, `commitmentMerkleRoot`, `variantMerkleRoot`, `codewordMerkleRoot`, `releaseWindowStart`, `releaseWindowEnd`, `startTime`, `endTime`, `sectionCount`, `centreCount`, `state`, `codewordRootCommitted`, `tracingReferenceHash`)
  - `mapping(uint256 => mapping(uint8 => bytes32)) public sectionVerificationDigests`
- **Functions**: `createExam`, `commitCodewordRoot`, `setExamCommitments`, `lockExam`, `openReleaseWindow`, `setReleased`, `startExam`, `closeExam`, `setAborted`, `publishPostExamVerification`, `markAudited`, `getExam`.
- **Events**: `ExamCreated`, `CodewordRootCommitted`, `ExamCommitmentsSet`, `ExamLocked`, `ReleaseWindowOpened`, `ExamReleased`, `ExamStarted`, `ExamClosed`, `ExamAborted`, `PostExamVerificationPublished`, `ExamAudited`.

### 4.3 `ExamRelease.sol`
- **Constants**: `RELEASE_THRESHOLD = 3`, `ABORT_THRESHOLD = 4`, `CUSTODIAN_COUNT = 5`.
- **Storage**:
  - `uint256 public immutable slashPenalty`
  - `mapping(uint256 => mapping(address => bool)) public hasApproved`
  - `mapping(uint256 => uint8) public approvalCount`
  - `mapping(uint256 => mapping(address => mapping(uint16 => bytes32))) public deliveryHashes`
  - `mapping(uint256 => mapping(address => uint16)) public deliveryCountByCustodian`
  - `mapping(uint256 => mapping(address => bool)) public hasVotedAbort`
  - `mapping(uint256 => uint8) public abortVoteCount`
  - `mapping(uint256 => mapping(address => bool)) public slashedForExam`
- **Functions**: `approveRelease`, `recordDelivery`, `slashNonDelivery`, `voteEmergencyAbort`.
- **Events**: `ReleaseApproved`, `DeliveryRecorded`, `CustodianSlashedForExam`, `EmergencyAbortVoteCast`, `EmergencyAborted`.

### 4.4 `AuditLog.sol`
- **Storage**:
  - `mapping(uint256 => mapping(uint8 => bytes32)) public accumulators` (`logType`: `0 = Session`, `1 = Print`, `2 = Custody`)
  - `mapping(uint256 => mapping(uint8 => uint64)) public batchCounts`
- **Functions**: `anchorBatch(uint256 examId, uint8 logType, bytes32 batchMerkleRoot, uint32 itemCount)`.
- **Events**: `BatchAnchored(uint256 indexed examId, uint8 indexed logType, uint64 indexed batchIndex, bytes32 batchMerkleRoot, bytes32 newAccumulator, uint32 itemCount, address logger)`.

---

## 5. What Is Deliberately NOT On-Chain

To satisfy PaperGuard's strict confidentiality guarantees (**no key, share, or plaintext ever in storage or events**):
1. **AES-256-GCM Section Keys `K(c,s)`**: Never stored on-chain before, during, or after the exam. Post-exam public verification anchors `bytes32` cryptographic digests (`sectionVerificationDigest` and `tracingReferenceHash`) only after `endTime`, enabling off-chain verification without putting raw key material in EVM storage or logs.
2. **Feldman Shares & Re-encrypted Payloads**: Shares (`y_i`) and ECIES ciphertexts travel off-chain via the relay; only `commitmentMerkleRoot` and `deliveryHash` (`keccak256` of the ECIES envelope) are anchored on-chain.
3. **X25519 Private Keys**: Only 32-byte X25519 public keys live in `CustodyRegistry`.
4. **Exam Questions, Options, Answer Keys & Plaintext Variants**: Only `paperHash` and `variantMerkleRoot` are stored on-chain.
5. **Tardos Codeword Table & Per-Seat Marks**: Only `codewordMerkleRoot` is committed on-chain before distribution; the tracing reference stays encrypted off-chain until post-exam audit.
6. **Raw Session / Print Telemetry**: Stored off-chain and anchored in batches via `AuditLog.anchorBatch` as a Merkle root + rolling hash accumulator.
