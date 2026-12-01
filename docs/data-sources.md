# PaperGuard Portal Data Sources (Phase 4)

Every metric, state, countdown, hash, approval count, node status, and event rendered in `apps/portal` comes from live blockchain RPC calls, the Postgres/Redis Fastify API (`services/api`), the event indexer (`services/indexer`), or direct isolated HTTP/SSE calls to `board-node`, `custodian-node 1–5`, and `centre-node 0–2`.

No screen contains hardcoded results, constant confidence values, simulated progress timers, or cross-service disk reads.

---

## 1. Global Shell, Top Bar, Notifications & Dev Controls

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Live Block Number, Chain ID, Chain Timestamp | Hardhat JSON-RPC `eth_blockNumber`, `eth_chainId`, `eth_getBlockByNumber` | `packages/ui/src/components/ChainBadge.tsx:63-72` | RPC node (`:8545`) |
| Top-bar Active Exam Selector (`Exam #id · state`) | `GET /exams` + `WS /ws` live invalidation | `apps/portal/src/App.tsx:64-98`, `apps/portal/src/components/PortalShell.tsx:221-240` | `services/api/src/index.ts:273-276`, `services/indexer/src/index.ts:183-231` |
| Lifecycle Stepper (`Draft -> Audited`) | Active `ExamRecord.state` mapped to `LifecycleState` | `apps/portal/src/App.tsx:139`, `apps/portal/src/components/PortalShell.tsx:374-376` | `ExamRegistry` events indexed to `ExamRecord.state` (`services/indexer/src/index.ts:216-231`) |
| Header Notifications Popover | `GET /events?limit=40` (`ChainEvent` table) | `apps/portal/src/App.tsx:70-74`, `apps/portal/src/components/PortalShell.tsx:301-318` | `services/api/src/index.ts:299-306` |
| Dev Controls Guard (`chainId === 31337` only) | `chainStatus.connected && chainStatus.chainId === 31337` | `apps/portal/src/components/DevControlsPanel.tsx:39-42` | `packages/ui/src/components/ChainBadge.tsx:65-69` |
| Dev Skip Time / Jump to Window | JSON-RPC `evm_increaseTime` + `evm_mine` (guarded by `chainId === 31337`) | `apps/portal/src/lib/config.ts:57-67`, `apps/portal/src/components/DevControlsPanel.tsx:44-76` | Hardhat dev RPC (`:8545`) |
| Dev Reset Portal State | Clears local tokens/selections & invalidates React Query cache | `apps/portal/src/App.tsx:118-124`, `apps/portal/src/components/DevControlsPanel.tsx:78-87` | Client React Query / `App.tsx` state |

---

## 2. Mission Control (`/` — `apps/portal/src/pages/OverviewPage.tsx`)

| Displayed Value / Panel | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Active Exam Badge (`Exam #id · state`) | `activeExam` from `GET /exams` | `apps/portal/src/pages/OverviewPage.tsx:164-166` | `services/api/src/index.ts:273-276` |
| Real Countdown Timer (`Countdown`) | Exam schedule (`releaseWindowStart/End`, `startTime/endTime`) vs `chainStatus.blockTimestampSec * 1000` | `apps/portal/src/pages/OverviewPage.tsx:116-119`, `179-186` | `ExamRecord` (`services/indexer/src/index.ts:183-199`) + RPC block timestamp (`ChainBadge.tsx:66-80`) |
| Chain RPC Block StatTile | Live `chainStatus` (`blockNumber`, `chainId`, `blockTimestampSec`) | `apps/portal/src/pages/OverviewPage.tsx:199-212` | `packages/ui/src/components/ChainBadge.tsx:63-80` |
| Custodian Approvals Ring & Abort Count | `activeExam.approvalCount / 3`, `activeExam.abortVoteCount / 4` | `apps/portal/src/pages/OverviewPage.tsx:214-239` | `ExamRelease.ReleaseApproved` & `EmergencyAbortVoteCast` (`services/indexer/src/index.ts:235-244`) |
| Centre Nodes Online Counter (`x / 3`) | Live parallel `GET /health` to `:4021..4023` | `apps/portal/src/pages/OverviewPage.tsx:90-97`, `120`, `241-250` | `services/centre-node/src/index.ts:392-398` |
| Indexed Exams & Codeword Root Tile | `exams.length`, `activeExam.codewordMerkleRoot` | `apps/portal/src/pages/OverviewPage.tsx:252-262` | `ExamRegistry.CodewordRootCommitted` (`services/indexer/src/index.ts:200-204`) |
| Centre Nodes Live Health List | `GET /centres` paired with per-node `GET /health` | `apps/portal/src/pages/OverviewPage.tsx:84-97`, `282-310` | `services/api/src/index.ts:292-297`, `services/centre-node/src/index.ts:392-398` |
| Real Chain Event Feed (`LiveFeed`) | `GET /events?limit=40` + `WS /ws` invalidation | `apps/portal/src/pages/OverviewPage.tsx:99-114`, `320-324` | `services/api/src/index.ts:299-306`, `344-349`, `services/indexer/src/index.ts:96-122` |
| On-Chain Exam Directory Table | `GET /exams` (`DataTable`) | `apps/portal/src/pages/OverviewPage.tsx:346-402` | `services/api/src/index.ts:273-276` |
| RPC / API Error Alert Banners | `!chainStatus.connected`, `examsError`, `eventsQuery.error`, `centresQuery.error` | `apps/portal/src/pages/OverviewPage.tsx:125-157` | RPC fetch failure / API HTTP failure |

