import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { ChainIndexer } from './index.js';

const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5432/paperguard';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;

const indexer = new ChainIndexer({ rpcUrl, databaseUrl, redisUrl, addresses });

let stopping = false;
process.on('SIGINT', async () => {
  stopping = true;
  await indexer.close();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  stopping = true;
  await indexer.close();
  process.exit(0);
});

console.log('[indexer] polling chain events -> Postgres & Redis');
while (!stopping) {
  try {
    const res = await indexer.syncOnce();
    if (res.indexedCount > 0) {
      console.log(
        `[indexer] indexed ${res.indexedCount} events (blocks ${res.fromBlock}..${res.toBlock})`,
      );
    }
  } catch (err) {
    console.error('[indexer] sync error:', err);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
