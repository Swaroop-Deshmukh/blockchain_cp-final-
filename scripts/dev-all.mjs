#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { bootstrapLocalEnvironment } from './bootstrap-local.mjs';
import { DEV_COMMITTEE, runV2Setup } from './v2-setup.mjs';

const requireFromHere = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check') || process.env.DEV_ALL_SMOKE === '1';
const noPortal = args.has('--no-portal') || process.env.DEV_ALL_NO_PORTAL === '1';
const allowExistingDb =
  args.has('--allow-existing-db') || process.env.DEV_ALL_ALLOW_EXISTING_DB === '1';
const isWindows = process.platform === 'win32';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5433/paperguard';
const pgPort = Number(new URL(databaseUrl).port || 5433);
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';
const redisPort = Number(new URL(redisUrl).port || 6380);
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const dataRoot = path.resolve(
  process.env.DEV_DATA_ROOT ?? path.join(rootDir, '.paperguard-dev-data'),
);
const logsDir = path.resolve(process.env.LOGS_DIR ?? path.join(rootDir, 'logs'));

const REQUIRED_BUILD_FILES = [
  'packages/contracts-sdk/dist/index.js',
  'packages/crypto/dist/index.js',
  'packages/shared/dist/index.js',
  'packages/watermark/dist/index.js',
  'contracts/artifacts/contracts/ExamRegistry.sol/ExamRegistry.json',
  'services/api/dist/server.js',
  'services/api/dist/seed.js',
  'services/relay/dist/server.js',
  'services/board-node/dist/server.js',
  'services/custodian-node/dist/server.js',
  'services/centre-node/dist/server.js',
  'services/forensics/dist/server.js',
  'services/indexer/dist/server.js',
  'services/beacon-node/dist/server.js',
  'apps/exam-client/dist/index.html',
];

for (const rel of REQUIRED_BUILD_FILES) {
  if (!fs.existsSync(path.join(rootDir, rel))) {
    console.error(`[start] ERROR: Missing compiled artifact "${rel}".`);
    console.error('[start] Run "pnpm build" first, then re-run "pnpm start".');
    process.exit(1);
  }
}

const SERVICE_PORTS = [
  ...(!allowExistingDb
    ? [
        { name: 'postgres', port: pgPort },
        { name: 'redis', port: redisPort },
      ]
    : []),
  { name: 'hardhat', port: 8545 },
  { name: 'api', port: 4000 },
  { name: 'relay', port: 4001 },
  { name: 'board', port: 4002 },
  { name: 'forensics', port: 4003 },
  { name: 'indexer', port: 4004 },
  { name: 'beacon', port: 4005 },
  { name: 'custodian-1', port: 4011 },
  { name: 'custodian-2', port: 4012 },
  { name: 'custodian-3', port: 4013 },
  { name: 'custodian-4', port: 4014 },
  { name: 'custodian-5', port: 4015 },
  { name: 'centre-0', port: 4021 },
  { name: 'centre-1', port: 4022 },
  { name: 'centre-2', port: 4023 },
  ...(noPortal ? [] : [{ name: 'portal', port: 5173 }]),
  { name: 'exam-client', port: 5174 },
  { name: 'print-station', port: 5175 },
];

async function isPortInUse(port) {
  const canConnect = await new Promise((resolve) => {
    const sock = net.createConnection({ port, host: '127.0.0.1' });
    sock.setTimeout(350);
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
  });
  if (canConnect) return true;

  return await new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => {
      srv.close(() => resolve(false));
    });
    srv.listen(port, '127.0.0.1');
  });
}

