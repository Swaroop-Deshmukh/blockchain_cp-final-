import path from 'node:path';
import process from 'node:process';
import { resolvePassphraseFromEnvOrPrompt } from '@paperguard/crypto';
import { createBeaconNode } from './index.js';

const port = Number(process.env.BEACON_PORT ?? 4005);
const mode = process.env.BEACON_MODE === 'drand' ? 'drand' : 'local';
const dataDir = path.resolve(
  process.env.BEACON_DATA_DIR ?? path.join(process.cwd(), 'data', 'beacon'),
);
const passphrase =
  mode === 'local'
    ? await resolvePassphraseFromEnvOrPrompt('BEACON_PASSPHRASE', 'beacon-node')
    : undefined;

const node = await createBeaconNode({
  mode,
  dataDir,
  passphrase,
  rpcUrl: process.env.RPC_URL ?? 'http://127.0.0.1:8545',
});
await node.app.listen({ host: '127.0.0.1', port });
const info = await node.info();
console.log(`[beacon] ${mode} beacon ${info.beaconId} listening on http://127.0.0.1:${port}`);