---

## 3. Board Operations: Exam Wizard & Registry (`/exams/setup` — `apps/portal/src/pages/ExamSetupPage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| `board-node` Health & Address Badge | `GET http://127.0.0.1:4002/health` | `apps/portal/src/pages/ExamSetupPage.tsx:142-146`, `345-350` | `services/board-node/src/index.ts:443-448` |
| Live Paper Upload & Zod Validation | Browser `ExamPaperSchema.safeParse()` (`@paperguard/watermark/schema`) + server `validateExamPaper()` | `apps/portal/src/pages/ExamSetupPage.tsx:168-190`, `500-516` | `packages/watermark/src/schema.ts:37-118`, `services/board-node/src/index.ts:154-155` |
| Timing Preview (Anchored to Chain Time) | User delays + `chainStatus.blockTimestampSec` | `apps/portal/src/pages/ExamSetupPage.tsx:211-222`, `615-625` | RPC `eth_getBlockByNumber` (`ChainBadge.tsx:66-80`) |
| Registered Centres & Live Health (Step 4) | `GET /centres` + `GET :4021..4023/health` | `apps/portal/src/pages/ExamSetupPage.tsx:132-166`, `630-655` | `services/api/src/index.ts:292-297`, `services/centre-node/src/index.ts:392-398` |
| Registered Custodians & Stake (Step 5) | `GET /custodians` + `GET :4011..4015/health` | `apps/portal/src/pages/ExamSetupPage.tsx:137-157`, `658-688` | `services/api/src/index.ts:285-290`, `services/custodian-node/src/index.ts:363-370` |
| `"Securing Paper"` Checklist | Real SSE `EventSource` `/jobs/:jobId/stream` (with `/jobs/:jobId` poll fallback) emitted per cryptographic & on-chain stage | `apps/portal/src/pages/ExamSetupPage.tsx:245-296`, `733-795` | `services/board-node/src/index.ts:144-439`, `467-545` |
| Final Receipt (`paperHash`, Merkle roots, 4 `txHashes`) | Returned in completed `BoardJobSnapshot.result` | `apps/portal/src/pages/ExamSetupPage.tsx:798-822` | `services/board-node/src/index.ts:343-427` |
| Exam Directory Lifecycle Buttons (`Open Window`, `Start`, `Close`) | `POST /exams/:examId/{open-window,start,close}` on `board-node` | `apps/portal/src/pages/ExamSetupPage.tsx:314-335`, `876-937` | `services/board-node/src/index.ts:547-567` |

---

