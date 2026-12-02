import { bn254 } from '@noble/curves/bn254';
import {
  BN254_FR_ORDER,
  deserializeG1Point,
  feldmanSplitScalar,
  feldmanVerifyShare,
  serializeG1Point,
} from './feldman.js';
import { randomNonZeroScalar } from './zeroise.js';
import type { G1Hex } from './threshold-elgamal.js';

/**
 * Pedersen joint-Feldman distributed key generation (DKG) over BN254 G1.
 *
 * Every custodian deals a random degree-(t−1) polynomial. Nobody — not the board, not any
 * single custodian — ever learns the group secret sk = Σ f_j(0). Outputs:
 *   - group public key PK = Σ C_j0 (computable on-chain with ecAdd)
 *   - per-custodian verification keys PK_i = Σ_j Σ_k C_jk · i^k (public)
 *   - each custodian's secret share sk_i = Σ_j f_j(i) (kept in its own keystore)
 *
 * Documented caveat (Gennaro et al. 1999): a dishonest dealer can bias the distribution of PK.
 * This does not affect the confidentiality of hashed ElGamal encryption to PK.
 */

const Fr = bn254.fields.Fr;
const G1 = bn254.G1.ProjectivePoint;

export interface DkgDealing {
  dealerIndex: number;
  /** Public Feldman commitments C_d0..C_d(t−1) — posted on-chain. */
  commitments: G1Hex[];
  /** Private share f_d(j) for every recipient j (sent ECIES-encrypted to j via relay). */
  shares: Array<{ recipientIndex: number; value: bigint }>;
}

function assertParams(total: number, threshold: number): void {
  if (!Number.isInteger(total) || total < 2) throw new RangeError('total must be >= 2');
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > total) {
    throw new RangeError('threshold must satisfy 2 <= threshold <= total');
  }
}

/** Custodian `dealerIndex` creates its dealing. */
export function dkgCreateDealing(
  dealerIndex: number,
  total: number,
  threshold: number,
): DkgDealing {
  assertParams(total, threshold);
  if (!Number.isInteger(dealerIndex) || dealerIndex < 1 || dealerIndex > total) {
    throw new RangeError('dealerIndex out of range');
  }
  const secret = randomNonZeroScalar(BN254_FR_ORDER);
  const split = feldmanSplitScalar(secret, total, threshold);
  return {
    dealerIndex,
    commitments: split.commitments,
    shares: split.shares.map((s) => ({ recipientIndex: s.index, value: s.value })),
  };
}

/** Recipient checks the share it received from a dealer. A false result is grounds for a complaint. */
export function dkgVerifyDealtShare(
  recipientIndex: number,
  value: bigint,
  dealerCommitments: readonly string[],
  total: number,
): boolean {
  return feldmanVerifyShare({ index: recipientIndex, value }, dealerCommitments, total);
}

/** Group public key = Σ over qualified dealers of C_d0. */
export function dkgGroupPublicKey(qualifiedCommitments: readonly (readonly string[])[]): G1Hex {
  if (qualifiedCommitments.length === 0) throw new Error('No qualified dealers');
  let acc = G1.ZERO;
  for (const commitments of qualifiedCommitments) {
    if (commitments.length === 0) throw new Error('Empty commitment vector');
    acc = acc.add(deserializeG1Point(commitments[0]!));
  }
  if (acc.is0()) throw new Error('Degenerate group public key');
  return serializeG1Point(acc);
}

/** Public verification key of custodian `index`: PK_i = Σ_d Σ_k C_dk · index^k. */
export function dkgVerificationKey(
  qualifiedCommitments: readonly (readonly string[])[],
  index: number,
): G1Hex {
  if (!Number.isInteger(index) || index < 1) throw new RangeError('index must be >= 1');
  const x = BigInt(index);
  let acc = G1.ZERO;
  for (const commitments of qualifiedCommitments) {
    let xPow = 1n;
    for (const cHex of commitments) {
      const pt = deserializeG1Point(cHex);
      if (!pt.is0()) acc = acc.add(pt.multiply(Fr.create(xPow)));
      xPow = Fr.mul(xPow, x);
    }
  }
  return serializeG1Point(acc);
}

/** Custodian's final secret share: sum of the verified shares received from qualified dealers. */
export function dkgCombineSecretShare(receivedValues: readonly bigint[]): bigint {
  if (receivedValues.length === 0) throw new Error('No shares received');
  let acc = 0n;
  for (const v of receivedValues) {
    if (v < 0n || v >= BN254_FR_ORDER) throw new RangeError('share out of range');
    acc = Fr.add(acc, v);
  }
  if (acc === 0n) throw new Error('Degenerate secret share');
  return acc;
}
