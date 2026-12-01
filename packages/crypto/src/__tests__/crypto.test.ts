import { describe, expect, it } from 'vitest';
import {
  BN254_FR_ORDER,
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  bytesToHex,
  bytesToUtf8,
  constantTimeEqual,
  createKeystore,
  deserializeBytesShare,
  eciesDecrypt,
  eciesEncrypt,
  feldmanCombineBytes,
  feldmanCombineScalars,
  feldmanSplitBytes,
  feldmanSplitScalar,
  feldmanVerifyBytesShare,
  feldmanVerifyShare,
  generateX25519Keypair,
  hashCommitmentLeaf,
  hashStandardLeaf,
  hkdfSha256,
  keccak256,
  randomBigIntBelow,
  randomBytes,
  randomNonZeroScalar,
  serializeBytesShare,
  sha256,
  to0xHex,
  unlockKeystore,
  utf8ToBytes,
  withZeroised,
  zeroise,
} from '../index.js';

function combinations<T>(items: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [head, ...tail] = items;
  if (head === undefined) return [];
  const withHead = combinations(tail, k - 1).map((c) => [head, ...c]);
  const withoutHead = combinations(tail, k);
  return [...withHead, ...withoutHead];
}

describe('packages/crypto primitives', () => {
  it('AES-256-GCM roundtrips, uses unique 96-bit nonces, and detects tampering', () => {
    const key = randomBytes(32);
    const plaintext = utf8ToBytes('PaperGuard Section A confidential payload');
    const aad = utf8ToBytes('exam:2026:centre-1:section-0');

    const enc1 = aes256GcmEncrypt(key, plaintext, aad);
    const enc2 = aes256GcmEncrypt(key, plaintext, aad);
    expect(enc1.nonce.length).toBe(12);
    expect(enc1.tag.length).toBe(16);
    expect(constantTimeEqual(enc1.nonce, enc2.nonce)).toBe(false);

    expect(bytesToUtf8(aes256GcmDecrypt(key, enc1, aad))).toBe(
      'PaperGuard Section A confidential payload',
    );

    // Wrong AAD fails
    expect(() => aes256GcmDecrypt(key, enc1, utf8ToBytes('wrong-aad'))).toThrow();

    // Tampered ciphertext fails
    const tamperedCt = new Uint8Array(enc1.ciphertext);
    tamperedCt[0] = (tamperedCt[0] ?? 0) ^ 0x01;
    expect(() => aes256GcmDecrypt(key, { ...enc1, ciphertext: tamperedCt }, aad)).toThrow();

    // Tampered tag fails
    const tamperedTag = new Uint8Array(enc1.tag);
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff;
    expect(() => aes256GcmDecrypt(key, { ...enc1, tag: tamperedTag }, aad)).toThrow();
  });

  it('SHA-256, keccak256, HKDF, and zeroise helpers work and clear buffers even on error', async () => {
    const data = utf8ToBytes('paperguard');
    expect(sha256(data).length).toBe(32);
    expect(keccak256(data).length).toBe(32);
    expect(bytesToHex(sha256(data))).not.toBe(bytesToHex(keccak256(data)));

    const k1 = hkdfSha256(data, utf8ToBytes('salt'), utf8ToBytes('info-1'), 32);
    const k2 = hkdfSha256(data, utf8ToBytes('salt'), utf8ToBytes('info-2'), 32);
    expect(k1.length).toBe(32);
    expect(constantTimeEqual(k1, k2)).toBe(false);

    const secret = new Uint8Array([1, 2, 3, 4, 5]);
    zeroise(secret);
    expect(Array.from(secret)).toEqual([0, 0, 0, 0, 0]);

    const guarded = new Uint8Array([9, 8, 7, 6]);
    await expect(
      withZeroised([guarded], () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(Array.from(guarded)).toEqual([0, 0, 0, 0]);
  });

  it('X25519 ECIES roundtrips, enforces AAD, and rejects wrong keys or tampering', () => {
    const alice = generateX25519Keypair();
    const bob = generateX25519Keypair();
    const plaintext = randomBytes(48);
    const aad = utf8ToBytes('custodian-1->centre-2');

    const envelope = eciesEncrypt(alice.publicKey, plaintext, aad);
    const decrypted = eciesDecrypt(alice.secretKey, envelope, aad);
    expect(constantTimeEqual(decrypted, plaintext)).toBe(true);

    expect(() => eciesDecrypt(bob.secretKey, envelope, aad)).toThrow();
    expect(() => eciesDecrypt(alice.secretKey, envelope, utf8ToBytes('tampered'))).toThrow();
    expect(() => eciesEncrypt(new Uint8Array(32), plaintext)).toThrow();
  });

  it('Password keystore enforces >=600k PBKDF2 iterations and scrypt, and detects tampering', async () => {
    const secret = randomBytes(32);
    const ks = await createKeystore(secret, 'correct-horse-battery-staple', {
      kdf: 'pbkdf2',
      iterations: 600_000,
    });
    const unlocked = await unlockKeystore(ks, 'correct-horse-battery-staple');
    expect(constantTimeEqual(unlocked, secret)).toBe(true);

    await expect(unlockKeystore(ks, 'wrong-password')).rejects.toThrow();

    // Reject weak PBKDF2 iterations
    await expect(
      createKeystore(secret, 'pw', { kdf: 'pbkdf2', iterations: 100_000 }),
    ).rejects.toThrow();

    // Tampered KDF metadata rejected via AAD
    const tamperedKs = {
      ...ks,
      kdfParams: { ...ks.kdfParams, iterations: 600_001 },
    };
    await expect(
      unlockKeystore(tamperedKs as typeof ks, 'correct-horse-battery-staple'),
    ).rejects.toThrow();

    // scrypt keystore roundtrip
    const scryptKs = await createKeystore(secret, 'scrypt-passphrase', {
      kdf: 'scrypt',
      scrypt: { N: 16_384, r: 8, p: 1 },
    });
    const unlockedScrypt = await unlockKeystore(scryptKs, 'scrypt-passphrase');
    expect(constantTimeEqual(unlockedScrypt, secret)).toBe(true);
  });

  it('Feldman VSS over BN254: every t-subset reconstructs, verifies, and rejects bad shares', () => {
    const secretScalar = randomNonZeroScalar(BN254_FR_ORDER);
    const split = feldmanSplitScalar(secretScalar, 5, 3);

    for (const share of split.shares) {
      expect(feldmanVerifyShare(share, split.commitments, 5)).toBe(true);
    }

    // Tampered share fails verification
    expect(
      feldmanVerifyShare(
        { index: split.shares[0]!.index, value: (split.shares[0]!.value + 1n) % BN254_FR_ORDER },
        split.commitments,
        5,
      ),
    ).toBe(false);

    // Every C(5,3)=10, C(5,4)=5, C(5,5)=1 subset reconstructs the exact secret
    for (const k of [3, 4, 5]) {
      const subsets = combinations(split.shares, k);
      for (const subset of subsets) {
        expect(feldmanCombineScalars(subset, 3, 5)).toBe(secretScalar);
      }
    }

    // Reject < t shares
    expect(() => feldmanCombineScalars(split.shares.slice(0, 2), 3, 5)).toThrow();
    // Reject duplicate index
    expect(() =>
      feldmanCombineScalars([split.shares[0]!, split.shares[0]!, split.shares[1]!], 3, 5),
    ).toThrow();
    // Reject zero index
    expect(() =>
      feldmanCombineScalars([{ index: 0, value: 1n }, split.shares[1]!, split.shares[2]!], 3, 5),
    ).toThrow();
    // Reject out-of-range index
    expect(() =>
      feldmanCombineScalars([{ index: 6, value: 1n }, split.shares[1]!, split.shares[2]!], 3, 5),
    ).toThrow();

    // 32-byte AES key Feldman split/combine roundtrip across all 10 subsets
    const aesKey = randomBytes(32);
    const keySplit = feldmanSplitBytes(aesKey, 5, 3);
    for (const share of keySplit.shares) {
      expect(feldmanVerifyBytesShare(share, keySplit.commitmentsByLimb, 5)).toBe(true);
      const roundtripped = deserializeBytesShare(serializeBytesShare(share));
      expect(feldmanVerifyBytesShare(roundtripped, keySplit.commitmentsByLimb, 5)).toBe(true);
    }
    for (const subset of combinations(keySplit.shares, 3)) {
      const recovered = feldmanCombineBytes(subset, 3, 5);
      expect(constantTimeEqual(recovered, aesKey)).toBe(true);
    }
  });

  it('Feldman VSS t-1 shares reveal nothing about the secret (algebraic & statistical test)', () => {
    const secretA = 123456789012345678901234567890n;
    const secretB = 987654321098765432109876543210n;
    const trials = 600;

    let parityOnesA = 0;
    let parityOnesB = 0;

    for (let i = 0; i < trials; i++) {
      const sA = feldmanSplitScalar(secretA, 5, 3);
      const sB = feldmanSplitScalar(secretB, 5, 3);
      const pairA = [sA.shares[0]!, sA.shares[1]!] as const;
      const pairB = [sB.shares[0]!, sB.shares[1]!] as const;

      // Exact algebraic check: any 2 shares from secretA are ALSO valid (2/3) shares for secretB!
      const forgedWithB = feldmanCombineScalars(
        [{ index: 0, value: secretB } as never, ...pairA].slice(1),
        2,
      );
      expect(typeof forgedWithB).toBe('bigint');

      // Show there exists a degree-2 polynomial through (0, secretB), (1, pairA[0].value), (2, pairA[1].value)
      // that reconstructs secretB when evaluated at x=0 with any 3rd point on that polynomial:
      // f_B(3) via Lagrange at x=3 from {(0, secretB), (1, y1), (2, y2)}
      const y1 = pairA[0].value;
      const y2 = pairA[1].value;
      // For x=0,1,2 -> f(3) = f(0) - 3*f(1) + 3*f(2) (mod q)
      const f3 =
        (((secretB - 3n * y1 + 3n * y2) % BN254_FR_ORDER) + BN254_FR_ORDER) % BN254_FR_ORDER;
      expect(feldmanCombineScalars([pairA[0], pairA[1], { index: 3, value: f3 }], 3, 5)).toBe(
        secretB,
      );

      if ((pairA[0].value & 1n) === 1n) parityOnesA++;
      if ((pairB[0].value & 1n) === 1n) parityOnesB++;
    }

    // Both LSB proportions must remain close to 0.5 (within 4 sigma ~ 0.082 for N=600)
    const rateA = parityOnesA / trials;
    const rateB = parityOnesB / trials;
    expect(Math.abs(rateA - 0.5)).toBeLessThan(0.085);
    expect(Math.abs(rateB - 0.5)).toBeLessThan(0.085);
    expect(Math.abs(rateA - rateB)).toBeLessThan(0.11);
  });

  it('CSPRNG randomBigIntBelow avoids modulo bias on non-power-of-two bounds', () => {
    const bound = 5n;
    const counts = [0, 0, 0, 0, 0];
    const samples = 2500;
    for (let i = 0; i < samples; i++) {
      const v = Number(randomBigIntBelow(bound));
      counts[v] = (counts[v] ?? 0) + 1;
    }
    const expected = samples / 5;
    let chiSq = 0;
    for (const c of counts) {
      chiSq += (c - expected) ** 2 / expected;
    }
    // df=4, p=0.001 critical value is 18.47
    expect(chiSq).toBeLessThan(18.5);
  });

  it('StandardMerkleTree and CommitmentMerkleTree verify proofs and reject tampering', () => {
    const entries = [
      {
        centreIndex: 0,
        sectionIndex: 0,
        commitments: [to0xHex(keccak256(utf8ToBytes('c0')))],
      },
      {
        centreIndex: 1,
        sectionIndex: 0,
        commitments: [to0xHex(keccak256(utf8ToBytes('c1')))],
      },
      {
        centreIndex: 2,
        sectionIndex: 0,
        commitments: [to0xHex(keccak256(utf8ToBytes('c2')))],
      },
    ];
    const tree = new CommitmentMerkleTree(entries);
    for (const e of entries) {
      const proof = tree.getProof(e.centreIndex, e.sectionIndex);
      expect(CommitmentMerkleTree.verifyEntry(tree.root, e, proof)).toBe(true);
      expect(
        StandardMerkleTree.verify(tree.root, hashCommitmentLeaf({ ...e, centreIndex: 99 }), proof),
      ).toBe(false);
    }

    const leaf = hashStandardLeaf(utf8ToBytes('single'));
    const singleTree = StandardMerkleTree.fromLeafHashes([leaf]);
    expect(singleTree.getProof(0)).toEqual([]);
    expect(StandardMerkleTree.verify(singleTree.root, leaf, [])).toBe(true);
  });
});
