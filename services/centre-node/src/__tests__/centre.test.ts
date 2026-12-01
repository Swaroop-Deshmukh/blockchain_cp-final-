import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCentreNode } from '../index.js';
import { CentreStorage } from '../storage.js';

describe('services/centre-node', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('rejects weak consoleToken and stores only non-secret assembly metadata', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-ctr-'));
    dirs.push(dir);

    await expect(
      createCentreNode({
        centreIndex: 0,
        dataDir: dir,
        passphrase: 'strong-centre-passphrase',
        consoleToken: 'short',
        rpcUrl: 'http://127.0.0.1:8545',
        relayUrl: 'http://127.0.0.1:4001',
        addresses: {
          chainId: 31337,
          custodyRegistry: '0x0000000000000000000000000000000000000001',
          examRegistry: '0x0000000000000000000000000000000000000002',
          examRelease: '0x0000000000000000000000000000000000000003',
          auditLog: '0x0000000000000000000000000000000000000004',
          merkleVerifier: '0x0000000000000000000000000000000000000005',
        },
      }),
    ).rejects.toThrow(/consoleToken/i);

    const storage = new CentreStorage(dir);
    storage.recordAssembly({
      examId: '10',
      centreIndex: 0,
      assembledSections: 2,
      rejectedSharesCount: 0,
      assembledAt: new Date().toISOString(),
    });
    expect(storage.getAllMetadata()['10']?.assembledSections).toBe(2);
  });
});
