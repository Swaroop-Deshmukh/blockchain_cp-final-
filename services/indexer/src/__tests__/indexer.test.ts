import { describe, expect, it } from 'vitest';
import { IndexerStorage } from '../storage.js';

describe('services/indexer', () => {
  it('constructs isolated IndexerStorage pool without cross-service dependencies', async () => {
    const storage = new IndexerStorage(
      'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5432/paperguard',
    );
    expect(typeof storage.getCursorBlock).toBe('function');
    expect(typeof storage.applyEventIdempotent).toBe('function');
    await storage.close();
  });
});
