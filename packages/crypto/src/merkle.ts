import { AbiCoder } from 'ethers';
import { concatBytes, hexToBytes, keccak256, to0xHex } from './hash.js';

const abiCoder = AbiCoder.defaultAbiCoder();

export type Hex32 = `0x${string}`;

export interface CommitmentLeafInput {
  centreIndex: number;
  sectionIndex: number;
  commitments: Hex32[];
}

function normalizeBytes32(hex: string): Uint8Array {
  const bytes = hexToBytes(hex);
  if (bytes.length !== 32) {
    throw new RangeError(`Expected 32-byte hex value, got ${bytes.length} bytes`);
  }
  return bytes;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return a.length - b.length;
}

/**
 * OpenZeppelin MerkleProof-compatible sorted commutative pair hash:
 * keccak256(min(a, b) || max(a, b))
 */
export function commutativeKeccak256(a: Hex32, b: Hex32): Hex32 {
  const ba = normalizeBytes32(a);
  const bb = normalizeBytes32(b);
  const combined = compareBytes(ba, bb) <= 0 ? concatBytes(ba, bb) : concatBytes(bb, ba);
  return to0xHex(keccak256(combined));
}

/**
 * StandardMerkleTree leaf hash (double keccak256 to match OpenZeppelin StandardMerkleTree).
 */
export function hashStandardLeaf(encodedLeaf: Uint8Array): Hex32 {
  return to0xHex(keccak256(keccak256(encodedLeaf)));
}

/**
 * OpenZeppelin MerkleProof-compatible Merkle tree with double-hashed leaves
 * and sorted-pair internal nodes.
 */
export class StandardMerkleTree {
  public readonly root: Hex32;
  private readonly layers: Hex32[][];

  private constructor(leaves: Hex32[]) {
    if (leaves.length === 0) {
      throw new Error('Cannot build Merkle tree with zero leaves');
    }

    const layers: Hex32[][] = [leaves.slice()];
    while ((layers[layers.length - 1]?.length ?? 0) > 1) {
      const current = layers[layers.length - 1]!;
      const next: Hex32[] = [];
      for (let i = 0; i < current.length; i += 2) {
        const left = current[i]!;
        const right = current[i + 1];
        if (right !== undefined) {
          next.push(commutativeKeccak256(left, right));
        } else {
          // Promote odd node cleanly, matching OpenZeppelin MerkleProof.processProof
          next.push(left);
        }
      }
      layers.push(next);
    }

    this.layers = layers;
    this.root = layers[layers.length - 1]![0]!;
  }

  public static fromEncodedLeaves(encodedLeaves: Uint8Array[]): StandardMerkleTree {
    return new StandardMerkleTree(encodedLeaves.map(hashStandardLeaf));
  }

  public static fromLeafHashes(leafHashes: Hex32[]): StandardMerkleTree {
    for (const h of leafHashes) {
      normalizeBytes32(h);
    }
    return new StandardMerkleTree(leafHashes);
  }

  public get leafCount(): number {
    return this.layers[0]!.length;
  }

  public getLeafHash(index: number): Hex32 {
    const leaf = this.layers[0]![index];
    if (!leaf) {
      throw new RangeError(`Leaf index ${index} out of bounds`);
    }
    return leaf;
  }

  public getProof(index: number): Hex32[] {
    if (!Number.isInteger(index) || index < 0 || index >= this.leafCount) {
      throw new RangeError(`Leaf index ${index} out of bounds [0, ${this.leafCount})`);
    }
    const proof: Hex32[] = [];
    let idx = index;
    for (let level = 0; level < this.layers.length - 1; level++) {
      const layer = this.layers[level]!;
      const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      const sibling = layer[siblingIdx];
      if (sibling !== undefined) {
        proof.push(sibling);
      }
      idx = Math.floor(idx / 2);
    }
    return proof;
  }

  public static verify(root: Hex32, leafHash: Hex32, proof: readonly Hex32[]): boolean {
    let computed = to0xHex(normalizeBytes32(leafHash));
    for (const sibling of proof) {
      computed = commutativeKeccak256(computed, sibling);
    }
    return computed.toLowerCase() === to0xHex(normalizeBytes32(root)).toLowerCase();
  }
}

/**
 * Encodes a per-(centre, section) Feldman commitment leaf canonically for Solidity abi.decode / keccak256.
 */
export function encodeCommitmentLeaf(entry: CommitmentLeafInput): Uint8Array {
  if (!Number.isInteger(entry.centreIndex) || entry.centreIndex < 0) {
    throw new RangeError(`Invalid centreIndex: ${entry.centreIndex}`);
  }
  if (!Number.isInteger(entry.sectionIndex) || entry.sectionIndex < 0) {
    throw new RangeError(`Invalid sectionIndex: ${entry.sectionIndex}`);
  }
  if (entry.commitments.length === 0) {
    throw new Error('Commitment leaf must contain at least one commitment');
  }
  const encodedHex = abiCoder.encode(
    ['uint256', 'uint256', 'bytes32[]'],
    [entry.centreIndex, entry.sectionIndex, entry.commitments],
  );
  return hexToBytes(encodedHex);
}

export function hashCommitmentLeaf(entry: CommitmentLeafInput): Hex32 {
  return hashStandardLeaf(encodeCommitmentLeaf(entry));
}

/**
 * Merkle tree over per-(centre, section) Feldman share commitments.
 */
export class CommitmentMerkleTree {
  public readonly root: Hex32;
  private readonly tree: StandardMerkleTree;
  private readonly indexByKey: Map<string, number>;

  constructor(public readonly entries: CommitmentLeafInput[]) {
    if (entries.length === 0) {
      throw new Error('CommitmentMerkleTree requires at least one entry');
    }
    this.indexByKey = new Map();
    const encodedLeaves: Uint8Array[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const key = `${entry.centreIndex}:${entry.sectionIndex}`;
      if (this.indexByKey.has(key)) {
        throw new Error(`Duplicate (centreIndex, sectionIndex) entry: ${key}`);
      }
      this.indexByKey.set(key, i);
      encodedLeaves.push(encodeCommitmentLeaf(entry));
    }
    this.tree = StandardMerkleTree.fromEncodedLeaves(encodedLeaves);
    this.root = this.tree.root;
  }

  public getProof(centreIndex: number, sectionIndex: number): Hex32[] {
    const idx = this.indexByKey.get(`${centreIndex}:${sectionIndex}`);
    if (idx === undefined) {
      throw new Error(`No commitment entry for (${centreIndex}, ${sectionIndex})`);
    }
    return this.tree.getProof(idx);
  }

  public static verifyEntry(
    root: Hex32,
    entry: CommitmentLeafInput,
    proof: readonly Hex32[],
  ): boolean {
    return StandardMerkleTree.verify(root, hashCommitmentLeaf(entry), proof);
  }
}
