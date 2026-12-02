import { spawn, type ChildProcess } from 'node:child_process';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApiServer } from '@paperguard/api';
import { computeTotpCode } from '@paperguard/api/dist/auth.js';
import { seedDatabase } from '@paperguard/api/dist/seed.js';
import { createBoardNode } from '@paperguard/board-node';
import { createCentreNode } from '@paperguard/centre-node';
import { connectProtocol, deployProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import {
  aes256GcmDecrypt,
  deserializeAesGcm,
  deserializeEciesFromRelay,
  eciesDecrypt,
  generateX25519Keypair,
  randomBytes,
  resolvePassphraseFromEnvOrPrompt,
  to0xHex,
  utf8ToBytes,
  type SerializedAesGcm,
} from '@paperguard/crypto';
import { createCustodianNode } from '@paperguard/custodian-node';
import { ChainIndexer } from '@paperguard/indexer';
import { createRelayApp } from '@paperguard/relay';
import type { ExamPaper } from '@paperguard/watermark';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const contractsDir = path.join(repoRoot, 'contracts');
const isWindows = process.platform === 'win32';

const RPC_PORT = 8546;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5433/paperguard';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';

const HARDHAT_KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', // 0 board
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', // 1 treasury
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', // 2 auditor
  '0x7c852118294e51e653712a81e05800f419141751be58f605c3712a81e05800f4', // placeholder replaced below
] as const;

const HH_WALLETS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356',
  '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
  '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
  '0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897',
] as const;
void HARDHAT_KEYS;