## 4. Custodian Console (`/custody/approvals` — `apps/portal/src/pages/CustodianConsolePage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Custodian Identity, EVM & X25519 Keys | `GET http://127.0.0.1:401{1..5}/status` | `apps/portal/src/pages/CustodianConsolePage.tsx:62-66`, `258-263` | `services/custodian-node/src/index.ts:413-511` |
| Passphrase Keystore Unlock & SIWE Auth | `POST /auth/siwe/nonce` -> `POST :401k/console/unlock` -> `POST /auth/siwe/verify` | `apps/portal/src/lib/api.ts:319-353`, `apps/portal/src/pages/CustodianConsolePage.tsx:73-97` | `services/custodian-node/src/index.ts:372-405`, `services/api/src/index.ts:161-210` |
| Release Window Countdown | `examStatus.releaseWindowStart/End` vs `chainStatus.blockTimestampSec * 1000` | `apps/portal/src/pages/CustodianConsolePage.tsx:149-159`, `330-334` | `ExamRegistry.getExam()` + RPC timestamp |
| `Approve & send my key piece` (`HoldToConfirmButton`) | `POST :401k/exams/:examId/approve-and-deliver` (real `ExamRelease.approveRelease` + ECIES re-encrypt + `recordDelivery`) | `apps/portal/src/pages/CustodianConsolePage.tsx:110-144`, `360-368` | `services/custodian-node/src/index.ts:116-308`, `537-547` |
| Real Revert Error Banner (`TooEarly`, etc.) | Caught HTTP error decoded by `decodeContractError` | `apps/portal/src/pages/CustodianConsolePage.tsx:137-141`, `219-231` | `packages/contracts-sdk/src/index.ts:198-230` |
| Deliver Pending Key Pieces Action | `POST :401k/exams/:examId/deliver` when `state === 3 && hasApproved` | `apps/portal/src/pages/CustodianConsolePage.tsx:370-384` | `services/custodian-node/src/index.ts:525-534` |
| Emergency Abort Vote | `POST :401k/exams/:examId/abort-vote` (`ExamRelease.voteEmergencyAbort`) | `apps/portal/src/pages/CustodianConsolePage.tsx:386-393` | `services/custodian-node/src/index.ts:272-300`, `550-560` |
| Stake & Slash Panel | On-chain `CustodyRegistry.custodians(addr)` + `ExamRelease.slashedForExam(examId, addr)` via `GET /status` | `apps/portal/src/pages/CustodianConsolePage.tsx:408-431` | `services/custodian-node/src/index.ts:416-508` |
| Delivery Progress per Centre | On-chain `ExamRelease.deliveryHashes(examId, custodian, centreIndex)` | `apps/portal/src/pages/CustodianConsolePage.tsx:448-473` | `services/custodian-node/src/index.ts:461-476` |
| Custodian Transaction Log | `CustodianStorage.getTxLog()` returned by `GET /status` | `apps/portal/src/pages/CustodianConsolePage.tsx:489-523` | `services/custodian-node/src/storage.ts:41-52` |

---

## 5. Centre Console (`/centre/vault` — `apps/portal/src/pages/CentreConsolePage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| `"x of 3 received"` Counter & ProgressRing | `GET http://127.0.0.1:402{1..3}/exams/:examId/slots` (`receivedValidCount`) | `apps/portal/src/pages/CentreConsolePage.tsx:66-71`, `214-219`, `335-342` | `services/centre-node/src/index.ts:310-335`, `467-478` |
| Vault State (`Locked` vs Framer Motion `Unlock` Animation) | `snap.locked` computed from verified sections rebuilt via `feldmanCombineBytes` + `aes256GcmDecrypt` + `StandardMerkleTree.verify` in RAM | `apps/portal/src/pages/CentreConsolePage.tsx:236-288` | `services/centre-node/src/index.ts:340-445` |
| Key Slots Panel (5 Custodian Slots, Arrival Time, Verified / Rejected State) | Real relay mailbox messages decrypted & checked per slot against BN254 Feldman commitments & `CommitmentMerkleTree` | `apps/portal/src/pages/CentreConsolePage.tsx:362-421` | `services/centre-node/src/index.ts:210-330`, `services/relay/src/storage.ts:70-95` |
| Hash & Merkle Verification Badges (`Commitment Merkle`, `Variant Merkle`, `Paper SHA-256`) | `commitmentMerkleVerified`, `variantMerkleVerified`, `paperHashVerified`, roots from `ExamRegistry.getExam()` | `apps/portal/src/pages/CentreConsolePage.tsx:300-325` | `services/centre-node/src/index.ts:390-440` |
| Authenticated RAM Inspection | `POST :402c/console/unlock` -> `GET :402c/console/exams/:examId` | `apps/portal/src/pages/CentreConsolePage.tsx:73-77`, `100-126`, `437-479` | `services/centre-node/src/index.ts:490-544` |

