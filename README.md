# PaperGuard

**PaperGuard** is a **leak-resistant and leak-traceable** examination custody and forensics platform for both online (CBT) and offline (print) exams.

## Honest Scope & Capabilities

- **Local Test Chain**: Runs on a local Hardhat EVM node (`chainId 31337`), not a live public mainnet/testnet.
- **No Image / Camera OCR**: Image uploads (`.png`, `.jpg`, etc.) are rejected in the UI, API, and CLI (`ocrSupported: false`). Offline tracing operates **only on text copies** (`.txt` leaks or selectable-text `.pdf` documents).
- **Print Layout & Spacing Marks**: Deterministic per-seat margins, stem spacing, and option offsets are **written** into generated booklets via `pdf-lib`, **but are not machine-readable by the automated tracer in this build**.
- **Equal Difficulty Preserved**: Content-level watermark substitutions are restricted by `ExamPaperSchema` strictly to non-numeric entity/material/unit tokens; changing any answer-affecting number or flipping `correctOptionId` is rejected.

---

## Run It (Windows 11 / Node 22)

### Prerequisites

1. **Windows 11**, **Node.js `22.x`**, **pnpm `12.x`** (`corepack enable`), **Git**, and **Docker Desktop** (running with Linux containers enabled).
2. All 18 PaperGuard ports must be free before starting (`5433`, `6380`, `8545`, `4000–4004`, `4011–4015`, `4021–4023`, `5173–5175`). Note Docker Postgres uses `5433` and Docker Redis uses `6380` by default to avoid colliding with local database services on `5432`/`6379`.

### Exact First-Run Commands (PowerShell)

Works identically from standard paths or paths with parentheses such as `C:\MY_DATA\blockchain_cp(final)`:

```powershell
git clone <repo-url> paperguard
cd paperguard
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

When `pnpm start` finishes bootstrapping (`chain`, contract deployment, Docker Postgres & Redis, relay, board node, 5 custodian nodes, 3 centre nodes, API, indexer, forensics, and the 3 web apps):

- It prints the full **URLs & Test Logins table** (Board Admin, Custodians 1–5 keystore passphrases, Centres 0–2 console passphrases & tokens, Auditor & Print Operator credentials + TOTP secret/code, and pre-seeded Candidate Exam `#202601` seats `SEAT-001`..`SEAT-012`).
- Open the Operations Portal at **`http://127.0.0.1:5173`** and follow the one-page [Operator Guide](docs/operator-guide.md).
- All per-service logs are saved to `logs/<service>.log` (and visible inside **System Status** at `http://127.0.0.1:5173/system`).
- Press **`Ctrl+C`** in the terminal to stop all spawned node/Vite processes and Docker containers cleanly.

If a port is already occupied or Docker fails to start, see [docs/troubleshooting.md](docs/troubleshooting.md).

---

## Key Documentation

- **One-Page UI Walkthrough**: [docs/operator-guide.md](docs/operator-guide.md)
- **Troubleshooting (Ports, Docker, Parenthesis Paths)**: [docs/troubleshooting.md](docs/troubleshooting.md)
- **Architecture & Isolation**: [docs/architecture.md](docs/architecture.md)
- **Smart Contracts**: [docs/contracts.md](docs/contracts.md)
- **Security Design & Residual Risks**: [docs/security-design.md](docs/security-design.md)
- **Threat Model**: [docs/threat-model.md](docs/threat-model.md)
- **Tracing Evaluation (13,000 Trials)**: [docs/tracing-evaluation.md](docs/tracing-evaluation.md)
- **Attack Simulations (`15 / 15 PASS`)**: [docs/attack-results.md](docs/attack-results.md)
- **Benchmarks (Gas, 5.21 MB Crypto, API Latency)**: [docs/benchmarks.md](docs/benchmarks.md)
- **Engineering Report**: [docs/report.md](docs/report.md) & [docs/report.pdf](docs/report.pdf)
- **Gap Check & Test/Gas Proof**: [docs/gap-check.md](docs/gap-check.md)
