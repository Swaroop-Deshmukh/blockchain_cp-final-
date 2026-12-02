import { bn254 } from '@noble/curves/bn254';
import { BN254_FR_ORDER, deserializeG1Point, serializeG1Point } from './feldman.js';
import { concatBytes, hexToBytes, hkdfSha256, keccak256, to0xHex, utf8ToBytes } from './hash.js';
import { randomNonZeroScalar, zeroise } from './zeroise.js';

/**
 * Threshold hashed-ElGamal over BN254 G1 with Chaum–Pedersen (DLEQ) proofs.
 *
 * - The board encrypts a 32-byte "officials' secret" to the custodian group public key PK.
 * - Each custodian i publishes a partial decryption D_i = sk_i·U plus a DLEQ proof that it used
 *   the same sk_i as its public verification key PK_i = sk_i·G.
 * - Any `threshold` valid partials combine (Lagrange in the exponent) to S = sk·U = r·PK.
 *
 * The DLEQ challenge is keccak256 over 32-byte big-endian affine coordinates so that the same
 * proof can be verified on-chain with the BN254 precompiles (ecAdd 0x06 / ecMul 0x07).
 */

const Fr = bn254.fields.Fr;
const G1 = bn254.G1.ProjectivePoint;
type G1Point = InstanceType<typeof G1>;

export type G1Hex = `0x${string}`;
export type Hex = `0x${string}`;

const ELGAMAL_DOMAIN = utf8ToBytes('paperguard:v2:threshold-elgamal:bn254:hkdf-sha256');
/** keccak256("paperguard:v2:dleq:bn254") — mirrored as a constant in Solidity. */
export const DLEQ_DOMAIN: Hex = to0xHex(keccak256(utf8ToBytes('paperguard:v2:dleq:bn254')));

export interface ThresholdCiphertext {
  /** Ephemeral point U = r·G (64-byte uncompressed affine hex). */
  U: G1Hex;
  /** Masked secret V = secret XOR KDF(r·PK, U, context). */
  V: Hex;
}

export interface DleqProof {
  c: Hex;
  z: Hex;
}

export interface PartialDecryption {
  /** Custodian index (1-based, matches DKG index). */
  index: number;
  /** D_i = sk_i·U */
  D: G1Hex;
  proof: DleqProof;
}

function mulPoint(point: G1Point, scalar: bigint): G1Point {
  const k = Fr.create(scalar);
  if (k === 0n || point.is0()) return G1.ZERO;
  return point.multiply(k);
}

function scalarToBytes32(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function bytesToScalar(bytes: Uint8Array): bigint {
  let acc = 0n;
  for (const b of bytes) acc = (acc << 8n) | BigInt(b);
  return acc;
}

function parseScalarHex(hex: string, label: string): bigint {
  const bytes = hexToBytes(hex);
  if (bytes.length !== 32) throw new RangeError(`${label} must be 32 bytes`);
  const v = bytesToScalar(bytes);
  if (v >= BN254_FR_ORDER) throw new RangeError(`${label} out of BN254 Fr range`);
  return v;
}

function pointBytes(point: G1Point): Uint8Array {
  return hexToBytes(serializeG1Point(point));
}

function xorBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length !== b.length) throw new RangeError('xor length mismatch');
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

function elgamalMask(shared: G1Point, U: G1Point, context: Uint8Array, length: number): Uint8Array {
  const sharedBytes = pointBytes(shared);
  try {
    return hkdfSha256(sharedBytes, pointBytes(U), concatBytes(ELGAMAL_DOMAIN, context), length);
  } finally {
    zeroise(sharedBytes);
  }
}

function requireNonIdentity(hex: string, label: string): G1Point {
  const pt = deserializeG1Point(hex);
  if (pt.is0()) throw new Error(`${label} must not be the identity point`);
  return pt;
}

/**
 * Fiat–Shamir challenge, Solidity-compatible:
 * c = uint256(keccak256(abi.encodePacked(DLEQ_DOMAIN, G, PK_i, U, D, A1, A2))) mod q
 */
export function dleqChallenge(
  verificationKey: G1Point,
  U: G1Point,
  D: G1Point,
  A1: G1Point,
  A2: G1Point,
): bigint {
  const digest = keccak256(
    concatBytes(
      hexToBytes(DLEQ_DOMAIN),
      pointBytes(G1.BASE),
      pointBytes(verificationKey),
      pointBytes(U),
      pointBytes(D),
      pointBytes(A1),
      pointBytes(A2),
    ),
  );
  return bytesToScalar(digest) % BN254_FR_ORDER;
}

/**
 * Encrypts a secret (1..64 bytes, typically 32) to the custodian group public key.
 * `context` binds the ciphertext to (examId, centre, section) so it cannot be transplanted.
 */
