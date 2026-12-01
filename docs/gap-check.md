# PaperGuard Final Gap Check, Test Matrix, Coverage & Gas Report

Every requirement across the build, UI workflow, strict allowlists, content-mark equal-difficulty guarantees, honest scope disclosures, and fresh-clone Windows verification is mapped below against real source files and measured tool outputs.

---

## 1. Feature & Security Audit

| Requirement | Status | Verified Evidence |
|---|---|---|
| **One-Command Windows Launcher (`pnpm start` / `pnpm dev:all`)** | **DONE** | Direct Node spawns (`cwd` + arg arrays, `shell: false`), pre-start port-free check with PID/process holder output, unique ports (`5433`, `6380`, `8545`, `4000–4004`, `4011–4015`, `4021–4023`, `5173–5175`), `logs/<service>.log`, 30-line timeout tails, clean `Ctrl+C` shutdown, URL + test login banner ([`scripts/dev-all.mjs`](../scripts/dev-all.mjs), [`scripts/bootstrap-local.mjs`](../scripts/bootstrap-local.mjs)) |
| **100%-UI Operator Workflows (Real TXs)** | **DONE** | Board Exam Wizard -> Lock -> Open Window -> Custodians 1–3 (`Approve` & `Deliver`) -> Centre Vault Rebuild (`K(c,s)` in RAM) -> CBT Candidate (`apps/exam-client`) -> Print Station (`apps/print-station`) -> Auditor Forensics (`MerkleVerifier.verifyLeaf`) -> Chain Explorer (`AuditLog` verify) -> Public Status ([`apps/portal/e2e/full-operator-flow.spec.ts`](../apps/portal/e2e/full-operator-flow.spec.ts)) |
| **Dev Controls (`chainId 31337` only) incl. `Simulate a leak`** | **DONE** | `Skip time`, `Jump to Window`, `Reset`, Quick Role Switcher, and `Simulate a leak` (Centre/Seat picker, strip invisible chars, retype, partial `K` questions from real RAM variant + `.txt` download) in [`DevControlsPanel.tsx`](../apps/portal/src/components/DevControlsPanel.tsx) & `services/centre-node/src/index.ts` |
| **System Status Page (`/system`)** | **DONE** | Live port, health badge, version, latency & trailing `30` log lines for all 18 components via `GET /system/status` ([`SystemStatusPage.tsx`](../apps/portal/src/pages/SystemStatusPage.tsx)) |
| **Strict Zod Allowlist API Responses & Inputs** | **DONE** | Replaced `FORBIDDEN_SECRET_FIELDS` completely with explicit `.strict()` input schemas & response allowlists in [`services/api/src/schemas.ts`](../services/api/src/schemas.ts) stripping extra/secret fields; verified in [`api.test.ts`](../services/api/src/__tests__/api.test.ts) |
| **Content Marks, Answer-Key & Equal Difficulty Invariance** | **DONE** | `ExamPaperSchema` bans numeric substitution changes (`/\d/`) and `correctOptionId` mutations across `contentCases`; all 100 variants tested for answer-key & numerical equality in [`watermark.test.ts`](../packages/watermark/src/__tests__/watermark.test.ts); `100.0%` `synonym_normalised` Top-1 over 1,000 trials in [`tracing-evaluation.md`](./tracing-evaluation.md) |
| **First-Run, One-Page Operator & Troubleshooting Guides** | **DONE** | [`README.md`](../README.md), [`docs/operator-guide.md`](./operator-guide.md), [`docs/troubleshooting.md`](./troubleshooting.md) |
| **Honest Scope Disclosures** | **DONE** | Image/OCR tracing **unsupported** (`ocrSupported: false`), print layout/spacing marks **written but not machine-readable**, offline tracing works **only on text copies**, runs on **local Hardhat test chain (`31337`)** |
| **Real-Stack Attack Simulations (`15` attacks)** | **DONE** | [`tests/src/phase6-attacks.test.ts`](../tests/src/phase6-attacks.test.ts), [`docs/attack-results.md`](./attack-results.md) (`15/15 PASS`) |
| **WCAG AA Accessibility + Responsive + E2E Screenshots** | **DONE** | `@axe-core/playwright` (`0` violations) & Playwright screenshots in [`docs/screenshots/`](./screenshots/) |
| **Fresh-Clone Proofs (Linux Docker + Windows Paths)** | **DONE** | [`docs/fresh-clone-transcript.txt`](./fresh-clone-transcript.txt), [`docs/windows-fresh-clone-proof.txt`](./windows-fresh-clone-proof.txt) (commit `6f8a8e0`, exit `0`, port-conflict check exit `1`, `with` and `without` parentheses), [`docs/e2e-operator-tx-hashes.json`](./e2e-operator-tx-hashes.json) |

---

## 2. Per-Package Test Counts (`pnpm test --force`)

Measured directly on `C:\MY_DATA\blockchain_cp(final)` (`Tasks: 30 successful, 30 total`, `0` failures):

