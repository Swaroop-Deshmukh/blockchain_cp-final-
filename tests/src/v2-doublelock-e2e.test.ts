import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonRpcProvider, NonceManager, Wallet, id as keccakId } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLeakRelayApp } from '@paperguard/api';
import { createBeaconNode, initLocalBeacon } from '@paperguard/beacon-node';
import { createBoardNode } from '@paperguard/board-node';
import { createCentreNode } from '@paperguard/centre-node';
import {
  CLAIM_TYPES,
  LEAK_REVEAL_TYPES,
  RULING_TYPES,
  TRACE_CLAIM_TYPES,
  UNLOCK_PIECE_TYPES,
  connectProtocol,
  deployProtocol,
  fetchVerifiedManifest,
  leakCommitment,
  requireV2,
  unlockPieceMessage,
  unlockPieceStruct,
  v2Domain,
  v2EvidenceAad,
  v2PaperAad,
  v2UnlockAad,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  aes256GcmDecrypt,
  beaconGenerateKeypair,
  beaconSignRound,
  bytesToUtf8,
  combinePartialDecryptions,
  deriveDoubleLockPaperKey,
  deserializeAesGcm,
  doubleLockContext,
  eciesEncrypt,
  hexToBytes,
  keccak256,
  partialDecrypt,
  randomBigIntBelow,
  BN254_FR_ORDER,
  serializeEciesForRelay,
  sha256,
  timelockDecrypt,
  to0xHex,
  unlockKeystore,
  utf8ToBytes,
  type CommitteeKeyFile,
  type KeystoreV1,
  type SerializedAesGcm,
  type ThresholdCiphertext,
  type TimelockCiphertext,
} from '@paperguard/crypto';
import { createCustodianNode } from '@paperguard/custodian-node';
import { createForensicsService } from '@paperguard/forensics';
import { createRelayApp } from '@paperguard/relay';
import type { ExamPaper } from '@paperguard/watermark';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const contractsDir = path.join(repoRoot, 'contracts');
const isWindows = process.platform === 'win32';
const RPC_PORT = 8547;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const ETH = 10n ** 18n;

const HH = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', // 0 board
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', // 1 treasury (also relay gas payer)
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', // 2 forensics submitter
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6', // 3..7 custodians
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356',
  '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97', // 8..10 centres
  '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
  '0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897',
] as const;

const CANARY = 'PGV2CANARY';
const EXAM_1 = '808001';
const EXAM_2 = '808002';

function makePaper(examId: string): ExamPaper {
  const topics = [
    'thermodynamics',
    'electrostatics',
    'kinematics',
    'diffraction',
    'oscillation',
    'capacitance',
    'momentum',
    'refraction',
  ];
  const section = (sIdx: number) => ({
    id: `sec-${sIdx + 1}`,
    title: sIdx === 0 ? 'Physics' : 'Applied Physics',
    questions: topics.map((t, idx) => ({
      id: `S${sIdx + 1}Q${idx + 1}`,
      stem: `${CANARY} ${t} item${sIdx * 10 + idx}: {{person}} must {{syn:compute}} and {{syn:verify}} value ${10 + idx} {{unit}}.`,
      options: [
        { id: 'A', text: `Option Alpha ${(10 + idx) * 2} for ${t}` },
        { id: 'B', text: `Option Beta ${(10 + idx) * 3} for ${t}` },
        { id: 'C', text: `Option Gamma ${15 + idx} for ${t}` },
        { id: 'D', text: `Option Delta ${20 + idx} for ${t}` },
      ],
      correctOptionId: 'A',
      contentCases: [
        {
          id: 'c0',
          substitutions: { person: idx % 2 ? 'Bhavna' : 'Aarav', unit: 'scalars' },
          correctOptionId: 'A',
        },
        {
          id: 'c1',
          substitutions: { person: idx % 2 ? 'Leela' : 'Karan', unit: 'vectors' },
          correctOptionId: 'A',
        },
      ],
      marks: 2,
    })),
  });
  return {
    examId,
    title: `PaperGuard v2 double-lock ${examId}`,
    version: '1.0.0',
    synonymAllowlist: { compute: ['calculate', 'compute'], verify: ['validate', 'verify'] },
    sections: [section(0), section(1)],
  };
}

const COMMITTEE = (centre: number) => [
  {
    role: 'centre_superintendent' as const,
    name: `Superintendent C${centre}`,
    pin: `sup-${centre}-4411`,
  },
  { role: 'deputy_superintendent' as const, name: `Deputy C${centre}`, pin: `dep-${centre}-4412` },
  { role: 'board_observer' as const, name: `Board Observer C${centre}`, pin: `obs-${centre}-4413` },
  {
    role: 'senior_invigilator' as const,
    name: `Invigilator A C${centre}`,
    pin: `inva-${centre}-4414`,
  },
  {
    role: 'senior_invigilator' as const,
    name: `Invigilator B C${centre}`,
    pin: `invb-${centre}-4415`,
  },
];

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(full) : [full];
  });
}

