import { x25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { computeAddress } from 'ethers';
import {
  feldmanCombineBytes,
  feldmanSplitBytes,
  feldmanVerifyBytesShare,
  type FeldmanBytesShare,
} from './feldman.js';
import {
  bytesToHex,
  bytesToUtf8,
  concatBytes,
  constantTimeEqual,
  hexToBytes,
  hkdfSha256,
  sha256,
  to0xHex,
  utf8ToBytes,
} from './hash.js';
import { createKeystore, unlockKeystore, type KeystoreV1 } from './keystore.js';
import { randomBytes, zeroise } from './zeroise.js';
import type { Hex } from './threshold-elgamal.js';

/**
 * Centre Opening Committee — the on-site lock.
 *
 * Real-world rule: a paper is opened at the centre only in the presence of at least 3 of the 5
 * appointed officials, and one of them MUST be the Board Observer (appointed by the board, not by
 * the centre). Centre staff alone can never open a paper.
 *
 * Construction:
 *   centreSecretKey (X25519) = HKDF(observerSecret || staffSecret)
 *   observerSecret  → held whole by the Board Observer
 *   staffSecret     → Feldman-split 2-of-4 among Superintendent, Deputy and 2 senior invigilators
 *   ⇒ opening needs Observer + any 2 staff = 3 of 5, with the Observer mandatory.
 *
 * The centre's X25519 public key (registered on-chain) is what custodians encrypt unlock pieces to,
 * so the unlock pieces cannot even be read until the committee is physically present.
 * Each member also gets a secp256k1 signing key to sign the on-chain opening record.
 *
 * Setup trust note: the committee is created on the centre machine in the presence of the Observer;
 * the full key exists in RAM only during setup and is zeroised immediately after.
 */

export const COMMITTEE_SIZE = 5;
export const COMMITTEE_STAFF_COUNT = 4;
export const COMMITTEE_STAFF_THRESHOLD = 2;
export const COMMITTEE_OPENING_QUORUM = 3;

export type CommitteeRole =
  'board_observer' | 'centre_superintendent' | 'deputy_superintendent' | 'senior_invigilator';

export interface CommitteeMemberSpec {
  role: CommitteeRole;
  name: string;
}

export interface CommitteePublicMember {
  memberIndex: number;
  role: CommitteeRole;
  name: string;
  /** EVM address used to sign the opening record. */
  signerAddress: string;
}

/** Public, non-secret record — stored by the centre and anchored on-chain. */
export interface CommitteePublicRecord {
  version: 1;
  centrePublicKey: Hex;
  observerCommitment: Hex;
  staffCommitmentsByLimb: string[][];
  members: CommitteePublicMember[];
}

/** One member's secret credential. Never stored unencrypted: see `sealCommitteeCredential`. */
export interface CommitteeCredential {
  memberIndex: number;
  role: CommitteeRole;
  name: string;
  kind: 'observer' | 'staff';
  /** observer: 32-byte observerSecret; staff: serialized Feldman share. */
  secret: Uint8Array;
  signerPrivateKey: Uint8Array;
  signerAddress: string;
}

export interface CommitteeKeyFile {
  version: 1;
  memberIndex: number;
  role: CommitteeRole;
  name: string;
  signerAddress: string;
  keystore: KeystoreV1;
}

const CENTRE_KEY_INFO = utf8ToBytes('paperguard:v2:centre-committee-key:x25519');
const OBSERVER_COMMIT_DOMAIN = utf8ToBytes('paperguard:v2:observer-commitment');

function observerCommitment(observerSecret: Uint8Array): Hex {
  return to0xHex(sha256(concatBytes(OBSERVER_COMMIT_DOMAIN, observerSecret)));
}

function deriveCentreSecretKey(observerSecret: Uint8Array, staffSecret: Uint8Array): Uint8Array {
  const ikm = concatBytes(observerSecret, staffSecret);
  try {
    return hkdfSha256(ikm, undefined, CENTRE_KEY_INFO, 32);
  } finally {
    zeroise(ikm);
  }
}

function encodeStaffShare(share: FeldmanBytesShare): Uint8Array {
  return utf8ToBytes(
    JSON.stringify({
      index: share.index,
      byteLength: share.byteLength,
      limbValues: share.limbValues.map((v) => v.toString(16)),
    }),
  );
}

function decodeStaffShare(bytes: Uint8Array): FeldmanBytesShare {
  const parsed = JSON.parse(bytesToUtf8(bytes)) as {
    index: number;
    byteLength: number;
    limbValues: string[];
  };
  return {
    index: parsed.index,
    byteLength: parsed.byteLength,
    limbValues: parsed.limbValues.map((h) => BigInt(`0x${h}`)),
  };
}

function newSigner(): { signerPrivateKey: Uint8Array; signerAddress: string } {
  const signerPrivateKey = secp256k1.utils.randomPrivateKey();
  return { signerPrivateKey, signerAddress: computeAddress(to0xHex(signerPrivateKey)) };
}

/**
 * Creates a centre's Opening Committee: exactly 5 members, exactly one `board_observer`.
 */
export function createOpeningCommittee(members: readonly CommitteeMemberSpec[]): {
  publicRecord: CommitteePublicRecord;
  credentials: CommitteeCredential[];
} {
  if (members.length !== COMMITTEE_SIZE) {
    throw new Error(`Opening committee must have exactly ${COMMITTEE_SIZE} members`);
  }
  const observers = members.filter((m) => m.role === 'board_observer');
  if (observers.length !== 1) {
    throw new Error('Opening committee must have exactly one board_observer');
  }
  for (const m of members) {
    if (m.name.trim().length === 0) throw new Error('Committee member name is required');
  }

  const observerSecret = randomBytes(32);
  const staffSecret = randomBytes(32);
  const centreSecretKey = deriveCentreSecretKey(observerSecret, staffSecret);
  try {
    const centrePublicKey = to0xHex(x25519.getPublicKey(centreSecretKey));
    const staffSplit = feldmanSplitBytes(
      staffSecret,
      COMMITTEE_STAFF_COUNT,
      COMMITTEE_STAFF_THRESHOLD,
    );

    const credentials: CommitteeCredential[] = [];
    let staffCursor = 0;
    members.forEach((spec, i) => {
      const signer = newSigner();
      if (spec.role === 'board_observer') {
        credentials.push({
          memberIndex: i + 1,
          role: spec.role,
          name: spec.name,
          kind: 'observer',
          secret: observerSecret.slice(),
          ...signer,
        });
      } else {
        const share = staffSplit.shares[staffCursor++]!;
        credentials.push({
          memberIndex: i + 1,
          role: spec.role,
          name: spec.name,
          kind: 'staff',
          secret: encodeStaffShare(share),
          ...signer,
        });
        share.limbValues.fill(0n);
      }
    });

    return {
      publicRecord: {
        version: 1,
        centrePublicKey,
        observerCommitment: observerCommitment(observerSecret),
        staffCommitmentsByLimb: staffSplit.commitmentsByLimb.map((l) => [...l]),
        members: credentials.map((c) => ({
          memberIndex: c.memberIndex,
          role: c.role,
          name: c.name,
          signerAddress: c.signerAddress,
        })),
      },
      credentials,
    };
  } finally {
    zeroise(observerSecret, staffSecret, centreSecretKey);
  }
}

export interface CommitteeOpeningResult {
  /** X25519 secret key of the centre — caller MUST zeroise after use. */
  centreSecretKey: Uint8Array;
  /** Member indices whose credentials were verified and used. */
  openedBy: number[];
}

/**
 * Opens the centre key with the credentials presented on site.
 * Requires the Board Observer + at least 2 valid staff credentials (3 of 5).
 */
export function openWithCommittee(
  record: CommitteePublicRecord,
  presented: readonly CommitteeCredential[],
): CommitteeOpeningResult {
  const byIndex = new Map(record.members.map((m) => [m.memberIndex, m]));
  const seen = new Set<number>();
  let observerSecret: Uint8Array | null = null;
  const staffShares: FeldmanBytesShare[] = [];
  const openedBy: number[] = [];
  const rejected: string[] = [];

  for (const cred of presented) {
    const member = byIndex.get(cred.memberIndex);
    if (!member || member.role !== cred.role || member.signerAddress !== cred.signerAddress) {
      rejected.push(`member ${cred.memberIndex}: not on this centre's committee`);
      continue;
    }
    if (seen.has(cred.memberIndex)) continue;
    if (cred.kind === 'observer') {
      if (
        cred.secret.length === 32 &&
        constantTimeEqual(
          hexToBytes(observerCommitment(cred.secret)),
          hexToBytes(record.observerCommitment),
        )
      ) {
        observerSecret = cred.secret.slice();
        seen.add(cred.memberIndex);
        openedBy.push(cred.memberIndex);
      } else {
        rejected.push(`member ${cred.memberIndex}: observer credential does not match`);
      }
    } else {
      try {
        const share = decodeStaffShare(cred.secret);
        if (
          feldmanVerifyBytesShare(share, record.staffCommitmentsByLimb, COMMITTEE_STAFF_COUNT) &&
          !staffShares.some((s) => s.index === share.index)
        ) {
          staffShares.push(share);
          seen.add(cred.memberIndex);
          openedBy.push(cred.memberIndex);
        } else {
          rejected.push(`member ${cred.memberIndex}: staff share failed verification`);
        }
      } catch {
        rejected.push(`member ${cred.memberIndex}: malformed staff share`);
      }
    }
  }

  const detail = rejected.length > 0 ? ` (rejected: ${rejected.join('; ')})` : '';
  if (!observerSecret) {
    for (const s of staffShares) s.limbValues.fill(0n);
    throw new Error(`Board Observer must be present to open the paper${detail}`);
  }
  if (staffShares.length < COMMITTEE_STAFF_THRESHOLD) {
    zeroise(observerSecret);
    for (const s of staffShares) s.limbValues.fill(0n);
    throw new Error(
      `Opening needs ${COMMITTEE_OPENING_QUORUM} of ${COMMITTEE_SIZE} officials: Board Observer + ${COMMITTEE_STAFF_THRESHOLD} staff, got ${staffShares.length} staff${detail}`,
    );
  }

  const staffSecret = feldmanCombineBytes(
    staffShares,
    COMMITTEE_STAFF_THRESHOLD,
    COMMITTEE_STAFF_COUNT,
  );
  const centreSecretKey = deriveCentreSecretKey(observerSecret, staffSecret);
  zeroise(observerSecret, staffSecret);
  for (const s of staffShares) s.limbValues.fill(0n);

  if (
    !constantTimeEqual(x25519.getPublicKey(centreSecretKey), hexToBytes(record.centrePublicKey))
  ) {
    zeroise(centreSecretKey);
    throw new Error('Reconstructed centre key does not match the registered centre public key');
  }
  return { centreSecretKey, openedBy: openedBy.sort((a, b) => a - b) };
}

/** Encrypts one member's credential with that member's personal PIN (scrypt keystore). */
export async function sealCommitteeCredential(
  credential: CommitteeCredential,
  pin: string,
): Promise<CommitteeKeyFile> {
  if (pin.length < 6) throw new Error('PIN must be at least 6 characters');
  const payload = utf8ToBytes(
    JSON.stringify({
      memberIndex: credential.memberIndex,
      role: credential.role,
      name: credential.name,
      kind: credential.kind,
      secret: bytesToHex(credential.secret),
      signerPrivateKey: bytesToHex(credential.signerPrivateKey),
      signerAddress: credential.signerAddress,
    }),
  );
  try {
    const keystore = await createKeystore(payload, pin, { kdf: 'scrypt' });
    return {
      version: 1,
      memberIndex: credential.memberIndex,
      role: credential.role,
      name: credential.name,
      signerAddress: credential.signerAddress,
      keystore,
    };
  } finally {
    zeroise(payload);
  }
}

/** Unlocks a member's key file with their PIN. Throws on a wrong PIN. */
export async function unsealCommitteeCredential(
  file: CommitteeKeyFile,
  pin: string,
): Promise<CommitteeCredential> {
  const payload = await unlockKeystore(file.keystore, pin);
  try {
    const parsed = JSON.parse(bytesToUtf8(payload)) as {
      memberIndex: number;
      role: CommitteeRole;
      name: string;
      kind: 'observer' | 'staff';
      secret: string;
      signerPrivateKey: string;
      signerAddress: string;
    };
    return {
      memberIndex: parsed.memberIndex,
      role: parsed.role,
      name: parsed.name,
      kind: parsed.kind,
      secret: hexToBytes(parsed.secret),
      signerPrivateKey: hexToBytes(parsed.signerPrivateKey),
      signerAddress: parsed.signerAddress,
    };
  } finally {
    zeroise(payload);
  }
}

/** Zeroises a credential's secrets after use. */
export function zeroiseCredential(credential: CommitteeCredential): void {
  zeroise(credential.secret, credential.signerPrivateKey);
}
