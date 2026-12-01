import crypto from 'node:crypto';
import { verifyMessage } from 'ethers';
import {
  constantTimeEqual,
  randomBytes,
  bytesToHex,
  sha256,
  utf8ToBytes,
} from '@paperguard/crypto';

export function hashPasswordScrypt(password: string): string {
  const salt = bytesToHex(randomBytes(16));
  const derived = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `${salt}:${derived.toString('hex')}`;
}

export function verifyPasswordScrypt(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(expectedHex, 'hex');
  return constantTimeEqual(new Uint8Array(derived), new Uint8Array(expected));
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytesLen = 20): string {
  const bytes = randomBytes(bytesLen);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

function decodeBase32(secret: string): Uint8Array {
  const clean = secret.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 TOTP secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function computeTotpCode(secretBase32: string, timeMs = Date.now(), stepSec = 30): string {
  const key = decodeBase32(secretBase32);
  const counter = Math.floor(timeMs / 1000 / stepSec);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', Buffer.from(key)).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  timeMs = Date.now(),
  windowSteps = 1,
): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const stepMs = 30_000;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const expected = computeTotpCode(secretBase32, timeMs + offset * stepMs);
    if (constantTimeEqual(utf8ToBytes(code), utf8ToBytes(expected))) {
      return true;
    }
  }
  return false;
}

export function hashAdmitCode(admitCode: string): string {
  return bytesToHex(sha256(utf8ToBytes(admitCode.trim())));
}

export function buildSiweMessage(params: {
  domain: string;
  address: string;
  statement: string;
  uri: string;
  chainId: number;
  nonce: string;
  issuedAt: string;
}): string {
  return [
    `${params.domain} wants you to sign in with your Ethereum account:`,
    params.address,
    '',
    params.statement,
    '',
    `URI: ${params.uri}`,
    `Version: 1`,
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${params.issuedAt}`,
  ].join('\n');
}

export function parseAndVerifySiweSignature(
  message: string,
  signature: string,
  expectedNonce: string,
): { address: string; nonce: string } {
  const nonceMatch = /^Nonce:\s*([a-zA-Z0-9]+)$/m.exec(message);
  if (!nonceMatch || nonceMatch[1] !== expectedNonce) {
    throw new Error('SIWE nonce mismatch');
  }
  const lines = message.split(/\r?\n/);
  const claimedAddress = lines[1]?.trim();
  if (!claimedAddress) {
    throw new Error('Invalid SIWE message format');
  }
  const recovered = verifyMessage(message, signature);
  if (recovered.toLowerCase() !== claimedAddress.toLowerCase()) {
    throw new Error('SIWE signature mismatch');
  }
  return { address: recovered, nonce: expectedNonce };
}
