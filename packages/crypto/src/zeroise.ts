import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils';

/**
 * Overwrites sensitive byte buffers in place with zeroes.
 */
export function zeroise(...buffers: Array<Uint8Array | null | undefined>): void {
  for (const buf of buffers) {
    if (buf) {
      buf.fill(0);
    }
  }
}

/**
 * Executes an operation and guarantees all registered sensitive buffers are zeroised afterward.
 */
export async function withZeroised<T>(buffers: Uint8Array[], fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } finally {
    zeroise(...buffers);
  }
}

/**
 * Draws `length` cryptographically secure random bytes.
 */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError(`randomBytes length must be a positive integer, got ${length}`);
  }
  return nobleRandomBytes(length);
}

/**
 * Uniformly samples a bigint in [0, bound) using CSPRNG rejection sampling (zero modulo bias).
 */
export function randomBigIntBelow(bound: bigint): bigint {
  if (bound <= 0n) {
    throw new RangeError('bound must be strictly positive');
  }
  if (bound === 1n) {
    return 0n;
  }

  const maxCandidate = bound - 1n;
  const bitLength = maxCandidate.toString(2).length;
  const byteLength = Math.ceil(bitLength / 8);
  const topBitMask = (1n << BigInt(bitLength)) - 1n;

  while (true) {
    const buf = randomBytes(byteLength);
    try {
      let value = 0n;
      for (const byte of buf) {
        value = (value << 8n) | BigInt(byte);
      }
      value &= topBitMask;
      if (value < bound) {
        return value;
      }
    } finally {
      buf.fill(0);
    }
  }
}

/**
 * Uniformly samples a non-zero scalar in [1, order - 1] with zero modulo bias.
 */
export function randomNonZeroScalar(order: bigint): bigint {
  if (order <= 1n) {
    throw new RangeError('order must be greater than 1');
  }
  return 1n + randomBigIntBelow(order - 1n);
}
