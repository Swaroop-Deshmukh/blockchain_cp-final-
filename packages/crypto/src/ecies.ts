import { x25519 } from '@noble/curves/ed25519';
import { aes256GcmDecrypt, aes256GcmEncrypt } from './aes-gcm.js';
import { concatBytes, constantTimeEqual, hkdfSha256, utf8ToBytes } from './hash.js';
import { randomBytes, zeroise } from './zeroise.js';

const ECIES_DOMAIN = utf8ToBytes('paperguard:ecies:x25519:aes256gcm:v1');
const ZERO_32 = new Uint8Array(32);

export interface X25519Keypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface EciesEnvelope {
  ephemeralPublicKey: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}

export function generateX25519Keypair(): X25519Keypair {
  const secretKey = randomBytes(32);
  const publicKey = x25519.getPublicKey(secretKey);
  return { publicKey, secretKey };
}

function assertValidX25519Key(key: Uint8Array, label: string): void {
  if (key.length !== 32) {
    throw new RangeError(`${label} must be 32 bytes, got ${key.length}`);
  }
  if (constantTimeEqual(key, ZERO_32)) {
    throw new Error(`${label} cannot be the all-zero key`);
  }
}

/**
 * Encrypts plaintext for a recipient's X25519 public key using ephemeral ECDH + HKDF-SHA256 + AES-256-GCM.
 */
export function eciesEncrypt(
  recipientPublicKey: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): EciesEnvelope {
  assertValidX25519Key(recipientPublicKey, 'recipientPublicKey');

  const ephemeralSecretKey = randomBytes(32);
  let sharedSecret: Uint8Array | null = null;
  let aesKey: Uint8Array | null = null;

  try {
    const ephemeralPublicKey = x25519.getPublicKey(ephemeralSecretKey);
    sharedSecret = x25519.getSharedSecret(ephemeralSecretKey, recipientPublicKey);
    if (constantTimeEqual(sharedSecret, ZERO_32)) {
      throw new Error('Rejected low-order X25519 shared secret');
    }

    const salt = concatBytes(ephemeralPublicKey, recipientPublicKey);
    aesKey = hkdfSha256(sharedSecret, salt, ECIES_DOMAIN, 32);
    const fullAad = aad ? concatBytes(salt, aad) : salt;
    const encrypted = aes256GcmEncrypt(aesKey, plaintext, fullAad);

    return {
      ephemeralPublicKey,
      nonce: encrypted.nonce,
      ciphertext: encrypted.ciphertext,
      tag: encrypted.tag,
    };
  } finally {
    zeroise(ephemeralSecretKey, sharedSecret, aesKey);
  }
}

/**
 * Decrypts an ECIES envelope using the recipient's X25519 secret key.
 */
export function eciesDecrypt(
  recipientSecretKey: Uint8Array,
  envelope: EciesEnvelope,
  aad?: Uint8Array,
): Uint8Array {
  assertValidX25519Key(recipientSecretKey, 'recipientSecretKey');
  assertValidX25519Key(envelope.ephemeralPublicKey, 'ephemeralPublicKey');

  let sharedSecret: Uint8Array | null = null;
  let aesKey: Uint8Array | null = null;

  try {
    const recipientPublicKey = x25519.getPublicKey(recipientSecretKey);
    sharedSecret = x25519.getSharedSecret(recipientSecretKey, envelope.ephemeralPublicKey);
    if (constantTimeEqual(sharedSecret, ZERO_32)) {
      throw new Error('Rejected low-order X25519 shared secret');
    }

    const salt = concatBytes(envelope.ephemeralPublicKey, recipientPublicKey);
    aesKey = hkdfSha256(sharedSecret, salt, ECIES_DOMAIN, 32);
    const fullAad = aad ? concatBytes(salt, aad) : salt;

    return aes256GcmDecrypt(
      aesKey,
      {
        nonce: envelope.nonce,
        ciphertext: envelope.ciphertext,
        tag: envelope.tag,
      },
      fullAad,
    );
  } finally {
    zeroise(sharedSecret, aesKey);
  }
}
