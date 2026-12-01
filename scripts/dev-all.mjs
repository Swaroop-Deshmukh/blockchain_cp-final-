#!/usr/bin/env node
import crypto from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bootstrapLocalEnvironment } from './bootstrap-local.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check') || process.env.DEV_ALL_SMOKE === '1';
const noPortal = args.has('--no-portal') || process.env.DEV_ALL_NO_PORTAL === '1';
const isWindows = process.platform === 'win32';
const pnpmBin = isWindows ? 'pnpm.cmd' : 'pnpm';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5432/paperguard';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const dataRoot = path.resolve(
  process.env.DEV_DATA_ROOT ?? path.join(rootDir, '.paperguard-dev-data'),
);

const children = [];
let shuttingDown = false;

function prefixStream(name, stream, target) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim().length > 0) {
        target.write(`[${name}] ${line}\n`);
      }
    }
  });
}

function killTree(child) {
  if (!child.pid) return;
  if (isWindows) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    killTree(child);
  }
  setTimeout(() => process.exit(code), 400);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function launch(name, cmdArgs, extraEnv = {}) {
  const child = spawn(pnpmBin, cmdArgs, {
    cwd: rootDir,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows,
  });
  children.push(child);
  prefixStream(name, child.stdout, process.stdout);
  prefixStream(name, child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[dev:all] ${name} exited unexpectedly with code ${code}`);
      shutdown(code ?? 1);
    }
  });
  return child;
}

async function waitForCheck(label, fn, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) {
      console.log(`[dev:all] ${label} is ready`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 400));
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

// 1. Start Hardhat node
launch('hardhat', [
  '--filter',
  '@paperguard/contracts',
  'exec',
  'hardhat',
  'node',
  '--port',
  '8545',
]);
if (!(await waitForCheck('hardhat', rpcReady))) {
  console.error('[dev:all] Hardhat failed to start');
  shutdown(1);
}

// 2. Generate ephemeral dev passphrases per run (or read from env)
const passphrases = {
  board: process.env.BOARD_PASSPHRASE ?? crypto.randomBytes(16).toString('hex'),
  custodians: Array.from(
    { length: 5 },
    (_, i) =>
      process.env[`CUSTODIAN_${i + 1}_PASSPHRASE`] ?? crypto.randomBytes(16).toString('hex'),
  ),
  centres: Array.from(
    { length: 3 },
    (_, i) => process.env[`CENTRE_${i}_PASSPHRASE`] ?? crypto.randomBytes(16).toString('hex'),
  ),
};

// 3. Deploy contracts, register 5 custodians + 3 centres, push Prisma & seed DB
const boot = await bootstrapLocalEnvironment({
  rootDir,
  rpcUrl,
  databaseUrl,
  dataRoot,
  passphrases,
});
console.log(`[dev:all] Deployed & seeded. ExamRegistry=${boot.addresses.examRegistry}`);

// 4. Start relay, board, 5 custodians, 3 centres, api, indexer, portal
launch('relay', ['--filter', '@paperguard/relay', 'start'], {
  RELAY_PORT: '4001',
  RELAY_DATA_DIR: path.join(dataRoot, 'relay'),
});

launch('board', ['--filter', '@paperguard/board-node', 'start'], {
  BOARD_PORT: '4002',
  BOARD_DATA_DIR: path.join(dataRoot, 'board'),
  BOARD_PASSPHRASE: passphrases.board,
  BOARD_EVM_PRIVATE_KEY: boot.boardKey,
  RPC_URL: rpcUrl,
  RELAY_URL: 'http://127.0.0.1:4001',
  DEPLOYMENTS_PATH: boot.deploymentsPath,
});

for (let i = 0; i < 5; i++) {
  launch(`custodian-${i + 1}`, ['--filter', '@paperguard/custodian-node', 'start'], {
    CUSTODIAN_INDEX: String(i + 1),
    CUSTODIAN_PORT: String(4011 + i),
    CUSTODIAN_DATA_DIR: path.join(dataRoot, `custodian-${i + 1}`),
    CUSTODIAN_PASSPHRASE: passphrases.custodians[i],
    CUSTODIAN_EVM_PRIVATE_KEY: boot.custodianKeys[i],
    RPC_URL: rpcUrl,
    RELAY_URL: 'http://127.0.0.1:4001',
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  });
}

for (let i = 0; i < 3; i++) {
  launch(`centre-${i}`, ['--filter', '@paperguard/centre-node', 'start'], {
    CENTRE_INDEX: String(i),
    CENTRE_PORT: String(4021 + i),
    CENTRE_DATA_DIR: path.join(dataRoot, `centre-${i}`),
    CENTRE_PASSPHRASE: passphrases.centres[i],
    CENTRE_CONSOLE_TOKEN:
      process.env[`CENTRE_${i}_CONSOLE_TOKEN`] ?? crypto.randomBytes(24).toString('hex'),
    CENTRE_EVM_PRIVATE_KEY: boot.centreKeys[i],
    RPC_URL: rpcUrl,
    RELAY_URL: 'http://127.0.0.1:4001',
    API_URL: 'http://127.0.0.1:4000',
    EXAM_CLIENT_DIST_DIR: path.join(rootDir, 'apps', 'exam-client', 'dist'),
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  });
}

launch('api', ['--filter', '@paperguard/api', 'start'], {
  API_PORT: '4000',
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  RPC_URL: rpcUrl,
  DEPLOYMENTS_PATH: boot.deploymentsPath,
});

launch('indexer', ['--filter', '@paperguard/indexer', 'start'], {
  RPC_URL: rpcUrl,
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  DEPLOYMENTS_PATH: boot.deploymentsPath,
});

launch('forensics', ['--filter', '@paperguard/forensics', 'start'], {
  FORENSICS_PORT: '4003',
  FORENSICS_DATA_DIR: path.join(dataRoot, 'forensics'),
  RPC_URL: rpcUrl,
  BOARD_URL: 'http://127.0.0.1:4002',
  DEPLOYMENTS_PATH: boot.deploymentsPath,
  AUDITOR_EVM_PRIVATE_KEY: boot.auditorKey,
});

if (!noPortal) {
  launch('portal', [
    '--filter',
    '@paperguard/portal',
    'dev',
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
  ]);
}

launch('exam-client', [
  '--filter',
  '@paperguard/exam-client',
  'dev',
  '--host',
  '127.0.0.1',
  '--port',
  '5174',
  '--strictPort',
]);

launch('print-station', [
  '--filter',
  '@paperguard/print-station',
  'dev',
  '--host',
  '127.0.0.1',
  '--port',
  '5175',
  '--strictPort',
]);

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
  ['forensics', 'http://127.0.0.1:4003/health'],
  ['exam-client', 'http://127.0.0.1:5174'],
  ['print-station', 'http://127.0.0.1:5175'],
  ...(noPortal ? [] : [['portal', 'http://127.0.0.1:5173']]),
];

const results = await Promise.all(
  checks.map(([name, url]) => waitForCheck(name, httpReady(url), 60000)),
);
if (results.some((ok) => !ok)) {
  console.error('[dev:all] One or more services failed readiness check');
  shutdown(1);
} else if (checkOnly) {
  console.log('[dev:all] All Phase 5 services and apps ready; smoke check passed.');
  shutdown(0);
} else {
  console.log('[dev:all] All services running cleanly.');
}
