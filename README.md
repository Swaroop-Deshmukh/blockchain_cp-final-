# PaperGuard — Blockchain Exam Paper Protection

PaperGuard stops exam papers from leaking early, and traces them if they leak anyway. It is built for offline (printed) exams and also supports computer-based tests.

**Three locks open a paper — all three are needed:**

1. **The board declares release:** 3 of 5 independent custodians approve.
2. **The release time arrives:** a public time key that nobody can produce early.
3. **The Opening Committee is present at the centre:** the Board Observer plus 2 staff, each with their own key file.

If a copy still leaks, invisible watermarks trace it to the centre or seat. The blockchain records _when_ it leaked, the responsible centre loses its security deposit, and the anonymous reporter is rewarded.

![Centre Command](docs/screenshots/ui-centre-command-open.png)

## Quick start

Requirements: **Node 22**, **pnpm** (`corepack enable`), **Docker Desktop** (running).

```powershell
git clone https://github.com/Swaroop-Deshmukh/blockchain_cp-final-.git paperguard
cd paperguard
pnpm install --frozen-lockfile
pnpm build
pnpm demo:v2            # starts everything; wait for "SYSTEM READY"
```

Open **http://127.0.0.1:5173**. For a ready-made exam to open at the centre, run this in a second terminal:

```powershell
pnpm demo:v2:stage
```

Full instructions and troubleshooting: **[docs/setup.md](docs/setup.md)**.

## Documentation

| Read this                                                                                                 | To learn                                                                  |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [docs/setup.md](docs/setup.md)                                                                            | How to install and run it on your laptop                                  |
| [docs/architecture.md](docs/architecture.md)                                                              | Who does what, how an exam flows, components, contracts, where data lives |
| [docs/demo.md](docs/demo.md)                                                                              | A 12-minute live demo, step by step                                       |
| [docs/design-v2-doublelock-bounty.md](docs/design-v2-doublelock-bounty.md)                                | Why it is designed this way                                               |
| [docs/security-design.md](docs/security-design.md) · [docs/threat-model.md](docs/threat-model.md)         | Security controls and adversaries                                         |
| [docs/attack-results.md](docs/attack-results.md) · [docs/attack-results-v2.md](docs/attack-results-v2.md) | 27 attack simulations, all passing                                        |

## Honest scope

- Runs on a **local test blockchain** (Hardhat, chainId 31337), not a public network.
- Leak tracing works on **text and text PDFs**; photos (OCR) are not supported yet.
- Nobody can stop a legitimate holder from photographing a paper. PaperGuard makes such leaks **traceable** instead.

## Tech

Solidity 0.8.24 · Hardhat · TypeScript · Node 22 · React 19 + Vite · three.js · Fastify · Postgres · Redis · Docker. Cryptography: AES-256-GCM, X25519, BN254 threshold ElGamal with DLEQ proofs, distributed key generation, BLS12-381 time-lock (drand-compatible), Feldman VSS, Merkle trees.