| Workspace Package | Test Files | Tests Passed | Scope |
|---|---:|---:|---|
| `@paperguard/shared` | 1 | 2 | Fixed roles, lifecycle enums, protocol constants |
| `@paperguard/crypto` | 2 | 12 | AES-256-GCM, X25519 ECIES, >=600k PBKDF2/scrypt keystores, BN254 Feldman VSS (`fast-check` properties), Merkle trees |
| `@paperguard/watermark` | 1 | 7 | Schema rules, non-numeric `contentCases` restriction, 100-centre answer-key invariance, Tardos tracing & `synonym_normalised` |
| `@paperguard/contracts` | 3 (Mocha suites) | 8 | Lifecycle happy path, all reverts, slashing, 4/5 abort, custody setters, 550-action invariant fuzz (`seed 0x50473236`), MerkleVerifier |
| `@paperguard/contracts-sdk` | 1 | 1 | ABI sync, `connectProtocol`, custom error decoder |
| `@paperguard/ui` | 1 | 4 | Design-system components, live/disconnected `ChainBadge` |
| `@paperguard/relay` | 1 | 1 | SHA-256 blob verification & mailbox isolation |
| `@paperguard/board-node` | 1 | 1 | Paper sealing, Feldman split, commitments, RAM zeroise |
| `@paperguard/custodian-node` | 1 | 1 | Scrypt keystore unlock, share verify, ECIES forward |
| `@paperguard/centre-node` | 1 | 1 | `>= 3` verified shares, RAM rebuild, CBT serving |
| `@paperguard/api` | 1 | 3 | Auth primitives (SIWE, TOTP, scrypt), strict Zod allowlists stripping extra/secret fields |
| `@paperguard/indexer` | 1 | 1 | Idempotent chain event indexing & cursor resume |
| `@paperguard/forensics` | 1 | 2 | Selectable PDF extraction, Merkle framing rejection, PDF report export |
| `@paperguard/exam-client` | 1 | 1 | CBT workflow & deterrence UI assertions |
| `@paperguard/print-station` | 1 | 2 | Air-gapped per-seat `pdf-lib` booklets & layout marks |
| `@paperguard/portal` | 2 | 5 | Portal shell, `DevControlsPanel` `31337` lock, System Status, no-hardcoded static guard |
| `@paperguard/integration-tests` | 4 | 5 | Cross-service storage isolation, Phase 3 real-chain ceremony, Phase 5 replacement threshold, 15-attack matrix |
| **Total (Unit & Integration)** | **24 files / suites** | **57 passing** | Plus Playwright browser suites (`portal.spec.ts`, `phase4-flow.spec.ts`, `phase5-flow.spec.ts`, `full-operator-flow.spec.ts`) |

---

## 3. Smart Contract Coverage (`pnpm --filter @paperguard/contracts coverage`)

| Contract | Statements | Branches | Functions | Lines |
|---|---:|---:|---:|---:|
| `AuditLog.sol` | 100.00% | 90.00% | 100.00% | 100.00% |
| `CustodyRegistry.sol` | 89.29% | 51.32% | 93.33% | 90.41% |
| `ExamRegistry.sol` | 100.00% | 68.75% | 100.00% | 89.80% |
| `ExamRelease.sol` | 100.00% | 75.00% | 100.00% | 91.55% |
| `MerkleVerifier.sol` | 100.00% | 100.00% | 100.00% | 100.00% |
| **All Files** | **96.47%** | **65.85%** | **97.37%** | **91.05%** |

---

## 4. Smart Contract Gas Table (`REPORT_GAS=true`, [`docs/gas-report.txt`](./gas-report.txt))

Solidity `0.8.24` (`Optim: true`, `Runs: 200`, `Block: 60,000,000 gas`):

| Contract | Method / Deployment | Min Gas | Max Gas | Avg Gas | Calls / % Limit |
|---|---|---:|---:|---:|---:|
| `AuditLog` | `anchorBatch` | 38,951 | 73,175 | **55,384** | 25 calls |
| `CustodyRegistry` | `registerCustodian` | 131,740 | 148,852 | **135,168** | 30 calls |
| `CustodyRegistry` | `registerCentre` | 118,263 | 118,287 | **118,278** | 18 calls |
| `CustodyRegistry` | `depositStake` | 38,042 | 72,242 | **60,346** | 46 calls |
| `CustodyRegistry` | `withdrawStake` | 47,473 | 64,573 | **55,246** | 11 calls |
| `CustodyRegistry` | `claimSlashedFunds` | - | - | **32,437** | 1 call |
| `CustodyRegistry` | `rotateCustodianKey` | - | - | **30,549** | 1 call |
| `ExamRegistry` | `createExam` | 106,185 | 106,197 | **106,188** | 7 calls |
| `ExamRegistry` | `commitCodewordRoot` | - | - | **53,635** | 7 calls |
| `ExamRegistry` | `setExamCommitments` | 39,225 | 73,425 | **65,824** | 9 calls |
| `ExamRegistry` | `lockExam` | 46,617 | 63,729 | **61,278** | 7 calls |
| `ExamRegistry` | `openReleaseWindow` | 30,681 | 30,693 | **30,685** | 3 calls |
| `ExamRegistry` | `startExam` | - | - | **33,143** | 1 call |
| `ExamRegistry` | `closeExam` | 37,638 | 42,927 | **39,164** | 4 calls |
| `ExamRegistry` | `publishPostExamVerification` | 58,856 | 78,744 | **68,800** | 2 calls |
| `ExamRegistry` | `markAudited` | - | - | **30,850** | 1 call |
| `ExamRelease` | `approveRelease` | 82,950 | 100,062 | **90,522** | 9 calls |
| `ExamRelease` | `recordDelivery` | 86,198 | 103,310 | **92,896** | 23 calls |
| `ExamRelease` | `slashNonDelivery` | 104,452 | 138,713 | **119,120** | 14 calls |
| `ExamRelease` | `voteEmergencyAbort` | 82,657 | 99,769 | **91,992** | 10 calls |
| `AuditLog` | *(Deployment)* | - | - | **556,806** | 0.9% |
| `CustodyRegistry` | *(Deployment)* | - | - | **1,479,274** | 2.5% |
| `ExamRegistry` | *(Deployment)* | - | - | **1,707,380** | 2.8% |
| `ExamRelease` | *(Deployment)* | - | - | **1,569,575** | 2.6% |
| `MerkleVerifier` | *(Deployment)* | - | - | **232,658** | 0.4% |
