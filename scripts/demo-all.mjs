#!/usr/bin/env node
import { spawn, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { bootstrapLocalEnvironment } from './bootstrap-local.mjs';
import { computeTotpCode } from '../services/api/dist/auth.js';
import { sha256, to0xHex } from '../packages/crypto/dist/index.js';
import { stripZeroWidth } from '../packages/watermark/dist/index.js';

const requireApi = createRequire(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'services',
    'api',
    'package.json',
  ),
);
const { PDFDocument, StandardFonts } = requireApi('pdf-lib');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const keepAlive = process.argv.includes('--keep-alive');

const rpcPort = 8545;
const rpcUrl = `http://127.0.0.1:${rpcPort}`;
const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5432/paperguard';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paperguard-demo-'));

const passphrases = {
  board: process.env.DEMO_BOARD_PASSPHRASE ?? 'demo-board-passphrase-2026',
  custodians: Array.from({ length: 5 }, (_, i) => `demo-custodian-${i + 1}-passphrase`),
  centres: Array.from({ length: 3 }, (_, i) => `demo-centre-${i}-passphrase`),
};
const PRINT_OP_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const AUDITOR_TOTP_SECRET = 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU';
const centreConsoleTokens = Array.from({ length: 3 }, () => crypto.randomBytes(24).toString('hex'));

const children = [];

function spawnChild(label, command, args, envExtra = {}, cwd = rootDir) {
  const proc = spawn(command, args, {
    cwd,
    env: { ...process.env, ...envExtra },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows,
  });
  proc.stderr?.on('data', (d) => {
    const s = d.toString().trim();
    if (s && process.env.DEMO_VERBOSE === '1') console.error(`[${label}] ${s}`);
  });
  children.push(proc);
  return proc;
}

function launchWorkspace(name, pnpmArgs, extraEnv) {
  return spawnChild(name, isWindows ? 'pnpm.cmd' : 'pnpm', pnpmArgs, extraEnv);
}

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForRpc(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Timed out waiting for Hardhat node on :8545');
}

async function rpcSend(method, params = []) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

