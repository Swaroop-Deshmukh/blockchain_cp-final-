import { expect } from 'chai';
import { ethers } from 'hardhat';
import type { MerkleVerifier } from '../typechain-types';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  encodeCommitmentLeaf,
  hashCommitmentLeaf,
  hashStandardLeaf,
  keccak256,
  to0xHex,
  utf8ToBytes,
} from '@paperguard/crypto';

describe('MerkleVerifier (JS <-> OpenZeppelin MerkleProof)', function () {
  it('verifies JS StandardMerkleTree proofs on-chain via OpenZeppelin MerkleProof for even and odd leaf counts', async function () {
    const Factory = await ethers.getContractFactory('MerkleVerifier');
    const verifier = (await Factory.deploy()) as unknown as MerkleVerifier;

    for (const count of [1, 2, 3, 5, 6, 9]) {
      const encodedLeaves = Array.from({ length: count }, (_, i) =>
        utf8ToBytes(`paperguard:leaf:${count}:${i}`),
      );
      const tree = StandardMerkleTree.fromEncodedLeaves(encodedLeaves);

      for (let i = 0; i < count; i++) {
        const proof = tree.getProof(i);
        const leafHash = hashStandardLeaf(encodedLeaves[i]!);
        expect(await verifier.verifyLeaf(proof, tree.root, leafHash)).to.equal(true);

        // Tampered leaf must fail
        const badLeaf = to0xHex(keccak256(utf8ToBytes(`tampered:${i}`)));
        expect(await verifier.verifyLeaf(proof, tree.root, badLeaf)).to.equal(false);
      }
    }
  });

  it('verifies JS CommitmentMerkleTree proofs on-chain for (centre, section) commitments', async function () {
    const Factory = await ethers.getContractFactory('MerkleVerifier');
    const verifier = (await Factory.deploy()) as unknown as MerkleVerifier;

    const entries = [
      {
        centreIndex: 0,
        sectionIndex: 0,
        commitments: [
          to0xHex(keccak256(utf8ToBytes('c0-s0-k0'))),
          to0xHex(keccak256(utf8ToBytes('c0-s0-k1'))),
          to0xHex(keccak256(utf8ToBytes('c0-s0-k2'))),
        ],
      },
      {
        centreIndex: 0,
        sectionIndex: 1,
        commitments: [
          to0xHex(keccak256(utf8ToBytes('c0-s1-k0'))),
          to0xHex(keccak256(utf8ToBytes('c0-s1-k1'))),
          to0xHex(keccak256(utf8ToBytes('c0-s1-k2'))),
        ],
      },
      {
        centreIndex: 1,
        sectionIndex: 0,
        commitments: [
          to0xHex(keccak256(utf8ToBytes('c1-s0-k0'))),
          to0xHex(keccak256(utf8ToBytes('c1-s0-k1'))),
          to0xHex(keccak256(utf8ToBytes('c1-s0-k2'))),
        ],
      },
      {
        centreIndex: 2,
        sectionIndex: 0,
        commitments: [
          to0xHex(keccak256(utf8ToBytes('c2-s0-k0'))),
          to0xHex(keccak256(utf8ToBytes('c2-s0-k1'))),
          to0xHex(keccak256(utf8ToBytes('c2-s0-k2'))),
        ],
      },
      {
        centreIndex: 2,
        sectionIndex: 1,
        commitments: [
          to0xHex(keccak256(utf8ToBytes('c2-s1-k0'))),
          to0xHex(keccak256(utf8ToBytes('c2-s1-k1'))),
          to0xHex(keccak256(utf8ToBytes('c2-s1-k2'))),
        ],
      },
    ];

    const tree = new CommitmentMerkleTree(entries);

    for (const entry of entries) {
      const proof = tree.getProof(entry.centreIndex, entry.sectionIndex);
      expect(
        await verifier.verifyCommitmentLeaf(
          proof,
          tree.root,
          entry.centreIndex,
          entry.sectionIndex,
          entry.commitments,
        ),
      ).to.equal(true);

      // Verify leaf encoding matches JS helper
      expect(hashCommitmentLeaf(entry)).to.equal(hashStandardLeaf(encodeCommitmentLeaf(entry)));

      // Wrong centreIndex must fail
      expect(
        await verifier.verifyCommitmentLeaf(
          proof,
          tree.root,
          entry.centreIndex + 10,
          entry.sectionIndex,
          entry.commitments,
        ),
      ).to.equal(false);
    }
  });
});
