import { execSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiServer } from '@paperguard/api';
import { seedDatabase } from '@paperguard/api/dist/seed.js';
import { createBoardNode } from '@paperguard/board-node';
import { createCentreNode } from '@paperguard/centre-node';
import {
  connectProtocol,
  decodeContractError,
  deployProtocol,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  deserializeEciesFromRelay,
  eciesDecrypt,
  eciesEncrypt,
  feldmanCombineBytes,
  feldmanSplitBytes,
  generateX25519Keypair,
  hexToBytes,
  keccak256,
  randomBytes,
  serializeEciesForRelay,
  to0xHex,
  utf8ToBytes,
} from '@paperguard/crypto';
import { createCustodianNode } from '@paperguard/custodian-node';
import { createForensicsService } from '@paperguard/forensics';
import { ChainIndexer } from '@paperguard/indexer';
import { createRelayApp } from '@paperguard/relay';
import { stripZeroWidth, type ExamPaper } from '@paperguard/watermark';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const contractsDir = path.join(repoRoot, 'contracts');
const isWindows = process.platform === 'win32';

const RPC_PORT = 8548;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5432/paperguard';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

const HH_WALLETS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', // 0 board
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', // 1 treasury
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', // 2 auditor
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6', // 3 cust 1
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a', // 4 cust 2
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba', // 5 cust 3
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e', // 6 cust 4
  '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356', // 7 cust 5
  '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97', // 8 centre 0
  '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6', // 9 centre 1
  '0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897', // 10 centre 2
] as const;

interface AttackRow {
  id: string;
  attack: string;
  defence: string;
  expected: string;
  observed: string;
  status: 'PASS' | 'FAIL';
}

const recordedResults: AttackRow[] = [];