export function thresholdEncrypt(
  groupPublicKey: string,
  secret: Uint8Array,
  context: Uint8Array,
): ThresholdCiphertext {
  if (secret.length === 0 || secret.length > 64) {
    throw new RangeError(`secret must be 1..64 bytes, got ${secret.length}`);
  }
  const PK = requireNonIdentity(groupPublicKey, 'groupPublicKey');
  const r = randomNonZeroScalar(BN254_FR_ORDER);
  const U = mulPoint(G1.BASE, r);
  const shared = mulPoint(PK, r);
  const mask = elgamalMask(shared, U, context, secret.length);
  try {
    return { U: serializeG1Point(U), V: to0xHex(xorBytes(secret, mask)) };
  } finally {
    zeroise(mask);
  }
}

/**
 * Produces custodian i's partial decryption of ciphertext point U, with a DLEQ proof.
 */
export function partialDecrypt(
  index: number,
  secretShare: bigint,
  ciphertextU: string,
): PartialDecryption {
  if (!Number.isInteger(index) || index < 1) throw new RangeError('index must be >= 1');
  if (secretShare <= 0n || secretShare >= BN254_FR_ORDER) {
    throw new RangeError('secretShare out of range');
  }
  const U = requireNonIdentity(ciphertextU, 'ciphertext U');
  const D = mulPoint(U, secretShare);
  const verificationKey = mulPoint(G1.BASE, secretShare);
  const w = randomNonZeroScalar(BN254_FR_ORDER);
  const A1 = mulPoint(G1.BASE, w);
  const A2 = mulPoint(U, w);
  const c = dleqChallenge(verificationKey, U, D, A1, A2);
  const z = Fr.add(w, Fr.mul(c, secretShare));
  return {
    index,
    D: serializeG1Point(D),
    proof: { c: to0xHex(scalarToBytes32(c)), z: to0xHex(scalarToBytes32(z)) },
  };
}

/**
 * Verifies a partial decryption against the custodian's public verification key PK_i.
 * Returns false (never throws) for malformed input.
 */
export function verifyPartialDecryption(
  partial: PartialDecryption,
  verificationKey: string,
  ciphertextU: string,
): boolean {
  try {
    const PKi = requireNonIdentity(verificationKey, 'verificationKey');
    const U = requireNonIdentity(ciphertextU, 'ciphertext U');
    const D = requireNonIdentity(partial.D, 'D');
    const c = parseScalarHex(partial.proof.c, 'proof.c');
    const z = parseScalarHex(partial.proof.z, 'proof.z');
    // A1 = z·G − c·PK_i ; A2 = z·U − c·D
    const A1 = mulPoint(G1.BASE, z).subtract(mulPoint(PKi, c));
    const A2 = mulPoint(U, z).subtract(mulPoint(D, c));
    return dleqChallenge(PKi, U, D, A1, A2) === c;
  } catch {
    return false;
  }
}

function lagrangeAtZero(indices: readonly number[], i: number): bigint {
  const xi = BigInt(indices[i]!);
  let num = 1n;
  let den = 1n;
  for (let j = 0; j < indices.length; j++) {
    if (j === i) continue;
    const xj = BigInt(indices[j]!);
    num = Fr.mul(num, Fr.neg(xj));
    den = Fr.mul(den, Fr.sub(xi, xj));
  }
  return Fr.mul(num, Fr.inv(den));
}

/**
 * Combines >= threshold partial decryptions and unmasks the secret.
 * Callers MUST verify each partial with `verifyPartialDecryption` first.
 */
export function combinePartialDecryptions(
  partials: readonly PartialDecryption[],
  threshold: number,
  ciphertext: ThresholdCiphertext,
  context: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(threshold) || threshold < 1) throw new RangeError('invalid threshold');
  const seen = new Set<number>();
  const unique: PartialDecryption[] = [];
  for (const p of partials) {
    if (!Number.isInteger(p.index) || p.index < 1) throw new RangeError('invalid partial index');
    if (seen.has(p.index)) throw new Error(`Duplicate partial index: ${p.index}`);
    seen.add(p.index);
    unique.push(p);
  }
  if (unique.length < threshold) {
    throw new Error(`Insufficient partial decryptions: need ${threshold}, got ${unique.length}`);
  }
  const subset = unique.slice(0, threshold);
  const indices = subset.map((p) => p.index);
  let S = G1.ZERO;
  for (let i = 0; i < subset.length; i++) {
    S = S.add(mulPoint(requireNonIdentity(subset[i]!.D, 'D'), lagrangeAtZero(indices, i)));
  }
  const U = requireNonIdentity(ciphertext.U, 'ciphertext U');
  const V = hexToBytes(ciphertext.V);
  const mask = elgamalMask(S, U, context, V.length);
  try {
    return xorBytes(V, mask);
  } finally {
    zeroise(mask, V);
  }
}
