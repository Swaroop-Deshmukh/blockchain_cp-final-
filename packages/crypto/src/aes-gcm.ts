import { gcm } from '@noble/ciphers/aes';
import { randomBytes } from './zeroise.js';

export const AES_256_KEY_BYTES = 32;
export const AES_GCM_NONCE_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;

export interface AesGcmEncrypted {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}

export interface SerializedAesGcm {
  nonce: string;
  ciphertext: string;
  tag: string;
}

function assertAesKey(key: Uint8Array): void {
  if (key.length !== AES_256_KEY_BYTES) {
    throw new RangeError(`AES-256-GCM requires a 32-byte key, got ${key.length} bytes`);
  }
}

/**
 * Encrypts plaintext using AES-256-GCM with a fresh CSPRNG 96-bit nonce and optional AAD.
 */
export function aes256GcmEncrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): AesGcmEncrypted {
  assertAesKey(key);
  const nonce = randomBytes(AES_GCM_NONCE_BYTES);
  const cipher = gcm(key, nonce, aad);
  const sealed = cipher.encrypt(plaintext);
  const tagStart = sealed.length - AES_GCM_TAG_BYTES;
  const ciphertext = sealed.slice(0, tagStart);
  const tag = sealed.slice(tagStart);
  return { nonce, ciphertext, tag };
}

/**
 * Decrypts AES-256-GCM ciphertext and verifies the 16-byte authentication tag and AAD.
 */
export function aes256GcmDecrypt(
  key: Uint8Array,
  encrypted: AesGcmEncrypted,
  aad?: Uint8Array,
): Uint8Array {
  assertAesKey(key);
  if (encrypted.nonce.length !== AES_GCM_NONCE_BYTES) {
    throw new RangeError(`AES-GCM nonce must be 12 bytes, got ${encrypted.nonce.length}`);
  }
  if (encrypted.tag.length !== AES_GCM_TAG_BYTES) {
    throw new RangeError(`AES-GCM tag must be 16 bytes, got ${encrypted.tag.length}`);
  }

  const combined = new Uint8Array(encrypted.ciphertext.length + encrypted.tag.length);
  combined.set(encrypted.ciphertext, 0);
  combined.set(encrypted.tag, encrypted.ciphertext.length);

  const cipher = gcm(key, encrypted.nonce, aad);
  return cipher.decrypt(combined);
}

export function serializeAesGcm(enc: AesGcmEncrypted): SerializedAesGcm {
  return {
    nonce: Buffer.from(enc.nonce).toString('base64'),
    ciphertext: Buffer.from(enc.ciphertext).toString('base64'),
    tag: Buffer.from(enc.tag).toString('base64'),
  };
}

export function deserializeAesGcm(ser: SerializedAesGcm): AesGcmEncrypted {
  return {
    nonce: new Uint8Array(Buffer.from(ser.nonce, 'base64')),
    ciphertext: new Uint8Array(Buffer.from(ser.ciphertext, 'base64')),
    tag: new Uint8Array(Buffer.from(ser.tag, 'base64')),
  };
}
