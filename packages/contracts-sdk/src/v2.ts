import {
  AbiCoder,
  keccak256,
  toUtf8Bytes,
  type TypedDataDomain,
  type TypedDataField,
} from 'ethers';

/**
 * PaperGuard v2 shared protocol formats. Board, custodians, centres, forensics and the API all
 * import these so every signed message and every Merkle leaf is encoded identically.
 */

const coder = AbiCoder.defaultAbiCoder();

export const LIFECYCLE = {
  Draft: 0,
  Locked: 1,
  WindowOpen: 2,
  Released: 3,
  Running: 4,
  Closed: 5,
  Aborted: 6,
  Audited: 7,
} as const;

export const REPORT_STATE = [
  'None',
  'Committed',
  'Revealed',
  'Attested',
  'Challenged',
  'Finalized',
  'Rejected',
  'Duplicate',
] as const;
export const REPORT_PHASE = ['None', 'PreRelease', 'PreStart', 'DuringExam'] as const;

// ───────────── BN254 point encoding (64-byte hex <-> [x, y]) ─────────────

export function pointToPair(hex: string): [bigint, bigint] {
  const b = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (b.length !== 128) throw new Error(`Expected 64-byte point, got ${b.length / 2} bytes`);
  return [BigInt(`0x${b.slice(0, 64)}`), BigInt(`0x${b.slice(64, 128)}`)];
}

export function pairToHex(p: readonly [bigint, bigint] | readonly bigint[]): `0x${string}` {
  return `0x${p[0]!.toString(16).padStart(64, '0')}${p[1]!.toString(16).padStart(64, '0')}`;
}

// ───────────── EIP-712 domains & types ─────────────

export function v2Domain(
  name: 'PaperGuardUnlockPiece' | 'PaperGuardCentreOpening' | 'PaperGuardLeakBounty',
  chainId: number | bigint,
  verifyingContract: string,
): TypedDataDomain {
  return { name, version: '1', chainId, verifyingContract };
}

export const UNLOCK_PIECE_TYPES: Record<string, TypedDataField[]> = {
  UnlockPiece: [
    { name: 'examId', type: 'uint256' },
    { name: 'centreIndex', type: 'uint16' },
    { name: 'sectionIndex', type: 'uint8' },
    { name: 'ux', type: 'uint256' },
    { name: 'uy', type: 'uint256' },
    { name: 'dx', type: 'uint256' },
    { name: 'dy', type: 'uint256' },
    { name: 'c', type: 'uint256' },
    { name: 'z', type: 'uint256' },
  ],
};

export const PAPER_OPENING_TYPES: Record<string, TypedDataField[]> = {
  PaperOpening: [
    { name: 'examId', type: 'uint256' },
    { name: 'centreIndex', type: 'uint16' },
    { name: 'round', type: 'uint64' },
    { name: 'openedAt', type: 'uint64' },
    { name: 'committeeVersion', type: 'uint32' },
  ],
};

export const LEAK_REVEAL_TYPES: Record<string, TypedDataField[]> = {
  Reveal: [
    { name: 'reportId', type: 'uint256' },
    { name: 'leakDigest', type: 'bytes32' },
    { name: 'evidenceHash', type: 'bytes32' },
  ],
};
export const TRACE_CLAIM_TYPES: Record<string, TypedDataField[]> = {
  TraceClaim: [
    { name: 'reportId', type: 'uint256' },
    { name: 'centreIndex', type: 'uint16' },
    { name: 'seatHash', type: 'bytes32' },
    { name: 'codewordDigest', type: 'bytes32' },
    { name: 'scoreMilli', type: 'uint32' },
  ],
};
export const REJECTION_TYPES: Record<string, TypedDataField[]> = {
  Rejection: [
    { name: 'reportId', type: 'uint256' },
    { name: 'fake', type: 'bool' },
  ],
};
export const RULING_TYPES: Record<string, TypedDataField[]> = {
  Ruling: [
    { name: 'reportId', type: 'uint256' },
    { name: 'upheld', type: 'bool' },
  ],
};
export const CLAIM_TYPES: Record<string, TypedDataField[]> = {
  Claim: [
    { name: 'reportId', type: 'uint256' },
    { name: 'payTo', type: 'address' },
  ],
};

