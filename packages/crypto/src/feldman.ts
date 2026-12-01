import { bn254 } from '@noble/curves/bn254';
import { bytesToHex, hexToBytes, keccak256, to0xHex } from './hash.js';
import { randomBigIntBelow, zeroise } from './zeroise.js';
import type { Hex32 } from './merkle.js';

export const BN254_FR_ORDER: bigint = bn254.fields.Fr.ORDER;
const Fr = bn254.fields.Fr;
const G1 = bn254.G1.ProjectivePoint;
type G1Point = InstanceType<typeof G1>;

export interface FeldmanScalarShare {
  index: number;
  value: bigint;
}

export interface FeldmanScalarSplitResult {
  threshold: number;
  totalShares: number;
  commitments: `0x${string}`[];
  commitmentHashes: Hex32[];
  shares: FeldmanScalarShare[];
}

export interface FeldmanBytesShare {
  index: number;
  byteLength: number;
  limbValues: bigint[];
}

export interface FeldmanBytesSplitResult {
  threshold: number;
  totalShares: number;
  byteLength: number;
  commitmentsByLimb: `0x${string}`[][];
  flatCommitments: Hex32[];
  shares: FeldmanBytesShare[];
}

function bigintToFixedBytes(value: bigint, byteLen: number): Uint8Array {
  if (value < 0n) {
    throw new RangeError('Negative bigint cannot be serialized');
  }
  const out = new Uint8Array(byteLen);
  let v = value;
  for (let i = byteLen - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) {
    throw new RangeError(`Value overflows ${byteLen} bytes`);
  }
  return out;
}

function bytesToBigint(bytes: Uint8Array): bigint {
  let acc = 0n;
  for (const b of bytes) {
    acc = (acc << 8n) | BigInt(b);
  }
  return acc;
}

export function serializeG1Point(point: G1Point): `0x${string}` {
  if (point.is0()) {
    return `0x${'00'.repeat(64)}`;
  }
  const { x, y } = point.toAffine();
  const buf = new Uint8Array(64);
  buf.set(bigintToFixedBytes(x, 32), 0);
  buf.set(bigintToFixedBytes(y, 32), 32);
  return to0xHex(buf);
}

export function deserializeG1Point(hex: string): G1Point {
  const bytes = hexToBytes(hex);
  if (bytes.length !== 64) {
    throw new RangeError(`Expected 64-byte G1 point, got ${bytes.length} bytes`);
  }
  const x = bytesToBigint(bytes.subarray(0, 32));
  const y = bytesToBigint(bytes.subarray(32, 64));
  if (x === 0n && y === 0n) {
    return G1.ZERO;
  }
  const pt = G1.fromAffine({ x, y });
  pt.assertValidity();
  return pt;
}

export function hashCommitmentPoint(pointHex: string): Hex32 {
  const bytes = hexToBytes(pointHex);
  if (bytes.length !== 64) {
    throw new RangeError(`Expected 64-byte serialized commitment, got ${bytes.length}`);
  }
  return to0xHex(keccak256(bytes));
}

function scalePoint(point: G1Point, scalar: bigint): G1Point {
  const k = Fr.create(scalar);
  if (k === 0n || point.is0()) {
    return G1.ZERO;
  }
  return point.multiply(k);
}

function assertShareIndex(index: number, maxIndex?: number): void {
  if (!Number.isInteger(index) || index < 1) {
    throw new RangeError(`Share index must be an integer >= 1, got ${index}`);
  }
  if (maxIndex !== undefined && index > maxIndex) {
    throw new RangeError(`Share index ${index} exceeds maxIndex ${maxIndex}`);
  }
}

function assertScalarInRange(value: bigint, label: string): void {
  if (value < 0n || value >= BN254_FR_ORDER) {
    throw new RangeError(`${label} out of BN254 Fr range [0, q)`);
  }
}

/**
 * Splits a BN254 scalar s in [0, q) using Feldman VSS (n shares, threshold t).
 */
