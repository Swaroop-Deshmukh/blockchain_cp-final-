import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Wallet } from 'ethers';
import { generateX25519Keypair } from './ecies.js';
import { bytesToHex, bytesToUtf8, hexToBytes, to0xHex, utf8ToBytes } from './hash.js';
import { createKeystore, unlockKeystore, type KeystoreV1 } from './keystore.js';
import { randomBytes, zeroise } from './zeroise.js';

export interface NodeKeyMaterial {
  evmPrivateKeyHex: `0x${string}`;
  x25519SecretKeyHex: `0x${string}`;
  x25519PublicKeyHex: `0x${string}`;
  tracingMasterKeyHex?: `0x${string}`;
}

export async function resolvePassphraseFromEnvOrPrompt(
  envVarName: string,
  label: string,
): Promise<string> {
  const fromEnv = process.env[envVarName];
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv;
  }
  if (!process.stdin.isTTY) {
    throw new Error(`${envVarName} is required (never uses a default passphrase)`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Enter keystore passphrase for ${label}: `);
    if (!answer || answer.trim().length === 0) {
      throw new Error(`Empty passphrase rejected for ${label}`);
    }
    return answer;
  } finally {
    rl.close();
  }
}

export async function loadOrCreateNodeKeystore(options: {
  keystorePath: string;
  passphrase: string;
  evmPrivateKeyHex?: `0x${string}`;
  includeTracingKey?: boolean;
  kdf?: 'pbkdf2' | 'scrypt';
}): Promise<{
  evmAddress: string;
  x25519PublicKeyHex: `0x${string}`;
  unlockSecrets: () => Promise<NodeKeyMaterial>;
}> {
  if (!options.passphrase || options.passphrase.trim().length === 0) {
    throw new Error('Keystore passphrase cannot be empty');
  }
  fs.mkdirSync(path.dirname(options.keystorePath), { recursive: true });

  if (!fs.existsSync(options.keystorePath)) {
    const x25519Kp = generateX25519Keypair();
    const evmKeyBytes = options.evmPrivateKeyHex
      ? hexToBytes(options.evmPrivateKeyHex)
      : randomBytes(32);
    const evmWallet = new Wallet(to0xHex(evmKeyBytes));
    const tracingKey = options.includeTracingKey ? randomBytes(32) : undefined;

    const material: NodeKeyMaterial = {
      evmPrivateKeyHex: to0xHex(evmKeyBytes),
      x25519SecretKeyHex: to0xHex(x25519Kp.secretKey),
      x25519PublicKeyHex: to0xHex(x25519Kp.publicKey),
      tracingMasterKeyHex: tracingKey ? to0xHex(tracingKey) : undefined,
    };

    const payloadBytes = utf8ToBytes(JSON.stringify(material));
    try {
      const ks = await createKeystore(payloadBytes, options.passphrase, {
        kdf: options.kdf ?? 'scrypt',
        scrypt: { N: 16_384, r: 8, p: 1 },
      });
      const stored = {
        address: evmWallet.address,
        x25519PublicKeyHex: material.x25519PublicKeyHex,
        keystore: ks,
      };
      fs.writeFileSync(options.keystorePath, JSON.stringify(stored, null, 2), 'utf8');
    } finally {
      zeroise(payloadBytes, evmKeyBytes, x25519Kp.secretKey, tracingKey);
    }
  }

  const fileObj = JSON.parse(fs.readFileSync(options.keystorePath, 'utf8')) as {
    address: string;
    x25519PublicKeyHex: `0x${string}`;
    keystore: KeystoreV1;
  };

  // Validate passphrase eagerly on startup
  const check = await unlockKeystore(fileObj.keystore, options.passphrase);
  zeroise(check);

  return {
    evmAddress: fileObj.address,
    x25519PublicKeyHex: fileObj.x25519PublicKeyHex,
    unlockSecrets: async () => {
      const raw = await unlockKeystore(fileObj.keystore, options.passphrase);
      try {
        return JSON.parse(bytesToUtf8(raw)) as NodeKeyMaterial;
      } finally {
        zeroise(raw);
      }
    },
  };
}

export function serializeEciesForRelay(env: {
  ephemeralPublicKey: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}) {
  return {
    ephemeralPublicKey: bytesToHex(env.ephemeralPublicKey),
    nonce: bytesToHex(env.nonce),
    ciphertext: bytesToHex(env.ciphertext),
    tag: bytesToHex(env.tag),
  };
}

export function deserializeEciesFromRelay(env: {
  ephemeralPublicKey: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}) {
  return {
    ephemeralPublicKey: hexToBytes(env.ephemeralPublicKey),
    nonce: hexToBytes(env.nonce),
    ciphertext: hexToBytes(env.ciphertext),
    tag: hexToBytes(env.tag),
  };
}
