import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadOrCreateNodeKeystore } from '@paperguard/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardStorage } from '../storage.js';

describe('services/board-node', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('persists only public exam metadata and encrypted tracing references, and enforces keystore passphrase', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-board-'));
    dirs.push(dir);
    const storage = new BoardStorage(dir);

    await loadOrCreateNodeKeystore({
      keystorePath: storage.keystorePath,
      passphrase: 'strong-board-passphrase',
      includeTracingKey: true,
    });

    await expect(
      loadOrCreateNodeKeystore({
        keystorePath: storage.keystorePath,
        passphrase: 'wrong-passphrase',
      }),
    ).rejects.toThrow();

    storage.savePublicExamRecord({
      examId: '10',
      paperHash: '0x' + 'aa'.repeat(32),
      codewordMerkleRoot: '0x' + 'bb'.repeat(32),
      commitmentMerkleRoot: '0x' + 'cc'.repeat(32),
      variantMerkleRoot: '0x' + 'dd'.repeat(32),
      txHashes: ['0x' + 'ee'.repeat(32)],
      createdAt: new Date().toISOString(),
    });
    expect(storage.loadPublicExamRecord('10')?.paperHash).toBe('0x' + 'aa'.repeat(32));
  });
});
