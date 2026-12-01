import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  BN254_FR_ORDER,
  StandardMerkleTree,
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  constantTimeEqual,
  eciesDecrypt,
  eciesEncrypt,
  feldmanCombineBytes,
  feldmanCombineScalars,
  feldmanSplitBytes,
  feldmanSplitScalar,
  feldmanVerifyBytesShare,
  feldmanVerifyShare,
  generateX25519Keypair,
  hashStandardLeaf,
} from '../index.js';

describe('packages/crypto fast-check properties', () => {
  it('AES-256-GCM decrypts arbitrary plaintexts and AAD', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.uint8Array({ minLength: 0, maxLength: 512 }),
        fc.uint8Array({ minLength: 0, maxLength: 128 }),
        (key, plaintext, aad) => {
          const enc = aes256GcmEncrypt(key, plaintext, aad);
          const dec = aes256GcmDecrypt(key, enc, aad);
          expect(constantTimeEqual(dec, plaintext)).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('ECIES decrypts arbitrary plaintexts and AAD', () => {
    const kp = generateX25519Keypair();
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 0, maxLength: 256 }),
        fc.uint8Array({ minLength: 0, maxLength: 64 }),
        (plaintext, aad) => {
          const env = eciesEncrypt(kp.publicKey, plaintext, aad);
          const dec = eciesDecrypt(kp.secretKey, env, aad);
          expect(constantTimeEqual(dec, plaintext)).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });

  it(
    'Feldman VSS reconstructs arbitrary BN254 scalars and 32-byte keys from any t-subset',
    { timeout: 30_000 },
    () => {
      fc.assert(
        fc.property(
          fc.bigInt({ min: 0n, max: BN254_FR_ORDER - 1n }),
          fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 3, maxLength: 5 }),
          (secret, subsetIndices) => {
            const split = feldmanSplitScalar(secret, 5, 3);
            const chosen = subsetIndices.map((idx) => split.shares[idx]!);
            for (const s of chosen) {
              expect(feldmanVerifyShare(s, split.commitments, 5)).toBe(true);
            }
            expect(feldmanCombineScalars(chosen, 3, 5)).toBe(secret);
          },
        ),
        { numRuns: 25 },
      );

      fc.assert(
        fc.property(
          fc.uint8Array({ minLength: 32, maxLength: 32 }),
          fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 3, maxLength: 5 }),
          (aesKey, subsetIndices) => {
            const split = feldmanSplitBytes(aesKey, 5, 3);
            const chosen = subsetIndices.map((idx) => split.shares[idx]!);
            for (const s of chosen) {
              expect(feldmanVerifyBytesShare(s, split.commitmentsByLimb, 5)).toBe(true);
            }
            const recovered = feldmanCombineBytes(chosen, 3, 5);
            expect(constantTimeEqual(recovered, aesKey)).toBe(true);
          },
        ),
        { numRuns: 20 },
      );
    },
  );

  it('StandardMerkleTree verifies all leaves for arbitrary non-empty sets', () => {
    fc.assert(
      fc.property(
        fc.array(fc.uint8Array({ minLength: 1, maxLength: 64 }), { minLength: 1, maxLength: 20 }),
        (leaves) => {
          const tree = StandardMerkleTree.fromEncodedLeaves(leaves);
          for (let i = 0; i < leaves.length; i++) {
            const proof = tree.getProof(i);
            const ok = StandardMerkleTree.verify(tree.root, hashStandardLeaf(leaves[i]!), proof);
            expect(ok).toBe(true);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