async function jsonPost(url, body, bearer) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`POST ${url} failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

function cleanup() {
  for (const child of children) {
    if (!child.pid) continue;
    if (isWindows) {
      try {
        execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' });
      } catch {
        // ignore
      }
    } else {
      child.kill('SIGTERM');
    }
  }
  if (fs.existsSync(dataRoot)) {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});

try {
  console.log('[demo:all] 1/7 Starting Hardhat EVM node & bootstrapping contracts + DB seed...');
  spawnChild(
    'hardhat',
    isWindows ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'hardhat', 'node', '--port', String(rpcPort)],
    {},
    path.join(rootDir, 'contracts'),
  );
  await waitForRpc();

  process.env.PRINT_OP_TOTP_SECRET = PRINT_OP_TOTP_SECRET;
  process.env.AUDITOR_TOTP_SECRET = AUDITOR_TOTP_SECRET;
  const boot = await bootstrapLocalEnvironment({
    rootDir,
    rpcUrl,
    databaseUrl,
    dataRoot,
    passphrases,
  });

  console.log(
    '[demo:all] 2/7 Launching isolated processes (relay, board, 5 custodians, 3 centres, api, indexer, forensics)...',
  );
  launchWorkspace('relay', ['--filter', '@paperguard/relay', 'start'], {
    RELAY_PORT: '4001',
    RELAY_DATA_DIR: path.join(dataRoot, 'relay'),
  });
  launchWorkspace('board', ['--filter', '@paperguard/board-node', 'start'], {
    BOARD_PORT: '4002',
    BOARD_DATA_DIR: path.join(dataRoot, 'board'),
    BOARD_PASSPHRASE: passphrases.board,
    BOARD_EVM_PRIVATE_KEY: boot.boardKey,
    RPC_URL: rpcUrl,
    RELAY_URL: 'http://127.0.0.1:4001',
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  });
  for (let i = 0; i < 5; i++) {
    launchWorkspace(`custodian-${i + 1}`, ['--filter', '@paperguard/custodian-node', 'start'], {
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
    launchWorkspace(`centre-${i}`, ['--filter', '@paperguard/centre-node', 'start'], {
      CENTRE_INDEX: String(i),
      CENTRE_PORT: String(4021 + i),
      CENTRE_DATA_DIR: path.join(dataRoot, `centre-${i}`),
      CENTRE_PASSPHRASE: passphrases.centres[i],
      CENTRE_CONSOLE_TOKEN: centreConsoleTokens[i],
      CENTRE_EVM_PRIVATE_KEY: boot.centreKeys[i],
      RPC_URL: rpcUrl,
      RELAY_URL: 'http://127.0.0.1:4001',
      API_URL: 'http://127.0.0.1:4000',
      EXAM_CLIENT_DIST_DIR: path.join(rootDir, 'apps', 'exam-client', 'dist'),
      DEPLOYMENTS_PATH: boot.deploymentsPath,
    });
  }
  launchWorkspace('api', ['--filter', '@paperguard/api', 'start'], {
    API_PORT: '4000',
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    RPC_URL: rpcUrl,
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  });
  launchWorkspace('indexer', ['--filter', '@paperguard/indexer', 'start'], {
    RPC_URL: rpcUrl,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    DEPLOYMENTS_PATH: boot.deploymentsPath,
  });
  launchWorkspace('forensics', ['--filter', '@paperguard/forensics', 'start'], {
    FORENSICS_PORT: '4003',
    FORENSICS_DATA_DIR: path.join(dataRoot, 'forensics'),
    RPC_URL: rpcUrl,
    BOARD_URL: 'http://127.0.0.1:4002',
    DEPLOYMENTS_PATH: boot.deploymentsPath,
    AUDITOR_EVM_PRIVATE_KEY: boot.auditorKey,
  });

  await Promise.all([
    waitForHttp('http://127.0.0.1:4000/health'),
    waitForHttp('http://127.0.0.1:4001/health'),
    waitForHttp('http://127.0.0.1:4002/health'),
    waitForHttp('http://127.0.0.1:4003/health'),
    waitForHttp('http://127.0.0.1:4011/health'),
    waitForHttp('http://127.0.0.1:4012/health'),
    waitForHttp('http://127.0.0.1:4013/health'),
    waitForHttp('http://127.0.0.1:4021/health'),
    waitForHttp('http://127.0.0.1:4022/health'),
    waitForHttp('http://127.0.0.1:4023/health'),
  ]);

  // 3. Board prepares & locks realistic 2-section demo exam (10 questions)
  const examId = '202699';
  const latestBlock = await rpcSend('eth_getBlockByNumber', ['latest', false]);
  const nowSec = Number(BigInt(latestBlock.timestamp));
  const topics = [
    'thermodynamics',
    'electrostatics',
    'kinematics',
    'diffraction',
    'oscillation',
    'capacitance',
    'momentum',
    'refraction',
    'equilibrium',
    'magnetism',
  ];
  const demoPaper = {
    examId,
    title: 'National Systems & Cryptography Final Demo Exam',
    version: '1.0.0',
    synonymAllowlist: {
      compute: ['calculate', 'compute'],
      verify: ['validate', 'verify'],
    },
    sections: [
      {
        id: 'sec-1',
        title: 'Online CBT Section (Systems)',
        questions: topics.slice(0, 5).map((t, i) => ({
          id: `Q${i + 1}`,
          stem: `Module ${t} task${100 + i}: {{person}} must {{syn:compute}} and {{syn:verify}} checksum {{val}}.`,
          options: [
            { id: 'A', text: `Canonical result {{ansA}} units (${t})` },
            { id: 'B', text: `Alt result {{ansB}} units (${t})` },
            { id: 'C', text: `Alt result {{ansC}} units (${t})` },
            { id: 'D', text: `Alt result {{ansD}} units (${t})` },
          ],
          correctOptionId: 'A',
          contentCases: [
            {
              id: 'c0',
              substitutions: {
                person: 'Aarav',
                val: String(12 + i),
                ansA: String(24 + i),
                ansB: '31',
                ansC: '41',
                ansD: '51',
              },
              correctOptionId: 'A',
            },
            {
              id: 'c1',
              substitutions: {
                person: 'Karan',
                val: String(62 + i),
                ansA: String(124 + i),
                ansB: '71',
                ansC: '81',
                ansD: '91',
              },
              correctOptionId: 'A',
            },
          ],
          marks: 2,
        })),
      },
      {
        id: 'sec-2',
        title: 'Offline Print Section (Auditing)',
        questions: topics.slice(5).map((t, i) => ({
          id: `Q${i + 6}`,
          stem: `Audit ${t} item${200 + i}: {{person}} will {{syn:verify}} root {{val}}.`,
          options: [
            { id: 'A', text: `Verified leaf {{ansA}} (${t})` },
            { id: 'B', text: `Forged leaf {{ansB}} (${t})` },
          ],
          correctOptionId: 'A',
          contentCases: [
            {
              id: 'c0',
              substitutions: { person: 'Diya', val: String(18 + i), ansA: 'OZ-OK', ansB: 'BAD' },
              correctOptionId: 'A',
            },
            {
              id: 'c1',
              substitutions: { person: 'Leela', val: String(38 + i), ansA: 'OZ-V2', ansB: 'NONE' },
              correctOptionId: 'A',
            },
          ],
          marks: 2,
        })),
      },
    ],
  };

  console.log(
    `[demo:all] 3/7 Locking Demo Exam #${examId} & importing candidates via Board SIWE...`,
  );
  const prep = await jsonPost('http://127.0.0.1:4002/exams/prepare-and-lock', {
    examId,
    paper: demoPaper,
    centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
    seatsPerCentre: ['C00-S01', 'C00-S02', 'C00-S03', 'C00-S04'],
    schedule: {
      releaseWindowStart: nowSec + 60,
      releaseWindowEnd: nowSec + 600,
      startTime: nowSec + 720,
      endTime: nowSec + 3600,
    },
  });

  // Board SIWE login & CSV import + Attendance
  const boardAddr = (await (await fetch('http://127.0.0.1:4002/health')).json()).address;
  const nonceObj = await jsonPost('http://127.0.0.1:4000/auth/siwe/nonce', {
    address: boardAddr,
    chainId: 31337,
  });
  const boardUnl = await jsonPost('http://127.0.0.1:4002/console/unlock', {
    passphrase: passphrases.board,
    siweMessage: nonceObj.message,
  });
  const boardSiwe = await jsonPost('http://127.0.0.1:4000/auth/siwe/verify', {
    message: nonceObj.message,
    signature: boardUnl.siweSignature,
    nonce: nonceObj.nonce,
  });
  const csvRes = await jsonPost(
    `http://127.0.0.1:4000/exams/${examId}/candidates/import`,
    {
      csv: [
        'seatId,centreIndex,candidateName,email',
        'C00-S01,0,Aarav Sharma,aarav@demo.edu',
        'C00-S02,0,Diya Nair,diya@demo.edu',
        'C01-S01,1,Kabir Mehta,kabir@demo.edu',
        'C02-S01,2,Meera Iyer,meera@demo.edu',
      ].join('\n'),
    },
    boardSiwe.token,
  );
  const c00s01Admit = csvRes.generatedAdmitCodes.find((x) => x.seatId === 'C00-S01').admitCode;
  await fetch(`http://127.0.0.1:4000/exams/${examId}/seats/C00-S01/attendance`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${boardSiwe.token}` },
    body: JSON.stringify({ status: 'present' }),
  });

  console.log(
    '[demo:all] 4/7 Opening release window, 3/5 custodian approvals & deliveries, assembling 3 centres...',
  );
  await rpcSend('evm_increaseTime', [100]);
  await rpcSend('evm_mine', []);
  await jsonPost(`http://127.0.0.1:4002/exams/${examId}/open-window`, {});

  const custTokens = [];
  for (let i = 0; i < 3; i++) {
    const port = 4011 + i;
    const unl = await jsonPost(`http://127.0.0.1:${port}/console/unlock`, {
      passphrase: passphrases.custodians[i],
    });
    custTokens.push(unl.token);
    await jsonPost(`http://127.0.0.1:${port}/exams/${examId}/approve`, {}, unl.token);
  }
  for (let i = 0; i < 3; i++) {
    await jsonPost(`http://127.0.0.1:${4011 + i}/exams/${examId}/deliver`, {}, custTokens[i]);
  }
  for (let c = 0; c < 3; c++) {
    await jsonPost(`http://127.0.0.1:${4021 + c}/exams/${examId}/assemble`, {});
  }

  console.log(
    '[demo:all] 5/7 Executing ONLINE CBT flow (Candidate C00-S01 login, answer, submit -> AuditLog TX)...',
  );
  await rpcSend('evm_increaseTime', [700]);
  await rpcSend('evm_mine', []);
  await jsonPost(`http://127.0.0.1:4002/exams/${examId}/start`, {});

  const cbtLogin = await jsonPost('http://127.0.0.1:4021/cbt/login', {
    examId,
    seatId: 'C00-S01',
    admitCode: c00s01Admit,
  });
  const cbtPaperRes = await fetch(`http://127.0.0.1:4021/cbt/paper?examId=${examId}`, {
    headers: { Authorization: `Bearer ${cbtLogin.token}` },
  });
  const cbtPaper = await cbtPaperRes.json();
  await jsonPost(
    'http://127.0.0.1:4021/cbt/event',
    { examId, type: 'section_view', sectionIndex: 0 },
    cbtLogin.token,
  );
  for (const sec of cbtPaper.sections) {
    for (const q of sec.questions) {
      await jsonPost(
        'http://127.0.0.1:4021/cbt/event',
        { examId, type: 'answer', questionId: q.id, optionId: 'A' },
        cbtLogin.token,
      );
    }
  }
  const cbtSubmit = await jsonPost('http://127.0.0.1:4021/cbt/submit', { examId }, cbtLogin.token);
  const sessionTxHash = cbtSubmit.txHash ?? cbtSubmit.batchTxHash;
  console.log(
    `[demo:all]   Online CBT scored ${cbtSubmit.scoreEarned}/${cbtSubmit.scoreTotal} · Session Audit TX=${sessionTxHash}`,
  );

  console.log(
    '[demo:all] 6/7 Executing OFFLINE Print Station flow (Staff TOTP + pdf-lib booklet + Print AuditLog TX)...',
  );
  const printAuth = await jsonPost('http://127.0.0.1:4000/auth/staff/login', {
    username: 'print.ops',
    password: 'PrintOps#2026!',
    totpCode: computeTotpCode(PRINT_OP_TOTP_SECRET),
  });
  void printAuth;
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595, 842]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  page.drawText(`PaperGuard Exam #${examId} Offline Printout - Seat C00-S01`, {
    x: 50,
    y: 780,
    size: 14,
    font,
  });
  const pdfHash = to0xHex(sha256(await pdfDoc.save()));
  const printAnchor = await jsonPost(
    'http://127.0.0.1:4021/print/anchor-batch',
    {
      examId,
      jobRecords: [
        {
          seatId: 'C00-S01',
          pdfHash,
          operator: 'print.ops',
          copies: 1,
          status: 'printed',
          timestamp: new Date().toISOString(),
        },
      ],
    },
    centreConsoleTokens[0],
  );
  console.log(
    `[demo:all]   Offline PDF hash=${pdfHash.slice(0, 14)}... · Print Audit TX=${printAnchor.txHash}`,
  );

  console.log(
    '[demo:all] 7/7 Closing exam, tracing Centre 2 leak in Forensics Lab & marking Audited...',
  );
  await rpcSend('evm_increaseTime', [3600]);
  await rpcSend('evm_mine', []);
  await jsonPost(`http://127.0.0.1:4002/exams/${examId}/close`, {});

  const ctr2Console = await (
    await fetch(`http://127.0.0.1:4023/console/exams/${examId}`, {
      headers: { Authorization: `Bearer ${centreConsoleTokens[2]}` },
    })
  ).json();
  const leakedText = stripZeroWidth(
    ctr2Console.sections
      .flatMap((s) =>
        s.section.questions.map(
          (q, idx) =>
            `Q${idx + 1}. ${q.stem}\n` +
            q.options.map((o, oi) => `  (${['A', 'B', 'C', 'D'][oi]}) ${o.text}`).join('\n'),
        ),
      )
      .join('\n'),
  );
  const traceReport = await jsonPost('http://127.0.0.1:4003/forensics/trace', {
    examId,
    leakedText,
    accusedSeatId: 'C00-S01',
  });
  const markAudited = await jsonPost(
    `http://127.0.0.1:4003/forensics/exams/${examId}/mark-audited`,
    {},
  );
  await new Promise((r) => setTimeout(r, 800));
  const verifyRes = await (await fetch(`http://127.0.0.1:4000/audit/${examId}/verify`)).json();

  const eventsData = await (await fetch('http://127.0.0.1:4000/events?limit=250')).json();
  const txHashes = Array.from(new Set(eventsData.events.map((e) => e.txHash)));

  fs.writeFileSync(
    path.join(rootDir, 'docs', 'demo-tx-hashes.json'),
    JSON.stringify(
      {
        recordedAt: new Date().toISOString(),
        examId,
        preparationTxCount: prep.txHashes.length,
        onlineSessionBatchTxHash: sessionTxHash,
        onlineScoreEarned: cbtSubmit.scoreEarned,
        onlineScoreTotal: cbtSubmit.scoreTotal,
        offlinePrintBatchTxHash: printAnchor.txHash,
        markAuditedTxHash: markAudited.txHash,
        topForensicSuspect: traceReport.trace.rankedSuspects[0]?.centreId,
        forensicScore: traceReport.trace.rankedSuspects[0]?.score,
        onChainMerkleVerified: traceReport.merkleVerification?.onChainMerkleVerified,
        auditChainVerified: verifyRes.verified,
        totalUniqueTxHashes: txHashes.length,
        txHashes,
      },
      null,
      2,
    ),
    'utf8',
  );

  console.log(
    `[demo:all] COMPLETE! Exam #${examId} Audited | Online+Offline flows OK | AuditChain=${verifyRes.verified} | Forensics Top=${traceReport.trace.rankedSuspects[0]?.centreId} (Merkle=${traceReport.merkleVerification?.onChainMerkleVerified}) | Saved ${txHashes.length} TX hashes -> docs/demo-tx-hashes.json`,
  );

  if (keepAlive) {
    console.log('[demo:all] --keep-alive set. Services remain live. Press Ctrl+C to shut down.');
    await new Promise(() => {});
  }
} finally {
  if (!keepAlive) cleanup();
}
