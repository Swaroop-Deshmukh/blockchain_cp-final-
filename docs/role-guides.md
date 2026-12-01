# PaperGuard Operator & User Role Guides

Guides for all 7 product roles in PaperGuard (`Board admin`, `Custodian`, `Centre admin`, `Candidate`, `Print operator`, `Auditor`, `Public`).

---

## 1. Board Admin (`/`, `/exams/setup`, `/admin`)
- **Purpose**: Manage centres, onboard candidates via CSV, prepare & lock encrypted exam bundles, open release windows, start/close exams, and trigger slashing after window expiry.
- **Workflow**:
  1. Authenticate in `/admin` using Board Keystore SIWE or Staff Password + TOTP.
  2. Import candidate roster CSV (`seatId,centreIndex,candidateName,email`), inspect any flagged conflicts or row validation errors, mark gate attendance (`Present`/`Absent`), and generate QR/PDF admit cards.
  3. Open `/exams/setup` to upload/validate `ExamPaper` JSON, review registered custodians (`5`) and centres (`3`), click **Encrypt, Split & Lock On-Chain**, and save the generated TX hashes & Merkle roots receipt.
  4. At release window start, click **Open Window** in the Exam Directory; once exam start/end chain times arrive, trigger **Start Exam** and **Close Exam**.

## 2. Custodian (`/custody/approvals?custodian=1..5`)
- **Purpose**: Independently safeguard one Feldman share of each `K(c,s)` key inside an isolated scrypt keystore and approve release only inside the authorized time window.
- **Workflow**:
  1. Select Custodian `#1–#5` and unlock your scrypt keystore passphrase (`CUSTODIAN_<N>_PASSPHRASE`) to establish a SIWE session.
  2. Monitor the RPC countdown to Release Window Open. Clicking **Approve & send my key piece** early surfaces real smart-contract reverts (`TooEarly`).
  3. Inside the release window, hold **Approve & send my key piece**. At approval `#3 of 5`, `ExamRegistry` advances to `Released` and ECIES-encrypted shares are delivered to all 3 centres with delivery hashes anchored on `ExamRelease`. (If custodians 1–2 approved earlier before #3 hit `Released`, click **Deliver Key Pieces to Centres** once `Released`.)
  4. Review live **Stake & Slash Status** and **Custodian Transaction Log**; if an emergency compromise occurs, hold **Cast Emergency Abort Vote** (`4 of 5` required).

## 3. Centre Admin (`/centre/vault?centre=0..2`)
- **Purpose**: Verify incoming custodian envelopes, rebuild `K(c,s)` strictly in centre RAM, verify Merkle roots, and monitor CBT/Print availability or replacement terminal recovery.
- **Workflow**:
  1. Monitor the 5 custodian key slots (`Verified` green vs tampered/spoofed `Rejected` red).
  2. Once `"3 of 3 received"` is reached and exam is `Released`/`Running`, click **Assemble & Verify in RAM** to reconstruct `K(c,s)`, unlock sections in RAM only, and verify `Commitment Merkle`, `Variant Merkle`, and `Paper SHA-256`.
  3. Optionally unlock the Centre Console (`CENTRE_<N>_PASSPHRASE` or `CENTRE_<N>_CONSOLE_TOKEN`) for read-only verification of assembled sections in memory.
  4. If a terminal fails mid-exam, launch a replacement centre node (new X25519 key registered via `updateCentreKey`); the replacement node enforces the same `>= 3` custodian redelivery threshold before unlocking.

## 4. Candidate (`http://127.0.0.1:4021/exam-client/` or `:5174`)
- **Purpose**: Complete timed CBT assessments from memory-decrypted papers without client-side downloads.
- **Workflow**:
  1. Enter `Exam ID`, `Seat ID`, and `Admit Code`.
  2. Review exam instructions (acknowledging browser context-menu/copy locks are deterrence only) and start the exam.
  3. Navigate sections and question palette (`unseen`, `visited`, `answered`, `flagged`), mark items for review, clear responses, and refresh safely if disconnected (session state resumes from Centre RAM).
  4. Submit via the confirmation dialog to receive your auto-scored summary and anchored session `AuditLog` transaction hash.

## 5. Print Operator (`http://127.0.0.1:5175`)
- **Purpose**: Generate watermarked physical booklets offline at exam time, reconcile printed booklets against attendance, and anchor print audit logs on-chain.
- **Workflow**:
  1. Optionally sign in with Staff credentials (`print.ops` / password / TOTP) to sync Centre attendance counts.
  2. Enter `Exam ID` and Centre passphrase/token to **Unseal to RAM**.
  3. Toggle **Switch to Offline Mode** for air-gapped booklet generation (`pdf-lib`, one PDF per seat with deterministic layout/spacing + order/option marks and SHA-256 hash). *Note*: layout/spacing marks are written into the booklet, **but are not machine-readable by the automated tracer**, and offline tracing operates only on text copies (no camera/photo OCR).
  4. Inspect **Printed vs Present Reconciliation** for red mismatch flags, reprint spoilt booklets (logged with copy increments), reconnect network to **Anchor Job Log Batch On-Chain**, or click **Cancel on On-Chain Abort** to purge RAM on exam abort.

## 6. Auditor (`/audit/forensics` & `/explorer` & `trace-report` CLI)
- **Purpose**: Conduct post-exam forensic tracing, prove codeword attribution against immutable on-chain roots, verify `AuditLog` hash chains, and finalize `Audited` status (on local test chain `31337`).
- **Workflow**:
  1. Wait until exam reaches `Closed` (`block.timestamp >= endTime`).
  2. Upload leaked text (`.txt`) or selectable-text `.pdf` in `/audit/forensics` (images are rejected honestly because OCR is **not supported**, and tracing works on text copies only), optionally specify an accused `Seat ID`, and run **Run Post-Exam Forensic Trace**.
  3. Inspect ranked suspect `SCORE` metrics (never calibrated "confidence"), the layer `<Heatmap />`, and the `MERKLE PROOF VERIFIED ON-CHAIN` badge; export JSON or PDF reports via UI or `pnpm --filter @paperguard/forensics trace-report --exam <id> --input <file> --seat <seat> --out-json out.json --out-pdf out.pdf`.
  4. Test anti-framing verification with forged claims, hold **Hold to Mark Exam Audited**, and verify session + print rolling accumulators under `/explorer` (`Verify Audit Chain`).

## 7. Public (`/public/status`) & System Status (`/system`)
- **Purpose**: Independent zero-trust public verification of exam integrity and live telemetry across all 18 local processes.
- **Workflow**: Visit `/public/status` (no credentials required) to verify exam lifecycle states, custodian approval/abort tallies, official timestamps, paper SHA-256 commitments, and pre-distribution codeword Merkle roots. Visit `/system` to inspect per-service ports, health status, versions, and trailing log lines.
