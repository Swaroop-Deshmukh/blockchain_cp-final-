# Setup — run PaperGuard on your laptop

Everything runs locally: a local blockchain (Hardhat, chainId 31337), the services, and the web portal. No cloud account is needed.

## 1. Install the prerequisites (once)

| Tool | Version | Notes |
|---|---|---|
| **Node.js** | 22.x | https://nodejs.org (LTS) |
| **pnpm** | 12.x | After installing Node, run `corepack enable` |
| **Git** | any | https://git-scm.com |
| **Docker Desktop** | any recent | Runs Postgres and Redis. Start it and wait for *Engine running*. |

Tested on Windows 11. macOS and Linux work the same way; use your normal terminal instead of PowerShell.

## 2. Get the code and build it (once)

```powershell
git clone https://github.com/Swaroop-Deshmukh/blockchain_cp-final-.git paperguard
cd paperguard
pnpm install --frozen-lockfile
pnpm build
```

Run `pnpm build` again whenever you pull new code.

## 3. Start the system

Make sure **Docker Desktop is running**, then:

```powershell
pnpm demo:v2
```

After about 1 minute you see **`PAPERGUARD LOCAL SYSTEM READY`**, followed by a table of URLs and login details. Leave this terminal open; **Ctrl+C** stops everything.

> `pnpm demo:v2` uses fixed, easy demo passwords (listed in [demo.md](./demo.md)). `pnpm start` does the same with random passwords, printed in the banner.

Open the portal at **http://127.0.0.1:5173**.

On every start the launcher:
- starts the chain, Postgres and Redis;
- deploys all smart contracts;
- registers 5 custodians and 3 centres;
- runs the custodians' key ceremony;
- forms each centre's Opening Committee;
- seeds 12 candidate seats for exam `202601`.

Every start is a **fresh** chain and database.

## 4. Try it

Follow the 12-minute walkthrough in **[demo.md](./demo.md)**. For a quick start, run this in a second terminal:

```powershell
pnpm demo:v2:stage     # seals exam 202601 and has 3 custodians release it
```

Then open **http://127.0.0.1:5173/centre/opening?station=centre**.

## 5. Ports used

| Port | Service |
|---|---|
| 5173 | Portal (web UI) |
| 5174 / 5175 | Candidate exam app / Print station |
| 8545 | Local blockchain (Hardhat) |
| 4000 | API |
| 4001 | Relay (stores only ciphertext) |
| 4002 | Board node |
| 4003 | Forensics |
| 4004 | Indexer |
| 4005 | Time beacon |
| 4011–4015 | Custodian nodes 1–5 |
| 4021–4023 | Centre nodes 1–3 (also serve the exam app at `/exam-client/`) |
| 5433 / 6380 | Postgres / Redis (Docker) |

## 6. Run the tests

```powershell
pnpm test                                                  # all unit + integration tests (needs Docker)
pnpm --filter @paperguard/contracts test                   # smart contracts (20 tests)
pnpm --filter @paperguard/integration-tests exec vitest run src/v2-doublelock-e2e.test.ts   # v2 attacks on a live chain
pnpm --filter @paperguard/portal exec playwright test      # full browser flows (starts the stack itself)
```

Generated screenshots, transaction hashes and results go to `test-output/`, which git ignores.

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| `Missing compiled artifact …` | Run `pnpm build`. |
| `Required PaperGuard ports are already in use` | An old run is still alive. Close its terminal (Ctrl+C), run `docker compose stop`, then start again. The message names the process holding each port. |
| Docker / Postgres connection errors | Open Docker Desktop and wait for *Engine running*. |
| `pnpm` not found | Run `corepack enable` (after installing Node 22). |
| Project path contains spaces or brackets | Supported; always quote it: `cd "C:\path\with (brackets)"`. |
| Portal shows *Disconnected* | The chain is not running. Start `pnpm demo:v2` and wait for READY. |
| Per-service logs | `logs/<service>.log`, also visible at http://127.0.0.1:5173/system |
