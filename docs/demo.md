# PaperGuard v2 — Live Demo Script (≈12 minutes)

**The story you are telling:** an exam board seals a paper so that **nobody can open it early**. Five independent officials must agree, a public time lock must expire, and a committee must be physically present at the centre. If it still leaks, the leak is **traced to the seat** and the centre **loses its deposit**, all recorded on a blockchain.

---

## 0. Before the demo (do this 10 minutes early)

**Once on this machine:** Windows 11, Node 22, pnpm, Docker Desktop.

```powershell
cd "C:\MY_DATA\blockchain_cp(final)"
pnpm install
pnpm build
```

**Every time, before presenting:**

1. Start **Docker Desktop** and wait until it says *Engine running*.
2. **Terminal 1** — start the whole system with fixed demo passwords:
   ```powershell
   pnpm demo:v2
   ```
   Wait for the `PAPERGUARD LOCAL SYSTEM READY` banner (about 1 minute). Leave this terminal open.
3. Open **Chrome** at `http://127.0.0.1:5173` and zoom to 90 %.
4. Optional, for a short slot: in **Terminal 2**, prepare a sealed and released exam so you can jump straight to Act 3:
   ```powershell
   pnpm demo:v2:stage
   ```

### Browser windows (each one looks like its own app)

| Window | Open this address |
|---|---|
| **Left — Board** (tab 1) | `http://127.0.0.1:5173/?station=board` |
| **Left — Custodians** (tab 2) | `http://127.0.0.1:5173/custody/approvals?station=custodian` |
| **Right — Centre** | `http://127.0.0.1:5173/centre/opening?station=centre` |

Each window then shows only its own role's pages. `?station=all` brings back the full portal.

### Cheat sheet (keep it open beside you)

| What | Value |
|---|---|
| Exam ID | `202601` |
| Board passphrase | `demo-board-2026` |
| Custodian 1 / 2 / 3 passphrase | `demo-cust1-2026` / `demo-cust2-2026` / `demo-cust3-2026` |
| Centre 1 console passphrase | `demo-centre1-2026` |
| Centre 1 committee key files | `.paperguard-dev-data\committee-keyfiles\centre-0\` |
| Superintendent (#1) PIN | `sup0-2026` |
| Deputy (#2) PIN | `dep0-2026` |
| Board Observer (#3) PIN | `obs0-2026` |
| Invigilator B (#5) PIN | `invb0-2026` |
| Auditor key files | `.paperguard-dev-data\officials\auditor-1.keystore.json`, `auditor-2.keystore.json` |
| Auditor key-file password | `Official#2026!` |

`.paperguard-dev-data` is inside the project folder. In the file picker, paste `C:\MY_DATA\blockchain_cp(final)\.paperguard-dev-data` into the address bar.

---

## Act 1 — Exam Board HQ (1 min)

**Open** `http://127.0.0.1:5173/` (HQ Dashboard, light look).

**Point at:** the sidebar workspaces (Board, Custodians, Centre, Integrity Office, Public), the **Exam pipeline** board, the holographic **Integrity Shield**, **Examination centres** (all ONLINE, 5 ETH deposit each) and the **Chain ledger**.

> **Say:** "This is the exam board's headquarters. Every card on this board is an exam, and every column is a state recorded on the blockchain, so nothing here can be edited by hand. Each centre has paid a security deposit that it loses if a paper leaks from it."

Optional: **System Status** (`/system`) shows 19/19 services healthy.

---

## Act 2 — Seal the paper and declare release (3 min)

> **Short on time?** If you ran `pnpm demo:v2:stage`, skip to Act 3 and just say: "The board sealed the paper and three of five custodians already approved."

1. **Exam Setup & Lock** (`/exams/setup`) → Exam ID `202601` → **Next Step**.
2. **Download Sample Paper (.json)** → paste its contents into the box → *Valid ExamPaper schema* → **Next Step**.
3. On **3. Sections & Timing**, set **Release mode → Double lock**. Point at the line *"Paper opens (time key)"*.
4. **Next Step** ×3 → **Prepare, Encrypt & Lock on Chain** → the checklist ticks through to the **receipt**.

> **Say:** "The board sealed the paper using **only public keys**. It doesn't hold the opening key: that key was created jointly by five custodians in a key ceremony. The paper is locked twice: to the custodians, and to a public time signal that only appears 60 minutes before the exam."

5. Top amber bar (**Dev Controls**, local chain only) → **Jump to Window**. Then the **Exam Directory** tab → **Open Window**.
6. **Custodian Console** (`/custody/approvals`, dark look). For **Custodian 1, 2 and 3**: enter the passphrase → **Unlock & Sign In** → **hold** *Approve & send my key piece*. After custodian 3 the exam turns **Released**. Then on Custodian 1 and 2 click **Deliver Key Pieces to Centres**.

> **Say:** "Three of five independent officials have now declared release. Each sent an encrypted unlock piece that only the centre's *committee* can read. Not the centre computer, and not any single person."

---

## Act 3 — Opening at the examination centre: the highlight (4 min)

**Open** **Centre Command** (`/centre/opening`, the dark control room with the 3D vault).

