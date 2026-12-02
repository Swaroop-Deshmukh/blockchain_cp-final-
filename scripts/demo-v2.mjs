#!/usr/bin/env node
/**
 * PaperGuard v2 demo helper.
 *
 *   pnpm demo:v2          Start the whole system with FIXED demo passwords (easy to type live).
 *   pnpm demo:v2:stage    (second terminal) Seal exam 202601 with the double lock, open the release
 *                         window and have custodians 1–3 approve and send their unlock pieces.
 *                         Leaves the centre waiting for 09:00, ready to demonstrate the opening.
 *
 * Local Hardhat chain (chainId 31337) only. See docs/demo.md for the click-by-click script.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEMO = {
  board: 'demo-board-2026',
  custodians: [
    'demo-cust1-2026',
    'demo-cust2-2026',
    'demo-cust3-2026',
    'demo-cust4-2026',
    'demo-cust5-2026',
  ],
  centres: ['demo-centre1-2026', 'demo-centre2-2026', 'demo-centre3-2026'],
  officials: 'Official#2026!',
  examId: '202601',
};

const mode = process.argv[2] ?? 'start';

if (mode === 'start') {
  const env = {
    ...process.env,
    BOARD_PASSPHRASE: DEMO.board,
    OFFICIALS_KEYFILE_PASSWORD: DEMO.officials,
    ...Object.fromEntries(DEMO.custodians.map((p, i) => [`CUSTODIAN_${i + 1}_PASSPHRASE`, p])),
    ...Object.fromEntries(DEMO.centres.map((p, i) => [`CENTRE_${i}_PASSPHRASE`, p])),
  };
  console.log('[demo] Starting PaperGuard with fixed demo passwords (see docs/demo.md)…');
  const child = spawn(
    process.execPath,
    [path.join(root, 'scripts', 'dev-all.mjs'), ...process.argv.slice(3)],
    {
      cwd: root,
      env,
      stdio: 'inherit',
    },
  );
  child.on('exit', (code) => process.exit(code ?? 0));
} else if (mode === 'stage') {
  await stage();
} else {
  console.error('Usage: node scripts/demo-v2.mjs [start|stage]');
  process.exit(1);
}

async function stage() {
  const rpc = async (method, params = []) => {
    const res = await fetch('http://127.0.0.1:8545', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return (await res.json()).result;
  };
  const call = async (url, { method = 'GET', body, token } = {}) => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${j.error ?? ''}`);
    return j;
  };

  try {
    await call('http://127.0.0.1:4002/health');
  } catch {
    console.error('[demo] The system is not running. Start it first with: pnpm demo:v2');
    process.exit(1);
  }

  const examId = DEMO.examId;
  const now = parseInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp, 16);
  const topics = [
    'Thermodynamics',
    'Electrostatics',
    'Kinematics',
    'Optics',
    'Waves',
    'Capacitance',
  ];
  const section = (s) => ({
    id: `sec-${s + 1}`,
    title: s === 0 ? 'Physics' : 'Mathematics',
    questions: topics.map((t, i) => ({
      id: `S${s + 1}Q${i + 1}`,
      stem: `${t}: {{person}} must {{syn:compute}} the value ${10 + i} {{unit}} and {{syn:verify}} it.`,
      options: [
        { id: 'A', text: `${(10 + i) * 2} for ${t}` },
        { id: 'B', text: `${(10 + i) * 3} for ${t}` },
        { id: 'C', text: `${15 + i} for ${t}` },
        { id: 'D', text: `${20 + i} for ${t}` },
      ],
      correctOptionId: 'A',
      contentCases: [
        {
          id: 'c0',
          substitutions: { person: i % 2 ? 'Bhavna' : 'Aarav', unit: 'scalars' },
          correctOptionId: 'A',
        },
        {
          id: 'c1',
          substitutions: { person: i % 2 ? 'Leela' : 'Karan', unit: 'vectors' },
          correctOptionId: 'A',
        },
      ],
      marks: 2,
    })),
  });
  const paper = {
    examId,
    title: 'Board Physics & Mathematics — Class XII',
    version: '1.0.0',
    synonymAllowlist: { compute: ['calculate', 'compute'], verify: ['validate', 'verify'] },
    sections: [section(0), section(1)],
  };
  // release window opens in 2 min and lasts 8 min; paper opens 60 min before the start
  const schedule = {
    releaseWindowStart: now + 120,
    releaseWindowEnd: now + 600,
    startTime: now + 600 + 3720,
    endTime: now + 600 + 3720 + 7200,
  };

  console.log(`[demo] 1/4 Board seals exam ${examId} with the double lock (public keys only)…`);
  const sealed = await call('http://127.0.0.1:4002/v2/exams/prepare-and-lock', {
    method: 'POST',
    body: {
      examId,
      paper,
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['SEAT-001', 'SEAT-002', 'SEAT-003', 'SEAT-004'],
      schedule,
      releaseMode: 'double_lock',
    },
  });
  console.log(
    `       sealed · time-lock round ${sealed.timelockRound} · ${sealed.txHashes.length} transactions`,
  );

  console.log('[demo] 2/4 Skipping chain time to the release window and opening it…');
  await rpc('evm_increaseTime', [130]);
  await rpc('evm_mine');
  await call(`http://127.0.0.1:4002/exams/${examId}/open-window`, { method: 'POST', body: {} });

  console.log(
    '[demo] 3/4 Custodians 1, 2, 3 approve and send unlock pieces to every centre committee…',
  );
  for (const n of [1, 2, 3]) {
    const { token } = await call(`http://127.0.0.1:${4010 + n}/console/unlock`, {
      method: 'POST',
      body: { passphrase: DEMO.custodians[n - 1] },
    });
    await call(`http://127.0.0.1:${4010 + n}/exams/${examId}/approve-and-deliver`, {
      method: 'POST',
      body: {},
      token,
    });
  }
  for (const n of [1, 2]) {
    const { token } = await call(`http://127.0.0.1:${4010 + n}/console/unlock`, {
      method: 'POST',
      body: { passphrase: DEMO.custodians[n - 1] },
    });
    await call(`http://127.0.0.1:${4010 + n}/exams/${examId}/deliver`, {
      method: 'POST',
      body: {},
      token,
    });
  }

  console.log(
    '[demo] 4/4 Done. Exam 202601 is RELEASED; centres can sync. The time key is not out yet.',
  );
  console.log('');
  console.log('  Next: open http://127.0.0.1:5173/centre/opening');
  console.log(`        Exam ID ${examId} · passphrase ${DEMO.centres[0]} · Unlock console · Sync`);
  console.log('        Then follow "Act 3" in docs/demo.md.');
}
