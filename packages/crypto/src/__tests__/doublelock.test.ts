import { describe, expect, it, beforeAll } from 'vitest';
import fc from 'fast-check';
import {
  BN254_FR_ORDER,
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  beaconGenerateKeypair,
  beaconRoundAt,
  beaconRoundTime,
  beaconSignRound,
  beaconVerifyRound,
  bytesToUtf8,
  combinePartialDecryptions,
  constantTimeEqual,
  createOpeningCommittee,
  deriveDoubleLockPaperKey,
  dkgCombineSecretShare,
  dkgCreateDealing,
  dkgGroupPublicKey,
  dkgVerificationKey,
  dkgVerifyDealtShare,
  doubleLockContext,
  eciesDecrypt,
  eciesEncrypt,
  hexToBytes,
  openWithCommittee,
  partialDecrypt,
  randomBytes,
  sealCommitteeCredential,
  thresholdEncrypt,
  timelockDecrypt,
  timelockEncrypt,
  unsealCommitteeCredential,
  utf8ToBytes,
  verifyPartialDecryption,
  type CommitteeCredential,
  type CommitteeMemberSpec,
  type PartialDecryption,
} from '../index.js';

const N = 5;
const T = 3;

/** Runs a full 5-custodian DKG and returns each custodian's secret share and the public outputs. */
function runCeremony() {
  const dealings = Array.from({ length: N }, (_, i) => dkgCreateDealing(i + 1, N, T));
  // every recipient verifies every dealing
  for (const d of dealings) {
    for (const s of d.shares) {
      expect(dkgVerifyDealtShare(s.recipientIndex, s.value, d.commitments, N)).toBe(true);
    }
  }
  const qualified = dealings.map((d) => d.commitments);
  const groupPublicKey = dkgGroupPublicKey(qualified);
  const secretShares = new Map<number, bigint>();
  for (let j = 1; j <= N; j++) {
    secretShares.set(
      j,
      dkgCombineSecretShare(
        dealings.map((d) => d.shares.find((s) => s.recipientIndex === j)!.value),
      ),
    );
  }
  const verificationKeys = new Map<number, string>();
  for (let j = 1; j <= N; j++) verificationKeys.set(j, dkgVerificationKey(qualified, j));
  return { dealings, qualified, groupPublicKey, secretShares, verificationKeys };
}

const COMMITTEE: CommitteeMemberSpec[] = [
  { role: 'centre_superintendent', name: 'R. Sharma' },
  { role: 'deputy_superintendent', name: 'A. Iyer' },
  { role: 'board_observer', name: 'Observer K. Rao' },
  { role: 'senior_invigilator', name: 'S. Khan' },
  { role: 'senior_invigilator', name: 'P. Das' },
];

describe('v2 custodian key ceremony (DKG)', () => {
  it('produces verification keys consistent with secret shares', () => {
    const { secretShares, verificationKeys, groupPublicKey } = runCeremony();
    expect(groupPublicKey).toMatch(/^0x[0-9a-f]{128}$/);
    for (let j = 1; j <= N; j++) {
      // PK_j must equal sk_j·G — proven indirectly: a partial from sk_j verifies against PK_j
      const ct = thresholdEncrypt(groupPublicKey, randomBytes(32), utf8ToBytes('ctx'));
      const p = partialDecrypt(j, secretShares.get(j)!, ct.U);
      expect(verifyPartialDecryption(p, verificationKeys.get(j)!, ct.U)).toBe(true);
    }
  });

  it('detects a cheating dealer (share not matching its public commitments)', () => {
    const d = dkgCreateDealing(2, N, T);
    const bad = (d.shares[0]!.value + 1n) % BN254_FR_ORDER;
    expect(dkgVerifyDealtShare(1, bad, d.commitments, N)).toBe(false);
  });
});

