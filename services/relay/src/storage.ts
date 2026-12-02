import fs from 'node:fs';
import path from 'node:path';
import { sha256, to0xHex } from '@paperguard/crypto';

export const RELAY_MESSAGE_KINDS = [
  'board_to_custodian',
  'custodian_to_centre',
  // v2: key-ceremony private shares between custodians
  'dkg_share',
  // v2: custodian unlock pieces to a centre's Opening Committee key
  'v2_unlock',
  // v2: leaked-paper evidence encrypted to the auditors
  'leak_evidence',
] as const;
export type RelayMessageKind = (typeof RELAY_MESSAGE_KINDS)[number];

export interface RelayMessage {
  id: string;
  recipientPubKeyHex: string;
  senderPubKeyHex: string;
  examId: string;
  centreIndex: number;
  sectionIndex: number;
  kind: RelayMessageKind;
  envelope: {
    ephemeralPublicKey: string;
    nonce: string;
    ciphertext: string;
    tag: string;
  };
  deliveryHash: string;
  createdAt: string;
}

interface RelayDbState {
  blobs: Record<string, { hash: string; ciphertextB64: string; createdAt: string }>;
  mailboxes: Record<string, RelayMessage[]>;
  /** v2: examId -> blob hashes of published sealed-bundle manifests (verified by recipients against the chain). */
  manifests?: Record<string, string[]>;
}

/**
 * Isolated disk storage for the untrusted ciphertext relay.
 * Stores opaque ciphertext blobs by SHA-256 hash and per-recipient encrypted mailboxes only.
 */
export class RelayStorage {
  private readonly statePath: string;
  private state: RelayDbState;

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.statePath = path.join(dataDir, 'relay-store.json');
    if (fs.existsSync(this.statePath)) {
      this.state = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as RelayDbState;
    } else {
      this.state = { blobs: {}, mailboxes: {} };
      this.flush();
    }
  }

  private flush(): void {
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  public putBlob(ciphertextB64: string, expectedHash?: string): string {
    const raw = new Uint8Array(Buffer.from(ciphertextB64, 'base64'));
    const computedHash = to0xHex(sha256(raw));
    if (expectedHash && expectedHash.toLowerCase() !== computedHash.toLowerCase()) {
      throw new Error(`Blob hash mismatch: expected ${expectedHash}, computed ${computedHash}`);
    }
    this.state.blobs[computedHash] = {
      hash: computedHash,
      ciphertextB64,
      createdAt: new Date().toISOString(),
    };
    this.flush();
    return computedHash;
  }

  public getBlob(hash: string): { hash: string; ciphertextB64: string; createdAt: string } | null {
    return this.state.blobs[hash] ?? null;
  }

  public postMessage(msg: Omit<RelayMessage, 'id' | 'createdAt'>): RelayMessage {
    const key = msg.recipientPubKeyHex.toLowerCase();
    const list = this.state.mailboxes[key] ?? [];
    const entry: RelayMessage = {
      ...msg,
      recipientPubKeyHex: key,
      id: `${msg.examId}:${msg.kind}:${msg.centreIndex}:${msg.sectionIndex}:${list.length + 1}`,
      createdAt: new Date().toISOString(),
    };
    list.push(entry);
    this.state.mailboxes[key] = list;
    this.flush();
    return entry;
  }

  public getMailbox(
    recipientPubKeyHex: string,
    filter?: { examId?: string; kind?: RelayMessage['kind'] },
  ): RelayMessage[] {
    const list = this.state.mailboxes[recipientPubKeyHex.toLowerCase()] ?? [];
    return list.filter((m) => {
      if (filter?.examId && m.examId !== filter.examId) return false;
      if (filter?.kind && m.kind !== filter.kind) return false;
      return true;
    });
  }

  /** Records that blob `hash` is a manifest for `examId`. The relay cannot vouch for it: clients verify on-chain. */
  public addManifest(examId: string, hash: string): string[] {
    if (!this.state.blobs[hash]) throw new Error(`Unknown blob ${hash}`);
    const all = this.state.manifests ?? {};
    const list = all[examId] ?? [];
    if (!list.includes(hash)) list.push(hash);
    all[examId] = list;
    this.state.manifests = all;
    this.flush();
    return list;
  }

  public getManifests(examId: string): string[] {
    return this.state.manifests?.[examId] ?? [];
  }

  public getStats(): { blobCount: number; messageCount: number } {
    const blobCount = Object.keys(this.state.blobs).length;
    const messageCount = Object.values(this.state.mailboxes).reduce((a, b) => a + b.length, 0);
    return { blobCount, messageCount };
  }
}