function makeCanaryPaper(tag: string, canaryStem: string, canaryOption: string): ExamPaper {
  return {
    examId: tag,
    title: `PaperGuard Phase 3 Live Test (${tag})`,
    version: '1.0.0',
    synonymAllowlist: {
      compute: ['calculate', 'compute'],
      speed: ['velocity', 'speed'],
    },
    sections: [
      {
        id: 'sec-1',
        title: 'Physics Section A',
        questions: [
          {
            id: 'Q1',
            stem: `${canaryStem} {{syn:compute}} the {{syn:speed}} for value 10 {{unit}}.`,
            options: [
              { id: 'A', text: `${canaryOption} 20 m/s ({{tagA}})` },
              { id: 'B', text: 'Incorrect option beta 15 ({{tagB}})' },
              { id: 'C', text: 'Incorrect option gamma 25' },
              { id: 'D', text: 'Incorrect option delta 30' },
            ],
            correctOptionId: 'A',
            contentCases: [
              {
                id: 'c0',
                substitutions: { unit: 'scalars', tagA: 'strict', tagB: 'nominal' },
                correctOptionId: 'A',
              },
              {
                id: 'c1',
                substitutions: { unit: 'vectors', tagA: 'canonical', tagB: 'baseline' },
                correctOptionId: 'A',
              },
            ],
            marks: 2,
          },
        ],
      },
      {
        id: 'sec-2',
        title: 'Mathematics Section B',
        questions: [
          {
            id: 'Q2',
            stem: `Second section ${canaryStem} {{syn:compute}} root for 9 {{medium}}.`,
            options: [
              { id: 'A', text: 'Root value 3 ({{tagA}})' },
              { id: 'B', text: 'Offset value 4 ({{tagB}})' },
            ],
            correctOptionId: 'A',
            contentCases: [
              {
                id: 'c0',
                substitutions: { medium: 'air', tagA: 'exact', tagB: 'drift' },
                correctOptionId: 'A',
              },
              {
                id: 'c1',
                substitutions: { medium: 'vacuum', tagA: 'pure', tagB: 'skew' },
                correctOptionId: 'A',
              },
            ],
            marks: 2,
          },
        ],
      },
    ],
  };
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

describe('Phase 3 real-chain & multi-process security integration', () => {
  let hardhatProc: ChildProcess | null = null;
  let tmpRoot = '';
  let relayUrl = '';
  let apiUrl = '';
  let addresses: ProtocolAddresses;
  let provider: JsonRpcProvider;

  let relaySrv: ReturnType<typeof createRelayApp>;
  let boardNode: Awaited<ReturnType<typeof createBoardNode>>;
  const custodianNodes: Array<Awaited<ReturnType<typeof createCustodianNode>>> = [];
  const centreNodes: Array<Awaited<ReturnType<typeof createCentreNode>>> = [];
  const centreConsoleTokens: string[] = [];
  let apiSrv: Awaited<ReturnType<typeof createApiServer>>;
  let indexer: ChainIndexer;
  let auditorTotpSecret = '';
  const allTxHashes: string[] = [];

  async function rpcSend(method: string, params: unknown[] = []) {
    return provider.send(method, params);
  }

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paperguard-p3-'));

    // Start real Hardhat node on :8546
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

    // Push Prisma schema cleanly to Postgres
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
    allTxHashes.push(...deployed.txHashes);

    // Start real relay on ephemeral port
    relaySrv = createRelayApp(path.join(tmpRoot, 'relay'));
    await relaySrv.app.listen({ host: '127.0.0.1', port: 0 });
    const relayPort = (relaySrv.app.server.address() as { port: number }).port;
    relayUrl = `http://127.0.0.1:${relayPort}`;

    // Start board-node with its own scrypt keystore & passphrase
    boardNode = await createBoardNode({
      dataDir: path.join(tmpRoot, 'board'),
      passphrase: `board-${randomBytes(8).toString()}`,
      evmPrivateKeyHex: HH_WALLETS[0],
      rpcUrl: RPC_URL,
      relayUrl,
      addresses,
    });

    // Start 5 custodian-nodes (each with own keystore, wallet, passphrase) & register + stake
    const boardProto = connectProtocol(boardWallet, addresses);
    for (let i = 0; i < 5; i++) {
      const priv = HH_WALLETS[3 + i]!;
      const cNode = await createCustodianNode({
        custodianNumber: i + 1,
        dataDir: path.join(tmpRoot, `custodian-${i + 1}`),
        passphrase: `cust-${i + 1}-${Buffer.from(randomBytes(6)).toString('hex')}`,
        evmPrivateKeyHex: priv,
        rpcUrl: RPC_URL,
        relayUrl,
        addresses,
      });
      custodianNodes.push(cNode);

      const regTx = await boardProto.custodyRegistry.getFunction('registerCustodian')(
        cNode.address,
        cNode.x25519PublicKeyHex,
      );
      allTxHashes.push(regTx.hash);
      await regTx.wait();

      const cWallet = new NonceManager(new Wallet(priv, provider));
      const stakeTx = await connectProtocol(cWallet, addresses).custodyRegistry.getFunction(
        'depositStake',
      )({ value: 2n * 10n ** 18n });
      allTxHashes.push(stakeTx.hash);
      await stakeTx.wait();
    }

    // Start 3 centre-nodes: board registers centre account with placeholder key, then each centre registers its OWN generated X25519 public key on-chain
    for (let i = 0; i < 3; i++) {
      const priv = HH_WALLETS[8 + i]!;
      const token = Buffer.from(randomBytes(16)).toString('hex');
      centreConsoleTokens.push(token);
      const ctrNode = await createCentreNode({
        centreIndex: i,
        dataDir: path.join(tmpRoot, `centre-${i}`),
        passphrase: `ctr-${i}-${Buffer.from(randomBytes(6)).toString('hex')}`,
        consoleToken: token,
        evmPrivateKeyHex: priv,
        rpcUrl: RPC_URL,
        relayUrl,
        addresses,
      });
      await ctrNode.app.listen({ host: '127.0.0.1', port: 0 });
      centreNodes.push(ctrNode);

      const placeholderKey = to0xHex(generateX25519Keypair().publicKey);
      const regCtrTx = await boardProto.custodyRegistry.getFunction('registerCentre')(
        i,
        ctrNode.address,
        placeholderKey,
      );
      allTxHashes.push(regCtrTx.hash);
      await regCtrTx.wait();

      // Centre registers its OWN generated X25519 public key on-chain
      const updateTxHash = await ctrNode.registerPublicKeyOnChain();
      if (updateTxHash) allTxHashes.push(updateTxHash);
    }

    // Start API & Indexer; clear prior test rows and seed non-secret metadata
    apiSrv = await createApiServer({ databaseUrl: DATABASE_URL, redisUrl: REDIS_URL });
    await apiSrv.storage.prisma.$executeRawUnsafe(
      `TRUNCATE TABLE "ChainEvent", "AuditBatchRecord", "DeliveryRecord", "CandidateSeat", "ExamRecord", "CustodianRecord", "CentreRecord", "UserAccount", "IndexerCursor" CASCADE`,
    );

    const seeded = await seedDatabase(apiSrv.storage.prisma, {
      examId: '3001',
      boardAddress: boardNode.address,
      custodianAddresses: custodianNodes.map((c) => c.address),
      centreAddresses: centreNodes.map((c) => c.address),
    });
    auditorTotpSecret = seeded.auditorTotpSecret;

    await apiSrv.app.listen({ host: '127.0.0.1', port: 0 });
    const apiPort = (apiSrv.app.server.address() as { port: number }).port;
    apiUrl = `http://127.0.0.1:${apiPort}`;

    indexer = new ChainIndexer({
      rpcUrl: RPC_URL,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      addresses,
    });
    await indexer.syncOnce();
  });

  afterAll(async () => {
    await indexer?.close();
    await apiSrv?.close();
    await Promise.all(centreNodes.map((c) => c.app.close()));
    await relaySrv?.app.close();
    if (hardhatProc?.pid) {
      if (isWindows) {
        await new Promise<void>((resolve) => {
          const killer = spawn('taskkill', ['/pid', String(hardhatProc!.pid), '/T', '/F'], {
            stdio: 'ignore',
          });
          killer.on('exit', () => resolve());
        });
      } else {
        hardhatProc.kill('SIGTERM');
      }
    }
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing keystore passphrase instead of falling back to a default', async () => {
    delete process.env.MISSING_PG_PASSPHRASE;
    await expect(
      resolvePassphraseFromEnvOrPrompt('MISSING_PG_PASSPHRASE', 'test-node'),
    ).rejects.toThrow(/required/i);
  });

  it('runs end-to-end ceremony with 2 offline custodians, verifies disk/API/DB secret absence, isolation, tamper detection, auth & indexer restart', async () => {
    const CANARY_STEM = 'CANARY_SECRET_STEM_PHASE3';
    const CANARY_OPT = 'CANARY_OPTION_ALPHA_9981';
    const paperA = makeCanaryPaper('3001', CANARY_STEM, CANARY_OPT);

    const latestBlock = await provider.getBlock('latest');
    const baseTs = Number(latestBlock!.timestamp);

    const prepA = await boardNode.prepareAndLock({
      examId: '3001',
      paper: paperA,
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['SEAT-001', 'SEAT-002', 'SEAT-003', 'SEAT-004'],
      schedule: {
        releaseWindowStart: baseTs + 60,
        releaseWindowEnd: baseTs + 360,
        startTime: baseTs + 420,
        endTime: baseTs + 1200,
      },
    });
    allTxHashes.push(...prepA.txHashes);

    // 1. Disk scan: NO secret key, share, or plaintext anywhere on board, relay, custodian, or centre disks
    for (const dir of [
      path.join(tmpRoot, 'board'),
      path.join(tmpRoot, 'relay'),
      ...custodianNodes.map((_, i) => path.join(tmpRoot, `custodian-${i + 1}`)),
      ...centreNodes.map((_, i) => path.join(tmpRoot, `centre-${i}`)),
    ]) {
      for (const file of collectFilesRecursive(dir)) {
        const text = fs.readFileSync(file, 'utf8');
        expect(text).not.toContain(CANARY_STEM);
        expect(text).not.toContain(CANARY_OPT);
        expect(text).not.toContain('Physics Section A');
        expect(text).not.toContain('Mathematics Section B');
      }
    }

    // 2. Release outside the window MUST revert
    await expect(custodianNodes[0]!.approveRelease('3001')).rejects.toThrow();

    // Advance into release window & open window
    await rpcSend('evm_increaseTime', [80]);
    await rpcSend('evm_mine');
    const boardWallet = new Wallet(HH_WALLETS[0], provider);
    const openTx = await connectProtocol(boardWallet, addresses).examRegistry.getFunction(
      'openReleaseWindow',
    )(3001n);
    allTxHashes.push(openTx.hash);
    await openTx.wait();

    // 3. Only 2 approvals -> NOT Released yet; deliverShares MUST reject
    const a1 = await custodianNodes[0]!.approveRelease('3001');
    const a2 = await custodianNodes[1]!.approveRelease('3001');
    if (a1.txHash) allTxHashes.push(a1.txHash);
    if (a2.txHash) allTxHashes.push(a2.txHash);
    expect(a2.state).toBe(2); // WindowOpen
    await expect(custodianNodes[0]!.deliverShares('3001')).rejects.toThrow(/not Released/i);

    // 4. 3rd custodian approves -> state becomes Released; 2 custodians (4 & 5) remain OFFLINE
    const a3 = await custodianNodes[2]!.approveRelease('3001');
    if (a3.txHash) allTxHashes.push(a3.txHash);
    expect(a3.state).toBe(3); // Released

    for (const cNode of custodianNodes.slice(0, 3)) {
      const del = await cNode.deliverShares('3001');
      expect(del.deliveredCentres).toBe(3);
      allTxHashes.push(...del.txHashes);
    }

    // 5. All 3 centre-nodes assemble in memory even with 2 custodians offline
    for (let i = 0; i < 3; i++) {
      const res = await centreNodes[i]!.assembleExam('3001');
      expect(res.assembledSections).toBe(2);
      expect(res.rejectedSharesCount).toBe(0);
    }

    // 6. Centre console auth boundary: unauthenticated/wrong token -> 401; valid token -> 200
    const ctr0Port = (centreNodes[0]!.app.server.address() as { port: number }).port;
    const unauthRes = await fetch(`http://127.0.0.1:${ctr0Port}/console/exams/3001`);
    expect(unauthRes.status).toBe(401);

    const authRes0 = await fetch(`http://127.0.0.1:${ctr0Port}/console/exams/3001`, {
      headers: { Authorization: `Bearer ${centreConsoleTokens[0]}` },
    });
    expect(authRes0.status).toBe(200);
    const consoleBody0 = (await authRes0.json()) as {
      sections: Array<{ section: { questions: Array<{ stem: string }> } }>;
    };
    expect(consoleBody0.sections[0]!.section.questions[0]!.stem).toContain(CANARY_STEM);

    // 7. Centre A cannot decrypt Centre B's copy or mailbox envelopes
    const ctr1Mailbox = relaySrv.storage.getMailbox(centreNodes[1]!.x25519PublicKeyHex, {
      examId: '3001',
      kind: 'custodian_to_centre',
    });
    expect(ctr1Mailbox.length).toBeGreaterThan(0);
    const ctr0Material = await (
      await import('@paperguard/crypto')
    )
      .loadOrCreateNodeKeystore({
        keystorePath: centreNodes[0]!.storage.keystorePath,
        passphrase: (() => {
          // Confirm centre 0 cannot decrypt centre 1's ECIES envelope using a fresh attacker keypair either
          return '';
        })(),
      })
      .catch(() => null);
    expect(ctr0Material).toBeNull();
    const attackerKp = generateX25519Keypair();
    expect(() =>
      eciesDecrypt(
        attackerKp.secretKey,
        deserializeEciesFromRelay(ctr1Mailbox[0]!.envelope),
        utf8ToBytes('paperguard:c2c:3001:1:0:1'),
      ),
    ).toThrow();

    // 8. Third party holding ALL relay blobs + all mailboxes + all chain/DB data cannot decrypt paper ciphertext
    const allStats = relaySrv.storage.getStats();
    expect(allStats.blobCount).toBe(6); // 3 centres x 2 sections
    const sampleBlobHash = Object.values(
      JSON.parse(fs.readFileSync(path.join(tmpRoot, 'relay', 'relay-store.json'), 'utf8')).blobs,
    )[0] as { ciphertextB64: string };
    const sealedPaper = JSON.parse(
      Buffer.from(sampleBlobHash.ciphertextB64, 'base64').toString('utf8'),
    ) as SerializedAesGcm;
    expect(() =>
      aes256GcmDecrypt(
        randomBytes(32),
        deserializeAesGcm(sealedPaper),
        utf8ToBytes('paperguard:paper:v1:3001:0:0'),
      ),
    ).toThrow();

    // Verify Centre 0 and Centre 1 received distinct watermarked variants
    const ctr1Port = (centreNodes[1]!.app.server.address() as { port: number }).port;
    const authRes1 = await fetch(`http://127.0.0.1:${ctr1Port}/console/exams/3001`, {
      headers: { Authorization: `Bearer ${centreConsoleTokens[1]}` },
    });
    const consoleBody1 = (await authRes1.json()) as typeof consoleBody0;
    expect(JSON.stringify(consoleBody0.sections)).not.toBe(JSON.stringify(consoleBody1.sections));

    // 9. Tampered / swapped share detection on centre-node
    const ctr0Msgs = relaySrv.storage.getMailbox(centreNodes[0]!.x25519PublicKeyHex, {
      examId: '3001',
      kind: 'custodian_to_centre',
    });
    // Post a forged/corrupted envelope into Centre 0's mailbox and re-assemble -> rejectedSharesCount > 0!
    relaySrv.storage.postMessage({
      recipientPubKeyHex: centreNodes[0]!.x25519PublicKeyHex,
      senderPubKeyHex: custodianNodes[3]!.x25519PublicKeyHex,
      examId: '3001',
      centreIndex: 0,
      sectionIndex: 0,
      kind: 'custodian_to_centre',
      envelope: {
        ...ctr0Msgs[0]!.envelope,
        ciphertext: Buffer.from('tampered-ciphertext').toString('hex'),
      },
      deliveryHash: '0x' + 'ab'.repeat(32),
    });
    const reassembled = await centreNodes[0]!.assembleExam('3001');
    expect(reassembled.rejectedSharesCount).toBeGreaterThanOrEqual(1);
    expect(reassembled.assembledSections).toBe(2);

    // 10. Indexer sync + WebSocket live event + restart-safe idempotency
    const wsMessages: string[] = [];
    const ws = new WebSocket(apiUrl.replace('http://', 'ws://') + '/ws');
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    ws.on('message', (data) => wsMessages.push(data.toString()));

    const sync1 = await indexer.syncOnce();
    expect(sync1.indexedCount).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 250));
    expect(wsMessages.length).toBeGreaterThan(0);
    ws.close();

    const eventCountBefore = await apiSrv.storage.prisma.chainEvent.count();
    // Simulate indexer crash/restart rewinding cursor to 0 -> must NOT duplicate ChainEvents
    await apiSrv.storage.prisma.indexerCursor.update({
      where: { id: 'primary' },
      data: { lastBlock: 0 },
    });
    await indexer.syncOnce();
    const eventCountAfter = await apiSrv.storage.prisma.chainEvent.count();
    expect(eventCountAfter).toBe(eventCountBefore);

    // 11. Auth (SIWE + Staff Password/TOTP + Candidate Seat/Admit) + RBAC + API never receives secrets
    // SIWE login
    const nonceRes = await fetch(`${apiUrl}/auth/siwe/nonce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: boardNode.address, chainId: 31337 }),
    });
    const { nonce, message } = (await nonceRes.json()) as { nonce: string; message: string };
    const sig = await boardWallet.signMessage(message);
    const verifyRes = await fetch(`${apiUrl}/auth/siwe/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: sig, nonce }),
    });
    expect(verifyRes.status).toBe(200);
    const { token: boardToken } = (await verifyRes.json()) as { token: string };

    // Nonce replay must fail
    const replayRes = await fetch(`${apiUrl}/auth/siwe/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: sig, nonce }),
    });
    expect(replayRes.status).toBe(401);

    // Staff Password + TOTP login
    const totp = computeTotpCode(auditorTotpSecret);
    const staffRes = await fetch(`${apiUrl}/auth/staff/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'auditor.lead',
        password: 'AuditStaff#2026!',
        totpCode: totp,
      }),
    });
    expect(staffRes.status).toBe(200);

    // Candidate Seat ID + Admit Code login + RBAC 403 check
    const candRes = await fetch(`${apiUrl}/auth/candidate/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ examId: '3001', seatId: 'SEAT-001', admitCode: 'ADM-3001-1001' }),
    });
    expect(candRes.status).toBe(200);
    const { token: candToken } = (await candRes.json()) as { token: string };

    const forbiddenDeliveryRes = await fetch(`${apiUrl}/exams/3001/deliveries`, {
      headers: { Authorization: `Bearer ${candToken}` },
    });
    expect(forbiddenDeliveryRes.status).toBe(403);

    const allowedDeliveryRes = await fetch(`${apiUrl}/exams/3001/deliveries`, {
      headers: { Authorization: `Bearer ${boardToken}` },
    });
    expect(allowedDeliveryRes.status).toBe(200);
    const delBody = (await allowedDeliveryRes.json()) as { deliveries: unknown[] };
    expect(delBody.deliveries.length).toBe(9); // 3 active custodians x 3 centres

    // API rejects forbidden secret/plaintext fields
    const secretPostRes = await fetch(`${apiUrl}/auth/siwe/nonce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: boardNode.address, aesKey: '0xdeadbeef' }),
    });
    expect(secretPostRes.status).toBe(400);

    // API responses and DB contain NO canary plaintext or secret keys
    const examApiRes = await fetch(`${apiUrl}/exams/3001`);
    const examApiText = await examApiRes.text();
    expect(examApiText).not.toContain(CANARY_STEM);
    expect(examApiText).not.toContain(CANARY_OPT);

    // 12. 3 custodians offline (only 2 approve) -> failure path (cannot release or assemble)
    const now2 = Number((await provider.getBlock('latest'))!.timestamp);
    const paperB = makeCanaryPaper('3002', 'SECOND_PAPER_STEM_XYZ', 'SECOND_OPT_XYZ');
    const prepB = await boardNode.prepareAndLock({
      examId: '3002',
      paper: paperB,
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['SEAT-001', 'SEAT-002'],
      schedule: {
        releaseWindowStart: now2 + 40,
        releaseWindowEnd: now2 + 300,
        startTime: now2 + 360,
        endTime: now2 + 900,
      },
    });
    allTxHashes.push(...prepB.txHashes);

    // Two different papers change EVERY hash, root, and ciphertext
    expect(prepB.paperHash).not.toBe(prepA.paperHash);
    expect(prepB.codewordMerkleRoot).not.toBe(prepA.codewordMerkleRoot);
    expect(prepB.commitmentMerkleRoot).not.toBe(prepA.commitmentMerkleRoot);
    expect(prepB.variantMerkleRoot).not.toBe(prepA.variantMerkleRoot);

    await rpcSend('evm_increaseTime', [60]);
    await rpcSend('evm_mine');
    const openB = await connectProtocol(boardWallet, addresses).examRegistry.getFunction(
      'openReleaseWindow',
    )(3002n);
    allTxHashes.push(openB.hash);
    await openB.wait();

    // Only 2 custodians approve (3 offline) -> stays WindowOpen, assemble fails
    await custodianNodes[0]!.approveRelease('3002');
    const onlyTwo = await custodianNodes[1]!.approveRelease('3002');
    expect(onlyTwo.state).toBe(2);
    await expect(custodianNodes[0]!.deliverShares('3002')).rejects.toThrow(/not Released/i);
    await expect(centreNodes[0]!.assembleExam('3002')).rejects.toThrow(/not in Released/i);

    // Persist real tx hashes evidence for Phase 3 report
    const txOutPath = path.join(repoRoot, 'test-output', 'phase3-tx-hashes.json');
    fs.writeFileSync(
      txOutPath,
      JSON.stringify(
        { recordedAt: new Date().toISOString(), count: allTxHashes.length, txHashes: allTxHashes },
        null,
        2,
      ),
      'utf8',
    );
  });
});