1. **Exam ID** `202601`, **passphrase** `demo-centre1-2026` → **Unlock console** → **Sync**.
   - **LOCK 01** turns green: *3 of 3 custodian unlock pieces received (hash checked on-chain)*. On the 3D vault, the inner ring's beads light up.

   > **Say:** "The centre has received everything it needs days in advance, and works offline from here. But it still can't open the paper."

2. Click **Fetch time key from beacon**. It is **refused** (*TooEarly*).

   > **Say:** "It's 8:50. The time key doesn't exist yet. Not the custodians, not the board, not us can produce it early. That's lock two."

3. Top bar → **More Dev Tools** → custom seconds `900` → **Skip** (simulates reaching 09:00). Click **Fetch time key from beacon** again → **LOCK 02 Satisfied**, the countdown shows **KEY IN**, and the second ring turns green.

   > **Say:** "The time key can arrive by internet, SMS or a phone call. A fake one fails verification, so any channel is safe."

4. **LOCK 03, Opening Committee.** Show the rule first:
   - **Load key file** for **#1** (`member-1-centre_superintendent.json`) → PIN `sup0-2026`.
   - **Load key file** for **#2** (`member-2-deputy_superintendent.json`) → PIN `dep0-2026`.
   - The panel says **Board Observer required**, and **Open paper** stays disabled.

   > **Say:** "Two senior staff are here, but without the Board Observer — who is appointed by the board, not the centre — the key simply can't be rebuilt."

5. Add **#3 Board Observer** (`member-3-board_observer.json`) → PIN `obs0-2026` → **Open paper**.
   - The vault **opens**: the rings expand and glow green, the paper rises, and the status reads *Paper open — 2 section(s) in RAM. Opened by members 1, 2, 3*.
   - The **Opening record** shows a *PaperOpened tx*.

   > **Say:** "Three locks: the board's release, the clock, and the people in the room. And the blockchain now records exactly which three officials opened it and when."

---

## Act 4 — A leak happens: traced, penalised, rewarded (3 min)

1. **Simulate a leak** (top amber bar) → Exam `202601`, Target Centre `0`, Seat `SEAT-002`, Centre passphrase `demo-centre1-2026` → **Generate Leak From Real Variant** → copy the preview text.

   > **Say:** "Someone photographs or retypes the paper and posts it to WhatsApp."

2. **Report a Leak** (`/leaks/report`, public) → Exam ID `202601` → paste → **Submit report** → the **Report receipt** appears → **Download receipt**.

   > **Say:** "Anyone can report: no wallet, no fee, no name. The report's time is fixed on the blockchain, which proves the leak existed **before the exam started**."

3. **Leak Bounty Board** (`/leaks/board`) → select the report → **Run forensic trace** → *Top suspect: CTR-NORTH-01 (Centre 1)*, plus the seat.
4. **Auditor 1 — attest:** load `auditor-1.keystore.json`, password `Official#2026!`, **Sign**. Do the same for **Auditor 2**. Then **Submit attestation (2/2)**.
   - The red banner reads **ABORT RECOMMENDED · exam 202601: leak from Centre 1**.

   > **Say:** "Two of three independent auditors sign on their own devices; no server holds their keys. One rogue auditor can't accuse anyone, and nobody can accuse a seat that wasn't committed on-chain before the exam."

5. **More Dev Tools** → Skip `260000` (the 72-hour challenge window) → **Finalize**. The centre's deposit is slashed and the reward is assigned.
6. Back on **Report a Leak** → **Claim a reward**: enter the report number, the Report Key from the receipt, and any pay-to address (for example `0x000000000000000000000000000000000000dEaD`) → **Claim** → *Reward paid*.

   > **Say:** "The reward is always smaller than the penalty, so a centre can never profit by leaking and reporting itself. And every buyer of a leaked paper becomes a potential informant."

---

## Act 5 — Public trust (30 s)

**Public Verification** (`/public/status`): the plain-language page for students and parents, showing the three locks and each exam's journey from *Paper sealed* to *Independently audited*.

> **Say:** "Students and parents can check this themselves. It shows no secrets — only proof."

---

## If asked "how do you know it works?"

Run any of these in Terminal 2 (the stack in Terminal 1 can keep running, except for Playwright):

```powershell
pnpm --filter @paperguard/contracts test                                   # 20 smart-contract tests
pnpm --filter @paperguard/crypto test                                      # 29 crypto tests (incl. real drand signature check)
pnpm --filter @paperguard/integration-tests exec vitest run src/v2-doublelock-e2e.test.ts   # 12 attacks, live chain
```

The written results are in `docs/attack-results-v2.md` and `docs/slither-v2.md`.

## Troubleshooting

| Problem | Fix |
|---|---|
| `Required PaperGuard ports are already in use` | A previous run is still alive. Close it with Ctrl+C, or run `docker compose stop`, then start again. |
| Docker error at start | Open Docker Desktop and wait for *Engine running*. |
| *Fetch time key* still says TooEarly after skipping | Skip another `600` seconds; the release time is 60 minutes before the exam start. |
| Want to restart the demo from zero | Ctrl+C in Terminal 1, then `pnpm demo:v2` again. Every start is a fresh chain and database. |
| Pipeline or cards look empty | Wait 3–5 s: pages refresh from the chain automatically. |

To stop everything: **Ctrl+C** in Terminal 1.