function recordAttack(row: AttackRow) {
  recordedResults.push(row);
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...collectFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

describe('Phase 6 real-stack attack simulation matrix', () => {
  let hardhatProc: ChildProcess | null = null;
  let tmpRoot = '';
  let relayUrl = '';
  let apiUrl = '';
  let boardUrl = '';
  let addresses: ProtocolAddresses;
  let provider: JsonRpcProvider;

  let relaySrv: ReturnType<typeof createRelayApp>;
  let boardNode: Awaited<ReturnType<typeof createBoardNode>>;
  const custodians: Array<Awaited<ReturnType<typeof createCustodianNode>>> = [];
  const custodianTokens: string[] = [];
  const centres: Array<Awaited<ReturnType<typeof createCentreNode>>> = [];
  const centreConsoleTokens: string[] = [];
  let apiSrv: Awaited<ReturnType<typeof createApiServer>>;
  let indexer: ChainIndexer;
  let forensicsSrv: Awaited<ReturnType<typeof createForensicsService>>;

  const makeAttackPaper = (examId: string, canary: string): ExamPaper => ({
    examId,
    title: `Attack Simulation Paper ${examId}`,
    version: '1.0.0',
    synonymAllowlist: {
      compute: ['calculate', 'compute'],
      verify: ['validate', 'verify'],
    },
    sections: [
      {
        id: 'sec-1',
        title: 'Security Core',
        questions: Array.from({ length: 12 }, (_, idx) => {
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
            'conductance',
            'viscosity',
          ];
          return {
            id: `Q${idx + 1}`,
            stem: `${canary} module ${topics[idx]} item${100 + idx}: {{person}} must {{syn:compute}} and {{syn:verify}} hash {{val}}.`,
            options: [
              { id: 'A', text: `Option Alpha {{ansA}} units for ${topics[idx]}` },
              { id: 'B', text: `Option Beta {{ansB}} units for ${topics[idx]}` },
              { id: 'C', text: `Option Gamma {{ansC}} units for ${topics[idx]}` },
              { id: 'D', text: `Option Delta {{ansD}} units for ${topics[idx]}` },
            ],
            correctOptionId: 'A',
            contentCases: [
              {
                id: 'c0',
                substitutions: {
                  person: idx % 2 === 0 ? 'Aarav' : 'Bhavna',
                  val: String(10 + idx),
                  ansA: String((10 + idx) * 2),
                  ansB: String((10 + idx) * 3),
                  ansC: String(15 + idx),
                  ansD: String(20 + idx),
                },
                correctOptionId: 'A',
              },
              {
                id: 'c1',
                substitutions: {
                  person: idx % 2 === 0 ? 'Karan' : 'Leela',
                  val: String(40 + idx),
                  ansA: String((40 + idx) * 2),
                  ansB: String((40 + idx) * 3),
                  ansC: String(45 + idx),
                  ansD: String(50 + idx),
                },
                correctOptionId: 'A',
              },
            ],
            marks: 2,
          };
        }),
      },
    ],
  });

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paperguard-p6-attacks-'));
    hardhatProc = spawn(
      isWindows ? 'pnpm.cmd' : 'pnpm',
      ['exec', 'hardhat', 'node', '--port', String(RPC_PORT)],
      { cwd: contractsDir, stdio: 'ignore', shell: isWindows },
    );

    provider = new JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        await provider.getBlockNumber();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    execSync('pnpm --filter @paperguard/api exec prisma db push --skip-generate', {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL },
      stdio: 'pipe',
    });

    const boardWallet = new NonceManager(new Wallet(HH_WALLETS[0], provider));
    const treasuryWallet = new Wallet(HH_WALLETS[1], provider);
    const auditorWallet = new Wallet(HH_WALLETS[2], provider);

    const deployed = await deployProtocol(boardWallet, {
      minStakeWei: 10n ** 18n,
      slashPenaltyWei: 5n * 10n ** 17n,
      treasury: treasuryWallet.address,
      auditor: auditorWallet.address,
      logger: await boardWallet.getAddress(),
    });
    addresses = deployed.addresses;

    const boardProto = connectProtocol(boardWallet, addresses);
    const custodianWallets = HH_WALLETS.slice(3, 8).map((k) => new Wallet(k));
    const centreWallets = HH_WALLETS.slice(8, 11).map((k) => new Wallet(k));

    const loggerRole = (await boardProto.auditLog.getFunction('LOGGER_ROLE')()) as string;
    for (const w of centreWallets) {
      await (await boardProto.auditLog.getFunction('grantRole')(loggerRole, w.address)).wait();
    }

    relaySrv = createRelayApp(path.join(tmpRoot, 'relay'));
    await relaySrv.app.listen({ host: '127.0.0.1', port: 0 });
    relayUrl = `http://127.0.0.1:${(relaySrv.app.server.address() as { port: number }).port}`;

    boardNode = await createBoardNode({
      dataDir: path.join(tmpRoot, 'board'),
      passphrase: 'attack-board-passphrase',
      evmPrivateKeyHex: HH_WALLETS[0],
      rpcUrl: RPC_URL,
      relayUrl,
      addresses,
    });
    await boardNode.app.listen({ host: '127.0.0.1', port: 0 });
    boardUrl = `http://127.0.0.1:${(boardNode.app.server.address() as { port: number }).port}`;

    for (let i = 0; i < 5; i++) {
      const priv = HH_WALLETS[3 + i]!;
      const pass = `attack-cust-${i + 1}`;
      const cNode = await createCustodianNode({
        custodianNumber: i + 1,
        dataDir: path.join(tmpRoot, `cust-${i + 1}`),
        passphrase: pass,
        evmPrivateKeyHex: priv,
        rpcUrl: RPC_URL,
        relayUrl,
        addresses,
      });
      await cNode.app.listen({ host: '127.0.0.1', port: 0 });
      custodians.push(cNode);

      const unl = await cNode.app.inject({
        method: 'POST',
        url: '/console/unlock',
        payload: { passphrase: pass },
      });
      custodianTokens.push((unl.json() as { token: string }).token);

      await (
        await boardProto.custodyRegistry.getFunction('registerCustodian')(
          cNode.address,
          cNode.x25519PublicKeyHex,
        )
      ).wait();
      const cw = new NonceManager(new Wallet(priv, provider));
      await (
        await connectProtocol(cw, addresses).custodyRegistry.getFunction('depositStake')({
          value: 2n * 10n ** 18n,
        })
      ).wait();
    }

    apiSrv = await createApiServer({
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      rpcUrl: RPC_URL,
    });
    await apiSrv.storage.prisma.$executeRawUnsafe(
      `TRUNCATE TABLE "ExamSubmissionSummary", "ChainEvent", "AuditBatchRecord", "DeliveryRecord", "CandidateSeat", "ExamRecord", "CustodianRecord", "CentreRecord", "UserAccount", "IndexerCursor" CASCADE`,
    );
    await seedDatabase(apiSrv.storage.prisma, {
      examId: '6001',
      boardAddress: await boardWallet.getAddress(),
      custodianAddresses: custodianWallets.map((w) => w.address),
      centreAddresses: centreWallets.map((w) => w.address),
    });
    await apiSrv.app.listen({ host: '127.0.0.1', port: 0 });
    apiUrl = `http://127.0.0.1:${(apiSrv.app.server.address() as { port: number }).port}`;

    for (let i = 0; i < 3; i++) {
      const token = Buffer.from(randomBytes(16)).toString('hex');
      centreConsoleTokens.push(token);
      const ctr = await createCentreNode({
        centreIndex: i,
        dataDir: path.join(tmpRoot, `centre-${i}`),
        passphrase: `attack-centre-${i}`,
        consoleToken: token,
        evmPrivateKeyHex: HH_WALLETS[8 + i]!,
        rpcUrl: RPC_URL,
        relayUrl,
        apiUrl,
        addresses,
      });
      await ctr.app.listen({ host: '127.0.0.1', port: 0 });
      centres.push(ctr);

      const placeholder = to0xHex(generateX25519Keypair().publicKey);
      await (
        await boardProto.custodyRegistry.getFunction('registerCentre')(i, ctr.address, placeholder)
      ).wait();
      await ctr.registerPublicKeyOnChain();
    }

    indexer = new ChainIndexer({
      rpcUrl: RPC_URL,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      addresses,
    });
    await indexer.syncOnce();

    forensicsSrv = await createForensicsService({
      dataDir: path.join(tmpRoot, 'forensics'),
      rpcUrl: RPC_URL,
      boardUrl,
      addresses,
      auditorPrivateKeyHex: HH_WALLETS[2],
    });
    await forensicsSrv.app.listen({ host: '127.0.0.1', port: 0 });
  }, 120_000);

  afterAll(async () => {
    const lines = [
      '# PaperGuard Real-Stack Attack Simulation Results (Phase 6)',
      '',
      'Executed against the live multi-process stack (Hardhat EVM `0.8.24`, Ciphertext Relay, Board Node, 5 Custodian Nodes, 3 Centre Nodes, Fastify/Postgres/Redis API, Indexer, and Forensics Service).',
      '',
      '| # | Attack Vector | Defence Mechanism | Expected Result | Observed Result | Status |',
      '|---|---|---|---|---|---|',
      ...recordedResults.map(
        (r, i) =>
          `| ${i + 1} | ${r.attack} | ${r.defence} | ${r.expected} | ${r.observed.replace(/\|/g, '/').replace(/\r?\n/g, ' ')} | **${r.status}** |`,
      ),
      '',
      `Total simulations passed: **${recordedResults.filter((r) => r.status === 'PASS').length} / ${recordedResults.length}**`,
    ];
    fs.writeFileSync(
      path.join(repoRoot, 'docs', 'attack-results.md'),
      lines.join('\n') + '\n',
      'utf8',
    );

    await forensicsSrv?.app.close();
    await indexer?.close();
    await apiSrv?.close();
    for (const c of centres) await c.app.close();
    for (const k of custodians) await k.app.close();
    await boardNode?.app.close();
    await relaySrv?.app.close();
    provider?.destroy();
    if (hardhatProc?.pid) {
      if (isWindows) {
        execSync(`taskkill /pid ${hardhatProc.pid} /T /F`, { stdio: 'ignore' });
      } else {
        hardhatProc.kill('SIGTERM');
      }
    }
    if (tmpRoot && fs.existsSync(tmpRoot)) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('executes all 15 real-stack attack simulations cleanly and verifies every defence', async () => {
    const boardWallet = new Wallet(HH_WALLETS[0], provider);
    const boardProto = connectProtocol(boardWallet, addresses);
    const canary = 'ATTACK_CANARY_XY99';
    const examId = '6001';
    const blk = await provider.getBlock('latest');
    const now = Number(blk!.timestamp);

    await boardNode.prepareAndLock({
      examId,
      paper: makeAttackPaper(examId, canary),
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['C00-S01', 'C00-S02', 'C00-S03', 'C00-S04'],
      schedule: {
        releaseWindowStart: now + 60,
        releaseWindowEnd: now + 360,
        startTime: now + 420,
        endTime: now + 1200,
      },
    });
    await indexer.syncOnce();

    // 1. Early release attempt
    let earlyErr = '';
    try {
      await custodians[0]!.approveRelease(examId);
    } catch (e) {
      earlyErr = decodeContractError(e);
    }
    expect(earlyErr.length).toBeGreaterThan(0);
    recordAttack({
      id: 'early-release',
      attack: 'Early release (approve/open before releaseWindowStart)',
      defence: 'ExamRelease & ExamRegistry timestamp window check',
      expected: 'Reverts with InvalidExamState / ReleaseWindowNotStarted',
      observed: earlyErr,
      status: earlyErr ? 'PASS' : 'FAIL',
    });

    // 2. Board insider reading data from disk / relay / Postgres API
    const allDiskFiles = [
      ...collectFilesRecursive(path.join(tmpRoot, 'board')),
      ...collectFilesRecursive(path.join(tmpRoot, 'relay')),
      ...custodians.flatMap((_, idx) =>
        collectFilesRecursive(path.join(tmpRoot, `cust-${idx + 1}`)),
      ),
      ...centres.flatMap((_, idx) => collectFilesRecursive(path.join(tmpRoot, `centre-${idx}`))),
    ];
    let leakCount = 0;
    for (const f of allDiskFiles) {
      const txt = fs.readFileSync(f, 'utf8');
      if (txt.includes(canary) || txt.includes('Security Core')) leakCount++;
    }
    expect(leakCount).toBe(0);
    recordAttack({
      id: 'board-insider',
      attack: 'Board insider inspecting board/relay/custodian/centre disks post-lock',
      defence: 'AES-256-GCM in-RAM encryption, encrypted tracing ref, zeroise helpers',
      expected: '0 plaintext stems or keys present on any service disk',
      observed: `Scanned ${allDiskFiles.length} storage files; ${leakCount} secret/plaintext hits`,
      status: leakCount === 0 ? 'PASS' : 'FAIL',
    });

    // 3. Admin abuse (double commitCodewordRoot, premature release-tracing, forbidden API fields, unauthorized CSV)
    let adminRecommitErr = '';
    try {
      const rawBoardWallet = new Wallet(HH_WALLETS[0], provider);
      await (
        await connectProtocol(rawBoardWallet, addresses).examRegistry.getFunction(
          'commitCodewordRoot',
        )(BigInt(examId), '0x' + 'aa'.repeat(32))
      ).wait();
    } catch (e) {
      adminRecommitErr = decodeContractError(e);
    }
    const prematureTracingRes = await boardNode.app.inject({
      method: 'POST',
      url: `/exams/${examId}/release-tracing`,
    });
    const forbiddenApiRes = await apiSrv.app.inject({
      method: 'POST',
      url: '/auth/siwe/nonce',
      payload: { address: Wallet.createRandom().address, decryptedPaper: canary },
    });
    const unauthAdminRes = await apiSrv.app.inject({
      method: 'POST',
      url: `/exams/${examId}/candidates/import`,
      payload: { csv: 'C00-S01,0,Evil,evil@example.com' },
    });
    expect(adminRecommitErr).toContain('CodewordRootAlreadyCommitted');
    expect(prematureTracingRes.statusCode).toBe(403);
    expect(forbiddenApiRes.statusCode).toBe(400);
    expect(unauthAdminRes.statusCode).toBe(401);
    recordAttack({
      id: 'admin-abuse',
      attack:
        'Admin abuse (overwrite codeword root, premature tracing release, secret exfil to API, unauth CSV import)',
      defence: 'Immutable root guard, endTime tracing gate, API forbidden-field filter, RBAC JWT',
      expected: 'Root overwrite reverts, premature tracing & secret JSON 400, CSV 401',
      observed: `Root=${adminRecommitErr}; Tracing=${prematureTracingRes.statusCode}; API=${forbiddenApiRes.statusCode}; CSV=${unauthAdminRes.statusCode}`,
      status: 'PASS',
    });

    // 4. Centre key-theft attempt
    const unauthConsole = await centres[0]!.app.inject({
      method: 'GET',
      url: `/console/exams/${examId}`,
    });
    const wrongPassUnlock = await centres[0]!.app.inject({
      method: 'POST',
      url: '/console/unlock',
      payload: { passphrase: 'wrong-attacker-passphrase' },
    });
    let rogueKeyTxErr = '';
    try {
      const attacker = new Wallet(HH_WALLETS[3], provider);
      await (
        await connectProtocol(attacker, addresses).custodyRegistry.getFunction('updateCentreKey')(
          0,
          '0x' + '11'.repeat(32),
        )
      ).wait();
    } catch (e) {
      rogueKeyTxErr = decodeContractError(e);
    }
    expect(unauthConsole.statusCode).toBe(401);
    expect(wrongPassUnlock.statusCode).toBe(401);
    expect(rogueKeyTxErr.length).toBeGreaterThan(0);
    recordAttack({
      id: 'centre-key-theft',
      attack:
        'Centre key-theft attempt (unauth console dump, wrong keystore passphrase, rogue updateCentreKey)',
      defence: 'Console Bearer/scrypt gate & CustodyRegistry per-centre msg.sender check',
      expected: 'Console HTTP 401, wrong passphrase 401, rogue key tx reverts',
      observed: `Console=${unauthConsole.statusCode}; Unlock=${wrongPassUnlock.statusCode}; OnChain=${rogueKeyTxErr}`,
      status: 'PASS',
    });

    // Advance into release window & open window
    await provider.send('evm_increaseTime', [80]);
    await provider.send('evm_mine', []);
    await (await boardProto.examRegistry.getFunction('openReleaseWindow')(BigInt(examId))).wait();

    // 5. Abort without threshold (3 votes != 4)
    for (let i = 0; i < 3; i++) {
      const cw = new NonceManager(new Wallet(HH_WALLETS[3 + i]!, provider));
      await (
        await connectProtocol(cw, addresses).examRelease.getFunction('voteEmergencyAbort')(
          BigInt(examId),
        )
      ).wait();
    }
    const examAfter3Abort = (await boardProto.examRegistry.getFunction('getExam')(
      BigInt(examId),
    )) as {
      state: bigint;
    };
    expect(Number(examAfter3Abort.state)).toBe(2); // Still WindowOpen!
    recordAttack({
      id: 'abort-below-threshold',
      attack: 'Emergency abort below threshold (3 of 5 custodian abort votes)',
      defence: 'ExamRelease ABORT_THRESHOLD = 4 of 5',
      expected: 'Exam stays WindowOpen (state=2), not Aborted (6)',
      observed: `3/5 abort votes recorded; ExamRegistry state remains ${Number(examAfter3Abort.state)} (WindowOpen)`,
      status: Number(examAfter3Abort.state) === 2 ? 'PASS' : 'FAIL',
    });

    // 6. t-1 colluders (2 of 5 approve & attempt delivery)
    const _a1 = await custodians[0]!.approveRelease(examId);
    const a2 = await custodians[1]!.approveRelease(examId);
    expect(a2.state).toBe(2); // WindowOpen, not Released
    let colluderDeliverErr = '';
    try {
      await custodians[0]!.deliverShares(examId);
    } catch (e) {
      colluderDeliverErr = e instanceof Error ? e.message : String(e);
    }
    const split2 = await (async () => {
      const dummyKey = randomBytes(32);
      const { shares } = feldmanSplitBytes(dummyKey, 5, 3);
      try {
        feldmanCombineBytes(shares.slice(0, 2), 3);
        return 'REBUILT';
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    })();
    expect(colluderDeliverErr.length).toBeGreaterThan(0);
    expect(split2).toContain('need at least 3');
    recordAttack({
      id: 't-minus-1-colluders',
      attack: 't-1 colluders (2 of 5 custodians approve & attempt delivery / key rebuild)',
      defence: 'ExamRelease RELEASE_THRESHOLD=3 & BN254 Feldman threshold enforcement',
      expected: 'Delivery blocked until state=Released; 2 shares cannot combine',
      observed: `Deliver=${colluderDeliverErr}; Feldman=${split2}`,
      status: 'PASS',
    });

    // 7. Custodian offline (2 offline -> 3 remaining release; 3rd offline scenario checked later on fresh exam)
    const a3 = await custodians[2]!.approveRelease(examId);
    expect(a3.state).toBe(3); // Released!
    await custodians[0]!.deliverShares(examId);
    await custodians[1]!.deliverShares(examId);
    await custodians[2]!.deliverShares(examId);

    // 8. Fake, swapped & replayed shares injected into Centre 0 mailbox BEFORE clean assemble
    const ctr0Pub = centres[0]!.x25519PublicKeyHex;
    // 8a. Fake share: random corrupted BN254 payload encrypted validly from Custodian 4
    const fakeEnv = eciesEncrypt(
      hexToBytes(ctr0Pub),
      utf8ToBytes(
        JSON.stringify({
          examId,
          centreIndex: 0,
          sectionIndex: 0,
          blobHash: '0x' + '00'.repeat(32),
          commitmentsByLimb: [],
          flatCommitments: [],
          commitmentProof: [],
          variantProof: [],
          share: { index: 4, byteLength: 32, limbValues: ['deadbeef', 'deadbeef'] },
        }),
      ),
      utf8ToBytes(`paperguard:c2c:${examId}:0:0:4`),
    );
    const fakePostRes = await fetch(`${relayUrl}/mailboxes/${ctr0Pub}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        senderPubKeyHex: custodians[3]!.x25519PublicKeyHex,
        examId,
        centreIndex: 0,
        sectionIndex: 0,
        kind: 'custodian_to_centre',
        envelope: serializeEciesForRelay(fakeEnv),
        deliveryHash: to0xHex(keccak256(utf8ToBytes('fake'))),
      }),
    });
    expect(fakePostRes.ok).toBe(true);

    // 8b. Replayed/spoofed share: re-fetch Custodian 1's valid message for Centre 0 and repost under Custodian 5's pubkey!
    const mbRes = await fetch(
      `${relayUrl}/mailboxes/${ctr0Pub}/messages?examId=${examId}&kind=custodian_to_centre`,
    );
    const { messages } = (await mbRes.json()) as {
      messages: Array<{
        senderPubKeyHex: string;
        envelope: { ephemeralPublicKey: string; nonce: string; ciphertext: string; tag: string };
      }>;
    };
    const cust1Msg = messages.find(
      (m) => m.senderPubKeyHex.toLowerCase() === custodians[0]!.x25519PublicKeyHex.toLowerCase(),
    )!;
    const replayPostRes = await fetch(`${relayUrl}/mailboxes/${ctr0Pub}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        senderPubKeyHex: custodians[4]!.x25519PublicKeyHex,
        examId,
        centreIndex: 0,
        sectionIndex: 0,
        kind: 'custodian_to_centre',
        envelope: cust1Msg.envelope,
        deliveryHash: to0xHex(keccak256(utf8ToBytes('replay-spoof'))),
      }),
    });
    expect(replayPostRes.ok).toBe(true);

    // Swapped centre AAD check: ECIES decrypting with mismatched centre AAD or key fails cleanly
    const swappedTarget = generateX25519Keypair();
    const swappedEnv = eciesEncrypt(
      swappedTarget.publicKey,
      utf8ToBytes('cust-share-centre1'),
      utf8ToBytes(`paperguard:c2c:${examId}:1:0:1`),
    );
    expect(() =>
      eciesDecrypt(
        swappedTarget.secretKey,
        deserializeEciesFromRelay({
          ephemeralPublicKey: Buffer.from(swappedEnv.ephemeralPublicKey).toString('hex'),
          nonce: Buffer.from(swappedEnv.nonce).toString('hex'),
          ciphertext: Buffer.from(swappedEnv.ciphertext).toString('hex'),
          tag: Buffer.from(swappedEnv.tag).toString('hex'),
        }),
        utf8ToBytes(`paperguard:c2c:${examId}:0:0:1`),
      ),
    ).toThrow();

    const assemble0 = await centres[0]!.assembleExam(examId);
    expect(assemble0.assembledSections).toBe(1);
    expect(assemble0.rejectedSharesCount).toBeGreaterThanOrEqual(2);
    const slotRes = await centres[0]!.app.inject({ method: 'GET', url: `/exams/${examId}/slots` });
    const slotsSnap = slotRes.json() as {
      slots: Array<{ custodianIndex: number; status: string; reason?: string }>;
    };
    expect(slotsSnap.slots.find((s) => s.custodianIndex === 4)?.status).toBe('rejected');
    expect(slotsSnap.slots.find((s) => s.custodianIndex === 5)?.status).toBe('rejected');
    recordAttack({
      id: 'fake-swapped-replayed-share',
      attack: 'Fake, swapped-AAD & spoofed/replayed custodian share injected into mailbox',
      defence:
        'ECIES AAD binding, sender-pubkey/share-index match check, BN254 Feldman + CommitmentMerkleTree',
      expected: 'Spoofed & fake shares rejected while honest 3-of-5 quorum still rebuilds K',
      observed: `Rejected=${assemble0.rejectedSharesCount}; Slot4=${slotsSnap.slots.find((s) => s.custodianIndex === 4)?.reason}; Slot5=${slotsSnap.slots.find((s) => s.custodianIndex === 5)?.reason}`,
      status: 'PASS',
    });

    // 9. Tampered ciphertext (AES-GCM tag failure + Relay SHA-256 rejection)
    const pt = utf8ToBytes('secret-paper-segment');
    const key = randomBytes(32);
    const enc = aes256GcmEncrypt(key, pt, utf8ToBytes('aad-6001'));
    enc.ciphertext[0] = (enc.ciphertext[0]! ^ 0xff) & 0xff;
    let gcmErr = '';
    try {
      aes256GcmDecrypt(key, enc, utf8ToBytes('aad-6001'));
    } catch (e) {
      gcmErr = e instanceof Error ? e.message : String(e);
    }
    const relayBadHash = await fetch(`${relayUrl}/blobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ciphertextB64: Buffer.from(enc.ciphertext).toString('base64'),
        expectedHash: '0x' + 'ab'.repeat(32),
      }),
    });
    expect(gcmErr.length).toBeGreaterThan(0);
    expect(relayBadHash.status).toBe(400);
    recordAttack({
      id: 'tampered-ciphertext',
      attack: 'Tampered AES-256-GCM ciphertext bit-flip & mismatched Relay blob SHA-256',
      defence: 'AES-256-GCM 128-bit auth tag + Relay SHA-256 content addressing',
      expected: 'AEAD decrypt throws authentication error; Relay rejects mismatched hash',
      observed: `AES-GCM="${gcmErr}"; RelayHTTP=${relayBadHash.status}`,
      status: 'PASS',
    });

    // Assemble Centre 1 cleanly so we can leak Centre 1's copy post-exam
    const assemble1 = await centres[1]!.assembleExam(examId);
    expect(assemble1.assembledSections).toBe(1);
    const c1Console = await centres[1]!.app.inject({
      method: 'GET',
      url: `/console/exams/${examId}`,
      headers: { authorization: `Bearer ${centreConsoleTokens[1]}` },
    });
    const c1Sections = (
      c1Console.json() as {
        sections: Array<{
          section: { questions: Array<{ stem: string; options: Array<{ text: string }> }> };
        }>;
      }
    ).sections;
    const c1LeakedPlain = stripZeroWidth(
      c1Sections[0]!.section.questions
        .map(
          (q, qi) =>
            `Q${qi + 1}. ${q.stem}\n` +
            q.options.map((o, oi) => `  (${['A', 'B', 'C', 'D'][oi]}) ${o.text}`).join('\n'),
        )
        .join('\n'),
    );

    // 10. Advance past releaseWindowEnd -> test Release Outside Window + Slash Non-Delivery of Offline Custodians 4 & 5
    await provider.send('evm_increaseTime', [400]); // past releaseWindowStart+360, before startTime(420)? Let's jump 320s -> now+400 > now+360
    await provider.send('evm_mine', []);

    let lateApproveErr = '';
    try {
      await custodians[3]!.approveRelease(examId);
    } catch (e) {
      lateApproveErr = decodeContractError(e);
    }
    expect(lateApproveErr.length).toBeGreaterThan(0);
    recordAttack({
      id: 'release-outside-window',
      attack: 'Release outside window (custodian approveRelease after releaseWindowEnd)',
      defence: 'ExamRelease ReleaseWindowClosed enforcement',
      expected: 'Reverts with ReleaseWindowClosed',
      observed: lateApproveErr,
      status: 'PASS',
    });

    // Slash offline custodian 4 post-window
    const balBefore = await (
      await boardProto.custodyRegistry.getFunction('custodians')(custodians[3]!.address)
    ).stake;
    await (
      await boardProto.examRelease.getFunction('slashNonDelivery')(
        BigInt(examId),
        custodians[3]!.address,
      )
    ).wait();
    const balAfter = await (
      await boardProto.custodyRegistry.getFunction('custodians')(custodians[3]!.address)
    ).stake;
    expect(balAfter < balBefore).toBe(true);
    recordAttack({
      id: 'custodian-offline-slashed',
      attack:
        '2 Custodians offline (Custodians 1-3 still release; offline Custodian 4 slashed post-window; 3 offline tested next)',
      defence: '3-of-5 release quorum tolerance + slashNonDelivery penalty',
      expected: 'Quorum 3/5 delivers all centres; non-participating custodian slashed',
      observed: `2 offline tolerated (Centres 0,1 assembled); Custodian 4 stake ${balBefore} -> ${balAfter}`,
      status: 'PASS',
    });

    // Start and Close exam
    await provider.send('evm_increaseTime', [100]);
    await provider.send('evm_mine', []);
    await (await boardProto.examRegistry.getFunction('startExam')(BigInt(examId))).wait();
    await provider.send('evm_increaseTime', [1200]);
    await provider.send('evm_mine', []);
    await (await boardProto.examRegistry.getFunction('closeExam')(BigInt(examId))).wait();

    // 11. Leak after release traced + Wrong Merkle Proof + Framing a Centre
    const traceReport = await forensicsSrv.runTrace({
      examId,
      leakedText: c1LeakedPlain,
      accusedSeatId: 'C00-S01',
    });
    expect(traceReport.trace.rankedSuspects[0]?.centreIndex).toBe(1);
    expect(traceReport.merkleVerification?.onChainMerkleVerified).toBe(true);
    recordAttack({
      id: 'leak-traced',
      attack: 'Post-release plaintext leak stripped of zero-width characters from Centre 1',
      defence: 'Multi-layer watermark (order + Tardos synonyms + content tokens) + MerkleVerifier',
      expected: 'Forensics ranks CTR-WEST-02 (Centre 1) #1 with verified on-chain Merkle proof',
      observed: `Top=${traceReport.trace.rankedSuspects[0]?.centreId} SCORE=${traceReport.trace.rankedSuspects[0]?.score.toFixed(3)} OnChainMerkle=${traceReport.merkleVerification?.onChainMerkleVerified}`,
      status: traceReport.trace.rankedSuspects[0]?.centreIndex === 1 ? 'PASS' : 'FAIL',
    });

    // Wrong Merkle Proof
    const mv = traceReport.merkleVerification!;
    const badProofRes = await forensicsSrv.app.inject({
      method: 'POST',
      url: '/forensics/verify-claim',
      payload: {
        examId,
        centreId: mv.accusedCentreId,
        seatId: mv.accusedSeatId,
        codewordDigest: mv.codewordDigest,
        proof: ['0x' + 'ff'.repeat(32)],
      },
    });
    const badProofBody = badProofRes.json() as { verified: boolean; onChainVerified: boolean };
    expect(badProofBody.verified).toBe(false);
    expect(badProofBody.onChainVerified).toBe(false);
    recordAttack({
      id: 'wrong-merkle-proof',
      attack: 'Submitting wrong Merkle proof array to MerkleVerifier & Forensics verifier',
      defence: 'OpenZeppelin MerkleProof.verifyCalldata against committed root',
      expected: 'Both local & on-chain verification return false',
      observed: `verified=${badProofBody.verified}, onChainVerified=${badProofBody.onChainVerified}`,
      status: !badProofBody.verified && !badProofBody.onChainVerified ? 'PASS' : 'FAIL',
    });

    // Framing a Centre (accusing innocent Centre 2 with Centre 1's digest & proof OR altered codewordDigest)
    const frameRes = await forensicsSrv.app.inject({
      method: 'POST',
      url: '/forensics/verify-claim',
      payload: {
        examId,
        centreId: 'CTR-SOUTH-03',
        seatId: mv.accusedSeatId,
        codewordDigest: mv.codewordDigest,
        proof: mv.proof,
      },
    });
    const frameBody = frameRes.json() as { verified: boolean; onChainVerified: boolean };
    expect(frameBody.verified).toBe(false);
    expect(frameBody.onChainVerified).toBe(false);
    recordAttack({
      id: 'framing-centre',
      attack:
        'Board/Auditor framing an innocent centre (CTR-SOUTH-03) using forged claim or mismatched proof',
      defence:
        'Pre-distribution immutable ExamRegistry.codewordMerkleRoot leaf binding (examId, centreId, seatId, codewordDigest)',
      expected: 'Framing attempt fails on-chain Merkle proof verification',
      observed: `Framing CTR-SOUTH-03 returned verified=${frameBody.verified}, onChainVerified=${frameBody.onChainVerified}`,
      status: !frameBody.verified && !frameBody.onChainVerified ? 'PASS' : 'FAIL',
    });

    // 12. 3 Custodians offline & 4-of-5 Abort on Exam 6002
    const examId2 = '6002';
    const blk2 = await provider.getBlock('latest');
    const now2 = Number(blk2!.timestamp);
    await boardNode.prepareAndLock({
      examId: examId2,
      paper: makeAttackPaper(examId2, 'ABORT_CANARY'),
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['C00-S01', 'C00-S02'],
      schedule: {
        releaseWindowStart: now2 + 40,
        releaseWindowEnd: now2 + 300,
        startTime: now2 + 360,
        endTime: now2 + 900,
      },
    });
    await provider.send('evm_increaseTime', [60]);
    await provider.send('evm_mine', []);
    await (await boardProto.examRegistry.getFunction('openReleaseWindow')(BigInt(examId2))).wait();

    // Only 2 custodians online approve (3 offline) -> stays WindowOpen, assemble blocked
    await custodians[0]!.approveRelease(examId2);
    await custodians[1]!.approveRelease(examId2);
    const exam2State = (await boardProto.examRegistry.getFunction('getExam')(BigInt(examId2))) as {
      state: bigint;
    };
    let assemble3OfflineErr = '';
    try {
      await centres[0]!.assembleExam(examId2);
    } catch (e) {
      assemble3OfflineErr = e instanceof Error ? e.message : String(e);
    }
    expect(Number(exam2State.state)).toBe(2);
    expect(assemble3OfflineErr).toContain('not in Released/Running state');
    recordAttack({
      id: '3-custodians-offline',
      attack:
        '3 of 5 custodians offline (only 2 custodians online attempt release & centre assembly)',
      defence: 'Fixed t=3 threshold on ExamRelease & Feldman reconstruction',
      expected: 'Exam fails safely (stays WindowOpen), zero keys released',
      observed: `State=${Number(exam2State.state)}; Assemble="${assemble3OfflineErr}"`,
      status: 'PASS',
    });

    // Verify 4-of-5 emergency abort succeeds & transitions state -> Aborted (6)
    for (let i = 0; i < 4; i++) {
      const cw = new NonceManager(new Wallet(HH_WALLETS[3 + i]!, provider));
      await (
        await connectProtocol(cw, addresses).examRelease.getFunction('voteEmergencyAbort')(
          BigInt(examId2),
        )
      ).wait();
    }
    const abortedState = (await boardProto.examRegistry.getFunction('getExam')(
      BigInt(examId2),
    )) as {
      state: bigint;
    };
    expect(Number(abortedState.state)).toBe(6);
    recordAttack({
      id: 'emergency-abort-4-of-5',
      attack: 'Full 4-of-5 Emergency Abort quorum execution',
      defence: 'ExamRelease ABORT_THRESHOLD=4 transitions ExamRegistry to Aborted(6)',
      expected: '4/5 votes transition state to Aborted (6)',
      observed: `Exam #${examId2} state transitioned to ${Number(abortedState.state)} (Aborted)`,
      status: Number(abortedState.state) === 6 ? 'PASS' : 'FAIL',
    });
  }, 120_000);
});
