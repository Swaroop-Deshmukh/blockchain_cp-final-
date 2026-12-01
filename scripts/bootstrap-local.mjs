import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  JsonRpcProvider,
  NonceManager,
  Wallet,
  connectProtocol,
  deployProtocol,
} from '../packages/contracts-sdk/dist/index.js';
import { loadOrCreateNodeKeystore } from '../packages/crypto/dist/index.js';

// Hardhat deterministic dev accounts (chainId 31337 ONLY)
const HARDHAT_ACCOUNTS = [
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
  const provider = new JsonRpcProvider(options.rpcUrl, undefined, { cacheTimeout: -1 });
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== 31337) {
    throw new Error(`bootstrapLocalEnvironment only supports chainId 31337, got ${net.chainId}`);
  }

  const boardWallet = new NonceManager(new Wallet(HARDHAT_ACCOUNTS[0], provider));
  const treasuryWallet = new Wallet(HARDHAT_ACCOUNTS[1], provider);
  const auditorWallet = new Wallet(HARDHAT_ACCOUNTS[2], provider);

  const deployed = await deployProtocol(boardWallet, {
    minStakeWei: 10n ** 18n,
    slashPenaltyWei: 5n * 10n ** 17n,
    treasury: treasuryWallet.address,
    auditor: auditorWallet.address,
    logger: await boardWallet.getAddress(),
  });

  const deploymentsDir = path.join(options.rootDir, 'contracts', 'deployments');
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const deploymentsPath = path.join(deploymentsDir, 'local.json');
  fs.writeFileSync(deploymentsPath, JSON.stringify(deployed.addresses, null, 2));

  // Reset ephemeral dev data directories on fresh Hardhat chain start so keystores & addresses match
  if (fs.existsSync(options.dataRoot)) {
    fs.rmSync(options.dataRoot, { recursive: true, force: true });
  }

  // Initialize isolated keystores for board, 5 custodians, 3 centres
  await loadOrCreateNodeKeystore({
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
  }

  // Reset Postgres schema on fresh chainId 31337 deploy so IndexerCursor & stale exams match fresh chain
  execSync('pnpm --filter @paperguard/api exec prisma db push --force-reset --skip-generate', {
    cwd: options.rootDir,
    env: { ...process.env, DATABASE_URL: options.databaseUrl },
    stdio: 'inherit',
  });
  execSync('pnpm --filter @paperguard/api seed', {
    cwd: options.rootDir,
    env: {
      ...process.env,
      DATABASE_URL: options.databaseUrl,
      BOARD_ADDRESS: await boardWallet.getAddress(),
      CUSTODIAN_ADDRESSES: custodianAddresses.join(','),
      CENTRE_ADDRESSES: centreAddresses.join(','),
    },
    stdio: 'inherit',
  });

  return {
    addresses: deployed.addresses,
    deploymentsPath,
    boardKey: HARDHAT_ACCOUNTS[0],
    auditorKey: HARDHAT_ACCOUNTS[2],
    custodianKeys,
    centreKeys,
  };
}
