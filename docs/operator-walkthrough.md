# PaperGuard Operator Walkthrough (Exam `202601`, Locked -> Audited)

This walkthrough starts immediately after `pnpm start` is running (all 19 services green) and **Exam `202601`** has been created and **Locked** via the Board Exam Wizard.

> **Credentials & Passphrases:** `scripts/dev-all.mjs` generates fresh ephemeral passphrases per run and prints them in the `pnpm start` terminal banner:
> - **Board Admin**: `BOARD_PASSPHRASE` (`pg-board-<hex>`)
> - **Custodians 1–5**: `CUSTODIAN_1_PASSPHRASE` … `CUSTODIAN_5_PASSPHRASE` (`pg-cust-<n>-<hex>`)
> - **Centres 1–3 (idx 0–2)**: `CENTRE_0_PASSPHRASE` … `CENTRE_2_PASSPHRASE` (`pg-centre-<n>-<hex>`) + Console Tokens
> - **Auditor (Staff)**: `username=auditor.lead`, `password=AuditStaff#2026!`, `TOTP Secret` + live 6-digit `now=<code >`
> - **Print Op (Staff)**: `username=print.ops`, `password=PrintOps#2026!`, `TOTP Secret` + live 6-digit `now=<code>`
> - **Pre-Seeded Seats (`202601`)**: `SEAT-001` (`ADM-202601-1001`, Centre 0 `:4021`) through `SEAT-012` (`ADM-202601-1012`)

---

## Recommended Step 3 Timing Defaults (~30-Minute Walkthrough)

When creating a new exam in **Exam Setup & Lock** (`/exams/setup`, Step 3):
- **`windowDelaySec`**: `60` (1 minute; or use **Jump to Window** in Dev Controls)
- **`windowDurationSec`**: `1800` (30 minutes — ample time for 3 custodians + 2 centres)
- **`examDelaySec`**: `60`
- **`examDurationSec`**: `1800` (30 minutes)

---

## What Happens If the Release Window Closes Before You Finish?

1. **Approvals revert**: `ExamRelease.approveRelease(examId)` reverts with `ReleaseWindowClosed` once `block.timestamp > releaseWindowEnd`.
2. **Slashing becomes callable**: After `releaseWindowEnd`, `ExamRelease.slashNonDelivery(examId, custodian)` can slash any custodian who approved without delivering all `centreCount` shares, or never approved inside the window (`SLASH_PENALTY`).
3. **Can you recover the same `examId`?**: **No.** On-chain `releaseWindowStart` and `releaseWindowEnd` are immutable, and Hardhat chain time cannot be rewound.
4. **Does `Reset` create a fresh exam?**: **Yes** (on `chainId 31337` only). Clicking **Reset** in **Dev Controls** (`POST /dev/reset`) restores the clean Hardhat snapshot and re-seeds `202601` in `Draft`/clean state. Alternatively, create a new `examId` (e.g., `202602`) in `/exams/setup`.

---

## Numbered Click Path (From `Locked` Exam `202601`)

### 1. Verify System Health
- **URL / Sidebar**: `http://127.0.0.1:5173/system` (**System Status**)
- **Role**: Any (`Board Admin`)
- **Action**: Confirm all 19 rows show `healthy` (`200`).
- **Expected**: Green `healthy` badges and port list (`4000–4005`, `4011–4015`, `4021–4023`, `5173–5175`, `5433`, `6380`, `8545`).
- **Common failure**: A service shows `unreachable` -> check `logs/<service>.log` in the System Status log drawer.

### 2. Negative Check: Custodian Approval BEFORE Window Opens
- **URL / Sidebar**: `http://127.0.0.1:5173/custody/approvals` (**Custodian Console**)
- **Role**: `Custodian` (select **Custodian 1**)
- **Credentials**: Custodian 1 passphrase from `pnpm start` banner.
- **Action**: Unlock Custodian 1 keystore, then hold **Approve & send my key piece**.
- **Expected On-Screen / TX**: Reverts cleanly with `InvalidExamState` (because exam is still `Locked`, not `WindowOpen`).

### 3. Advance Chain Time & Open Release Window
- **URL / Sidebar**: `http://127.0.0.1:5173/` (**Mission Control**)
- **Role**: `Board Admin`
- **Action**: In **Dev Controls (`31337`)**, click **Jump to Window** (or **Skip time +60s**), then click **Open Release Window** in Lifecycle Controls.
- **Expected On-Screen / TX**: `ExamRegistry.openReleaseWindow(202601)` succeeds; **Next Step** panel updates to `State: WindowOpen` -> `Collect Custodian Approvals (0/3)`.
- **Common failure**: `ReleaseWindowNotStarted` -> click **Jump to Window** first so `block.timestamp >= releaseWindowStart`.

