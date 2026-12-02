import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { createForensicsService } from './index.js';

const port = Number(process.env.FORENSICS_PORT ?? 4003);
const dataDir = path.resolve(
  process.env.FORENSICS_DATA_DIR ?? path.join(process.cwd(), 'data', 'forensics'),
);
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const boardUrl = process.env.BOARD_URL ?? 'http://127.0.0.1:4002';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;

const svc = await createForensicsService({
  dataDir,
  rpcUrl,
  boardUrl,
  addresses,
  auditorPrivateKeyHex: process.env.AUDITOR_EVM_PRIVATE_KEY as `0x${string}` | undefined,
  relayUrl: process.env.RELAY_URL ?? 'http://127.0.0.1:4001',
  evidencePassphrase: process.env.FORENSICS_EVIDENCE_PASSPHRASE,
});

await svc.app.listen({ host: '127.0.0.1', port });
console.log(`[forensics] listening on http://127.0.0.1:${port}`);