function findProcessHoldingPort(port) {
  try {
    if (isWindows) {
      const psCmd = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess) -ErrorAction SilentlyContinue; if ($p) { "$($p.ProcessId)|$($p.Name)|$($p.CommandLine)" } else { "$($_.OwningProcess)|unknown|" } }`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
        encoding: 'utf8',
        shell: false,
      }).trim();
      if (out) {
        const [pid, name, cmdLine] = out.split('|');
        return `PID ${pid} (${name || 'unknown'})${cmdLine ? ` -> ${cmdLine}` : ''}`;
      }
      const netstatOut = execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        shell: false,
      });
      for (const line of netstatOut.split(/\r?\n/)) {
        if (line.includes(`:${port} `) && line.includes('LISTENING')) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          return `PID ${pid}`;
        }
      }
    } else {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
        encoding: 'utf8',
        shell: false,
      }).trim();
      if (out) return out.split(/\r?\n/).slice(1).join(' | ');
    }
  } catch {
    // fallback message if process inspection tool lacks privileges
  }
  return 'unknown process (inspect with netstat / lsof)';
}

// 0. Check ALL service ports are free before starting anything
const busyPorts = [];
for (const entry of SERVICE_PORTS) {
  if (await isPortInUse(entry.port)) {
    busyPorts.push({ ...entry, holder: findProcessHoldingPort(entry.port) });
  }
}
if (busyPorts.length > 0) {
  console.error('[start] ERROR: Required PaperGuard ports are already in use:');
  for (const b of busyPorts) {
    console.error(`  - Port ${b.port} (${b.name}) is held by ${b.holder}`);
  }
  console.error(
    '[start] Stop the conflicting process(es) or run "docker compose stop" before running pnpm start.',
  );
  process.exit(1);
}

// Reset clean logs/<service>.log directory for this session
fs.mkdirSync(logsDir, { recursive: true });
for (const f of fs.readdirSync(logsDir)) {
  if (f.endsWith('.log')) {
    try {
      fs.unlinkSync(path.join(logsDir, f));
    } catch {
      // ignore if locked
    }
  }
}

const logStreams = new Map();
function getLogStream(serviceName) {
  let st = logStreams.get(serviceName);
  if (!st) {
    const filePath = path.join(logsDir, `${serviceName}.log`);
    st = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf8' });
    logStreams.set(serviceName, st);
  }
  return st;
}

function appendLog(serviceName, text) {
  const filePath = path.join(logsDir, `${serviceName}.log`);
  fs.appendFileSync(filePath, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
}

function printLastLogLines(serviceName, maxLines = 30) {
  const logFile = path.join(logsDir, `${serviceName}.log`);
  console.error(`\n[start] Last ${maxLines} lines of logs/${serviceName}.log:`);
  if (!fs.existsSync(logFile)) {
    console.error('  (log file does not exist)');
    return;
  }
  const lines = fs
    .readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  const tail = lines.slice(-maxLines);
  if (tail.length === 0) {
    console.error('  (log file is empty)');
    return;
  }
  for (const line of tail) {
    console.error(`  ${line}`);
  }
}

const children = [];
let startedDocker = false;
let shuttingDown = false;

function killTreeSync(child) {
  if (!child.pid) return;
  try {
    if (isWindows) {
      spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        shell: false,
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore already-exited child
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (code === 0) {
    console.log('\n[start] Stopping all PaperGuard processes cleanly...');
  }
  for (let i = children.length - 1; i >= 0; i--) {
    killTreeSync(children[i]);
  }
  if (startedDocker) {
    try {
      spawnSync('docker', ['compose', 'stop', 'postgres', 'redis'], {
        cwd: rootDir,
        env: {
          ...process.env,
          POSTGRES_HOST_PORT: String(pgPort),
          REDIS_HOST_PORT: String(redisPort),
        },
        stdio: 'ignore',
        shell: false,
      });
    } catch {
      // best-effort docker stop
    }
  }
  for (const st of logStreams.values()) {
    try {
      st.end();
    } catch {
      // ignore stream close error
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function prefixAndLogStream(name, stream, target, echoToConsole = true) {
  let buffer = '';
  stream.on('data', (chunk) => {
    const str = chunk.toString();
    getLogStream(name).write(str);
    buffer += str;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    if (echoToConsole && !shuttingDown) {
      for (const line of lines) {
        if (line.trim().length > 0) {
          target.write(`[${name}] ${line}\n`);
        }
      }
    }
  });
}

function spawnDirect(name, binary, cmdArgs, options = {}) {
  const child = spawn(binary, cmdArgs, {
    cwd: options.cwd ?? rootDir,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });
  children.push(child);
  prefixAndLogStream(name, child.stdout, process.stdout, options.echo !== false);
  prefixAndLogStream(name, child.stderr, process.stderr, true);
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[start] ${name} exited unexpectedly with code ${code}`);
      printLastLogLines(name, 30);
      shutdown(code ?? 1);
    }
  });
  return child;
}