export interface UnlockPieceStruct {
  examId: bigint;
  centreIndex: number;
  sectionIndex: number;
  u: [bigint, bigint];
  d: [bigint, bigint];
  c: bigint;
  z: bigint;
}

export function unlockPieceStruct(args: {
  examId: string | bigint;
  centreIndex: number;
  sectionIndex: number;
  U: string;
  D: string;
  proof: { c: string; z: string };
}): UnlockPieceStruct {
  return {
    examId: BigInt(args.examId),
    centreIndex: args.centreIndex,
    sectionIndex: args.sectionIndex,
    u: pointToPair(args.U),
    d: pointToPair(args.D),
    c: BigInt(args.proof.c),
    z: BigInt(args.proof.z),
  };
}

export function unlockPieceMessage(p: UnlockPieceStruct): Record<string, unknown> {
  return {
    examId: p.examId,
    centreIndex: p.centreIndex,
    sectionIndex: p.sectionIndex,
    ux: p.u[0],
    uy: p.u[1],
    dx: p.d[0],
    dy: p.d[1],
    c: p.c,
    z: p.z,
  };
}

// ───────────── seat leaf (v2 codeword root) ─────────────

/** Seat IDs never go on-chain; only this hash does. */
export function seatHashV2(
  examId: string | bigint,
  seatId: string,
  codewordDigest: string,
): `0x${string}` {
  return keccak256(
    coder.encode(['uint256', 'string', 'bytes32'], [BigInt(examId), seatId, codewordDigest]),
  ) as `0x${string}`;
}

/** abi.encode(examId, centreIndex, seatHash, codewordDigest) — hashed twice by StandardMerkleTree. */
export function encodeSeatLeafV2(
  examId: string | bigint,
  centreIndex: number,
  seatHash: string,
  codewordDigest: string,
): Uint8Array {
  const hex = coder.encode(
    ['uint256', 'uint16', 'bytes32', 'bytes32'],
    [BigInt(examId), centreIndex, seatHash, codewordDigest],
  );
  return Uint8Array.from(Buffer.from(hex.slice(2), 'hex'));
}

/** keccak256(abi.encode(examId, leakDigest, salt, reporter)) — matches LeakBounty.revealLeak. */
export function leakCommitment(
  examId: string | bigint,
  leakDigest: string,
  salt: string,
  reporter: string,
): `0x${string}` {
  return keccak256(
    coder.encode(
      ['uint256', 'bytes32', 'bytes32', 'address'],
      [BigInt(examId), leakDigest, salt, reporter],
    ),
  ) as `0x${string}`;
}

// ───────────── sealed bundle manifest (board → custodians & centres, via relay) ─────────────

export interface V2TimelockCiphertext {
  round: number;
  U: string;
  V: string;
  W: string;
}

export interface V2SealedEntry {
  centreIndex: number;
  sectionIndex: number;
  /** Threshold-ElGamal ephemeral point and masked officials' secret. */
  U: string;
  V: string;
  /** Relay blob holding the AES-256-GCM sealed variant. */
  blobHash: string;
  variantLeafHash: string;
  variantProof: string[];
  /** Hashes committed in commitmentMerkleRoot for this (centre, section). */
  commitments: string[];
  commitmentProof: string[];
}

export interface V2ExamManifest {
  version: 2;
  examId: string;
  dkgEpoch: string;
  beaconId: string;
  timelock: V2TimelockCiphertext;
  sectionCount: number;
  centreCount: number;
  entries: V2SealedEntry[];
}

/** The 4 hashes the board commits per (centre, section): U, V, time-lock ciphertext, sealed blob. */
export function v2EntryCommitments(
  entry: Pick<V2SealedEntry, 'U' | 'V' | 'blobHash'>,
  timelock: V2TimelockCiphertext,
): `0x${string}`[] {
  return [
    keccak256(entry.U) as `0x${string}`,
    keccak256(entry.V) as `0x${string}`,
    keccak256(toUtf8Bytes(JSON.stringify(timelock))) as `0x${string}`,
    (entry.blobHash.startsWith('0x') ? entry.blobHash : `0x${entry.blobHash}`) as `0x${string}`,
  ];
}

