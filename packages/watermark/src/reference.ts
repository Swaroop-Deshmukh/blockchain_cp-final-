import {
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  bytesToUtf8,
  deserializeAesGcm,
  serializeAesGcm,
  utf8ToBytes,
  withZeroised,
  type SerializedAesGcm,
} from '@paperguard/crypto';
import type { TracingReference } from './variant.js';

export interface EncryptedTracingReference {
  version: 1;
  examId: string;
  algorithm: 'aes-256-gcm';
  aadContext: string;
  sealed: SerializedAesGcm;
}

/**
 * Encrypts the post-exam tracing reference (paper structure + Tardos codeword table + signatures)
 * using AES-256-GCM bound to examId as AAD.
 */
export function encryptTracingReference(
  reference: TracingReference,
  key: Uint8Array,
): EncryptedTracingReference {
  const aadContext = `paperguard:tracing-reference:v1:${reference.examId}`;
  const plaintext = utf8ToBytes(JSON.stringify(reference));
  try {
    const enc = aes256GcmEncrypt(key, plaintext, utf8ToBytes(aadContext));
    return {
      version: 1,
      examId: reference.examId,
      algorithm: 'aes-256-gcm',
      aadContext,
      sealed: serializeAesGcm(enc),
    };
  } finally {
    plaintext.fill(0);
  }
}

/**
 * Decrypts the tracing reference in memory only and passes it to `fn`,
 * zeroising intermediate plaintext bytes and wiping sensitive codewords when finished.
 */
export async function withDecryptedTracingReference<T>(
  encrypted: EncryptedTracingReference,
  key: Uint8Array,
  fn: (reference: TracingReference) => T | Promise<T>,
): Promise<T> {
  if (encrypted.version !== 1 || encrypted.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted tracing reference format');
  }
  const aad = utf8ToBytes(encrypted.aadContext);
  const plaintext = aes256GcmDecrypt(key, deserializeAesGcm(encrypted.sealed), aad);

  return withZeroised([plaintext], async () => {
    const parsed = JSON.parse(bytesToUtf8(plaintext)) as TracingReference;
    try {
      return await fn(parsed);
    } finally {
      for (const cw of parsed.codebook.codewords) {
        cw.fill(0);
      }
      for (const sig of parsed.centreSignatures) {
        sig.zeroWidthTagBits.fill(0);
      }
    }
  });
}