async function waitForCheck(label, fn, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) {
      console.log(`[start] ${label} is ready`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

const rpcReady = async () => {
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
    });
    return res.ok && typeof (await res.json()).result === 'string';
  } catch {
    return false;
  }
};

const httpReady = (url) => async () => {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
};

function computeTotpNow(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) return '000000';
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

// 1. Start Postgres & Redis via Docker Compose unless DB/Redis ports are already live with --allow-existing-db
const needDocker =
  !allowExistingDb || !(await isPortInUse(pgPort)) || !(await isPortInUse(redisPort));
if (needDocker) {
  console.log('[start] Starting PostgreSQL & Redis via docker compose...');
  const dockerRes = spawnSync('docker', ['compose', 'up', '-d', 'postgres', 'redis'], {
    cwd: rootDir,
    env: {
      ...process.env,
      POSTGRES_HOST_PORT: String(pgPort),
      REDIS_HOST_PORT: String(redisPort),
    },
    encoding: 'utf8',
    shell: false,
  });
  appendLog('docker', (dockerRes.stdout ?? '') + (dockerRes.stderr ?? ''));
  if (dockerRes.status !== 0) {
    console.error('[start] Failed to start Docker postgres & redis. Is Docker Desktop running?');
    printLastLogLines('docker', 30);
    process.exit(1);
  }
  startedDocker = !allowExistingDb;

  const pgReady = await waitForCheck(
    'postgres',
    async () => {
      const r = spawnSync(
        'docker',
        ['compose', 'exec', '-T', 'postgres', 'pg_isready', '-U', 'paperguard', '-d', 'paperguard'],
        { cwd: rootDir, encoding: 'utf8', shell: false },
      );
      return r.status === 0;
    },
    45000,
  );
  if (!pgReady) {
    printLastLogLines('docker', 30);
    shutdown(1);
  }

  const redisOk = await waitForCheck(
    'redis',
    async () => {
      const r = spawnSync('docker', ['compose', 'exec', '-T', 'redis', 'redis-cli', 'ping'], {
        cwd: rootDir,
        encoding: 'utf8',
        shell: false,
      });
      return r.status === 0 && (r.stdout ?? '').includes('PONG');
    },
    30000,
  );
  if (!redisOk) {
    printLastLogLines('docker', 30);
    shutdown(1);
  }
}

// 2. Start Hardhat node directly via Node JS binary (works identically with parentheses in cwd)
const contractsDir = path.join(rootDir, 'contracts');
const hardhatPkg = requireFromHere.resolve('hardhat/package.json', { paths: [contractsDir] });
const hardhatBin = path.join(path.dirname(hardhatPkg), 'internal', 'cli', 'bootstrap.js');

spawnDirect(
  'hardhat',
  process.execPath,
  [hardhatBin, 'node', '--hostname', '127.0.0.1', '--port', '8545'],
  { cwd: contractsDir, echo: false },
);
if (!(await waitForCheck('hardhat', rpcReady, 45000))) {
  console.error('[start] Hardhat node failed to become ready');
  printLastLogLines('hardhat', 30);
  shutdown(1);
}

// 3. Ephemeral per-run dev passphrases & console tokens (printed in the ready table)
const passphrases = {
  board: process.env.BOARD_PASSPHRASE ?? `pg-board-${crypto.randomBytes(4).toString('hex')}`,
  custodians: Array.from(
    { length: 5 },
    (_, i) =>
      process.env[`CUSTODIAN_${i + 1}_PASSPHRASE`] ??
      `pg-cust${i + 1}-${crypto.randomBytes(4).toString('hex')}`,
  ),
  centres: Array.from(
    { length: 3 },
    (_, i) =>
      process.env[`CENTRE_${i}_PASSPHRASE`] ??
      `pg-ctr${i}-${crypto.randomBytes(4).toString('hex')}`,
  ),
  beacon: process.env.BEACON_PASSPHRASE ?? `pg-beacon-${crypto.randomBytes(4).toString('hex')}`,
  evidence:
    process.env.FORENSICS_EVIDENCE_PASSPHRASE ??
    `pg-evidence-${crypto.randomBytes(4).toString('hex')}`,
  officials: process.env.OFFICIALS_KEYFILE_PASSWORD ?? 'Official#2026!',
};
const centreConsoleTokens = Array.from(
  { length: 3 },
  (_, i) =>
    process.env[`CENTRE_${i}_CONSOLE_TOKEN`] ??
    `pg-ctrtok${i}-${crypto.randomBytes(6).toString('hex')}`,
);
const auditorTotpSecret = process.env.AUDITOR_TOTP_SECRET ?? 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU';
const printOpTotpSecret = process.env.PRINT_OP_TOTP_SECRET ?? 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

