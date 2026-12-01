import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CustodianStorage } from '../storage.js';

describe('services/custodian-node', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('records delivery metadata in isolated storage', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cust-'));
    dirs.push(dir);
    const storage = new CustodianStorage(dir);
    storage.recordDelivery({
      examId: '10',
      centreIndex: 0,
      deliveryHash: '0x' + '12'.repeat(32),
      txHash: '0x' + '34'.repeat(32),
      recordedAt: new Date().toISOString(),
    });
    expect(storage.getDeliveries()).toHaveLength(1);
    expect(storage.getDeliveries()[0]?.deliveryHash).toBe('0x' + '12'.repeat(32));
  });
});