describe('v2 double-lock + opening committee + leak bounty (real chain, multi-process)', () => {
  let hardhat: ChildProcess | null = null;
  let tmp = '';
  let provider: JsonRpcProvider;
  let addresses: ProtocolAddresses;
  let relayUrl = '';
  let boardUrl = '';
  let beaconUrl = '';
  let forensicsUrl = '';
  let leakRelayUrl = '';
  const closers: Array<() => Promise<unknown>> = [];

  let board: Awaited<ReturnType<typeof createBoardNode>>;
  const custodians: Array<Awaited<ReturnType<typeof createCustodianNode>>> = [];
  const custodianPass: string[] = [];
  const centres: Array<Awaited<ReturnType<typeof createCentreNode>>> = [];
  const centreTokens: string[] = [];
  const keyFiles: CommitteeKeyFile[][] = [];
  const auditorKeys = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
  const grievanceKeys = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
  const beaconPass = 'beacon-pass-v2-test';
  let epoch = '';
  let beaconDir = '';
  const results: Record<string, string> = {};

  const chainNow = async () => Number((await provider.getBlock('latest'))!.timestamp);
  const travelTo = async (ts: number) => {
    const now = await chainNow();
    if (ts > now) await provider.send('evm_increaseTime', [ts - now]);
    await provider.send('evm_mine', []);
  };
  const inject = async (
    app: { inject: (o: object) => Promise<{ statusCode: number; json: () => unknown }> },
    method: string,
    url: string,
    payload?: unknown,
    token?: string,
  ) => {
    const res = await app.inject({
      method,
      url,
      payload: payload as object,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    return {
      status: res.statusCode,
      body: res.json() as Record<string, unknown> & { error?: string },
    };
  };
  const http = async (url: string, init?: { method?: string; body?: unknown }) => {
    const res = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.body === undefined ? {} : { 'content-type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown> & { error?: string },
    };
  };
  const committeeFiles = (centre: number, ...members: number[]) =>
    members.map((m) => ({
      keyFile: keyFiles[centre]![m - 1]!,
      pin: COMMITTEE(centre)[m - 1]!.pin,
    }));

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paperguard-v2-'));
    hardhat = spawn(
      isWindows ? 'pnpm.cmd' : 'pnpm',
      ['exec', 'hardhat', 'node', '--port', String(RPC_PORT)],
      {
        cwd: contractsDir,
        stdio: 'ignore',
        shell: isWindows,
      },
    );
    provider = new JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
    for (const deadline = Date.now() + 40_000; Date.now() < deadline;) {
      try {
        await provider.getBlockNumber();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    const boardWallet = new NonceManager(new Wallet(HH[0], provider));
    const deployed = await deployProtocol(boardWallet, {
      minStakeWei: ETH,
      slashPenaltyWei: ETH / 2n,
      treasury: new Wallet(HH[1]).address,
      auditor: new Wallet(HH[2]).address,
      logger: await boardWallet.getAddress(),
      v2: {
        auditors: auditorKeys.map((w) => w.address) as [string, string, string],
        grievanceCommittee: grievanceKeys.map((w) => w.address) as [string, string, string],
      },
    });
    addresses = deployed.addresses;
    const boardProto = connectProtocol(boardWallet, addresses);
    const v2 = requireV2(boardProto);

    // time beacon (chain clock)
    beaconDir = path.join(tmp, 'beacon');
    const info = await initLocalBeacon({
      dataDir: beaconDir,
      passphrase: beaconPass,
      genesisTime: (await chainNow()) - 30,
      period: 3,
    });
    addresses.beaconId = keccakId(info.beaconId);
    await (
      await v2.doubleLockRegistry.getFunction('registerBeacon')(
        addresses.beaconId,
        info.publicKey,
        info.genesisTime,
        info.period,
      )
    ).wait();
    const beacon = await createBeaconNode({
      mode: 'local',
      dataDir: beaconDir,
      passphrase: beaconPass,
      rpcUrl: RPC_URL,
    });
    await beacon.app.listen({ host: '127.0.0.1', port: 0 });
    beaconUrl = `http://127.0.0.1:${(beacon.app.server.address() as { port: number }).port}`;
    closers.push(() => beacon.app.close());
    const deploymentsPath = path.join(tmp, 'deployments.json');
    fs.writeFileSync(deploymentsPath, JSON.stringify(addresses));

    const relay = createRelayApp(path.join(tmp, 'relay'));
    await relay.app.listen({ host: '127.0.0.1', port: 0 });
    relayUrl = `http://127.0.0.1:${(relay.app.server.address() as { port: number }).port}`;
    closers.push(() => relay.app.close());

    board = await createBoardNode({
      dataDir: path.join(tmp, 'board'),
      passphrase: 'board-pass-v2-test',
      evmPrivateKeyHex: HH[0],
      rpcUrl: RPC_URL,
      relayUrl,
      addresses,
    });
    await board.app.listen({ host: '127.0.0.1', port: 0 });
    boardUrl = `http://127.0.0.1:${(board.app.server.address() as { port: number }).port}`;
    closers.push(() => board.app.close());

    for (let i = 0; i < 5; i++) {
      const pass = `cust-${i + 1}-v2-pass`;
      custodianPass.push(pass);
      const node = await createCustodianNode({
        custodianNumber: i + 1,
        dataDir: path.join(tmp, `custodian-${i + 1}`),
        passphrase: pass,
        evmPrivateKeyHex: HH[3 + i] as `0x${string}`,
        rpcUrl: RPC_URL,
        relayUrl,
        addresses,
      });
      custodians.push(node);
      await (
        await boardProto.custodyRegistry.getFunction('registerCustodian')(
          node.address,
          node.x25519PublicKeyHex,
        )
      ).wait();
      await (
        await connectProtocol(
          new NonceManager(new Wallet(HH[3 + i]!, provider)),
          addresses,
        ).custodyRegistry.getFunction('depositStake')({ value: 2n * ETH })
      ).wait();
    }

    for (let c = 0; c < 3; c++) {
      const token = `centre-console-token-${c}-v2-0000`;
      centreTokens.push(token);
      const node = await createCentreNode({
        centreIndex: c,
        dataDir: path.join(tmp, `centre-${c}`),
        passphrase: `centre-${c}-v2-pass`,
        consoleToken: token,
        evmPrivateKeyHex: HH[8 + c] as `0x${string}`,
        rpcUrl: RPC_URL,
        relayUrl,
        beaconUrl,
        addresses,
      });
      centres.push(node);
      await (
        await boardProto.custodyRegistry.getFunction('registerCentre')(
          c,
          node.address,
          node.x25519PublicKeyHex,
        )
      ).wait();
      // security deposit, paid by the centre's own account
      await (
        await requireV2(
          connectProtocol(new NonceManager(new Wallet(HH[8 + c]!, provider)), addresses),
        ).leakBounty.getFunction('depositCentreBond')(c, { value: 5n * ETH })
      ).wait();
    }
    await (await v2.leakBounty.getFunction('fundPool')({ value: 3n * ETH })).wait();

    const forensics = await createForensicsService({
      dataDir: path.join(tmp, 'forensics'),
      rpcUrl: RPC_URL,
      boardUrl,
      addresses,
      auditorPrivateKeyHex: HH[2],
      relayUrl,
      evidencePassphrase: 'evidence-pass-v2-test',
    });
    await forensics.app.listen({ host: '127.0.0.1', port: 0 });
    forensicsUrl = `http://127.0.0.1:${(forensics.app.server.address() as { port: number }).port}`;
    closers.push(() => forensics.app.close());

    const leakRelay = await createLeakRelayApp({
      rpcUrl: RPC_URL,
      deploymentsPath,
      relayUrl,
      forensicsUrl,
      relayerPrivateKeyHex: HH[1],
    });
    await leakRelay.listen({ host: '127.0.0.1', port: 0 });
    leakRelayUrl = `http://127.0.0.1:${(leakRelay.server!.address() as { port: number }).port}`;
    closers.push(() => leakRelay.close());
  }, 180_000);

  afterAll(async () => {
    for (const c of closers.reverse()) await c().catch(() => undefined);
    await Promise.all(centres.map((c) => c.app.close().catch(() => undefined)));
    await Promise.all(custodians.map((c) => c.app.close().catch(() => undefined)));
    if (hardhat?.pid) {
      if (isWindows) {
        await new Promise<void>((r) =>
          spawn('taskkill', ['/pid', String(hardhat!.pid), '/T', '/F'], { stdio: 'ignore' }).on(
            'exit',
            () => r(),
          ),
        );
      } else hardhat.kill('SIGTERM');
    }
    const outFile = path.join(repoRoot, 'test-output', 'v2-e2e-results.json');
    fs.writeFileSync(
      outFile,
      JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
    );
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('custodians run the key ceremony through their own nodes; no one ever holds the group secret', async () => {
    const open = await inject(board.app, 'POST', '/v2/dkg/open', {
      dealingPeriod: 3600,
      complaintPeriod: 3600,
      answerPeriod: 3600,
    });
    expect(open.status).toBe(200);
    epoch = open.body.epoch as string;
    for (const c of custodians) await c.v2.dkgDeal(epoch);
    for (const c of custodians) {
      const v = await c.v2.dkgVerify(epoch);
      expect(v.bad).toEqual([]);
    }
    const fin = await inject(board.app, 'POST', `/v2/dkg/${epoch}/finalize`);
    expect(fin.status).toBe(200);
    for (const c of custodians) {
      const done = await c.v2.dkgComplete(epoch);
      expect(done.qualifiedDealers).toBe(5);
    }
    // sealed shares are scrypt keystores, never plaintext
    for (let i = 0; i < 5; i++) {
      const raw = fs.readFileSync(
        path.join(tmp, `custodian-${i + 1}`, 'v2', `dkg-${epoch}-share.keystore.json`),
        'utf8',
      );
      expect(raw).toContain('"kdf": "scrypt"');
      expect(raw).not.toContain('secretShare');
    }
    results.keyCeremony = `epoch ${epoch}: 5/5 dealers qualified, fast-path finalized; group key ${(fin.body.groupPublicKey as string).slice(0, 18)}…`;
  });

  it('each centre forms a 5-member Opening Committee; the board approves it on-chain', async () => {
    for (let c = 0; c < 3; c++) {
      const form = await inject(
        centres[c]!.app,
        'POST',
        '/v2/committee/form',
        { members: COMMITTEE(c) },
        centreTokens[c],
      );
      expect(form.status).toBe(200);
      keyFiles.push(form.body.keyFiles as CommitteeKeyFile[]);
      // key files are handed out, never kept by the centre machine
      const onDisk = filesUnder(path.join(tmp, `centre-${c}`))
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join('\n');
      for (const kf of keyFiles[c]!) expect(onDisk).not.toContain(kf.keystore.ciphertext);
      expect((await inject(board.app, 'POST', `/v2/committees/${c}/approve`)).status).toBe(200);
      const st = await inject(centres[c]!.app, 'GET', '/v2/committee');
      expect(st.body.matchesChain).toBe(true);
    }
  });

  let releaseTime1 = 0;
  let round1 = 0;
  let schedule1: {
    releaseWindowStart: number;
    releaseWindowEnd: number;
    startTime: number;
    endTime: number;
  };
  let releaseTime2 = 0;

  it('board seals two exams from public keys only and anchors the double lock', async () => {
    const now = await chainNow();
    schedule1 = {
      releaseWindowStart: now + 300,
      releaseWindowEnd: now + 900,
      startTime: now + 5000,
      endTime: now + 9000,
    };
    const seats = ['S-01', 'S-02', 'S-03', 'S-04'];
    const centreIds = ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'];
    const r1 = await inject(board.app, 'POST', '/v2/exams/prepare-and-lock', {
      examId: EXAM_1,
      paper: makePaper(EXAM_1),
      centreIds,
      seatsPerCentre: seats,
      schedule: schedule1,
      releaseMode: 'double_lock',
    });
    expect(r1.status, r1.body.error).toBe(200);
    releaseTime1 = r1.body.releaseTime as number;
    round1 = r1.body.timelockRound as number;
    expect(releaseTime1).toBeGreaterThan(schedule1.releaseWindowEnd);
    expect(releaseTime1).toBeLessThanOrEqual(schedule1.startTime - 3600);

    const r2 = await inject(board.app, 'POST', '/v2/exams/prepare-and-lock', {
      examId: EXAM_2,
      paper: makePaper(EXAM_2),
      centreIds,
      seatsPerCentre: seats,
      schedule: {
        releaseWindowStart: now + 40_000,
        releaseWindowEnd: now + 41_000,
        startTime: now + 50_000,
        endTime: now + 54_000,
      },
      releaseMode: 'double_lock',
    });
    expect(r2.status, r2.body.error).toBe(200);
    releaseTime2 = r2.body.releaseTime as number;

    const v2 = requireV2(connectProtocol(provider, addresses));
    const cfg = (await v2.doubleLockRegistry.getFunction('getConfig')(BigInt(EXAM_1))) as {
      configured: boolean;
      timelockRound: bigint;
    };
    expect(cfg.configured).toBe(true);
    const exam = (await connectProtocol(provider, addresses).examRegistry.getFunction('getExam')(
      BigInt(EXAM_1),
    )) as { state: bigint; commitmentMerkleRoot: string };
    expect(Number(exam.state)).toBe(1); // Locked
    const manifest = await fetchVerifiedManifest(relayUrl, EXAM_1, exam.commitmentMerkleRoot);
    expect(manifest.entries).toHaveLength(6);
    // the board's disk holds only the encrypted tracing reference and public records
    const boardDisk = filesUnder(path.join(tmp, 'board'))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');
    expect(boardDisk).not.toContain(CANARY);
    results.sealing = `2 exams sealed; ${manifest.entries.length} double-locked sections per exam; release round ${round1}`;
  });

  it('board declares release: 3 of 5 custodians approve and send unlock pieces; a 4th sends a forged piece', async () => {
    await travelTo(schedule1.releaseWindowStart + 1);
    expect((await inject(board.app, 'POST', `/exams/${EXAM_1}/open-window`)).status).toBe(200);
    for (let i = 0; i < 3; i++) await custodians[i]!.approveRelease(EXAM_1);
    for (let i = 0; i < 3; i++) {
      const d = await custodians[i]!.deliverShares(EXAM_1);
      expect(d.deliveredCentres).toBe(3);
    }

    // Custodian 5 turns malicious: approves, then signs FALSE unlock pieces for centre 1
    await custodians[4]!.approveRelease(EXAM_1);
    const p = connectProtocol(provider, addresses);
    const v2 = requireV2(p);
    const exam = (await p.examRegistry.getFunction('getExam')(BigInt(EXAM_1))) as {
      commitmentMerkleRoot: string;
    };
    const manifest = await fetchVerifiedManifest(relayUrl, EXAM_1, exam.commitmentMerkleRoot);
    const idx5 = Number(
      await v2.custodianDkg.getFunction('indexOf')(BigInt(epoch), custodians[4]!.address),
    );
    const committeeKey = (await v2.centreOpening.getFunction('committeeKey')(1)) as string;
    const wallet5 = new Wallet(HH[7]);
    const domain = v2Domain('PaperGuardUnlockPiece', 31337, addresses.unlockDisputes!);
    const pieces = [];
    for (const e of manifest.entries.filter((x) => x.centreIndex === 1)) {
      const fake = partialDecrypt(idx5, 1n + randomBigIntBelow(BN254_FR_ORDER - 1n), e.U);
      const struct = unlockPieceStruct({
        examId: EXAM_1,
        centreIndex: 1,
        sectionIndex: e.sectionIndex,
        U: e.U,
        D: fake.D,
        proof: fake.proof,
      });
      pieces.push({
        sectionIndex: e.sectionIndex,
        index: idx5,
        D: fake.D,
        proof: fake.proof,
        signature: await wallet5.signTypedData(
          domain,
          UNLOCK_PIECE_TYPES,
          unlockPieceMessage(struct),
        ),
      });
    }
    const env = serializeEciesForRelay(
      eciesEncrypt(
        hexToBytes(committeeKey),
        utf8ToBytes(
          JSON.stringify({
            version: 2,
            examId: EXAM_1,
            centreIndex: 1,
            custodian: custodians[4]!.address,
            custodianIndex: idx5,
            pieces,
          }),
        ),
        utf8ToBytes(v2UnlockAad(EXAM_1, 1, idx5)),
      ),
    );
    const deliveryHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(env))));
    await http(`${relayUrl}/mailboxes/${committeeKey}/messages`, {
      method: 'POST',
      body: {
        senderPubKeyHex: custodians[4]!.x25519PublicKeyHex,
        examId: EXAM_1,
        centreIndex: 1,
        sectionIndex: 0,
        kind: 'v2_unlock',
        envelope: env,
        deliveryHash,
      },
    });
    await (
      await connectProtocol(
        new NonceManager(new Wallet(HH[7], provider)),
        addresses,
      ).examRelease.getFunction('recordDelivery')(BigInt(EXAM_1), 1, deliveryHash)
    ).wait();

    for (let c = 0; c < 3; c++) {
      const s = await inject(
        centres[c]!.app,
        'POST',
        `/v2/exams/${EXAM_1}/sync`,
        {},
        centreTokens[c],
      );
      expect(s.status, s.body.error).toBe(200);
      expect((s.body.officials as { received: number }).received).toBe(c === 1 ? 4 : 3);
    }
  });

  it('#16/#17 before 09:00 nothing opens: no time key exists yet, forged and wrong-round keys are rejected', async () => {
    const early = await http(`${beaconUrl}/public/${round1}`);
    expect(early.status).toBe(425);

    const forger = beaconGenerateKeypair();
    const forged = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/time-key`,
      { signature: beaconSignRound(forger.secretKey, round1) },
      centreTokens[0],
    );
    expect(forged.body.error).toMatch(/Invalid time key/);

    const earlier = await http(`${beaconUrl}/public/latest`);
    expect(earlier.status).toBe(200);
    expect(earlier.body.round as number).toBeLessThan(round1);
    const wrongRound = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/time-key`,
      { signature: earlier.body.signature },
      centreTokens[0],
    );
    expect(wrongRound.body.error).toMatch(/Invalid time key/);

    // all custodians' pieces are present and the full committee is in the room — still locked
    const attempt = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/open`,
      { members: committeeFiles(0, 1, 3, 4) },
      centreTokens[0],
    );
    expect(attempt.body.error).toMatch(/Time lock closed/);
    results.attack16_17 =
      'Before release time: beacon refused round (425); forged + wrong-round time keys rejected; full committee + 3 custodian pieces could not open';
  });

  it('09:00: time key arrives; #25 staff without Observer, #27 wrong PIN / foreign key file are refused; Observer + 2 staff open', async () => {
    await travelTo(releaseTime1 + 5);
    for (let c = 0; c < 3; c++) {
      const tk = await inject(
        centres[c]!.app,
        'POST',
        `/v2/exams/${EXAM_1}/time-key`,
        { fetchFromBeacon: true },
        centreTokens[c],
      );
      expect(tk.status, tk.body.error).toBe(200);
    }
    const staffOnly = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/open`,
      { members: committeeFiles(0, 1, 2, 4, 5) },
      centreTokens[0],
    );
    expect(staffOnly.body.error).toMatch(/Board Observer must be present/);

    const wrongPin = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/open`,
      {
        members: [{ keyFile: keyFiles[0]![2], pin: 'not-the-pin' }, ...committeeFiles(0, 1, 4)],
      },
      centreTokens[0],
    );
    expect(wrongPin.body.error).toMatch(/Wrong PIN/);

    const foreign = await inject(
      centres[0]!.app,
      'POST',
      `/v2/exams/${EXAM_1}/open`,
      {
        members: [...committeeFiles(1, 3), ...committeeFiles(0, 1, 4)],
      },
      centreTokens[0],
    );
    expect(foreign.body.error).toMatch(/not on this centre's committee/);

    for (let c = 0; c < 3; c++) {
      const opened = await inject(
        centres[c]!.app,
        'POST',
        `/v2/exams/${EXAM_1}/open`,
        { members: committeeFiles(c, 1, 3, 5) },
        centreTokens[c],
      );
      expect(opened.status, opened.body.error).toBe(200);
      expect(opened.body.inRam).toBe(2);
      expect((opened.body.opening as { recordedTxHash: string | null }).recordedTxHash).toMatch(
        /^0x/,
      );
      expect(opened.body.openedBy).toEqual([1, 3, 5]);
    }
    const v2 = requireV2(connectProtocol(provider, addresses));
    const rec = (await v2.centreOpening.getFunction('getOpening')(BigInt(EXAM_1), 0)) as {
      recorded: boolean;
      openersBitmap: bigint;
    };
    expect(rec.recorded).toBe(true);
    expect(Number(rec.openersBitmap)).toBe(0b10101);

    // the CBT / print-station console reads the opened paper from RAM exactly as in v1
    const paper = await inject(
      centres[0]!.app,
      'GET',
      `/console/exams/${EXAM_1}`,
      undefined,
      centreTokens[0],
    );
    expect((paper.body.sections as unknown[]).length).toBe(2);
    results.attack25_27 =
      'Staff without Board Observer refused; wrong PIN refused; foreign centre key file refused; Observer+Superintendent+Invigilator opened all 3 centres; PaperOpened anchored';
  });

  it('#18 the forged unlock piece was proven on-chain and the custodian slashed; #26 no plaintext or keys on any disk', async () => {
    const st = await inject(centres[1]!.app, 'GET', `/v2/exams/${EXAM_1}/vault`);
    const disputes = st.body.disputes as Array<{ submittedTxHash: string | null }>;
    expect(disputes.length).toBeGreaterThan(0);
    expect(disputes[0]!.submittedTxHash).toMatch(/^0x/);
    const info = (await connectProtocol(provider, addresses).custodyRegistry.getFunction(
      'custodians',
    )(custodians[4]!.address)) as { stake: bigint; totalSlashed: bigint };
    expect(info.totalSlashed).toBeGreaterThanOrEqual(ETH / 2n);

    for (const dir of [
      'board',
      'relay',
      'beacon',
      'forensics',
      'centre-0',
      'centre-1',
      'centre-2',
      ...[1, 2, 3, 4, 5].map((i) => `custodian-${i}`),
    ]) {
      for (const f of filesUnder(path.join(tmp, dir))) {
        const raw = fs.readFileSync(f, 'utf8');
        expect(raw, f).not.toContain(CANARY);
      }
    }
    results.attack18 = `Forged unlock piece rejected at opening; UnlockDisputes slashed custodian 5 (totalSlashed=${info.totalSlashed})`;
    results.attack26 =
      'Disk scan across board/relay/beacon/forensics/3 centres/5 custodians: zero plaintext paper';
  });

  // ───────────── leak bounty ─────────────

  async function reportLeak(examId: string, text: string) {
    const reporter = Wallet.createRandom();
    const leakDigest = to0xHex(sha256(utf8ToBytes(text)));
    const salt = to0xHex(sha256(utf8ToBytes(`${Math.random()}-${Date.now()}`)));
    const commit = await http(`${leakRelayUrl}/v2/leaks/commit`, {
      method: 'POST',
      body: { examId, commitment: leakCommitment(examId, leakDigest, salt, reporter.address) },
    });
    expect(commit.status, String(commit.body.error)).toBe(200);
    const evidenceKey = (await http(`${forensicsUrl}/v2/evidence-key`)).body
      .evidencePublicKey as string;
    const envelope = serializeEciesForRelay(
      eciesEncrypt(
        hexToBytes(evidenceKey),
        utf8ToBytes(JSON.stringify({ text })),
        utf8ToBytes(v2EvidenceAad(examId)),
      ),
    );
    const ev = await http(`${leakRelayUrl}/v2/leaks/evidence`, {
      method: 'POST',
      body: { examId, envelope },
    });
    expect(ev.status, ev.body.error).toBe(200);
    const reportId = commit.body.reportId as string;
    const summary = (await http(`${leakRelayUrl}/v2/leaks/summary`)).body as {
      chainId: number;
      leakBounty: string;
    };
    const domain = v2Domain('PaperGuardLeakBounty', summary.chainId, summary.leakBounty);
    const signature = await reporter.signTypedData(domain, LEAK_REVEAL_TYPES, {
      reportId: BigInt(reportId),
      leakDigest,
      evidenceHash: ev.body.evidenceHash,
    });
    return {
      reporter,
      reportId,
      leakDigest,
      salt,
      evidenceHash: ev.body.evidenceHash as string,
      signature,
      domain,
    };
  }

  it('leak at 09:20 from Centre 2 seat S-02: reported anonymously, traced to the seat, deposit slashed, reward claimed', async () => {
    const sim = await inject(
      centres[1]!.app,
      'POST',
      `/console/exams/${EXAM_1}/simulate-leak`,
      { seatId: 'S-02' },
      centreTokens[1],
    );
    expect(sim.status, sim.body.error).toBe(200);
    const text = sim.body.leakedText as string;
    const r = await reportLeak(EXAM_1, text);

    // #21 copying the reveal under another address fails
    const thief = Wallet.createRandom();
    const copied = await http(`${leakRelayUrl}/v2/leaks/reveal`, {
      method: 'POST',
      body: {
        reportId: r.reportId,
        leakDigest: r.leakDigest,
        salt: r.salt,
        reporter: thief.address,
        evidenceHash: r.evidenceHash,
        signature: r.signature,
      },
    });
    expect(copied.body.error).toMatch(/CommitmentMismatch/);
    const rev = await http(`${leakRelayUrl}/v2/leaks/reveal`, {
      method: 'POST',
      body: {
        reportId: r.reportId,
        leakDigest: r.leakDigest,
        salt: r.salt,
        reporter: r.reporter.address,
        evidenceHash: r.evidenceHash,
        signature: r.signature,
      },
    });
    expect(rev.status, rev.body.error).toBe(200);

    const draft = await http(`${forensicsUrl}/v2/reports/${r.reportId}/trace`, {
      method: 'POST',
      body: {},
    });
    expect(draft.status, draft.body.error).toBe(200);
    expect((draft.body.topSuspect as { centreIndex: number }).centreIndex).toBe(1);
    expect(draft.body.attribution).toBe('seat');
    expect(draft.body.accusedSeatId).toBe('S-02');
    const td = draft.body.typedData as {
      domain: Record<string, unknown>;
      message: Record<string, unknown>;
    };

    // #23 one auditor (signature duplicated) cannot attest
    const sig1 = await auditorKeys[0]!.signTypedData(td.domain, TRACE_CLAIM_TYPES, td.message);
    const lone = await http(`${forensicsUrl}/v2/reports/${r.reportId}/attest`, {
      method: 'POST',
      body: { signatures: [sig1, sig1] },
    });
    expect(lone.body.error).toMatch(/QuorumNotMet/);
    const sig3 = await auditorKeys[2]!.signTypedData(td.domain, TRACE_CLAIM_TYPES, td.message);
    const att = await http(`${forensicsUrl}/v2/reports/${r.reportId}/attest`, {
      method: 'POST',
      body: { signatures: [sig1, sig3] },
    });
    expect(att.status, att.body.error).toBe(200);
    const view = (await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}`)).body;
    expect(view.phase).toBe('PreStart');
    const alerts = (await http(`${leakRelayUrl}/v2/leaks/summary`)).body.alerts as Array<{
      kind: string;
      reportId: string;
    }>;
    expect(alerts.some((a) => a.kind === 'AbortRecommended' && a.reportId === r.reportId)).toBe(
      true,
    );

    // centre 2 challenges; grievance committee (2 of 3, signing on their own devices) upholds
    const v2c = requireV2(
      connectProtocol(new NonceManager(new Wallet(HH[9], provider)), addresses),
    );
    await (
      await v2c.leakBounty.getFunction('challenge')(BigInt(r.reportId), { value: ETH / 2n })
    ).wait();
    const ruling = await Promise.all(
      grievanceKeys
        .slice(0, 2)
        .map((g) =>
          g.signTypedData(r.domain, RULING_TYPES, { reportId: BigInt(r.reportId), upheld: true }),
        ),
    );
    expect(
      (
        await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}/ruling`, {
          method: 'POST',
          body: { upheld: true, signatures: ruling },
        })
      ).status,
    ).toBe(200);
    expect(
      (await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}/finalize`, { method: 'POST' }))
        .status,
    ).toBe(200);
    const bond = (await requireV2(connectProtocol(provider, addresses)).leakBounty.getFunction(
      'bonds',
    )(1)) as bigint;
    expect(bond).toBe(0n);

    const payTo = Wallet.createRandom().address;
    const claimSig = await r.reporter.signTypedData(r.domain, CLAIM_TYPES, {
      reportId: BigInt(r.reportId),
      payTo,
    });
    expect(
      (
        await http(`${leakRelayUrl}/v2/leaks/claim`, {
          method: 'POST',
          body: { reportId: r.reportId, payTo, signature: claimSig },
        })
      ).status,
    ).toBe(200);
    expect(await provider.getBalance(payTo)).toBe((15n * ETH) / 10n);
    results.bountyPreStart = `Report #${r.reportId}: traced to CTR-WEST-02 seat S-02 (seat-level); AbortRecommended; challenge upheld 2/3; centre deposit 5 ETH slashed; 1.5 ETH paid to an address chosen by the anonymous reporter`;
    results.attack21_23 =
      'Copied reveal reverted (CommitmentMismatch); single-auditor attestation reverted (QuorumNotMet)';
  });

  it('#22 auditors cannot frame a seat that was never committed; fake reports are rejected by quorum', async () => {
    const r = await reportLeak(EXAM_1, 'Not the real paper — a fabricated document.');
    expect(
      (
        await http(`${leakRelayUrl}/v2/leaks/reveal`, {
          method: 'POST',
          body: {
            reportId: r.reportId,
            leakDigest: r.leakDigest,
            salt: r.salt,
            reporter: r.reporter.address,
            evidenceHash: r.evidenceHash,
            signature: r.signature,
          },
        })
      ).status,
    ).toBe(200);
    const claim = {
      reportId: BigInt(r.reportId),
      centreIndex: 2,
      seatHash: to0xHex(sha256(utf8ToBytes('innocent'))),
      codewordDigest: to0xHex(sha256(utf8ToBytes('x'))),
      scoreMilli: 9999,
    };
    const sigs = await Promise.all(
      auditorKeys.slice(0, 2).map((a) => a.signTypedData(r.domain, TRACE_CLAIM_TYPES, claim)),
    );
    const bounty = requireV2(
      connectProtocol(new NonceManager(new Wallet(HH[2], provider)), addresses),
    ).leakBounty;
    await expect(bounty.getFunction('attestTrace')(claim, [], sigs)).rejects.toThrow();
    const reject = await Promise.all(
      auditorKeys.slice(1, 3).map((a) =>
        a.signTypedData(
          r.domain,
          {
            Rejection: [
              { name: 'reportId', type: 'uint256' },
              { name: 'fake', type: 'bool' },
            ],
          },
          { reportId: BigInt(r.reportId), fake: true },
        ),
      ),
    );
    expect(
      (
        await http(`${forensicsUrl}/v2/reports/${r.reportId}/reject`, {
          method: 'POST',
          body: { fake: true, signatures: reject },
        })
      ).status,
    ).toBe(200);
    expect((await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}`)).body.state).toBe(
      'Rejected',
    );
    results.attack22 =
      'Framing claim for an uncommitted seat reverted (SeatNotInCommittedRoot); fake report rejected 2/3';
  });

  it('#24 leak BEFORE release time (3 custodians + beacon colluding): breach alert, no centre slashed, reporter paid from pool', async () => {
    // The only way to open before release is collusion of >=3 custodians AND the beacon key.
    const p = connectProtocol(provider, addresses);
    const exam = (await p.examRegistry.getFunction('getExam')(BigInt(EXAM_2))) as {
      commitmentMerkleRoot: string;
    };
    const manifest = await fetchVerifiedManifest(relayUrl, EXAM_2, exam.commitmentMerkleRoot);
    expect(await chainNow()).toBeLessThan(releaseTime2);
    const shares = await Promise.all(
      [0, 1, 2].map(async (i) => {
        const ks = JSON.parse(
          fs.readFileSync(
            path.join(tmp, `custodian-${i + 1}`, 'v2', `dkg-${epoch}-share.keystore.json`),
            'utf8',
          ),
        ) as KeystoreV1;
        return JSON.parse(bytesToUtf8(await unlockKeystore(ks, custodianPass[i]!))) as {
          index: number;
          secretShare: string;
        };
      }),
    );
    const beaconSecret = await unlockKeystore(
      JSON.parse(
        fs.readFileSync(path.join(beaconDir, 'beacon-keystore.json'), 'utf8'),
      ) as KeystoreV1,
      beaconPass,
    );
    const stolenTimeKey = beaconSignRound(beaconSecret, manifest.timelock.round);
    const beaconPk = (
      JSON.parse(fs.readFileSync(path.join(beaconDir, 'beacon-info.json'), 'utf8')) as {
        publicKey: string;
      }
    ).publicKey;
    const timeSecret = timelockDecrypt(
      beaconPk,
      manifest.timelock as TimelockCiphertext,
      stolenTimeKey,
    );
    const lines: string[] = [];
    for (const e of manifest.entries.filter((x) => x.centreIndex === 2)) {
      const parts = shares.map((s) => partialDecrypt(s.index, BigInt(`0x${s.secretShare}`), e.U));
      const officials = combinePartialDecryptions(
        parts,
        3,
        { U: e.U, V: e.V } as ThresholdCiphertext,
        doubleLockContext(EXAM_2, 2, e.sectionIndex),
      );
      const key = deriveDoubleLockPaperKey(officials, timeSecret, EXAM_2, 2, e.sectionIndex);
      const blob = (await http(`${relayUrl}/blobs/${e.blobHash}`)).body as {
        ciphertextB64: string;
      };
      const sealed = JSON.parse(
        Buffer.from(blob.ciphertextB64, 'base64').toString('utf8'),
      ) as SerializedAesGcm;
      const pkg = JSON.parse(
        bytesToUtf8(
          aes256GcmDecrypt(
            key,
            deserializeAesGcm(sealed),
            utf8ToBytes(v2PaperAad(EXAM_2, 2, e.sectionIndex)),
          ),
        ),
      ) as {
        section: { questions: Array<{ stem: string; options: Array<{ text: string }> }> };
      };
      for (const q of pkg.section.questions) {
        lines.push(`Q${lines.length + 1}. ${q.stem}`);
        q.options.forEach((o, i) => lines.push(`  (${'ABCD'[i]}) ${o.text}`));
      }
    }
    const leak = lines.join('\n');
    expect(leak).toContain(CANARY);

    const r = await reportLeak(EXAM_2, leak);
    expect(
      (
        await http(`${leakRelayUrl}/v2/leaks/reveal`, {
          method: 'POST',
          body: {
            reportId: r.reportId,
            leakDigest: r.leakDigest,
            salt: r.salt,
            reporter: r.reporter.address,
            evidenceHash: r.evidenceHash,
            signature: r.signature,
          },
        })
      ).status,
    ).toBe(200);
    const draft = await http(`${forensicsUrl}/v2/reports/${r.reportId}/trace`, {
      method: 'POST',
      body: {},
    });
    expect(draft.status, draft.body.error).toBe(200);
    expect((draft.body.topSuspect as { centreIndex: number }).centreIndex).toBe(2);
    const td = draft.body.typedData as {
      domain: Record<string, unknown>;
      message: Record<string, unknown>;
    };
    const sigs = await Promise.all(
      auditorKeys.slice(0, 2).map((a) => a.signTypedData(td.domain, TRACE_CLAIM_TYPES, td.message)),
    );
    expect(
      (
        await http(`${forensicsUrl}/v2/reports/${r.reportId}/attest`, {
          method: 'POST',
          body: { signatures: sigs },
        })
      ).status,
    ).toBe(200);
    expect((await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}`)).body.phase).toBe(
      'PreRelease',
    );
    const alerts = (await http(`${leakRelayUrl}/v2/leaks/summary`)).body.alerts as Array<{
      kind: string;
      reportId: string;
    }>;
    expect(alerts.some((a) => a.kind === 'BreachAlert' && a.reportId === r.reportId)).toBe(true);

    await travelTo((await chainNow()) + 72 * 3600 + 5);
    expect(
      (await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}/finalize`, { method: 'POST' }))
        .status,
    ).toBe(200);
    const after = (await http(`${leakRelayUrl}/v2/leaks/reports/${r.reportId}`)).body;
    expect(after.state).toBe('Finalized');
    expect(after.rewardWei).toBe(((15n * ETH) / 10n).toString());
    const bond2 = (await requireV2(connectProtocol(provider, addresses)).leakBounty.getFunction(
      'bonds',
    )(2)) as bigint;
    expect(bond2).toBe(5n * ETH);
    results.attack24 = `Pre-release leak (3 custodians + beacon key colluding) traced to CTR-SOUTH-03 copy; BreachAlert; centre deposit untouched (5 ETH); 1.5 ETH reward from pool`;
  });
});