// 4. Deploy contracts, register 5 custodians + 3 centres, push Prisma schema & seed DB
let boot;
try {
  boot = await bootstrapLocalEnvironment({
    rootDir,
    rpcUrl,
    databaseUrl,
    dataRoot,
    passphrases,
    auditorTotpSecret,
    printOpTotpSecret,
    onLog: (m) => appendLog('bootstrap', m),
  });
} catch (err) {
  console.error('[start] Bootstrap failed:', err);
  printLastLogLines('bootstrap', 30);
  shutdown(1);
}
console.log(`[start] Contracts deployed & DB seeded (ExamRegistry=${boot.addresses.examRegistry})`);

// 5. Launch every service directly with Node (cwd + arg arrays, shell: false)
const serviceEntry = (svcDir) => path.join(rootDir, 'services', svcDir, 'dist', 'server.js');

spawnDirect('beacon', process.execPath, [serviceEntry('beacon-node')], {
  env: {
    BEACON_PORT: '4005',
    BEACON_DATA_DIR: path.join(dataRoot, 'beacon'),
    BEACON_PASSPHRASE: passphrases.beacon,
    RPC_URL: rpcUrl,
  },
});

spawnDirect('relay', process.execPath, [serviceEntry('relay')], {
  env: { RELAY_PORT: '4001', RELAY_DATA_DIR: path.join(dataRoot, 'relay') },
});

spawnDirect('board', process.execPath, [serviceEntry('board-node')], {
  env: {
    BOARD_PORT: '4002',
    BOARD_DATA_DIR: path.join(dataRoot, 'board'),
    BOARD_PASSPHRASE: passphrases.board,
    BOARD_EVM_PRIVATE_KEY: boot.boardKey,
    RPC_URL: rpcUrl,
    RELAY_URL: 'http://127.0.0.1:4001',
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  },
});

for (let i = 0; i < 5; i++) {
  spawnDirect(`custodian-${i + 1}`, process.execPath, [serviceEntry('custodian-node')], {
    env: {
      CUSTODIAN_INDEX: String(i + 1),
      CUSTODIAN_PORT: String(4011 + i),
      CUSTODIAN_DATA_DIR: path.join(dataRoot, `custodian-${i + 1}`),
      CUSTODIAN_PASSPHRASE: passphrases.custodians[i],
      CUSTODIAN_EVM_PRIVATE_KEY: boot.custodianKeys[i],
      RPC_URL: rpcUrl,
      RELAY_URL: 'http://127.0.0.1:4001',
      DEPLOYMENTS_PATH: boot.deploymentsPath,
    },
  });
}

for (let i = 0; i < 3; i++) {
  spawnDirect(`centre-${i}`, process.execPath, [serviceEntry('centre-node')], {
    env: {
      CENTRE_INDEX: String(i),
      CENTRE_PORT: String(4021 + i),
      CENTRE_DATA_DIR: path.join(dataRoot, `centre-${i}`),
      CENTRE_PASSPHRASE: passphrases.centres[i],
      CENTRE_CONSOLE_TOKEN: centreConsoleTokens[i],
      CENTRE_EVM_PRIVATE_KEY: boot.centreKeys[i],
      RPC_URL: rpcUrl,
      RELAY_URL: 'http://127.0.0.1:4001',
      API_URL: 'http://127.0.0.1:4000',
      BEACON_URL: 'http://127.0.0.1:4005',
      EXAM_CLIENT_DIST_DIR: path.join(rootDir, 'apps', 'exam-client', 'dist'),
      DEPLOYMENTS_PATH: boot.deploymentsPath,
    },
  });
}

