import { Wallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import {
  buildSiweMessage,
  computeTotpCode,
  generateTotpSecret,
  hashAdmitCode,
  hashPasswordScrypt,
  parseAndVerifySiweSignature,
  verifyPasswordScrypt,
  verifyTotpCode,
} from '../auth.js';

describe('services/api auth primitives', () => {
  it('verifies scrypt passwords, RFC 6238 TOTP codes, admit codes, and SIWE signatures', async () => {
    const hash = hashPasswordScrypt('AuditPass#2026');
    expect(verifyPasswordScrypt('AuditPass#2026', hash)).toBe(true);
    expect(verifyPasswordScrypt('WrongPass', hash)).toBe(false);

    const secret = generateTotpSecret();
    const now = 1_760_000_000_000;
    const code = computeTotpCode(secret, now);
    expect(verifyTotpCode(secret, code, now)).toBe(true);
    expect(verifyTotpCode(secret, '000000', now + 600_000)).toBe(false);

    expect(hashAdmitCode('ADM-1')).toBe(hashAdmitCode(' ADM-1 '));

    const wallet = Wallet.createRandom();
    const msg = buildSiweMessage({
      domain: '127.0.0.1:4000',
      address: wallet.address,
      statement: 'Sign in',
      uri: 'http://127.0.0.1:4000',
      chainId: 31337,
      nonce: 'deadbeef12345678',
      issuedAt: new Date(now).toISOString(),
    });
    const sig = await wallet.signMessage(msg);
    expect(parseAndVerifySiweSignature(msg, sig, 'deadbeef12345678').address).toBe(wallet.address);
    expect(() => parseAndVerifySiweSignature(msg, sig, 'wrongnonce')).toThrow();
  });
});
