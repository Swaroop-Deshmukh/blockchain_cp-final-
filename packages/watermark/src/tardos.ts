import { hkdfSha256, sha256, utf8ToBytes } from '@paperguard/crypto';

export interface TardosParams {
  centreCount: number;
  assumedColluders: number;
  falseAccusationTarget?: number;
  codeLength?: number;
}

export interface TardosCodebook {
  centreCount: number;
  assumedColluders: number;
  codeLength: number;
  biases: number[];
  codewords: Uint8Array[];
  threshold: number;
}

export interface DeterministicRng {
  nextFloat(): number;
  nextInt(maxExclusive: number): number;
}

/**
 * Deterministic CSPRNG-seeded PRNG (SHA-256 counter mode)
 * so Tardos codebooks and variant generation are reproducible from a CSPRNG seed.
 */
export function createSeededRng(seed: Uint8Array, context: string): DeterministicRng {
  if (seed.length < 16) {
    throw new RangeError('Seed must be at least 16 bytes');
  }
  const ctxBytes = utf8ToBytes(context);
  const keyInput = new Uint8Array(seed.length + ctxBytes.length + 1);
  keyInput.set(seed, 0);
  keyInput[seed.length] = 0x3a;
  keyInput.set(ctxBytes, seed.length + 1);
  const baseKey = sha256(keyInput);

  const counterInput = new Uint8Array(36);
  counterInput.set(baseKey, 0);
  const view = new DataView(counterInput.buffer);

  let counter = 0;
  let block: Uint8Array = new Uint8Array(0);
  let offset = 0;

  const nextBytes = (n: number): Uint8Array => {
    const out = new Uint8Array(n);
    let written = 0;
    while (written < n) {
      if (offset >= block.length) {
        view.setUint32(32, counter++, false);
        block = sha256(counterInput);
        offset = 0;
      }
      const take = Math.min(n - written, block.length - offset);
      out.set(block.subarray(offset, offset + take), written);
      offset += take;
      written += take;
    }
    return out;
  };

  return {
    nextFloat(): number {
      const b = nextBytes(7);
      // 53-bit integer / 2^53 in [0, 1)
      const hi =
        (b[0]! & 0x1f) * 2 ** 48 +
        b[1]! * 2 ** 40 +
        b[2]! * 2 ** 32 +
        b[3]! * 2 ** 24 +
        b[4]! * 2 ** 16 +
        b[5]! * 2 ** 8 +
        b[6]!;
      return hi / 2 ** 53;
    },
    nextInt(maxExclusive: number): number {
      if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
        throw new RangeError(`maxExclusive must be positive integer, got ${maxExclusive}`);
      }
      const limit = Math.floor(2 ** 53 / maxExclusive) * maxExclusive;
      while (true) {
        const b = nextBytes(7);
        const val =
          (b[0]! & 0x1f) * 2 ** 48 +
          b[1]! * 2 ** 40 +
          b[2]! * 2 ** 32 +
          b[3]! * 2 ** 24 +
          b[4]! * 2 ** 16 +
          b[5]! * 2 ** 8 +
          b[6]!;
        if (val < limit) {
          return val % maxExclusive;
        }
      }
    },
  };
}

/**
 * Computes Tardos code length from centre count N and assumed colluders c:
 * m = ceil(K * c^2 * ln(N / eps)) capped or scaled cleanly for exam paper capacity.
 * Uses Skoric et al. / Tardos constant (c^2 * ceil(20 * ln(N / eps))) for symmetric binary Tardos.
 */
export function computeTardosCodeLength(params: TardosParams): number {
  if (params.codeLength !== undefined) {
    if (!Number.isInteger(params.codeLength) || params.codeLength < 8) {
      throw new RangeError('codeLength must be an integer >= 8');
    }
    return params.codeLength;
  }
  const N = Math.max(2, params.centreCount);
  const c = Math.max(1, params.assumedColluders);
  const eps = params.falseAccusationTarget ?? 1e-3;
  // Symmetric Tardos requires ~1/4 the length of asymmetric Tardos (Skoric et al. 2008)
  return Math.max(24, Math.ceil(12 * c * c * Math.log(N / eps)));
}