spawnDirect('api', process.execPath, [serviceEntry('api')], {
  env: {
    API_PORT: '4000',
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    RPC_URL: rpcUrl,
    DEPLOYMENTS_PATH: boot.deploymentsPath,
    LOGS_DIR: logsDir,
    RELAY_URL: 'http://127.0.0.1:4001',
    FORENSICS_URL: 'http://127.0.0.1:4003',
    // gas payer for anonymous leak reports (pays gas only; holds no authority)
    API_RELAYER_PRIVATE_KEY: boot.treasuryKey,
  },
});

spawnDirect('indexer', process.execPath, [serviceEntry('indexer')], {
  env: {
    INDEXER_PORT: '4004',
    RPC_URL: rpcUrl,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  },
});

spawnDirect('forensics', process.execPath, [serviceEntry('forensics')], {
  env: {
    FORENSICS_PORT: '4003',
    FORENSICS_DATA_DIR: path.join(dataRoot, 'forensics'),
    RPC_URL: rpcUrl,
    BOARD_URL: 'http://127.0.0.1:4002',
    DEPLOYMENTS_PATH: boot.deploymentsPath,
    AUDITOR_EVM_PRIVATE_KEY: boot.auditorKey,
    RELAY_URL: 'http://127.0.0.1:4001',
    FORENSICS_EVIDENCE_PASSPHRASE: passphrases.evidence,
  },
});

const launchVite = (appName, port) => {
  const appDir = path.join(rootDir, 'apps', appName);
  const vitePkg = requireFromHere.resolve('vite/package.json', { paths: [appDir] });
  const viteBin = path.join(path.dirname(vitePkg), 'bin', 'vite.js');
  spawnDirect(
    appName,
    process.execPath,
    [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: appDir,
    },
  );
};

if (!noPortal) launchVite('portal', 5173);
launchVite('exam-client', 5174);
launchVite('print-station', 5175);

const checks = [
  ['relay', 'http://127.0.0.1:4001/health'],
  ['board', 'http://127.0.0.1:4002/health'],
  ['custodian-1', 'http://127.0.0.1:4011/health'],
  ['custodian-2', 'http://127.0.0.1:4012/health'],
  ['custodian-3', 'http://127.0.0.1:4013/health'],
  ['custodian-4', 'http://127.0.0.1:4014/health'],
  ['custodian-5', 'http://127.0.0.1:4015/health'],
  ['centre-0', 'http://127.0.0.1:4021/health'],
  ['centre-1', 'http://127.0.0.1:4022/health'],
  ['centre-2', 'http://127.0.0.1:4023/health'],
  ['api', 'http://127.0.0.1:4000/health'],
  ['indexer', 'http://127.0.0.1:4004/health'],
  ['forensics', 'http://127.0.0.1:4003/health'],
  ['beacon', 'http://127.0.0.1:4005/health'],
  ['exam-client', 'http://127.0.0.1:5174'],
  ['print-station', 'http://127.0.0.1:5175'],
  ...(noPortal ? [] : [['portal', 'http://127.0.0.1:5173']]),
];

const results = await Promise.all(
  checks.map(async ([name, url]) => ({
    name,
    url,
    ok: await waitForCheck(name, httpReady(url), 60000),
  })),
);

const failedChecks = results.filter((r) => !r.ok);
if (failedChecks.length > 0) {
  console.error('[start] ERROR: Service health check(s) timed out:');
  for (const fail of failedChecks) {
    console.error(`  - ${fail.name} (${fail.url})`);
    printLastLogLines(fail.name, 30);
  }
  shutdown(1);
}

// v2: custodian key ceremony + centre Opening Committees, driven through the nodes' own APIs
let v2Setup = null;
if (failedChecks.length === 0) {
  try {
    v2Setup = await runV2Setup({
      dataRoot,
      custodianPassphrases: passphrases.custodians,
      centreConsoleTokens,
      log: (m) => appendLog('bootstrap', m),
    });
    console.log(
      `[start] v2 ready: key ceremony #${v2Setup.epoch} done, 3 Opening Committees approved`,
    );
  } catch (err) {
    console.error('[start] v2 setup failed:', err instanceof Error ? err.message : err);
    printLastLogLines('bootstrap', 30);
    shutdown(1);
  }
}

