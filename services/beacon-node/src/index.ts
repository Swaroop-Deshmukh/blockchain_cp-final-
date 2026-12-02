import fs from 'node:fs';
import path from 'node:path';
import { JsonRpcProvider } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import {
  BEACON_SCHEME,
  beaconGenerateKeypair,
  beaconRoundAt,
  beaconRoundTime,
  beaconSignRound,
  beaconVerifyRound,
  createKeystore,
  unlockKeystore,
  zeroise,
  type BeaconInfo,
  type KeystoreV1,
} from '@paperguard/crypto';

/**
 * PaperGuard time beacon.
 *
 * mode "local": a drand-quicknet-format BLS beacon for development. Its clock is the CHAIN clock
 *   (latest block timestamp), never the PC clock, so Dev Controls "Skip time" also advances it.
 *   It refuses to sign any round whose time has not arrived on-chain.
 * mode "drand": proxies the public League of Entropy quicknet network (production-shaped).
 *
 * Every signature is self-authenticating: a centre verifies it against the beacon public key
 * registered on DoubleLockRegistry, so it can arrive over any untrusted channel (SMS, QR, phone).
 */

export const DRAND_QUICKNET_CHAIN_HASH =
  '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';

export interface BeaconPublicInfo extends BeaconInfo {
  beaconId: string;
  mode: 'local' | 'drand';
}

const INFO_FILE = 'beacon-info.json';
const KEYSTORE_FILE = 'beacon-keystore.json';

/** Creates (once) the local beacon key + public info. Used by bootstrap before services start. */
export async function initLocalBeacon(options: {
  dataDir: string;
  passphrase: string;
  genesisTime: number;
  period?: number;
  beaconId?: string;
}): Promise<BeaconPublicInfo> {
  fs.mkdirSync(options.dataDir, { recursive: true });
  const infoPath = path.join(options.dataDir, INFO_FILE);
  if (fs.existsSync(infoPath)) {
    return JSON.parse(fs.readFileSync(infoPath, 'utf8')) as BeaconPublicInfo;
  }
  const kp = beaconGenerateKeypair();
  try {
    const keystore = await createKeystore(kp.secretKey, options.passphrase, { kdf: 'scrypt' });
    fs.writeFileSync(path.join(options.dataDir, KEYSTORE_FILE), JSON.stringify(keystore, null, 2));
  } finally {
    zeroise(kp.secretKey);
  }
  const info: BeaconPublicInfo = {
    beaconId: options.beaconId ?? 'paperguard-local-quicknet',
    mode: 'local',
    scheme: BEACON_SCHEME,
    publicKey: kp.publicKey,
    genesisTime: options.genesisTime,
    period: options.period ?? 3,
  };
  fs.writeFileSync(infoPath, JSON.stringify(info, null, 2));
  return info;
}

export function loadBeaconInfo(dataDir: string): BeaconPublicInfo {
  return JSON.parse(fs.readFileSync(path.join(dataDir, INFO_FILE), 'utf8')) as BeaconPublicInfo;
}

export interface BeaconNodeConfig {
  mode: 'local' | 'drand';
  dataDir: string;
  passphrase?: string;
  rpcUrl?: string;
  drandBaseUrl?: string;
}

export async function createBeaconNode(config: BeaconNodeConfig): Promise<{
  app: FastifyInstance;
  info: () => Promise<BeaconPublicInfo>;
  signatureFor: (round: number) => Promise<{ round: number; signature: string }>;
}> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  let localSecret: Uint8Array | null = null;
  let localInfo: BeaconPublicInfo | null = null;
  let provider: JsonRpcProvider | null = null;
  const drandBase = `${config.drandBaseUrl ?? 'https://api.drand.sh'}/${DRAND_QUICKNET_CHAIN_HASH}`;

  if (config.mode === 'local') {
    if (!config.passphrase) throw new Error('BEACON_PASSPHRASE is required in local mode');
    if (!config.rpcUrl) throw new Error('RPC_URL is required in local mode (chain clock)');
    localInfo = loadBeaconInfo(config.dataDir);
    const keystore = JSON.parse(
      fs.readFileSync(path.join(config.dataDir, KEYSTORE_FILE), 'utf8'),
    ) as KeystoreV1;
    localSecret = await unlockKeystore(keystore, config.passphrase);
    provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });
  }

  const chainNow = async (): Promise<number> => {
    const block = await provider!.getBlock('latest');
    if (!block) throw new Error('Chain clock unavailable');
    return Number(block.timestamp);
  };

  const info = async (): Promise<BeaconPublicInfo> => {
    if (localInfo) return localInfo;
    const res = await fetch(`${drandBase}/info`);
    if (!res.ok) throw new Error(`drand /info failed: ${res.status}`);
    const j = (await res.json()) as { public_key: string; genesis_time: number; period: number };
    return {
      beaconId: 'drand-quicknet',
      mode: 'drand',
      scheme: BEACON_SCHEME,
      publicKey: `0x${j.public_key}`,
      genesisTime: j.genesis_time,
      period: j.period,
    };
  };

  const currentRound = async (): Promise<{ round: number; now: number }> => {
    const i = await info();
    const now = localInfo ? await chainNow() : Math.floor(Date.now() / 1000);
    return { round: beaconRoundAt(i, now), now };
  };

  const signatureFor = async (round: number): Promise<{ round: number; signature: string }> => {
    if (!Number.isSafeInteger(round) || round < 1) throw new Error('Invalid round');
    if (localInfo && localSecret) {
      const { round: current } = await currentRound();
      if (round > current) {
        const err = new Error(
          `TooEarly: round ${round} is published at ${beaconRoundTime(localInfo, round)} (current round ${current})`,
        );
        (err as Error & { statusCode?: number }).statusCode = 425;
        throw err;
      }
      return { round, signature: beaconSignRound(localSecret, round) };
    }
    const res = await fetch(`${drandBase}/public/${round}`);
    if (res.status === 404 || res.status === 425) {
      const err = new Error(`TooEarly: drand round ${round} not yet published`);
      (err as Error & { statusCode?: number }).statusCode = 425;
      throw err;
    }
    if (!res.ok) throw new Error(`drand round ${round} failed: ${res.status}`);
    const j = (await res.json()) as { round: number; signature: string };
    const signature = `0x${j.signature}`;
    const i = await info();
    if (!beaconVerifyRound(i.publicKey, round, signature)) {
      throw new Error('drand returned a signature that does not verify');
    }
    return { round, signature };
  };

  app.get('/health', async () => {
    const i = await info();
    return {
      ok: true,
      service: 'beacon-node',
      version: '0.1.0',
      mode: i.mode,
      beaconId: i.beaconId,
    };
  });

  app.get('/info', async (_req, reply) => {
    try {
      const i = await info();
      const { round, now } = await currentRound();
      return {
        ...i,
        clockNow: now,
        currentRound: round,
        nextRoundAt: beaconRoundTime(i, round + 1),
      };
    } catch (err) {
      return reply.code(503).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/public/latest', async (_req, reply) => {
    try {
      const { round } = await currentRound();
      if (round < 1) return reply.code(425).send({ error: 'TooEarly: beacon genesis not reached' });
      return await signatureFor(round);
    } catch (err) {
      return reply.code(503).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/public/:round', async (req, reply) => {
    const { round } = req.params as { round: string };
    try {
      return await signatureFor(Number(round));
    } catch (err) {
      const code = (err as Error & { statusCode?: number }).statusCode ?? 400;
      return reply.code(code).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.addHook('onClose', async () => {
    if (localSecret) zeroise(localSecret);
  });

  return { app, info, signatureFor };
}