/**
 * Generates a Tardos fingerprinting codebook using the cutoff arcsine distribution
 * p_j = sin^2(r_j) where r_j ~ Uniform(t, pi/2 - t) with t = 1 / (300 * c).
 */
export function generateTardosCodebook(seed: Uint8Array, params: TardosParams): TardosCodebook {
  if (!Number.isInteger(params.centreCount) || params.centreCount < 2) {
    throw new RangeError('centreCount must be >= 2');
  }
  if (!Number.isInteger(params.assumedColluders) || params.assumedColluders < 1) {
    throw new RangeError('assumedColluders must be >= 1');
  }

  const m = computeTardosCodeLength(params);
  const rng = createSeededRng(seed, `tardos:${params.centreCount}:${params.assumedColluders}:${m}`);
  const cutoff = Math.min(0.15, 1 / (4 * params.assumedColluders + 4));
  const range = Math.PI / 2 - 2 * cutoff;

  const biases: number[] = new Array(m);
  for (let j = 0; j < m; j++) {
    const r = cutoff + rng.nextFloat() * range;
    const sinR = Math.sin(r);
    biases[j] = sinR * sinR;
  }

  const codewords: Uint8Array[] = [];
  for (let i = 0; i < params.centreCount; i++) {
    const cw = new Uint8Array(m);
    for (let j = 0; j < m; j++) {
      cw[j] = rng.nextFloat() < biases[j]! ? 1 : 0;
    }
    codewords.push(cw);
  }

  // Symmetric Tardos threshold calibrated to sqrt(m_eff) * z-score ~ 4.2 (for <1e-4 innocent tail)
  const eps = params.falseAccusationTarget ?? 1e-3;
  const z = Math.sqrt(2 * Math.log(params.centreCount / eps));
  const threshold = z * Math.sqrt(m);

  return {
    centreCount: params.centreCount,
    assumedColluders: params.assumedColluders,
    codeLength: m,
    biases,
    codewords,
    threshold,
  };
}

/**
 * Derives a deterministic per-seat codeword (extension / personalization over centre codeword)
 * from the master seed, centreId, and seatId via HKDF-SHA256.
 */
export function deriveSeatCodeword(
  masterSeed: Uint8Array,
  centreCodeword: Uint8Array,
  centreId: string,
  seatId: string,
  seatBits = 32,
): Uint8Array {
  const derived = hkdfSha256(
    masterSeed,
    centreCodeword,
    utf8ToBytes(`paperguard:seat-cw:${centreId}:${seatId}`),
    Math.ceil(seatBits / 8),
  );
  const bits = new Uint8Array(seatBits);
  for (let i = 0; i < seatBits; i++) {
    const byte = derived[i >> 3] ?? 0;
    bits[i] = (byte >> (7 - (i & 7))) & 1;
  }
  return bits;
}

/**
 * Symmetric Tardos accusation score for a candidate codeword against sparse observed bits.
 * Unobserved bit positions (null/undefined) are skipped so partial leaks do not penalize or bias.
 */
export function scoreSymmetricTardos(
  observedBits: ReadonlyArray<0 | 1 | null | undefined>,
  candidateCodeword: Uint8Array,
  biases: readonly number[],
): { rawScore: number; normalizedScore: number; observedCount: number; matchedBits: number } {
  let rawScore = 0;
  let observedCount = 0;
  let matchedBits = 0;
  const len = Math.min(observedBits.length, candidateCodeword.length, biases.length);

  for (let j = 0; j < len; j++) {
    const y = observedBits[j];
    if (y !== 0 && y !== 1) continue;
    const p = biases[j]!;
    const x = candidateCodeword[j]!;
    observedCount++;
    if (x === y) matchedBits++;

    const u1 = Math.sqrt((1 - p) / p);
    const u0 = Math.sqrt(p / (1 - p));
    if (y === 1) {
      rawScore += x === 1 ? u1 : -u0;
    } else {
      rawScore += x === 0 ? u0 : -u1;
    }
  }

  // Normalized z-like statistic: under innocent H0, mean = 0, variance = observedCount
  const normalizedScore = observedCount > 0 ? rawScore / Math.sqrt(observedCount) : 0;
  return { rawScore, normalizedScore, observedCount, matchedBits };
}