export function feldmanSplitScalar(
  secret: bigint,
  totalShares: number,
  threshold: number,
): FeldmanScalarSplitResult {
  if (!Number.isInteger(totalShares) || totalShares < 1) {
    throw new RangeError(`totalShares must be >= 1, got ${totalShares}`);
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > totalShares) {
    throw new RangeError(
      `threshold must satisfy 1 <= threshold <= totalShares (${totalShares}), got ${threshold}`,
    );
  }
  assertScalarInRange(secret, 'secret');

  const coeffs: bigint[] = new Array(threshold).fill(0n);
  coeffs[0] = secret;
  for (let j = 1; j < threshold; j++) {
    coeffs[j] = randomBigIntBelow(BN254_FR_ORDER);
  }

  try {
    const commitments = coeffs.map((c) => serializeG1Point(scalePoint(G1.BASE, c)));
    const commitmentHashes = commitments.map(hashCommitmentPoint);

    const shares: FeldmanScalarShare[] = [];
    for (let idx = 1; idx <= totalShares; idx++) {
      const x = BigInt(idx);
      let y = 0n;
      for (let j = threshold - 1; j >= 0; j--) {
        y = Fr.add(Fr.mul(y, x), coeffs[j]!);
      }
      shares.push({ index: idx, value: y });
    }

    return {
      threshold,
      totalShares,
      commitments,
      commitmentHashes,
      shares,
    };
  } finally {
    coeffs.fill(0n);
  }
}

/**
 * Verifies a Feldman scalar share against BN254 G1 commitments:
 * share.value * G1 == sum_{j=0}^{t-1} (share.index^j) * C_j
 */
export function feldmanVerifyShare(
  share: FeldmanScalarShare,
  commitments: readonly string[],
  maxIndex?: number,
): boolean {
  if (commitments.length === 0) return false;
  try {
    assertShareIndex(share.index, maxIndex);
    assertScalarInRange(share.value, 'share.value');

    const lhs = scalePoint(G1.BASE, share.value);
    const x = BigInt(share.index);
    let xPow = 1n;
    let rhs = G1.ZERO;

    for (const cHex of commitments) {
      const cPt = deserializeG1Point(cHex);
      rhs = rhs.add(scalePoint(cPt, xPow));
      xPow = Fr.mul(xPow, x);
    }

    return lhs.equals(rhs);
  } catch {
    return false;
  }
}

function evaluateLagrangeAt(shares: readonly FeldmanScalarShare[], targetX: bigint): bigint {
  let result = 0n;
  for (let i = 0; i < shares.length; i++) {
    const xi = BigInt(shares[i]!.index);
    const yi = shares[i]!.value;
    let num = 1n;
    let den = 1n;

    for (let j = 0; j < shares.length; j++) {
      if (i === j) continue;
      const xj = BigInt(shares[j]!.index);
      num = Fr.mul(num, Fr.sub(targetX, xj));
      den = Fr.mul(den, Fr.sub(xi, xj));
    }

    const basis = Fr.mul(num, Fr.inv(den));
    result = Fr.add(result, Fr.mul(yi, basis));
  }
  return result;
}

/**
 * Reconstructs a BN254 scalar from >= threshold Feldman shares via Lagrange interpolation at x=0.
 * Rejects fewer than threshold shares, zero/negative indices, out-of-range indices, and duplicates.
 */
export function feldmanCombineScalars(
  shares: readonly FeldmanScalarShare[],
  threshold: number,
  maxIndex?: number,
): bigint {
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new RangeError(`threshold must be >= 1, got ${threshold}`);
  }
  if (shares.length < threshold) {
    throw new Error(`Insufficient shares: need at least ${threshold}, got ${shares.length}`);
  }

  const seenIndices = new Set<number>();
  for (const s of shares) {
    assertShareIndex(s.index, maxIndex);
    assertScalarInRange(s.value, `share[${s.index}].value`);
    if (seenIndices.has(s.index)) {
      throw new Error(`Duplicate share index: ${s.index}`);
    }
    seenIndices.add(s.index);
  }

  const baseSubset = shares.slice(0, threshold);
  // If more than threshold shares are provided, verify extra shares lie on the same polynomial.
  for (let k = threshold; k < shares.length; k++) {
    const extra = shares[k]!;
    const expected = evaluateLagrangeAt(baseSubset, BigInt(extra.index));
    if (expected !== extra.value) {
      throw new Error(`Inconsistent share detected at index ${extra.index}`);
    }
  }

  return evaluateLagrangeAt(baseSubset, 0n);
}

const LIMB_BYTES = 16;

