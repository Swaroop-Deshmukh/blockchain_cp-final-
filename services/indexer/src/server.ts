import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import type { ProtocolAddresses } from '@paperguard/contracts-sdk';
import { ChainIndexer } from './index.js';

const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const port = Number(process.env.INDEXER_PORT ?? 4004);
const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5433/paperguard';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';
const deploymentsPath = path.resolve(
  process.env.DEPLOYMENTS_PATH ??
    path.join(process.cwd(), 'contracts', 'deployments', 'local.json'),
);
const addresses = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8')) as ProtocolAddresses;

const indexer = new ChainIndexer({ rpcUrl, databaseUrl, redisUrl, addresses });

let lastSyncedBlock = 0;
let lastSyncedAt: string | null = null;
let lastError: string | null = null;

const healthServer = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'indexer',
        version: '0.1.0',
        lastSyncedBlock,
        lastSyncedAt,
        lastError,
      }),
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

healthServer.listen(port, '127.0.0.1', () => {
  console.log(`[indexer] health endpoint on http://127.0.0.1:${port}/health`);
});

let stopping = false;
async function shutdown() {
  stopping = true;
  healthServer.close();
  await indexer.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

console.log('[indexer] polling chain events -> Postgres & Redis');
while (!stopping) {
  try {
    const res = await indexer.syncOnce();
    lastSyncedBlock = res.toBlock;
    lastSyncedAt = new Date().toISOString();
    lastError = null;
    if (res.indexedCount > 0) {
      console.log(
        `[indexer] indexed ${res.indexedCount} events (blocks ${res.fromBlock}..${res.toBlock})`,
      );
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    console.error('[indexer] sync error:', err);
  }
  await new Promise((r) => setTimeout(r, 250));
}
