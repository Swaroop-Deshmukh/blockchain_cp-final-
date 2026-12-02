import { bls12_381 } from '@noble/curves/bls12-381';
import { sha256 as nobleSha256 } from '@noble/hashes/sha256';
import {
  concatBytes,
  constantTimeEqual,
  hexToBytes,
  hkdfSha256,
  to0xHex,
  utf8ToBytes,
} from './hash.js';
import { randomBytes, zeroise } from './zeroise.js';
import type { Hex } from './threshold-elgamal.js';

/**
 * Time-lock encryption to a public randomness beacon round.
 *
 * Beacon: drand "quicknet" scheme `bls-unchained-g1-rfc9380`
 *   - public key on G2 (96 bytes compressed), signatures on G1 (48 bytes compressed)
 *   - message for round R = sha256(uint64_be(R)), hashed to G1 with
 *     DST "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_"
 * so signatures from the real drand quicknet network verify here unchanged.
 *
 * Encryption: Boneh–Franklin IBE (FullIdent) with identity = round. The round signature IS the
 * identity's private key, so nobody can decrypt until the beacon publishes round R.
 * NOTE: the ciphertext layout is PaperGuard's own (not byte-compatible with tlock-js / age).
 */

const G1 = bls12_381.G1.Point;
const G2 = bls12_381.G2.Point;
const Fr = bls12_381.fields.Fr;
const Fp12 = bls12_381.fields.Fp12;

export const BEACON_SCHEME = 'bls-unchained-g1-rfc9380' as const;
export const BEACON_SIG_BYTES = 48;
export const BEACON_PUBKEY_BYTES = 96;

const H2_DOMAIN = utf8ToBytes('paperguard:v2:tlock:H2:gt');
const H3_DOMAIN = utf8ToBytes('paperguard:v2:tlock:H3:r');
const H4_DOMAIN = utf8ToBytes('paperguard:v2:tlock:H4:mask');

export interface BeaconInfo {
  scheme: typeof BEACON_SCHEME;
  /** 96-byte compressed G2 public key, hex. */
  publicKey: string;
  /** Unix seconds of round 1. */
  genesisTime: number;
  /** Seconds between rounds. */
  period: number;
}

export interface TimelockCiphertext {
  round: number;
  /** U = r·P2 (96-byte compressed G2). */
  U: Hex;
  /** V = sigma XOR H2(e(Q_id, P_pub)^r). */
  V: Hex;
  /** W = message XOR H4(sigma). */
  W: Hex;
}

function assertRound(round: number): void {
  if (!Number.isSafeInteger(round) || round < 1) throw new RangeError(`invalid round ${round}`);
}

/** drand round message: sha256(uint64 big-endian round). */
export function beaconRoundMessage(round: number): Uint8Array {
  assertRound(round);
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, BigInt(round), false);
  return nobleSha256(buf);
}

function roundIdentity(round: number) {
  return bls12_381.shortSignatures.hash(beaconRoundMessage(round));
}

/** Round number current at unix time `ts` (drand convention: round 1 at genesis). */
export function beaconRoundAt(
  info: Pick<BeaconInfo, 'genesisTime' | 'period'>,
  ts: number,
): number {
  if (ts < info.genesisTime) return 0;
  return Math.floor((ts - info.genesisTime) / info.period) + 1;
}

/** Unix time at which round `round` is published. */
export function beaconRoundTime(
  info: Pick<BeaconInfo, 'genesisTime' | 'period'>,
  round: number,
): number {
  assertRound(round);
  return info.genesisTime + (round - 1) * info.period;
}

/** Local/dev beacon key generation (production uses the drand network key). */
export function beaconGenerateKeypair(): { secretKey: Uint8Array; publicKey: Hex } {
  const secretKey = bls12_381.utils.randomSecretKey();
  const publicKey = bls12_381.shortSignatures.getPublicKey(secretKey);
  return { secretKey, publicKey: to0xHex(publicKey.toBytes()) };
}