describe('threshold ElGamal with DLEQ proofs', () => {
  const ceremony = runCeremony();
  const ctx = doubleLockContext('202601', 0, 0);

  it('any 3 of 5 custodians recover the secret (all 10 subsets)', () => {
    const secret = randomBytes(32);
    const ct = thresholdEncrypt(ceremony.groupPublicKey, secret, ctx);
    const all = [1, 2, 3, 4, 5].map((j) => partialDecrypt(j, ceremony.secretShares.get(j)!, ct.U));
    for (let a = 0; a < 5; a++)
      for (let b = a + 1; b < 5; b++)
        for (let c = b + 1; c < 5; c++) {
          const out = combinePartialDecryptions([all[a]!, all[b]!, all[c]!], T, ct, ctx);
          expect(constantTimeEqual(out, secret)).toBe(true);
        }
  });

  it('2 custodians cannot recover the secret', () => {
    const ct = thresholdEncrypt(ceremony.groupPublicKey, randomBytes(32), ctx);
    const two = [1, 2].map((j) => partialDecrypt(j, ceremony.secretShares.get(j)!, ct.U));
    expect(() => combinePartialDecryptions(two, T, ct, ctx)).toThrow(/need 3, got 2/);
  });

  it('wrong context (ciphertext moved to another centre) yields garbage, not the secret', () => {
    const secret = randomBytes(32);
    const ct = thresholdEncrypt(ceremony.groupPublicKey, secret, ctx);
    const parts = [1, 2, 3].map((j) => partialDecrypt(j, ceremony.secretShares.get(j)!, ct.U));
    const out = combinePartialDecryptions(parts, T, ct, doubleLockContext('202601', 1, 0));
    expect(constantTimeEqual(out, secret)).toBe(false);
  });

  it('rejects a bad partial: wrong key, tampered D, tampered proof, wrong ciphertext', () => {
    const ct = thresholdEncrypt(ceremony.groupPublicKey, randomBytes(32), ctx);
    const other = thresholdEncrypt(ceremony.groupPublicKey, randomBytes(32), ctx);
    const good = partialDecrypt(1, ceremony.secretShares.get(1)!, ct.U);
    const vk1 = ceremony.verificationKeys.get(1)!;
    expect(verifyPartialDecryption(good, vk1, ct.U)).toBe(true);
    // signed with custodian 2's share but claiming slot 1
    const wrongKey = { ...partialDecrypt(1, ceremony.secretShares.get(2)!, ct.U) };
    expect(verifyPartialDecryption(wrongKey, vk1, ct.U)).toBe(false);
    // D swapped from another custodian
    const d2 = partialDecrypt(2, ceremony.secretShares.get(2)!, ct.U).D;
    expect(verifyPartialDecryption({ ...good, D: d2 }, vk1, ct.U)).toBe(false);
    // proof tampered
    const z = BigInt(good.proof.z) ^ 1n;
    const tampered: PartialDecryption = {
      ...good,
      proof: { ...good.proof, z: `0x${z.toString(16).padStart(64, '0')}` },
    };
    expect(verifyPartialDecryption(tampered, vk1, ct.U)).toBe(false);
    // replayed against a different ciphertext
    expect(verifyPartialDecryption(good, vk1, other.U)).toBe(false);
    // malformed input never throws
    expect(verifyPartialDecryption({ ...good, D: '0x1234' }, vk1, ct.U)).toBe(false);
  });

  it('property: random 3-subsets always recover random secrets', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.shuffledSubarray([1, 2, 3, 4, 5], { minLength: 3, maxLength: 3 }),
        (secret, subset) => {
          const ct = thresholdEncrypt(ceremony.groupPublicKey, secret, ctx);
          const parts = subset.map((j) => partialDecrypt(j, ceremony.secretShares.get(j)!, ct.U));
          expect(constantTimeEqual(combinePartialDecryptions(parts, T, ct, ctx), secret)).toBe(
            true,
          );
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe('time-lock to beacon round', () => {
  const beacon = beaconGenerateKeypair();
  const info = { genesisTime: 1_700_000_000, period: 3 };

  it('round arithmetic follows drand convention', () => {
    expect(beaconRoundAt(info, info.genesisTime - 1)).toBe(0);
    expect(beaconRoundAt(info, info.genesisTime)).toBe(1);
    expect(beaconRoundAt(info, info.genesisTime + 3)).toBe(2);
    const r = beaconRoundAt(info, 1_800_000_000);
    expect(beaconRoundTime(info, r)).toBeLessThanOrEqual(1_800_000_000);
    expect(beaconRoundTime(info, r + 1)).toBeGreaterThan(1_800_000_000);
  });

  it('opens only with the signature for the exact round', () => {
    const R = 1000;
    const msg = randomBytes(32);
    const ct = timelockEncrypt(beacon.publicKey, R, msg);
    const sigR = beaconSignRound(beacon.secretKey, R);
    expect(beaconVerifyRound(beacon.publicKey, R, sigR)).toBe(true);
    expect(constantTimeEqual(timelockDecrypt(beacon.publicKey, ct, sigR), msg)).toBe(true);

    // earlier round signature (i.e. "before release time") cannot open it
    const sigEarlier = beaconSignRound(beacon.secretKey, R - 1);
    expect(() => timelockDecrypt(beacon.publicKey, ct, sigEarlier)).toThrow(
      /Invalid beacon signature/,
    );
    // forged signature from a different key
    const forger = beaconGenerateKeypair();
    expect(() =>
      timelockDecrypt(beacon.publicKey, ct, beaconSignRound(forger.secretKey, R)),
    ).toThrow(/Invalid beacon signature/);
    // garbage / typo
    expect(beaconVerifyRound(beacon.publicKey, R, '0xdeadbeef')).toBe(false);
  });

  it('detects tampered ciphertext', () => {
    const R = 77;
    const ct = timelockEncrypt(beacon.publicKey, R, randomBytes(32));
    const sig = beaconSignRound(beacon.secretKey, R);
    const w = hexToBytes(ct.W);
    w[0] = w[0]! ^ 1;
    expect(() =>
      timelockDecrypt(beacon.publicKey, { ...ct, W: `0x${Buffer.from(w).toString('hex')}` }, sig),
    ).toThrow(/integrity/);
  });
});

describe('centre Opening Committee (3 of 5, Board Observer mandatory)', () => {
  let creds: CommitteeCredential[];
  let record: ReturnType<typeof createOpeningCommittee>['publicRecord'];
  const pick = (...idx: number[]) => idx.map((i) => creds.find((c) => c.memberIndex === i)!);
  // indices: 1 Superintendent, 2 Deputy, 3 Observer, 4 Invigilator, 5 Invigilator

  beforeAll(() => {
    const c = createOpeningCommittee(COMMITTEE);
    creds = c.credentials;
    record = c.publicRecord;
  });

  it('rejects a committee without exactly one observer', () => {
    expect(() =>
      createOpeningCommittee(COMMITTEE.map((m) => ({ ...m, role: 'senior_invigilator' as const }))),
    ).toThrow(/exactly one board_observer/);
    expect(() => createOpeningCommittee(COMMITTEE.slice(0, 4))).toThrow(/exactly 5/);
  });

  it('Observer + any 2 staff open the centre key', () => {
    for (const staff of [
      [1, 2],
      [1, 4],
      [2, 5],
      [4, 5],
    ]) {
      const res = openWithCommittee(record, pick(3, ...staff));
      expect(res.openedBy).toEqual([3, ...staff].sort((a, b) => a - b));
      expect(res.centreSecretKey.length).toBe(32);
    }
  });

  it('all 4 centre staff WITHOUT the observer cannot open', () => {
    expect(() => openWithCommittee(record, pick(1, 2, 4, 5))).toThrow(
      /Board Observer must be present/,
    );
  });

  it('observer + only 1 staff cannot open', () => {
    expect(() => openWithCommittee(record, pick(3, 1))).toThrow(/got 1 staff/);
  });

  it('credentials from another centre are rejected', () => {
    const other = createOpeningCommittee(COMMITTEE).credentials;
    const foreignObserver = other.find((c) => c.kind === 'observer')!;
    expect(() => openWithCommittee(record, [foreignObserver, ...pick(1, 2)])).toThrow(
      /not on this centre's committee/,
    );
  });

  it('PIN-sealed key files unlock only with the right PIN', async () => {
    const file = await sealCommitteeCredential(creds[2]!, 'obs-pin-4821');
    expect(JSON.stringify(file)).not.toContain(Buffer.from(creds[2]!.secret).toString('hex'));
    const back = await unsealCommitteeCredential(file, 'obs-pin-4821');
    expect(constantTimeEqual(back.secret, creds[2]!.secret)).toBe(true);
    await expect(unsealCommitteeCredential(file, 'wrong-pin-0000')).rejects.toThrow();
    await expect(sealCommitteeCredential(creds[0]!, '123')).rejects.toThrow(/at least 6/);
  });
});

describe('exam morning end-to-end: board declares, time arrives, committee opens', () => {
  it('full double-lock + committee flow, and every shortcut fails', () => {
    const examId = '202601';
    const centreIndex = 0;
    const sectionIndex = 0;
    const paper = utf8ToBytes(
      JSON.stringify({ q1: 'Which material conducts heat best?', options: ['Copper', 'Wood'] }),
    );

    // ── Start of term: custodian key ceremony ──
    const ceremony = runCeremony();
    // ── T−30 days: centre forms its Opening Committee; public key goes on-chain ──
    const { publicRecord, credentials } = createOpeningCommittee(COMMITTEE);
    const centrePub = hexToBytes(publicRecord.centrePublicKey);
    // ── Beacon ──
    const beacon = beaconGenerateKeypair();
    const info = { genesisTime: 1_790_000_000, period: 3 };
    const releaseTime = 1_790_100_000; // T−60 min
    const R = beaconRoundAt(info, releaseTime);

    // ── T−7 days: board seals (public keys only) ──
    const ctx = doubleLockContext(examId, centreIndex, sectionIndex);
    const officialsSecret = randomBytes(32);
    const timeSecret = randomBytes(32);
    const officialsCt = thresholdEncrypt(ceremony.groupPublicKey, officialsSecret, ctx);
    const timeCt = timelockEncrypt(beacon.publicKey, R, timeSecret);
    const paperKey = deriveDoubleLockPaperKey(
      officialsSecret,
      timeSecret,
      examId,
      centreIndex,
      sectionIndex,
    );
    const aad = utf8ToBytes(`paperguard:paper:v2:${examId}:${centreIndex}:${sectionIndex}`);
    const sealed = aes256GcmEncrypt(paperKey, paper, aad);

    // ── T−24h…T−2h: board declares release — custodians 1, 4, 5 send unlock pieces to the centre key ──
    const envelopes = [1, 4, 5].map((j) => {
      const part = partialDecrypt(j, ceremony.secretShares.get(j)!, officialsCt.U);
      return { j, env: eciesEncrypt(centrePub, utf8ToBytes(JSON.stringify(part)), ctx) };
    });

    // ── Attack: 3 custodians collude before 09:00 — they recover the officials' secret but have no time key ──
    const colluders = [1, 2, 3].map((j) =>
      partialDecrypt(j, ceremony.secretShares.get(j)!, officialsCt.U),
    );
    const stolenOfficials = combinePartialDecryptions(colluders, T, officialsCt, ctx);
    const sigBefore = beaconSignRound(beacon.secretKey, R - 1);
    expect(() => timelockDecrypt(beacon.publicKey, timeCt, sigBefore)).toThrow();
    const guessKey = deriveDoubleLockPaperKey(
      stolenOfficials,
      randomBytes(32),
      examId,
      centreIndex,
      sectionIndex,
    );
    expect(() => aes256GcmDecrypt(guessKey, sealed, aad)).toThrow();

    // ── Attack: centre staff without the observer cannot even read the unlock pieces ──
    expect(() =>
      openWithCommittee(
        publicRecord,
        credentials.filter((c) => c.kind === 'staff'),
      ),
    ).toThrow();

    // ── 09:00: time key arrives (e.g. by SMS); Observer + Superintendent + 1 Invigilator are present ──
    const sigR = beaconSignRound(beacon.secretKey, R);
    const present = credentials.filter((c) => [1, 3, 5].includes(c.memberIndex));
    const { centreSecretKey, openedBy } = openWithCommittee(publicRecord, present);
    expect(openedBy).toEqual([1, 3, 5]);

    const partials = envelopes.map(
      ({ env }) =>
        JSON.parse(bytesToUtf8(eciesDecrypt(centreSecretKey, env, ctx))) as PartialDecryption,
    );
    for (const p of partials) {
      expect(
        verifyPartialDecryption(p, ceremony.verificationKeys.get(p.index)!, officialsCt.U),
      ).toBe(true);
    }
    const recoveredOfficials = combinePartialDecryptions(partials, T, officialsCt, ctx);
    const recoveredTime = timelockDecrypt(beacon.publicKey, timeCt, sigR);
    const recoveredKey = deriveDoubleLockPaperKey(
      recoveredOfficials,
      recoveredTime,
      examId,
      centreIndex,
      sectionIndex,
    );
    const opened = aes256GcmDecrypt(recoveredKey, sealed, aad);
    expect(bytesToUtf8(opened)).toContain('Which material conducts heat best?');

    // ── A different centre's committee cannot decrypt this centre's unlock pieces ──
    const otherCentre = createOpeningCommittee(COMMITTEE);
    const otherKey = openWithCommittee(
      otherCentre.publicRecord,
      otherCentre.credentials.filter((c) => [1, 2, 3].includes(c.memberIndex)),
    ).centreSecretKey;
    expect(() => eciesDecrypt(otherKey, envelopes[0]!.env, ctx)).toThrow();
  });
});