---

## 6. Board Admin — Centres, Candidates & Seats (`/admin` — `apps/portal/src/pages/AdminPage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Board SIWE / Staff Password + TOTP Auth | `POST :4002/console/unlock` -> `POST /auth/siwe/verify` or `POST /auth/staff/login` | `apps/portal/src/pages/AdminPage.tsx:136-175` | `services/api/src/index.ts:161-265`, `services/board-node/src/index.ts:489-515` |
| Registered Centres Directory | `GET /centres` (`CentreRecord` in Postgres) | `apps/portal/src/pages/AdminPage.tsx:104-108` | `services/api/src/index.ts:292-297` |
| Paginated, Filterable, Sortable Seat Roster | `GET /exams/:examId/seats` (`search`, `centreIndex`, `status`, `conflictOnly`, `sortBy`, `sortDir`, `page`) | `apps/portal/src/pages/AdminPage.tsx:109-134` | `services/api/src/index.ts` Phase 5 seats endpoint |
| Candidate CSV Import & Conflict Validation | `POST /exams/:examId/candidates/import` (returns `importedCount`, `conflictCount`, `errors`, `generatedAdmitCodes`) | `apps/portal/src/pages/AdminPage.tsx:180-202` | `services/api/src/index.ts` CSV validator & conflict detector |
| Attendance Marking (`present` / `absent`) | `PATCH /exams/:examId/seats/:seatId/attendance` | `apps/portal/src/pages/AdminPage.tsx:204-219` | `services/api/src/index.ts` attendance handler |
| Admit Card QR Modal & `pdf-lib` PDF | `GET /exams/:examId/seats/:seatId/admit-card?format=json` & binary PDF (`qrcode` + `pdf-lib` + HMAC token) | `apps/portal/src/pages/AdminPage.tsx:221-247` | `services/api/src/index.ts` admit card generator |

---

## 7. Candidate CBT Exam Client (`apps/exam-client` — served by `centre-node` `:4021..4023/exam-client/` & `:5174`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Candidate Login (`seatId + admitCode`) | `POST :402c/cbt/login` (verified via API `CandidateSeat` hash, issued short-lived CBT JWT) | `apps/exam-client/src/App.tsx:255-315` | `services/centre-node/src/index.ts` CBT login handler, `services/api/src/index.ts` |
| RAM-Only Decrypted Paper + Per-Seat Marks | `GET :402c/cbt/paper?examId=...` (`injectSeatMarkIntoSection` adds zero-width payload per seat; `correctOptionId` stripped) | `apps/exam-client/src/App.tsx:100-175` | `services/centre-node/src/index.ts`, `packages/watermark/src/variant.ts:515-544` |
| Exam Countdown Timer | On-chain `endTime` vs `ChainBadge` `blockTimestampSec` | `apps/exam-client/src/App.tsx:380-405` | `ExamRegistry.getExam()` + RPC `:8545` |
| Auto-Save, Flag Review, Section Resume | `POST :402c/cbt/event` persisted in centre RAM session map + restored via `GET /cbt/paper` on refresh | `apps/exam-client/src/App.tsx:200-250` | `services/centre-node/src/index.ts` CBT event store |
| Auto-Scoring & Batched `AuditLog` Anchor | `POST :402c/cbt/submit` scores against RAM per-variant answer key, anchors Merkle root on `AuditLog` (`LOG_TYPE_SESSION=0`), posts summary to API | `apps/exam-client/src/App.tsx:318-360` | `services/centre-node/src/index.ts`, `contracts/contracts/AuditLog.sol:38-55` |

---

## 8. Print Station (`apps/print-station` — `:5175`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| RAM Unseal from Centre Node | `POST :402c/console/unlock` -> `GET :402c/console/exams/:examId` (`sections` + `seatMarks`) | `apps/print-station/src/App.tsx:157-210` | `services/centre-node/src/index.ts` authenticated console |
| Print Operator Auth & Seat List | `POST /auth/staff/login` (password + TOTP) -> `GET /exams/:examId/seats` | `apps/print-station/src/App.tsx:212-260` | `services/api/src/index.ts` |
| Offline Per-Seat `pdf-lib` Generation | In-browser `generateSeatExamPdf()` (deterministic layout/spacing marks + order/option marks + `sha256` hash) | `apps/print-station/src/lib/pdf.ts:1-145` | RAM-only (`apps/print-station/src/App.tsx:265-340`) |
| Printed vs Present Reconciliation | Compares local printed copy count & API `printedAt` against `attendanceStatus` | `apps/print-station/src/App.tsx:380-415`, `895-944` | `services/api/src/index.ts` |
| On-Chain Print Batch Anchor & Abort Cancel | `POST :402c/print/anchor-batch` (`AuditLog.anchorBatch`, `LOG_TYPE_PRINT=1`) & `ExamRegistry.state === Aborted` check | `apps/print-station/src/App.tsx:345-380`, `420-470` | `services/centre-node/src/index.ts`, `contracts/contracts/AuditLog.sol:38-55` |

