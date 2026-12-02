import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beaconVerifyRound } from '@paperguard/crypto';

const chainTime = { now: 1_800_000_000 };
vi.mock('ethers', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  class FakeProvider {
    async getBlock() {
      return { timestamp: chainTime.now };
    }
  }
  return { ...actual, JsonRpcProvider: FakeProvider };
});

const { createBeaconNode, initLocalBeacon } = await import('../index.js');

describe('services/beacon-node (local mode, chain clock)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it('signs only rounds whose time has arrived on-chain; signatures verify against the public key', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-beacon-'));
    dirs.push(dir);
    const info = await initLocalBeacon({
      dataDir: dir,
      passphrase: 'beacon-pass-123',
      genesisTime: chainTime.now - 30,
      period: 3,
    });
    expect(fs.readFileSync(path.join(dir, 'beacon-keystore.json'), 'utf8')).not.toContain(
      info.publicKey.slice(2, 20),
    );
    const node = await createBeaconNode({
      mode: 'local',
      dataDir: dir,
      passphrase: 'beacon-pass-123',
      rpcUrl: 'http://x',
    });

    const infoRes = await node.app.inject({ method: 'GET', url: '/info' });
    const live = infoRes.json() as { currentRound: number; publicKey: string };
    expect(live.currentRound).toBe(11);

    const latest = (await node.app.inject({ method: 'GET', url: '/public/latest' })).json() as {
      round: number;
      signature: string;
    };
    expect(latest.round).toBe(11);
    expect(beaconVerifyRound(info.publicKey, 11, latest.signature)).toBe(true);

    const future = await node.app.inject({ method: 'GET', url: '/public/12' });
    expect(future.statusCode).toBe(425);
    expect(future.json().error).toMatch(/TooEarly/);

    chainTime.now += 3; // "Skip time" on the chain
    const now12 = await node.app.inject({ method: 'GET', url: '/public/12' });
    expect(now12.statusCode).toBe(200);
    expect(
      beaconVerifyRound(info.publicKey, 12, (now12.json() as { signature: string }).signature),
    ).toBe(true);
    await node.app.close();
  });

  it('refuses to start in local mode with the wrong passphrase', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-beacon-'));
    dirs.push(dir);
    await initLocalBeacon({ dataDir: dir, passphrase: 'right-pass-123', genesisTime: 1 });
    await expect(
      createBeaconNode({
        mode: 'local',
        dataDir: dir,
        passphrase: 'wrong-pass-123',
        rpcUrl: 'http://x',
      }),
    ).rejects.toThrow();
  });
});
