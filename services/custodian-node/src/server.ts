import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { resolvePassphraseFromEnvOrPrompt } from '@paperguard/crypto';
import { createCustodianNode } from './index.js';

const idx = Number(process.env.CUSTODIAN_INDEX ?? 1);
const port = Number(process.env.CUSTODIAN_PORT ?? 4010 + idx);
const dataDir = path.resolve(
  process.env.CUSTODIAN_DATA_DIR ?? path.join(process.cwd(), 'data', `custodian-${idx}`),
);
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const relayUrl = process.env.RELAY_URL ?? 'http://127.0.0.1:4001';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;
const passphrase = await resolvePassphraseFromEnvOrPrompt(
  'CUSTODIAN_PASSPHRASE',
  `custodian-node-${idx}`,
);

const node = await createCustodianNode({
  custodianNumber: idx,
  dataDir,
  passphrase,
  evmPrivateKeyHex: process.env.CUSTODIAN_EVM_PRIVATE_KEY as `0x${string}` | undefined,
  rpcUrl,
  relayUrl,
  addresses,
});

await node.app.listen({ host: '127.0.0.1', port });
console.log(
  `[custodian-${idx}] listening on http://127.0.0.1:${port} address=${node.address} pub=${node.x25519PublicKeyHex}`,
);