/** Local/dev beacon: sign round R. */
export function beaconSignRound(secretKey: Uint8Array, round: number): Hex {
  const sig = bls12_381.shortSignatures.sign(roundIdentity(round), secretKey);
  return to0xHex(sig.toBytes());
}

/** Verifies a beacon signature for `round`. Never throws. */
export function beaconVerifyRound(publicKey: string, round: number, signature: string): boolean {
  try {
    const sigBytes = hexToBytes(signature);
    const pkBytes = hexToBytes(publicKey);
    if (sigBytes.length !== BEACON_SIG_BYTES || pkBytes.length !== BEACON_PUBKEY_BYTES)
      return false;
    return bls12_381.shortSignatures.verify(sigBytes, roundIdentity(round), pkBytes);
  } catch {
    return false;
  }
}

function h2(gt: ReturnType<typeof bls12_381.pairing>): Uint8Array {
  return nobleSha256(concatBytes(H2_DOMAIN, Fp12.toBytes(gt))).subarray(0, 32);
}

function h3(sigma: Uint8Array, message: Uint8Array): bigint {
  const wide = hkdfSha256(concatBytes(sigma, message), undefined, H3_DOMAIN, 64);
  let acc = 0n;
  for (const b of wide) acc = (acc << 8n) | BigInt(b);
  zeroise(wide);
  return (acc % (Fr.ORDER - 1n)) + 1n;
}

function h4(sigma: Uint8Array, length: number): Uint8Array {
  return hkdfSha256(sigma, undefined, H4_DOMAIN, length);
}

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

/** Encrypts `message` (1..64 bytes) so that it can only be opened with the beacon signature for `round`. */
export function timelockEncrypt(
  beaconPublicKey: string,
  round: number,
  message: Uint8Array,
): TimelockCiphertext {
  assertRound(round);
  if (message.length === 0 || message.length > 64) {
    throw new RangeError(`message must be 1..64 bytes, got ${message.length}`);
  }
  const pPub = G2.fromHex(hexToBytes(beaconPublicKey));
  pPub.assertValidity();
  const sigma = randomBytes(32);
  try {
    const r = h3(sigma, message);
    const U = G2.BASE.multiply(r);
    const gId = bls12_381.pairing(roundIdentity(round), pPub);
    const mask = h2(Fp12.pow(gId, r));
    const V = xor(sigma, mask);
    const W = xor(message, h4(sigma, message.length));
    return { round, U: to0xHex(U.toBytes()), V: to0xHex(V), W: to0xHex(W) };
  } finally {
    zeroise(sigma);
  }
}

/**
 * Opens a time-locked ciphertext with the beacon signature for its round.
 * Throws if the signature is not a valid beacon signature for that round or the ciphertext is tampered.
 */
export function timelockDecrypt(
  beaconPublicKey: string,
  ciphertext: TimelockCiphertext,
  roundSignature: string,
): Uint8Array {
  if (!beaconVerifyRound(beaconPublicKey, ciphertext.round, roundSignature)) {
    throw new Error(`Invalid beacon signature for round ${ciphertext.round}`);
  }
  const sig = G1.fromHex(hexToBytes(roundSignature));
  const U = G2.fromHex(hexToBytes(ciphertext.U));
  U.assertValidity();
  const V = hexToBytes(ciphertext.V);
  const W = hexToBytes(ciphertext.W);
  if (V.length !== 32 || W.length === 0 || W.length > 64)
    throw new Error('Malformed time-lock ciphertext');
  const sigma = xor(V, h2(bls12_381.pairing(sig, U)));
  const message = xor(W, h4(sigma, W.length));
  try {
    const r = h3(sigma, message);
    const expectedU = G2.BASE.multiply(r).toBytes();
    if (!constantTimeEqual(expectedU, U.toBytes())) {
      zeroise(message);
      throw new Error('Time-lock ciphertext integrity check failed');
    }
    return message;
  } finally {
    zeroise(sigma);
  }
}