if (failedChecks.length > 0) {
  // handled above
} else if (checkOnly) {
  console.log('[start] All PaperGuard services and web apps ready; smoke check passed.');
  shutdown(0);
} else {
  const banner = [
    '',
    '================================================================================',
    '  PAPERGUARD LOCAL SYSTEM READY (chainId 31337 · Leak-Resistant & Leak-Traceable)',
    '================================================================================',
    '  Web Apps & Endpoints:',
    `    Operations Portal : ${noPortal ? '(disabled via --no-portal)' : 'http://127.0.0.1:5173'}`,
    '    System Status     : http://127.0.0.1:5173/system',
    '    Exam Client (Vite): http://127.0.0.1:5174',
    '    Print Station     : http://127.0.0.1:5175',
    '    Centre CBT Direct : http://127.0.0.1:4021/exam-client/  (also :4022, :4023)',
    '    Core Services     : Hardhat=8545 | API=4000 | Relay=4001 | Board=4002 | Forensics=4003 | Indexer=4004',
    `    Postgres / Redis  : 127.0.0.1:${pgPort} / 127.0.0.1:${redisPort} (Docker)`,
    `    Logs Directory    : ${logsDir}`,
    '',
    '  Role Credentials & Keystore Passphrases (this run):',
    `    Board Admin       : ${boot.boardAddress}`,
    `                        Keystore Passphrase : ${passphrases.board}`,
    ...passphrases.custodians.map(
      (p, i) =>
        `    Custodian ${i + 1}       : ${boot.custodianAddresses[i]} | Port ${4011 + i} | Passphrase: ${p}`,
    ),
    ...passphrases.centres.map(
      (p, i) =>
        `    Centre ${i + 1} (idx ${i})  : ${boot.centreAddresses[i]} | Port ${4021 + i} | Passphrase: ${p} | Token: ${centreConsoleTokens[i]}`,
    ),
    `    Auditor (Staff)   : username=auditor.lead | password=AuditStaff#2026! | TOTP Secret=${auditorTotpSecret} (now=${computeTotpNow(auditorTotpSecret)})`,
    `    Print Op (Staff)  : username=print.ops    | password=PrintOps#2026!   | TOTP Secret=${printOpTotpSecret} (now=${computeTotpNow(printOpTotpSecret)})`,
    '',
    '  Pre-Seeded Candidate Seats (Exam ID 202601 — select 202601 in Exam Wizard):',
    '    SEAT-001 (Centre 0, :4021) Admit: ADM-202601-1001 | SEAT-004 (Centre 0) ADM-202601-1004',
    '    SEAT-002 (Centre 1, :4022) Admit: ADM-202601-1002 | SEAT-005 (Centre 1) ADM-202601-1005',
    '    SEAT-003 (Centre 2, :4023) Admit: ADM-202601-1003 | ... up to SEAT-012 (ADM-202601-1012)',
    '',
    '  v2 Double Lock (choose "Double lock" in the Exam Wizard):',
    '    Time Beacon       : http://127.0.0.1:4005/public/latest  (clock = chain time)',
    `    Key ceremony      : #${v2Setup?.epoch ?? '?'} complete (5/5 custodians)`,
    `    Committee key files: ${v2Setup?.keyfileRoot ?? '(n/a)'}${path.sep}centre-<n>${path.sep}member-<k>-<role>.json`,
    ...[0, 1, 2].map(
      (c) =>
        `    Centre ${c + 1} PINs     : ${DEV_COMMITTEE(c)
          .map(
            (m, k) =>
              `#${k + 1} ${m.role.replace('centre_', '').replace('_superintendent', '-supt').replace('senior_', '')}=${m.pin}`,
          )
          .join(' | ')}`,
    ),
    `    Auditor & Grievance key files: ${path.join(dataRoot, 'officials')} (password: ${passphrases.officials})`,
    '================================================================================',
    '  Press Ctrl+C to stop all services and Docker containers cleanly.',
    '',
  ].join('\n');
  console.log(banner);
}