---

## 9. Auditor Forensics Lab & `trace-report` CLI (`/audit/forensics` — `apps/portal/src/pages/ForensicsPage.tsx`, `services/forensics`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Honest OCR Status Notice & Image Reject | `GET :4003/health` (`ocrSupported: false`) + client/server `image/*` rejection | `apps/portal/src/pages/ForensicsPage.tsx:128-132`, `165-178` | `services/forensics/src/index.ts` health & input validator |
| Post-Exam Tracing Reference Decryption & Trace | `POST :4003/forensics/trace` fetches `POST :4002/exams/:examId/release-tracing` (strictly after `Closed` & `endTime`), decrypts in RAM, parses PDF via `pdfjs-dist`, runs `traceLeak` | `apps/portal/src/pages/ForensicsPage.tsx:180-209` | `services/forensics/src/index.ts`, `services/board-node/src/index.ts:643-680`, `packages/watermark/src/tracer.ts:120-290` |
| Ranked Suspects `SCORE` & Mark-Match `Heatmap` | `report.trace.rankedSuspects` (`score`, `flagged`, `layers`) | `apps/portal/src/pages/ForensicsPage.tsx:41-92`, `430-505` | `packages/watermark/src/tracer.ts` |
| On-Chain Codeword Merkle Verification & Anti-Framing Check | `POST :4003/forensics/verify-claim` checks `verifyCodewordClaimLocally` + `MerkleVerifier.verifyLeaf` against `ExamRegistry.codewordMerkleRoot` | `apps/portal/src/pages/ForensicsPage.tsx:210-234`, `510-615` | `services/forensics/src/index.ts:65-110`, `410-438`, `contracts/contracts/MerkleVerifier.sol:11-17` |
| Mark Exam Audited & JSON/PDF Exports | `POST :4003/forensics/exams/:examId/mark-audited` + `POST :4003/forensics/report-pdf` + CLI `services/forensics/src/cli.ts` | `apps/portal/src/pages/ForensicsPage.tsx:236-252`, `410-430` | `services/forensics/src/index.ts:440-465`, `services/forensics/src/cli.ts` |

---

## 10. Chain Explorer (`/explorer` — `apps/portal/src/pages/ChainExplorerPage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Indexed Contract Events Table & `Timeline` | `GET /events?limit=100` (`ChainEvent` Postgres table) | `apps/portal/src/pages/ChainExplorerPage.tsx:38-42`, `80-95`, `210-265` | `services/api/src/index.ts:299-306`, `services/indexer/src/index.ts` |
| `AuditLog` Rolling Hash Chain `Verify` Button | `GET /audit/:examId/verify` recomputes `solidityPackedKeccak256([prev, root, count, blockTimestamp])` across `AuditBatchRecord` and compares against `AuditLog.accumulators(examId, logType)` | `apps/portal/src/pages/ChainExplorerPage.tsx:58-78`, `120-170` | `services/api/src/index.ts` Phase 5 `/audit/:examId/verify`, `contracts/contracts/AuditLog.sol:22-56` |

---

## 11. Public Status Feed (`/public/status` — `apps/portal/src/pages/PublicStatusPage.tsx`)

| Displayed Value / Control | Live Source | Frontend Location (`file:line`) | Backend / Chain Origin (`file:line`) |
| --- | --- | --- | --- |
| Non-Sensitive Public Lifecycle, Approvals & Commitments | `GET /public/status` (strict projection excluding keys, plaintext, candidates, and custodian identities) | `apps/portal/src/pages/PublicStatusPage.tsx:18-120` | `services/api/src/index.ts` `/public/status` |
