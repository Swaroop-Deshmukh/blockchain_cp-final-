import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  JsonRpcProvider,
  NonceManager,
  Wallet,
  connectProtocol,
  deployProtocol,
  encryptKeystoreJson,
  keccakId,
  requireV2,
} from '../packages/contracts-sdk/dist/index.js';
import { loadOrCreateNodeKeystore } from '../packages/crypto/dist/index.js';
import { initLocalBeacon } from '../services/beacon-node/dist/index.js';

const requireFromHere = createRequire(import.meta.url);

// Hardhat deterministic dev accounts (chainId 31337 ONLY)
export const HARDHAT_ACCOUNTS = [
  // #0 Board admin
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  // #1 Treasury
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  // #2 Auditor
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  // #3..#7 Custodians 1..5
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356',
  // #8..#10 Centres 0..2
  '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
  '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
  '0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897',
];

export async function bootstrapLocalEnvironment(options) {
  const log = (msg) => {
    options.onLog?.(msg);
  };

  const provider = new JsonRpcProvider(options.rpcUrl, undefined, { cacheTimeout: -1 });
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== 31337) {
    throw new Error(`bootstrapLocalEnvironment only supports chainId 31337, got ${net.chainId}`);
  }

  const boardWallet = new NonceManager(new Wallet(HARDHAT_ACCOUNTS[0], provider));
  const treasuryWallet = new Wallet(HARDHAT_ACCOUNTS[1], provider);
  const auditorWallet = new Wallet(HARDHAT_ACCOUNTS[2], provider);

  // v2 independent officials: 3 forensic auditors + 3 Grievance Committee members.
  // Each gets a standard encrypted Ethereum key file (keystore V3) that they unlock in THEIR OWN
  // browser to sign; no server ever holds these keys.
  if (fs.existsSync(options.dataRoot)) {
    fs.rmSync(options.dataRoot, { recursive: true, force: true });
  }
  const officialsDir = path.join(options.dataRoot, 'officials');
  fs.mkdirSync(officialsDir, { recursive: true });
  const officialPassword = options.passphrases.officials ?? 'Official#2026!';
  const makeOfficial = async (label) => {
    const w = Wallet.createRandom();
    const json = await encryptKeystoreJson(
      { address: w.address, privateKey: w.privateKey },
      officialPassword,
      { scrypt: { N: 1 << 14 } },
    );
    const file = path.join(officialsDir, `${label}.keystore.json`);
    fs.writeFileSync(file, json);
    return { label, address: w.address, file };
  };
  const auditorsV2 = [];
  const grievanceV2 = [];
  for (let i = 1; i <= 3; i++) auditorsV2.push(await makeOfficial(`auditor-${i}`));
  for (let i = 1; i <= 3; i++) grievanceV2.push(await makeOfficial(`grievance-${i}`));

  const deployed = await deployProtocol(boardWallet, {
    minStakeWei: 10n ** 18n,
    slashPenaltyWei: 5n * 10n ** 17n,
    treasury: treasuryWallet.address,
    auditor: auditorWallet.address,
    logger: await boardWallet.getAddress(),
    v2: {
      auditors: auditorsV2.map((a) => a.address),
      grievanceCommittee: grievanceV2.map((g) => g.address),
    },
  });
  log(`[bootstrap] Protocol deployed: ExamRegistry=${deployed.addresses.examRegistry}`);

  // v2 time beacon: drand-quicknet format, clocked by the chain
  const latest = await provider.getBlock('latest');
  const beaconInfo = await initLocalBeacon({
    dataDir: path.join(options.dataRoot, 'beacon'),
    passphrase: options.passphrases.beacon,
    genesisTime: Number(latest.timestamp) - 30,
    period: 3,
  });
  deployed.addresses.beaconId = keccakId(beaconInfo.beaconId);
  const v2Board = requireV2(connectProtocol(boardWallet, deployed.addresses));
  await (
    await v2Board.doubleLockRegistry.getFunction('registerBeacon')(
      deployed.addresses.beaconId,
      beaconInfo.publicKey,
      beaconInfo.genesisTime,
      beaconInfo.period,
    )
  ).wait();
  log(`[bootstrap] Time beacon registered: ${beaconInfo.beaconId}`);

  const deploymentsDir = path.join(options.rootDir, 'contracts', 'deployments');
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const deploymentsPath = path.join(deploymentsDir, 'local.json');
  fs.writeFileSync(deploymentsPath, JSON.stringify(deployed.addresses, null, 2));

  // Initialize isolated keystores for board, 5 custodians, 3 centres
  const boardId = await loadOrCreateNodeKeystore({
    keystorePath: path.join(options.dataRoot, 'board', 'keystore.json'),
    passphrase: options.passphrases.board,
    evmPrivateKeyHex: HARDHAT_ACCOUNTS[0],
    includeTracingKey: true,
    kdf: 'scrypt',
  });

  const protocolBoard = connectProtocol(boardWallet, deployed.addresses);
  const custodianKeys = [];
  const custodianAddresses = [];

  for (let i = 0; i < 5; i++) {
    const priv = HARDHAT_ACCOUNTS[3 + i];
    custodianKeys.push(priv);
    const id = await loadOrCreateNodeKeystore({
      keystorePath: path.join(options.dataRoot, `custodian-${i + 1}`, 'keystore.json'),
      passphrase: options.passphrases.custodians[i],
      evmPrivateKeyHex: priv,
      kdf: 'scrypt',
    });
    custodianAddresses.push(id.evmAddress);
    await (
      await protocolBoard.custodyRegistry.getFunction('registerCustodian')(
        id.evmAddress,
        id.x25519PublicKeyHex,
      )
    ).wait();

    const custWallet = new NonceManager(new Wallet(priv, provider));
    const protocolCust = connectProtocol(custWallet, deployed.addresses);
    await (
      await protocolCust.custodyRegistry.getFunction('depositStake')({
        value: 10n ** 18n,
      })
    ).wait();
  }

  const loggerRole = await protocolBoard.auditLog.getFunction('LOGGER_ROLE')();
  const centreKeys = [];
  const centreAddresses = [];
  for (let i = 0; i < 3; i++) {
    const priv = HARDHAT_ACCOUNTS[8 + i];
    centreKeys.push(priv);
    const id = await loadOrCreateNodeKeystore({
      keystorePath: path.join(options.dataRoot, `centre-${i}`, 'keystore.json'),
      passphrase: options.passphrases.centres[i],
      evmPrivateKeyHex: priv,
      kdf: 'scrypt',
    });
    centreAddresses.push(id.evmAddress);
    await (
      await protocolBoard.custodyRegistry.getFunction('registerCentre')(
        i,
        id.evmAddress,
        id.x25519PublicKeyHex,
      )
    ).wait();
    await (await protocolBoard.auditLog.getFunction('grantRole')(loggerRole, id.evmAddress)).wait();
    // v2: every centre posts its security deposit before it can be assigned a double-lock exam
    const centreV2 = requireV2(
      connectProtocol(new NonceManager(new Wallet(priv, provider)), deployed.addresses),
    );
    await (
      await centreV2.leakBounty.getFunction('depositCentreBond')(i, { value: 5n * 10n ** 18n })
    ).wait();
  }
  await (await v2Board.leakBounty.getFunction('fundPool')({ value: 5n * 10n ** 18n })).wait();
  fs.writeFileSync(deploymentsPath, JSON.stringify(deployed.addresses, null, 2));

  // Invoke Prisma CLI & Seed directly via Node with argument arrays (never unquoted shell strings)
  const apiDir = path.join(options.rootDir, 'services', 'api');
  const prismaPkg = requireFromHere.resolve('prisma/package.json', { paths: [apiDir] });
  const prismaBin = path.join(path.dirname(prismaPkg), 'build', 'index.js');

  const pushOut = execFileSync(
    process.execPath,
    [prismaBin, 'db', 'push', '--force-reset', '--skip-generate'],
    {
      cwd: apiDir,
      env: { ...process.env, DATABASE_URL: options.databaseUrl },
      encoding: 'utf8',
      shell: false,
    },
  );
  log(pushOut.trim());

  const seedBin = path.join(apiDir, 'dist', 'seed.js');
  const auditorTotpSecret =
    options.auditorTotpSecret ??
    process.env.AUDITOR_TOTP_SECRET ??
    'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU';
  const printOpTotpSecret =
    options.printOpTotpSecret ??
    process.env.PRINT_OP_TOTP_SECRET ??
    'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

  const seedOut = execFileSync(process.execPath, [seedBin], {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_URL: options.databaseUrl,
      BOARD_ADDRESS: boardId.evmAddress,
      CUSTODIAN_ADDRESSES: custodianAddresses.join(','),
      CENTRE_ADDRESSES: centreAddresses.join(','),
      AUDITOR_TOTP_SECRET: auditorTotpSecret,
      PRINT_OP_TOTP_SECRET: printOpTotpSecret,
    },
    encoding: 'utf8',
    shell: false,
  });
  log(seedOut.trim());

  return {
    addresses: deployed.addresses,
    deploymentsPath,
    boardAddress: boardId.evmAddress,
    auditorAddress: auditorWallet.address,
    custodianAddresses,
    centreAddresses,
    boardKey: HARDHAT_ACCOUNTS[0],
    auditorKey: HARDHAT_ACCOUNTS[2],
    custodianKeys,
    centreKeys,
    auditorTotpSecret,
    printOpTotpSecret,
    treasuryKey: HARDHAT_ACCOUNTS[1],
    officials: { password: officialPassword, auditors: auditorsV2, grievance: grievanceV2 },
    beaconId: beaconInfo.beaconId,
  };
}
