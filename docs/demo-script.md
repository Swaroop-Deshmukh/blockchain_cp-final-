# PaperGuard 10-Minute Live Demo Script

**Security Positioning**: PaperGuard is a **leak-resistant and leak-traceable** exam platform (never claimed "leak-proof").

---

## Pre-Demo Setup (30 seconds before presenting)

1. Ensure Docker Desktop is running and boot the complete local system (`chainId 31337`):
   ```powershell
   pnpm start
   ```
   *(All operator clicks and screen expectations are also summarized in the one-page [`docs/operator-guide.md`](./operator-guide.md).)*
2. Open 3 clean browser windows side-by-side:
   - **Portal (`http://127.0.0.1:5173`)** — Board, Custodian, Centre, Admin, Forensics, Explorer, Public
   - **Candidate CBT (`http://127.0.0.1:4021/exam-client/`)** — served directly from Centre Node #1
   - **Print Station (`http://127.0.0.1:5175`)** — Offline-capable PDF printer workstation

---

## Minute-by-Minute Walkthrough (0:00 – 10:00)

### 0:00 – 1:15 · Mission Control & Threat Framing (`/`)
- Point out the top-bar live Hardhat RPC `ChainBadge` (`#block · time (31337)`), lifecycle stepper (`Draft → Audited`), and **Dev Controls (`chainId 31337` only)** bar.
- Highlight the **Centre Nodes Live Health** cards (`GET /health` on `:4021..4023`) and **Real Chain Event Feed** backed by Postgres + WebSocket.
- State the core promise honestly: **No plaintext or AES keys ever touch the blockchain, Postgres API, Relay plaintext store, or logs**; we resist pre-exam leaks and trace post-release leaks back to source.

### 1:15 – 2:45 · Board Exam Wizard & Cryptographic Preparation (`/exams/setup`)
1. Click **Exam Setup & Lock**.
2. Enter Exam ID `202699`, advance to **Paper Upload**, click **Download Sample**, upload sample JSON and show live Zod schema validation.
3. Click through **Sections & Timing**, **Centres**, **Custodians (`t=3` of `5`)**, and click **Encrypt, Split & Lock On-Chain**.
4. Point to the **Securing Paper Checklist** ticking strictly from live SSE events (`board-node` generating CSPRNG `K(c,s)`, watermarking variants, AES-256-GCM sealing, BN254 Feldman splitting, X25519 ECIES wrapping, committing immutable `codewordMerkleRoot`, saving encrypted tracing reference, zeroising RAM) and ending with 4 real Hardhat TX hashes.

### 2:45 – 4:00 · Board Admin CSV Import, Conflicts & QR Admit Cards (`/admin`)
1. Navigate to **Admin & Candidates**, enter `BOARD_PASSPHRASE` to authenticate via Board SIWE.
2. Open **Candidate CSV Import**, click **Download Sample CSV**, paste a duplicate seat conflict + blank row, and click **Import & Validate Candidates**.
3. Show **Conflicts Flagged** & **Validation Error Report**, copy generated admit code for `C00-S01`, switch to **Seat Allocation & Attendance**, mark `C00-S01` **Present**, and click **QR** to preview the HMAC-signed QR admit card & PDF download.

### 4:00 – 5:30 · Multi-Custodian Threshold Ceremony & Real Reverts (`/custody/approvals` & `/centre/vault`)
1. Open Custodian 1 (`/custody/approvals?custodian=1`), enter `CUSTODIAN_1_PASSPHRASE` (unlock scrypt keystore + SIWE).
2. Hold **"Approve & send my key piece"** BEFORE window opens -> point to real decoded EVM revert alert (`TooEarly`).
3. Use Dev Controls **Jump to Window**, then open the window in **Exam Directory** (`Open Window`).
4. Approve & send key pieces from **Custodians 1, 2, and 3** (`3 of 5` threshold transitions contract to `Released`).
5. Open **Centre Console (`/centre/vault?centre=0`)**: show `"3 of 3 received"`, click **Assemble & Verify in RAM** -> watch the Framer Motion unlock animation, green verified custodian slots, `Commitment Merkle: VERIFIED`, and `Variant Merkle: VERIFIED`.
6. Advance past exam `startTime` via Dev Controls (`Skip +60s` or Exam Directory `Start Exam`).

### 5:30 – 7:00 · Online Candidate CBT (`http://127.0.0.1:4021/exam-client/`)
1. Log in as Seat `C00-S01` with its admit code.
2. Point out the explicit **Browser Deterrence Notice** on Instructions, click **Start Exam**.
3. Show the repeating **faint SVG `C00-S01` watermark overlay**, select answers in Section 1 & Section 2, toggle **Mark for Review**, **reload the browser tab** to prove stateful resume from Centre RAM, then submit via the Dialog to show **Auto-Score + On-Chain `AuditLog` (`LOG_TYPE_SESSION=0`) TX hash**.

### 7:00 – 8:15 · Offline Print Station (`http://127.0.0.1:5175`)
1. Authenticate Staff (`print.ops` / `PrintOps#2026!` / TOTP) and unseal Centre 0 paper into Print Station RAM.
2. Toggle **Offline Air-Gap Mode**, click **Generate Per-Seat PDFs** (`pdf-lib` per-seat booklets with layout/spacing + order/option marks), click **Reprint** on `C00-S01`, and highlight the **Printed vs Present Mismatch Flag** (`C00-S02` printed while still `registered`).
3. Reconnect network and click **Anchor Job Log Batch On-Chain** (`AuditLog`, `LOG_TYPE_PRINT=1`). Point out the honest disclosure: legitimate holders can photograph printouts, which remain watermark-traceable.

### 8:15 – 9:30 · Post-Exam Forensics Lab & Anti-Framing Proof (`/audit/forensics`)
1. Advance chain time past `endTime` and click **Close Exam**.
2. Open **Forensics Lab (`/audit/forensics`)**: test uploading a `.png` to demonstrate honest **no-OCR rejection**.
3. Paste/upload leaked text from a Centre (even with zero-width characters stripped), enter accused seat `C00-S01`, and click **Run Post-Exam Forensic Trace**.
4. Show uncalibrated **SCORE** ranking (never "confidence"), `<Heatmap />`, and **`MERKLE PROOF VERIFIED ON-CHAIN`**.
5. Modify the digest inside **Anti-Framing Codeword Claim Verifier** to a forged `0xabab...` hash and click **Verify** -> **`REJECTED`**, proving neither Board nor Auditor can frame an innocent seat after distribution.
6. Hold **"Hold to Mark Exam Audited"** to finalize `Audited` state.

### 9:30 – 10:00 · Chain Explorer Audit Verify & Public Transparency (`/explorer` & `/public/status`)
1. Open **Chain Explorer (`/explorer`)**, click **Verify Audit Chain** -> **`VERIFIED AGAINST ON-CHAIN ACCUMULATOR`** matching Postgres batches against `AuditLog.accumulators`.
2. Open **Public Verification (`/public/status`)** -> show unauthenticated lifecycle state, approvals, timestamps, and roots with **zero secret keys, zero plaintext, zero candidate PII, and zero custodian identities**.
