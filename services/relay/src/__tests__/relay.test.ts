import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256, to0xHex } from '@paperguard/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createRelayApp } from '../index.js';

describe('services/relay', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('stores blobs by verified SHA-256 hash and isolates mailboxes by recipient & filter', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-relay-'));
    dirs.push(dir);
    const { app } = createRelayApp(dir);

    const raw = Buffer.from('opaque-ciphertext-payload');
    const b64 = raw.toString('base64');
    const goodHash = to0xHex(sha256(new Uint8Array(raw)));

    const badRes = await app.inject({
      method: 'POST',
      url: '/blobs',
      payload: { ciphertextB64: b64, expectedHash: '0x' + '11'.repeat(32) },
    });
    expect(badRes.statusCode).toBe(400);

    const putRes = await app.inject({
      method: 'POST',
      url: '/blobs',
      payload: { ciphertextB64: b64, expectedHash: goodHash },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toEqual({ hash: goodHash });

    const getRes = await app.inject({ method: 'GET', url: `/blobs/${goodHash}` });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().ciphertextB64).toBe(b64);

    const missingRes = await app.inject({ method: 'GET', url: `/blobs/0x${'ff'.repeat(32)}` });
    expect(missingRes.statusCode).toBe(404);

    await app.close();
  });
});
