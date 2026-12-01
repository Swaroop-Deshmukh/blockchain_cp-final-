import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { resolvePassphraseFromEnvOrPrompt } from '@paperguard/crypto';
import { createBoardNode } from './index.js';

const port = Number(process.env.BOARD_PORT ?? 4002);
const dataDir = path.resolve(
  process.env.BOARD_DATA_DIR ?? path.join(process.cwd(), 'data', 'board'),
);
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const relayUrl = process.env.RELAY_URL ?? 'http://127.0.0.1:4001';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;
const passphrase = await resolvePassphraseFromEnvOrPrompt('BOARD_PASSPHRASE', 'board-node');

const node = await createBoardNode({
  dataDir,
  passphrase,
  evmPrivateKeyHex: process.env.BOARD_EVM_PRIVATE_KEY as `0x${string}` | undefined,
  rpcUrl,
  relayUrl,
  addresses,
});

await node.app.listen({ host: '127.0.0.1', port });
console.log(
  `[board-node] listening on http://127.0.0.1:${port} address=${node.address} pub=${node.x25519PublicKeyHex}`,
);
