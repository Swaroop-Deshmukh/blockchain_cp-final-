import { concatBytes, hkdfSha256, utf8ToBytes } from './hash.js';
import { zeroise } from './zeroise.js';

/**
 * PaperGuard v2 paper key derivation.
 *
 *   K(c,s) = HKDF-SHA256(ikm  = officialsSecret(c,s) || timeSecret,
 *                        salt = examId,
 *                        info = "paperguard:v2:doublelock:<examId>:<c>:<s>")
 *
 * officialsSecret: threshold-ElGamal encrypted to the custodian group key (3 of 5 custodians).
 * timeSecret:      time-locked to the beacon round at release time.
 * Both are required; neither alone reveals anything about K(c,s).
 */

export const DOUBLE_LOCK_SECRET_BYTES = 32;

function assertIds(examId: string, centreIndex: number, sectionIndex: number): void {
  if (!/^\d+$/.test(examId)) throw new Error('examId must be a decimal string');
  if (!Number.isInteger(centreIndex) || centreIndex < 0)
    throw new RangeError('invalid centreIndex');
  if (!Number.isInteger(sectionIndex) || sectionIndex < 0)
    throw new RangeError('invalid sectionIndex');
}

/** Context bytes binding a threshold ciphertext to one (exam, centre, section). */
export function doubleLockContext(
  examId: string,
  centreIndex: number,
  sectionIndex: number,
): Uint8Array {
  assertIds(examId, centreIndex, sectionIndex);
  return utf8ToBytes(`paperguard:v2:officials:${examId}:${centreIndex}:${sectionIndex}`);
}

export function deriveDoubleLockPaperKey(
  officialsSecret: Uint8Array,
  timeSecret: Uint8Array,
  examId: string,
  centreIndex: number,
  sectionIndex: number,
): Uint8Array {
  assertIds(examId, centreIndex, sectionIndex);
  if (
    officialsSecret.length !== DOUBLE_LOCK_SECRET_BYTES ||
    timeSecret.length !== DOUBLE_LOCK_SECRET_BYTES
  ) {
    throw new RangeError('officialsSecret and timeSecret must be 32 bytes each');
  }
  const ikm = concatBytes(officialsSecret, timeSecret);
  try {
    return hkdfSha256(
      ikm,
      utf8ToBytes(examId),
      utf8ToBytes(`paperguard:v2:doublelock:${examId}:${centreIndex}:${sectionIndex}`),
      32,
    );
  } finally {
    zeroise(ikm);
  }
}
