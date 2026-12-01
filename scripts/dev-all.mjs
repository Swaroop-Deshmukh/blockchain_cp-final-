#!/usr/bin/env node
import { spawn } from 'node:child_process';
import process from 'node:process';

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check') || process.env.DEV_ALL_SMOKE === '1';
const isWindows = process.platform === 'win32';
const pnpmBin = isWindows ? 'pnpm.cmd' : 'pnpm';

const services = [
  {
    name: 'hardhat',
    args: ['--filter', '@paperguard/contracts', 'exec', 'hardhat', 'node', '--port', '8545'],
    readyCheck: async () => {
      try {
        const res = await fetch('http://127.0.0.1:8545', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
        });
        if (!res.ok) return false;
        const json = await res.json();
        return typeof json.result === 'string';
      } catch {
        return false;
      }
    },
  },
  {
    name: 'portal',
    args: [
      '--filter',
      '@paperguard/portal',
      'dev',
      '--host',
      '127.0.0.1',
      '--port',
      '5173',
      '--strictPort',
    ],
    readyCheck: async () => {
      try {
        const res = await fetch('http://127.0.0.1:5173');
        return res.ok;
      } catch {
        return false;
      }
    },
  },
];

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
  setTimeout(() => process.exit(code), 350);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

for (const svc of services) {
  const child = spawn(pnpmBin, svc.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows,
  });
  children.push(child);
  prefixStream(svc.name, child.stdout, process.stdout);
  prefixStream(svc.name, child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[dev:all] ${svc.name} exited unexpectedly with code ${code}`);
      shutdown(code ?? 1);
    }
  });
}

async function waitForReady(timeoutMs = 60000) {
  const start = Date.now();
  const ready = new Set();
  while (Date.now() - start < timeoutMs) {
    for (const svc of services) {
      if (!ready.has(svc.name) && (await svc.readyCheck())) {
        ready.add(svc.name);
        console.log(`[dev:all] ${svc.name} is ready`);
      }
    }
    if (ready.size === services.length) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const allReady = await waitForReady();
if (!allReady) {
  console.error('[dev:all] Timed out waiting for services to become ready');
  shutdown(1);
} else if (checkOnly) {
  console.log('[dev:all] Smoke check passed; shutting down cleanly.');
  shutdown(0);
} else {
  console.log('[dev:all] All Phase 1 services running. Hardhat RPC :8545 | Portal :5173');
}
