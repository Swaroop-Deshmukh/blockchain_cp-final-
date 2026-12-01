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
import {
  CandidateLoginInputSchema,
  CentresListResponseSchema,
  CustodiansListResponseSchema,
  ExamsListResponseSchema,
  PublicStatusResponseSchema,
  SeatsListResponseSchema,
  SiweNonceInputSchema,
  StaffLoginResponseSchema,
  SystemStatusResponseSchema,
  allowlistResponse,
} from '../schemas.js';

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

describe('services/api explicit Zod allowlist schemas', () => {
  it('strips any extra, unknown, or secret fields from every response payload', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    const examStripped = allowlistResponse(ExamsListResponseSchema, {
      extraRoot: 'LEAK',
      exams: [
        {
          examId: '202601',
          title: 'Midterm',
          paperHash: '0x' + '11'.repeat(32),
          codewordMerkleRoot: '0x' + '22'.repeat(32),
          commitmentMerkleRoot: '0x' + '33'.repeat(32),
          variantMerkleRoot: '0x' + '44'.repeat(32),
          tracingReferenceHash: null,
          sectionCount: 2,
          centreCount: 3,
          releaseWindowStart: 1000,
          releaseWindowEnd: 2000,
          startTime: 2100,
          endTime: 3000,
          state: 'Locked',
          approvalCount: 0,
          abortVoteCount: 0,
          updatedAt: now,
          // Injected secret/unexpected properties must be stripped automatically
          decryptedPaper: 'TOP SECRET EXAM',
          aesKey: '0xdeadbeef',
          shares: ['1', '2', '3'],
          arbitraryExtraField: 'should-be-stripped',
        },
      ],
    });
    expect(examStripped).not.toHaveProperty('extraRoot');
    expect(examStripped.exams[0]).not.toHaveProperty('decryptedPaper');
    expect(examStripped.exams[0]).not.toHaveProperty('aesKey');
    expect(examStripped.exams[0]).not.toHaveProperty('shares');
    expect(examStripped.exams[0]).not.toHaveProperty('arbitraryExtraField');
    expect(examStripped.exams[0]!.updatedAt).toBe(now.toISOString());

    const seatStripped = allowlistResponse(SeatsListResponseSchema, {
      total: 1,
      page: 1,
      totalPages: 1,
      conflictCount: 0,
      presentCount: 0,
      printedCount: 0,
      secretBatch: 'leaked',
      seats: [
        {
          id: 's-1',
          examId: '202601',
          centreIndex: 0,
          seatId: 'SEAT-001',
          candidateName: 'Aarav',
          email: null,
          allocated: true,
          conflictReason: null,
          attendanceStatus: 'registered',
          attendanceMarkedAt: null,
          printedAt: null,
          admitCodeHash: 'should-strip-admit-hash',
          admitTokenHash: 'should-strip-token-hash',
          passwordHash: 'should-strip',
          totpSecret: 'should-strip',
        },
      ],
    });
    expect(seatStripped).not.toHaveProperty('secretBatch');
    expect(seatStripped.seats[0]).not.toHaveProperty('admitCodeHash');
    expect(seatStripped.seats[0]).not.toHaveProperty('admitTokenHash');
    expect(seatStripped.seats[0]).not.toHaveProperty('passwordHash');
    expect(seatStripped.seats[0]).not.toHaveProperty('totpSecret');

    const staffStripped = allowlistResponse(StaffLoginResponseSchema, {
      token: 'tok-123',
      role: 'auditor',
      username: 'auditor.lead',
      passwordHash: 'scrypt$secret',
      totpSecret: 'JBSWY3DPEHPK3PXP',
    });
    expect(staffStripped).toEqual({ token: 'tok-123', role: 'auditor', username: 'auditor.lead' });

    const custStripped = allowlistResponse(CustodiansListResponseSchema, {
      custodians: [
        {
          address: '0x1234',
          label: 'Custodian 1',
          x25519PublicKey: '0xabcd',
          stakeWei: '100',
          totalSlashedWei: '0',
          registeredTxHash: null,
          updatedAt: now,
          x25519SecretKey: 'PRIVKEY',
        },
      ],
    });
    expect(custStripped.custodians[0]).not.toHaveProperty('x25519SecretKey');

    const centreStripped = allowlistResponse(CentresListResponseSchema, {
      centres: [
        {
          centreIndex: 0,
          code: 'CTR-1',
          name: 'Centre 1',
          city: 'Delhi',
          accountAddress: '0x5678',
          x25519PublicKey: '0xef01',
          registeredTxHash: null,
          updatedAt: now,
          rawPaper: 'RAW',
        },
      ],
    });
    expect(centreStripped.centres[0]).not.toHaveProperty('rawPaper');

    const pubStripped = allowlistResponse(PublicStatusResponseSchema, {
      exams: [
        {
          examId: '202601',
          title: 'Midterm',
          state: 'Locked',
          approvalCount: 0,
          abortVoteCount: 0,
          releaseWindowStart: 10,
          releaseWindowEnd: 20,
          startTime: 30,
          endTime: 40,
          sectionCount: 1,
          centreCount: 3,
          paperHash: '0x00',
          codewordMerkleRoot: '0x11',
          tracingReference: { codewords: [[1, 0]] },
        },
      ],
    });
    expect(pubStripped.exams[0]).not.toHaveProperty('tracingReference');

    const sysStripped = allowlistResponse(SystemStatusResponseSchema, {
      checkedAt: now.toISOString(),
      healthyCount: 1,
      totalCount: 1,
      logsDir: 'logs',
      envSecret: 'DO_NOT_EXFIL',
      services: [
        {
          id: 'api',
          name: 'API',
          role: 'Read API',
          port: 4000,
          url: 'http://127.0.0.1:4000/health',
          healthy: true,
          version: '0.1.0',
          latencyMs: 1.2,
          lastLogLines: ['listening on 4000'],
          admitHmacSecret: 'SECRET_HMAC',
        },
      ],
    });
    expect(sysStripped).not.toHaveProperty('envSecret');
    expect(sysStripped.services[0]).not.toHaveProperty('admitHmacSecret');
  });

  it('strict input allowlists reject unallowlisted secret or unexpected fields', () => {
    expect(() =>
      SiweNonceInputSchema.parse({
        address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        aesKey: '0xdeadbeef',
      }),
    ).toThrow();
    expect(() =>
      CandidateLoginInputSchema.parse({
        examId: '202601',
        seatId: 'SEAT-001',
        admitCode: 'ADM-1',
        privateKey: '0xabc',
      }),
    ).toThrow();
  });
});