// ───────────── unlock pieces (custodian → centre committee key, via relay) ─────────────

export interface V2UnlockPiece {
  sectionIndex: number;
  /** DKG index of the custodian (1..5). */
  index: number;
  D: string;
  proof: { c: string; z: string };
  /** EIP-712 UnlockPiece signature by the custodian's EVM key. */
  signature: string;
}

export interface V2UnlockBundle {
  version: 2;
  examId: string;
  centreIndex: number;
  custodian: string;
  custodianIndex: number;
  pieces: V2UnlockPiece[];
}

// ───────────── AAD / context strings ─────────────

export const v2PaperAad = (examId: string, centreIndex: number, sectionIndex: number) =>
  `paperguard:paper:v2:${examId}:${centreIndex}:${sectionIndex}`;

export const v2UnlockAad = (examId: string, centreIndex: number, custodianIndex: number) =>
  `paperguard:v2:unlock:${examId}:${centreIndex}:${custodianIndex}`;

export const v2DkgShareAad = (epoch: string, dealer: number, recipient: number) =>
  `paperguard:v2:dkg-share:${epoch}:${dealer}:${recipient}`;

export const v2EvidenceAad = (examId: string) => `paperguard:v2:leak-evidence:${examId}`;

// ───────────── manifest verification against the chain (relay is untrusted) ─────────────

function hashPair(a: string, b: string): string {
  const [x, y] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return keccak256(`0x${x.slice(2)}${y.slice(2)}`);
}

/** OpenZeppelin MerkleProof-compatible check of one v2 commitment leaf. */
export function verifyV2EntryAgainstRoot(
  commitmentMerkleRoot: string,
  entry: V2SealedEntry,
  timelock: V2TimelockCiphertext,
): boolean {
  const expected = v2EntryCommitments(entry, timelock);
  if (
    expected.length !== entry.commitments.length ||
    expected.some((h, i) => h.toLowerCase() !== entry.commitments[i]!.toLowerCase())
  ) {
    return false;
  }
  const encoded = coder.encode(
    ['uint256', 'uint256', 'bytes32[]'],
    [entry.centreIndex, entry.sectionIndex, expected],
  );
  let node = keccak256(keccak256(encoded));
  for (const sibling of entry.commitmentProof) node = hashPair(node, sibling);
  return node.toLowerCase() === commitmentMerkleRoot.toLowerCase();
}

/**
 * Fetches the exam's sealed-bundle manifest(s) from the relay and returns the first one whose every
 * entry verifies against the on-chain commitmentMerkleRoot. Fake manifests are ignored.
 */
export async function fetchVerifiedManifest(
  relayUrl: string,
  examId: string,
  commitmentMerkleRoot: string,
): Promise<V2ExamManifest> {
  const listRes = await fetch(`${relayUrl}/exams/${encodeURIComponent(examId)}/manifests`);
  if (!listRes.ok) throw new Error(`Relay manifest list failed: ${listRes.status}`);
  const { manifests } = (await listRes.json()) as { manifests: string[] };
  for (const hash of manifests) {
    const blobRes = await fetch(`${relayUrl}/blobs/${hash}`);
    if (!blobRes.ok) continue;
    const { ciphertextB64 } = (await blobRes.json()) as { ciphertextB64: string };
    try {
      const manifest = JSON.parse(
        Buffer.from(ciphertextB64, 'base64').toString('utf8'),
      ) as V2ExamManifest;
      if (manifest.version !== 2 || manifest.examId !== examId || manifest.entries.length === 0)
        continue;
      if (
        manifest.entries.every((e) =>
          verifyV2EntryAgainstRoot(commitmentMerkleRoot, e, manifest.timelock),
        )
      ) {
        return manifest;
      }
    } catch {
      // ignore malformed manifests published by anyone
    }
  }
  throw new Error(`No manifest for exam ${examId} verifies against the on-chain commitment root`);
}