### 4. Three Custodians Approve & Deliver (Separate Browser Profiles)
- **URL / Sidebar**: `http://127.0.0.1:5173/custody/approvals` (**Custodian Console**)
- **Roles**: Open 3 separate browser profiles/incognito windows for **Custodian 1**, **Custodian 2**, and **Custodian 3**.
- **Credentials**: Each custodian's passphrase from `pnpm start` banner.
- **Action**: Unlock each keystore, then hold **Approve & send my key piece**.
- **Expected On-Screen / TX**:
  - Custodian 1 & 2: `ExamRelease.approveRelease` succeeds (`1/3`, `2/3`).
  - Custodian 3: `ExamRelease.approveRelease` reaches threshold (`3/3`), transitions exam to `Released`, and each custodian node posts ECIES-encrypted shares to Relay + records `ExamRelease.recordDelivery` on-chain for Centres 0, 1, 2.
- **Common failure**: `ReleaseWindowClosed` -> window expired; use **Reset** in Dev Controls.

### 5. Centre 1 & Centre 2 Key Slots and RAM Rebuild
- **URL / Sidebar**: `http://127.0.0.1:5173/centre/vault` (**Centre Console**)
- **Role**: `Centre Admin` (switch between **Centre 1 (idx 0)** and **Centre 2 (idx 1)**)
- **Credentials**: `CENTRE_0_PASSPHRASE` / `CENTRE_1_PASSPHRASE` (or Console Token) from `pnpm start` banner.
- **Action**: Unlock the centre vault and click **Rebuild Key in Memory**.
- **Expected On-Screen**: `3 of 3 received` counter, green verified ticks on 3 custodian slots, `Unlocked` state, and SHA-256 + Merkle verification badges.

### 6. Start Exam
- **URL / Sidebar**: `http://127.0.0.1:5173/` (**Mission Control**)
- **Role**: `Board Admin`
- **Action**: In **Dev Controls**, advance time to `scheduledStart` if needed, then click **Start Exam** in Lifecycle Controls.
- **Expected On-Screen / TX**: `ExamRegistry.startExam(202601)` succeeds; **Next Step** panel shows `State: Running`.

### 7. Candidate CBT Login & Exam Submission
- **URL**: `http://127.0.0.1:5174` (or `http://127.0.0.1:4021/exam-client/`)
- **Role**: `Candidate`
- **Credentials**: `Seat ID`: `SEAT-001`, `Admit Code`: `ADM-202601-1001` (from `pnpm start` banner).
- **Action**: Log in, read instructions, answer questions, click **Submit Exam** and confirm.
- **Expected On-Screen / TX**: Faint repeating `SEAT-001` watermark overlay; answers auto-scored; session events hashed and batched to `AuditLog.anchorBatch`.

### 8. Print Station: Unseal, Generate PDFs, Anchor Job Log & Attendance Reconciliation
- **URL**: `http://127.0.0.1:5175` (**Print Station**)
- **Role**: `Print Operator`
- **Credentials**: `username=print.ops`, `password=PrintOps#2026!`, and live 6-digit **TOTP** code from the `pnpm start` banner (`Print Op (Staff): ... (now=XXXXXX)`).
  - *Note*: If the 30-second TOTP window rolls over, generate a fresh code or use the `now=` value printed at startup if still within the window.
- **Action**:
  1. *(Optional)* Click **Simulate Air-Gap (Offline Print)** to toggle UI air-gap simulation.
  2. Click **Unseal Paper in Memory**, select seats (`SEAT-001`..`SEAT-012`), and click **Generate Per-Seat PDFs**.
  3. Click **Anchor Print Job Log** on-chain (`AuditLog.anchorBatch`).
  4. Enter **Present Count** in **Attendance Reconciliation** and click **Reconcile**.
- **Expected**: Distinct per-seat `pdf-lib` PDFs with layout/spacing marks, on-chain job-log TX, and mismatch flag if `printed != present`.

### 9. Simulate a Leak (Dev Controls `31337`)
- **URL / Sidebar**: `http://127.0.0.1:5173/` (**Mission Control**)
- **Role**: `Board Admin`
- **Action**: In **Dev Controls**, pick Centre `0`, Seat `SEAT-001`, and click **Simulate a leak**.
- **Expected**: Downloads a real `.txt` extracted from the in-memory watermarked variant (no disk secret written).

### 10. Close Exam, Trace Leak in Forensics Lab & Verify AuditLog
- **URL / Sidebar**:
  1. `http://127.0.0.1:5173/` -> **Close Exam** (`ExamRegistry.closeExam`).
  2. `http://127.0.0.1:5173/forensics` (**Forensics Lab**) -> Log in as `auditor.lead` / `AuditStaff#2026!` + TOTP -> Upload the simulated `.txt` leak -> click **Run Forensic Trace**.
  3. `http://127.0.0.1:5173/explorer` (**Chain Explorer**) -> Click **Verify AuditLog** (`AuditLog` accumulator check).
- **Expected**: Forensics identifies the leaking centre/seat with confidence score and Merkle proof verification; Chain Explorer confirms `AuditLog` accumulator matches indexed batches.

### 11. Public Verification
- **URL / Sidebar**: `http://127.0.0.1:5173/public` (**Public Verification**)
- **Role**: `Public`
- **Action**: Inspect exam `202601` public hashes, Merkle roots, and post-exam verification status.

---

## Terminal Usage Inventory

- **Required terminal command**: `pnpm start` (one-time startup to launch all 19 services + print ephemeral passphrases and TOTP secrets).
- **Zero terminal commands required** for any operational step once `pnpm start` is running.
