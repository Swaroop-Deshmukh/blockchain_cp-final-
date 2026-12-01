import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { resolvePassphraseFromEnvOrPrompt } from '@paperguard/crypto';
import { createCentreNode } from './index.js';

const centreIndex = Number(process.env.CENTRE_INDEX ?? 0);
const port = Number(process.env.CENTRE_PORT ?? 4021 + centreIndex);
const dataDir = path.resolve(
  process.env.CENTRE_DATA_DIR ?? path.join(process.cwd(), 'data', `centre-${centreIndex}`),
);
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const relayUrl = process.env.RELAY_URL ?? 'http://127.0.0.1:4001';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;
const passphrase = await resolvePassphraseFromEnvOrPrompt(
  'CENTRE_PASSPHRASE',
  `centre-node-${centreIndex}`,
);
const consoleToken = await resolvePassphraseFromEnvOrPrompt(
  'CENTRE_CONSOLE_TOKEN',
  `centre-node-${centreIndex} console`,
);

const node = await createCentreNode({
  centreIndex,
  dataDir,
  passphrase,
  consoleToken,
  evmPrivateKeyHex: process.env.CENTRE_EVM_PRIVATE_KEY as `0x${string}` | undefined,
  rpcUrl,
  relayUrl,
  apiUrl: process.env.API_URL ?? 'http://127.0.0.1:4000',
  examClientDistDir: process.env.EXAM_CLIENT_DIST_DIR,
  addresses,
});

if (process.env.AUTO_REGISTER_CENTRE_KEY === '1') {
  try {
    await node.registerPublicKeyOnChain();
  } catch (err) {
    console.warn(`[centre-${centreIndex}] registerPublicKeyOnChain deferred:`, err);
  }
}

await node.app.listen({ host: '127.0.0.1', port });
console.log(
  `[centre-${centreIndex}] listening on http://127.0.0.1:${port} address=${node.address} pub=${node.x25519PublicKeyHex}`,
);
