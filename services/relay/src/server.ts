import path from 'node:path';
import process from 'node:process';
import { createRelayApp } from './index.js';

const port = Number(process.env.RELAY_PORT ?? 4001);
const dataDir = path.resolve(
  process.env.RELAY_DATA_DIR ?? path.join(process.cwd(), 'data', 'relay'),
);

const { app } = createRelayApp(dataDir);
await app.listen({ host: '127.0.0.1', port });
console.log(`[relay] listening on http://127.0.0.1:${port} (dataDir=${dataDir})`);
