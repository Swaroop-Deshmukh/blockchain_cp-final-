import process from 'node:process';
import { createApiServer } from './index.js';

const port = Number(process.env.API_PORT ?? 4000);
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const databaseUrl = process.env.DATABASE_URL;
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const deploymentsPath = process.env.DEPLOYMENTS_PATH;

const srv = await createApiServer({ databaseUrl, redisUrl, rpcUrl, deploymentsPath });
await srv.app.listen({ host: '127.0.0.1', port });
console.log(`[api] listening on http://127.0.0.1:${port}`);
