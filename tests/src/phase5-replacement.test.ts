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
import { connectProtocol, deployProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import { generateX25519Keypair, randomBytes, to0xHex } from '@paperguard/crypto';
import { createCustodianNode } from '@paperguard/custodian-node';
import { ChainIndexer } from '@paperguard/indexer';
import { createRelayApp } from '@paperguard/relay';
import type { ExamPaper } from '@paperguard/watermark';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const contractsDir = path.join(repoRoot, 'contracts');
const isWindows = process.platform === 'win32';

const RPC_PORT = 8547;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5433/paperguard';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';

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

let hardhatProc: ChildProcess | null = null;
let tmpRoot = '';
let relaySrv: ReturnType<typeof createRelayApp> | null = null;
let relayUrl = '';
let apiUrl = '';
let boardNode: Awaited<ReturnType<typeof createBoardNode>> | null = null;
const custodians: Array<Awaited<ReturnType<typeof createCustodianNode>>> = [];
const centres: Array<Awaited<ReturnType<typeof createCentreNode>>> = [];
let replacementCentre: Awaited<ReturnType<typeof createCentreNode>> | null = null;
let apiSrv: Awaited<ReturnType<typeof createApiServer>> | null = null;
let indexer: ChainIndexer | null = null;
let addresses: ProtocolAddresses;
let provider: JsonRpcProvider;
let seededSeats: Array<{ examId: string; centreIndex: number; seatId: string; admitCode: string }> =
  [];

describe('Phase 5 replacement terminal threshold unlock verification', () => {
  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paperguard-p5-replace-'));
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
    const relayPort = (relaySrv.app.server.address() as { port: number }).port;
    relayUrl = `http://127.0.0.1:${relayPort}`;

    apiSrv = await createApiServer({
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      rpcUrl: RPC_URL,
    });
    await apiSrv.storage.prisma.$executeRawUnsafe(
      `TRUNCATE TABLE "ExamSubmissionSummary", "ChainEvent", "AuditBatchRecord", "DeliveryRecord", "CandidateSeat", "ExamRecord", "CustodianRecord", "CentreRecord", "UserAccount", "IndexerCursor" CASCADE`,
    );
    const seedOut = await seedDatabase(apiSrv.storage.prisma, {
      examId: '9501',
      boardAddress: await boardWallet.getAddress(),
      custodianAddresses: custodianWallets.map((w) => w.address),
      centreAddresses: centreWallets.map((w) => w.address),
    });
    seededSeats = seedOut.seededSeats;
    await apiSrv.app.listen({ host: '127.0.0.1', port: 0 });
    const apiPort = (apiSrv.app.server.address() as { port: number }).port;
    apiUrl = `http://127.0.0.1:${apiPort}`;

    boardNode = await createBoardNode({
      dataDir: path.join(tmpRoot, 'board'),
      passphrase: 'replace-board-passphrase',
      evmPrivateKeyHex: HH_WALLETS[0],
      rpcUrl: RPC_URL,
      relayUrl,
      addresses,
    });

    for (let i = 0; i < 5; i++) {
      const priv = HH_WALLETS[3 + i]!;
      const cNode = await createCustodianNode({
        custodianNumber: i + 1,
        dataDir: path.join(tmpRoot, `cust-${i + 1}`),
        passphrase: `replace-cust-${i + 1}`,
        evmPrivateKeyHex: priv,
        rpcUrl: RPC_URL,
        relayUrl,
        addresses,
      });
      custodians.push(cNode);

      await (
        await boardProto.custodyRegistry.getFunction('registerCustodian')(
          cNode.address,
          cNode.x25519PublicKeyHex,
        )
      ).wait();
      const cWallet = new NonceManager(new Wallet(priv, provider));
      await (
        await connectProtocol(cWallet, addresses).custodyRegistry.getFunction('depositStake')({
          value: 2n * 10n ** 18n,
        })
      ).wait();
    }

    for (let i = 0; i < 3; i++) {
      const token = Buffer.from(randomBytes(16)).toString('hex');
      const ctr = await createCentreNode({
        centreIndex: i,
        dataDir: path.join(tmpRoot, `centre-${i}`),
        passphrase: `replace-centre-${i}`,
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
  }, 120_000);

  afterAll(async () => {
    await indexer?.close();
    await replacementCentre?.app.close();
    for (const c of centres) await c.app.close();
    for (const k of custodians) await k.app.close();
    await boardNode?.app.close();
    await apiSrv?.close();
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

  it('requires threshold (3 of 5) custodians to redeliver before a replacement centre terminal can unlock & serve candidates', async () => {
    const examId = '9501';
    const blk = await provider.getBlock('latest');
    const now = Number(blk!.timestamp);

    const paper: ExamPaper = {
      examId,
      title: 'Replacement Terminal Drill',
      version: '1.0.0',
      synonymAllowlist: { compute: ['calculate', 'compute'] },
      sections: [
        {
          id: 'sec-1',
          title: 'Core',
          questions: [
            {
              id: 'Q1',
              stem: 'Please {{syn:compute}} 1 + 1.',
              options: [
                { id: 'A', text: '2' },
                { id: 'B', text: '3' },
              ],
              correctOptionId: 'A',
              marks: 1,
            },
          ],
        },
      ],
    };

    const prepRes = await boardNode!.app.inject({
      method: 'POST',
      url: '/exams/prepare-and-lock',
      payload: {
        examId,
        paper,
        centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
        seatsPerCentre: seededSeats.filter((s) => s.centreIndex === 0).map((s) => s.seatId),
        schedule: {
          releaseWindowStart: now + 60,
          releaseWindowEnd: now + 360,
          startTime: now + 420,
          endTime: now + 7200,
        },
      },
    });
    if (prepRes.statusCode !== 200) {
      throw new Error(`prepare-and-lock failed (${prepRes.statusCode}): ${prepRes.body}`);
    }
    expect(prepRes.statusCode).toBe(200);

    await provider.send('evm_increaseTime', [120]);
    await provider.send('evm_mine', []);
    const openRes = await boardNode!.app.inject({
      method: 'POST',
      url: `/exams/${examId}/open-window`,
    });
    expect(openRes.statusCode).toBe(200);

    const custodianTokens: string[] = [];
    for (let idx = 0; idx < 3; idx++) {
      const k = custodians[idx]!;
      const unl = await k.app.inject({
        method: 'POST',
        url: '/console/unlock',
        payload: { passphrase: `replace-cust-${idx + 1}` },
      });
      expect(unl.statusCode).toBe(200);
      const token = (unl.json() as { token: string }).token;
      custodianTokens.push(token);
      const app = await k.app.inject({
        method: 'POST',
        url: `/exams/${examId}/approve`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(app.statusCode).toBe(200);
    }

    await provider.send('evm_increaseTime', [600]);
    await provider.send('evm_mine', []);
    const startRes = await boardNode!.app.inject({ method: 'POST', url: `/exams/${examId}/start` });
    expect(startRes.statusCode).toBe(200);
    await indexer!.syncOnce();

    // Original Centre 0 terminal goes offline and replacement terminal registers a fresh X25519 key
    await centres[0]!.app.close();

    replacementCentre = await createCentreNode({
      centreIndex: 0,
      dataDir: path.join(tmpRoot, 'centre-0-replacement'),
      passphrase: 'replacement-terminal-new-pass',
      consoleToken: Buffer.from(randomBytes(16)).toString('hex'),
      evmPrivateKeyHex: HH_WALLETS[8],
      rpcUrl: RPC_URL,
      relayUrl,
      apiUrl,
      addresses,
    });
    const updateTx = await replacementCentre.registerPublicKeyOnChain();
    expect(updateTx).toBeTruthy();
    expect(replacementCentre.x25519PublicKeyHex).not.toBe(centres[0]!.x25519PublicKeyHex);
    await replacementCentre.app.listen({ host: '127.0.0.1', port: 0 });
    await indexer!.syncOnce();

    // 2 custodian redeliveries -> MUST STILL FAIL threshold check!
    for (let idx = 0; idx < 2; idx++) {
      const redel = await custodians[idx]!.app.inject({
        method: 'POST',
        url: `/exams/${examId}/redeliver/0`,
        headers: { authorization: `Bearer ${custodianTokens[idx]}` },
      });
      expect(redel.statusCode).toBe(200);
    }

    const blockedAssemble = await replacementCentre.app.inject({
      method: 'POST',
      url: `/exams/${examId}/assemble`,
    });
    expect(blockedAssemble.statusCode).toBe(400);
    expect(blockedAssemble.json().error).toContain('need 3, got 2');

    // 3rd custodian redelivers -> threshold reached -> replacement terminal rebuilds K cleanly!
    const thirdRedel = await custodians[2]!.app.inject({
      method: 'POST',
      url: `/exams/${examId}/redeliver/0`,
      headers: { authorization: `Bearer ${custodianTokens[2]}` },
    });
    expect(thirdRedel.statusCode).toBe(200);

    const okAssemble = await replacementCentre.app.inject({
      method: 'POST',
      url: `/exams/${examId}/assemble`,
    });
    expect(okAssemble.statusCode).toBe(200);
    expect(okAssemble.json().assembledSections).toBe(1);

    // Candidate seat for Centre 0 can now log in cleanly on replacement terminal
    const seat0 = seededSeats.find((s) => s.centreIndex === 0)!;
    const loginRes = await replacementCentre.app.inject({
      method: 'POST',
      url: '/cbt/login',
      payload: { examId, seatId: seat0.seatId, admitCode: seat0.admitCode },
    });
    expect(loginRes.statusCode).toBe(200);
    const { token } = loginRes.json() as { token: string };

    const paperRes = await replacementCentre.app.inject({
      method: 'GET',
      url: `/cbt/paper?examId=${examId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(paperRes.statusCode).toBe(200);
    expect(paperRes.json().sections[0].questions[0].stem).toContain('1 + 1');
  }, 120_000);
});
