# PaperGuard Troubleshooting Guide (Windows 11 / Node 22)

## 1. Port Already in Use on Startup
Before starting any service, `pnpm start` checks every required port (`5433`, `6380`, `8545`, `4000–4004`, `4011–4015`, `4021–4023`, `5173–5175`) and exits if any is held, printing the conflicting PID and process name.

To inspect and stop conflicting listeners manually in PowerShell:
```powershell
# Find which PID holds a specific port (example: 4000 or 8545)
Get-NetTCPConnection -LocalPort 4000 -State Listen | Select-Object LocalPort,OwningProcess
Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" | Select-Object ProcessId,Name,CommandLine

# Terminate a leftover Node/Hardhat/Vite process by PID
Stop-Process -Id <PID> -Force
```

If an external database uses `5432`/`6379` (for example a local Windows PostgreSQL install or another Redis container):
- PaperGuard intentionally maps Docker Postgres to **`5433`** and Docker Redis to **`6380`** in `docker-compose.yml` so existing `5432`/`6379` services do not conflict.
- To override Docker host ports if needed, set `POSTGRES_HOST_PORT` and `REDIS_HOST_PORT` along with `DATABASE_URL` and `REDIS_URL`.

## 2. Leftover `node.exe` Processes After Forced Terminal Close
If your terminal was force-closed instead of stopped with `Ctrl+C`, background Hardhat/Vite/Fastify Node processes may remain alive:
```powershell
# View all running node.exe command lines in the PaperGuard repo
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*blockchain_cp*' -or $_.CommandLine -like '*paperguard*' } |
  Select-Object ProcessId,CommandLine

# Clean stop for leftover repo node processes
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*blockchain_cp*' -or $_.CommandLine -like '*paperguard*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## 3. Docker Desktop / PostgreSQL / Redis Errors
- **"Failed to start Docker postgres & redis. Is Docker Desktop running?"**: Start Docker Desktop (`docker desktop start` or open the Docker Desktop UI) and wait until `docker info` succeeds cleanly.
- **Leftover stopped or unhealthy containers from an aborted run**:
  ```powershell
  docker compose stop postgres redis
  docker compose down -v
  ```
- Inspect startup logs in `logs/docker.log` and `logs/bootstrap.log`.
- Whenever a service health check times out during `pnpm start`, the launcher automatically prints the last 30 lines of `logs/<service>.log`. You can also view log tails in **System Status** (`http://127.0.0.1:5173/system`).

## 4. Paths With Parentheses / Brackets on Windows (`C:\MY_DATA\blockchain_cp(final)`)
In Windows `cmd.exe`, unquoted shell strings break when paths contain parentheses `(` `)`, `&`, or spaces (`pnpm.cmd` batch wrappers fail or misparse arguments).
- PaperGuard's launcher (`scripts/dev-all.mjs` & `scripts/bootstrap-local.mjs`) resolves every JS entrypoint (`hardhat`, `vite`, `prisma`, and compiled `dist/server.js` bundles) directly via Node's `createRequire` and spawns `process.execPath` with explicit `cwd` and argument arrays (`shell: false`), avoiding `cmd.exe` shell parsing completely.
- Always run commands inside PowerShell rather than legacy `cmd /c` batch wrappers when operating from bracketed paths, and ensure `pnpm build` completes before `pnpm start`.

## 5. Missing Compiled Artifacts
`pnpm start` verifies that compiled artifacts under `packages/*/dist`, `services/*/dist`, `contracts/artifacts`, and `apps/exam-client/dist` exist before booting. Run:
```powershell
pnpm build
pnpm start
```
