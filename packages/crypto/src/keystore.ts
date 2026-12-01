import { pbkdf2 as noblePbkdf2 } from '@noble/hashes/pbkdf2';
import { scryptAsync } from '@noble/hashes/scrypt';
import { sha256 } from '@noble/hashes/sha256';
import { aes256GcmDecrypt, aes256GcmEncrypt } from './aes-gcm.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from './hash.js';
import { randomBytes, zeroise } from './zeroise.js';

export const MIN_PBKDF2_ITERATIONS = 600_000;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_SCRYPT_N = 16_384;
export const DEFAULT_SCRYPT_PARAMS = { N: 32_768, r: 8, p: 1 } as const;

export type KeystoreKdf = 'pbkdf2' | 'scrypt';

export interface Pbkdf2KdfParams {
  iterations: number;
  hash: 'SHA-256';
  salt: string;
}

export interface ScryptKdfParams {
  N: number;
  r: number;
  p: number;
  dkLen: 32;
  salt: string;
}

export interface KeystoreV1 {
  version: 1;
  kdf: KeystoreKdf;
  kdfParams: Pbkdf2KdfParams | ScryptKdfParams;
  cipher: 'aes-256-gcm';
  nonce: string;
  ciphertext: string;
  tag: string;
}

export interface CreateKeystoreOptions {
  kdf?: KeystoreKdf;
  iterations?: number;
  scrypt?: { N: number; r: number; p: number };
}

function buildKeystoreAad(
  version: number,
  kdf: KeystoreKdf,
  kdfParams: Pbkdf2KdfParams | ScryptKdfParams,
): Uint8Array {
  return utf8ToBytes(JSON.stringify({ version, kdf, kdfParams, cipher: 'aes-256-gcm' }));
}

async function deriveKeyPbkdf2(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) {
    throw new RangeError(
      `PBKDF2 iterations must be >= ${MIN_PBKDF2_ITERATIONS}, got ${iterations}`,
    );
  }

  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      new Uint8Array(passwordBytes),
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const derived = await globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: new Uint8Array(salt),
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      256,
    );
    return new Uint8Array(derived);
  }

  return noblePbkdf2(sha256, passwordBytes, salt, { c: iterations, dkLen: 32 });
}

async function deriveKeyScrypt(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  N: number,
  r: number,
  p: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(N) || N < MIN_SCRYPT_N || (N & (N - 1)) !== 0) {
    throw new RangeError(`scrypt N must be a power of 2 >= ${MIN_SCRYPT_N}, got ${N}`);
  }
  if (!Number.isInteger(r) || r < 1 || !Number.isInteger(p) || p < 1) {
    throw new RangeError('scrypt r and p must be positive integers');
  }
  return scryptAsync(passwordBytes, salt, { N, r, p, dkLen: 32 });
}

/**
 * Encrypts a secret byte buffer into a password-protected KeystoreV1 using PBKDF2 (>=600k) or scrypt + AES-256-GCM.
 */
export async function createKeystore(
  secret: Uint8Array,
  password: string,
  options: CreateKeystoreOptions = {},
): Promise<KeystoreV1> {
  if (password.length === 0) {
    throw new Error('Keystore password cannot be empty');
  }

  const kdf: KeystoreKdf = options.kdf ?? 'pbkdf2';
  const salt = randomBytes(16);
  const passwordBytes = utf8ToBytes(password);
  let derivedKey: Uint8Array | null = null;

  try {
    let kdfParams: Pbkdf2KdfParams | ScryptKdfParams;

    if (kdf === 'pbkdf2') {
      const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
      kdfParams = {
        iterations,
        hash: 'SHA-256',
        salt: bytesToHex(salt),
      };
      derivedKey = await deriveKeyPbkdf2(passwordBytes, salt, iterations);
    } else {
      const { N, r, p } = options.scrypt ?? DEFAULT_SCRYPT_PARAMS;
      kdfParams = {
        N,
        r,
        p,
        dkLen: 32,
        salt: bytesToHex(salt),
      };
      derivedKey = await deriveKeyScrypt(passwordBytes, salt, N, r, p);
    }

    const aad = buildKeystoreAad(1, kdf, kdfParams);
    const encrypted = aes256GcmEncrypt(derivedKey, secret, aad);

    return {
      version: 1,
      kdf,
      kdfParams,
      cipher: 'aes-256-gcm',
      nonce: bytesToHex(encrypted.nonce),
      ciphertext: bytesToHex(encrypted.ciphertext),
      tag: bytesToHex(encrypted.tag),
    };
  } finally {
    zeroise(passwordBytes, derivedKey);
  }
}

/**
 * Unlocks a password-protected KeystoreV1, enforcing KDF strength and AES-GCM integrity.
 */
export async function unlockKeystore(keystore: KeystoreV1, password: string): Promise<Uint8Array> {
  if (keystore.version !== 1 || keystore.cipher !== 'aes-256-gcm') {
    throw new Error('Unsupported keystore version or cipher');
  }

  const passwordBytes = utf8ToBytes(password);
  let derivedKey: Uint8Array | null = null;

  try {
    const salt = hexToBytes(keystore.kdfParams.salt);
    if (salt.length < 16) {
      throw new Error('Keystore salt is too short');
    }

    if (keystore.kdf === 'pbkdf2') {
      const params = keystore.kdfParams as Pbkdf2KdfParams;
      if (params.hash !== 'SHA-256') {
        throw new Error(`Unsupported PBKDF2 hash: ${params.hash}`);
      }
      derivedKey = await deriveKeyPbkdf2(passwordBytes, salt, params.iterations);
    } else if (keystore.kdf === 'scrypt') {
      const params = keystore.kdfParams as ScryptKdfParams;
      derivedKey = await deriveKeyScrypt(passwordBytes, salt, params.N, params.r, params.p);
    } else {
      throw new Error(`Unsupported KDF: ${String(keystore.kdf)}`);
    }

    const aad = buildKeystoreAad(keystore.version, keystore.kdf, keystore.kdfParams);
    return aes256GcmDecrypt(
      derivedKey,
      {
        nonce: hexToBytes(keystore.nonce),
        ciphertext: hexToBytes(keystore.ciphertext),
        tag: hexToBytes(keystore.tag),
      },
      aad,
    );
  } finally {
    zeroise(passwordBytes, derivedKey);
  }
}