/**
 * Splits an arbitrary byte key (e.g. 32-byte AES-256 key) losslessly over BN254 Fr
 * by partitioning into 16-byte (128-bit) limbs strictly below BN254_FR_ORDER.
 */
export function feldmanSplitBytes(
  secret: Uint8Array,
  totalShares: number,
  threshold: number,
): FeldmanBytesSplitResult {
  if (secret.length === 0) {
    throw new RangeError('Secret bytes cannot be empty');
  }

  const limbCount = Math.ceil(secret.length / LIMB_BYTES);
  const commitmentsByLimb: `0x${string}`[][] = [];
  const flatCommitments: Hex32[] = [];
  const perShareLimbs: bigint[][] = Array.from({ length: totalShares }, () => []);

  for (let l = 0; l < limbCount; l++) {
    const start = l * LIMB_BYTES;
    const end = Math.min(secret.length, start + LIMB_BYTES);
    const slice = secret.subarray(start, end);
    const limbScalar = bytesToBigint(slice);
    const split = feldmanSplitScalar(limbScalar, totalShares, threshold);
    commitmentsByLimb.push(split.commitments);
    flatCommitments.push(...split.commitmentHashes);
    for (let i = 0; i < totalShares; i++) {
      perShareLimbs[i]!.push(split.shares[i]!.value);
    }
  }

  const shares: FeldmanBytesShare[] = perShareLimbs.map((limbValues, idx) => ({
    index: idx + 1,
    byteLength: secret.length,
    limbValues,
  }));

  return {
    threshold,
    totalShares,
    byteLength: secret.length,
    commitmentsByLimb,
    flatCommitments,
    shares,
  };
}

export function feldmanVerifyBytesShare(
  share: FeldmanBytesShare,
  commitmentsByLimb: readonly (readonly string[])[],
  maxIndex?: number,
): boolean {
  if (share.limbValues.length !== commitmentsByLimb.length || share.limbValues.length === 0) {
    return false;
  }
  for (let l = 0; l < commitmentsByLimb.length; l++) {
    const ok = feldmanVerifyShare(
      { index: share.index, value: share.limbValues[l]! },
      commitmentsByLimb[l]!,
      maxIndex,
    );
    if (!ok) return false;
  }
  return true;
}

export function feldmanCombineBytes(
  shares: readonly FeldmanBytesShare[],
  threshold: number,
  maxIndex?: number,
): Uint8Array {
  if (shares.length < threshold) {
    throw new Error(`Insufficient shares: need at least ${threshold}, got ${shares.length}`);
  }
  const byteLength = shares[0]!.byteLength;
  const limbCount = shares[0]!.limbValues.length;
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    throw new RangeError(`Invalid share byteLength: ${byteLength}`);
  }
  for (const s of shares) {
    if (s.byteLength !== byteLength || s.limbValues.length !== limbCount) {
      throw new Error('Mismatched share dimensions');
    }
  }

  const output = new Uint8Array(byteLength);
  for (let l = 0; l < limbCount; l++) {
    const start = l * LIMB_BYTES;
    const end = Math.min(byteLength, start + LIMB_BYTES);
    const expectedSliceLen = end - start;
    const limbShares: FeldmanScalarShare[] = shares.map((s) => ({
      index: s.index,
      value: s.limbValues[l]!,
    }));
    const limbVal = feldmanCombineScalars(limbShares, threshold, maxIndex);
    const limbBytes = bigintToFixedBytes(limbVal, expectedSliceLen);
    output.set(limbBytes, start);
    zeroise(limbBytes);
  }
  return output;
}

export function serializeBytesShare(share: FeldmanBytesShare): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      index: share.index,
      byteLength: share.byteLength,
      limbValues: share.limbValues.map((v) => v.toString(16)),
    }),
  );
}

export function deserializeBytesShare(encoded: Uint8Array): FeldmanBytesShare {
  const parsed = JSON.parse(new TextDecoder().decode(encoded)) as {
    index: number;
    byteLength: number;
    limbValues: string[];
  };
  return {
    index: parsed.index,
    byteLength: parsed.byteLength,
    limbValues: parsed.limbValues.map((h) => BigInt(`0x${h}`)),
  };
}

export function zeroiseShare(share: FeldmanBytesShare): void {
  share.limbValues.fill(0n);
}

export function scalarToHex(scalar: bigint): string {
  return bytesToHex(bigintToFixedBytes(scalar, 32));
}
