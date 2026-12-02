import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Wallet, verifyTypedData, type JsonRpcProvider, type NonceManager } from 'ethers';
import { z } from 'zod';
import {
  PAPER_OPENING_TYPES,
  UNLOCK_PIECE_TYPES,
  connectProtocol,
  decodeContractError,
  fetchVerifiedManifest,
  pairToHex,
  requireV2,
  unlockPieceMessage,
  unlockPieceStruct,
  v2Domain,
  v2PaperAad,
  v2UnlockAad,
  type ProtocolAddresses,
  type V2ExamManifest,
  type V2UnlockBundle,
  type V2UnlockPiece,
} from '@paperguard/contracts-sdk';
import {
  StandardMerkleTree,
  aes256GcmDecrypt,
  beaconRoundTime,
  beaconVerifyRound,
  bytesToUtf8,
  combinePartialDecryptions,
  createOpeningCommittee,
  deriveDoubleLockPaperKey,
  deserializeAesGcm,
  deserializeEciesFromRelay,
  doubleLockContext,
  eciesDecrypt,
  hashStandardLeaf,
  keccak256,
  openWithCommittee,
  sealCommitteeCredential,
  sha256,
  timelockDecrypt,
  to0xHex,
  unsealCommitteeCredential,
  utf8ToBytes,
  verifyPartialDecryption,
  zeroise,
  zeroiseCredential,
  type CommitteeCredential,
  type CommitteeKeyFile,
  type CommitteeMemberSpec,
  type CommitteePublicRecord,
  type PartialDecryption,
  type SerializedAesGcm,
  type ThresholdCiphertext,
  type TimelockCiphertext,
} from '@paperguard/crypto';

/**
 * Centre v2: the on-site lock.
 *
 *  1. Committee formation (T−30 days): 5 officials, each sets a PIN and takes away a PIN-sealed key
 *     file. The node keeps ONLY the public record; key files are returned, never stored.
 *  2. Sync (any time before 09:00, whenever online): manifest, sealed ciphertexts and the custodians'
 *     encrypted unlock pieces are cached locally; every piece's hash is checked against the chain.
 *     Everything cached is ciphertext or public.
 *  3. Time key (09:00): accepted from any source; verified against the beacon public key.
 *  4. Opening: Board Observer + 2 staff present their key files → centre key rebuilt in RAM →
 *     pieces decrypted & proof-checked → both locks opened → paper in RAM → keys wiped. Works offline.
 *  5. Opening record: signed by the members who opened; anchored on CentreOpening when online.
 */

export interface DecryptedPackageLike {
  examId: string;
  centreIndex: number;
  centreId: string;
  sectionIndex: number;
  section: unknown;
  seatMarks?: unknown[];
}

export interface CentreV2Context {
  centreIndex: number;
  dataDir: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
  provider: JsonRpcProvider;
  inMemoryPapers: Map<string, Map<number, DecryptedPackageLike>>;
  markAssembled: (examId: string, sections: number, rejected: number) => void;
  withSigner: <T>(fn: (signer: NonceManager) => Promise<T>) => Promise<T>;
}

interface CachedPiece {
  custodian: string;
  custodianIndex: number;
  envelope: Parameters<typeof deserializeEciesFromRelay>[0];
  deliveryHash: string;
  verifiedOnChain: boolean;
}

interface ExamCache {
  examId: string;
  manifest: V2ExamManifest;
  variantMerkleRoot: string;
  releaseTime: number;
  timelockRound: number;
  committeeVersion: number;
  beacon: { publicKey: string; genesisTime: number; period: number };
  verificationKeys: Record<string, string>;
  participants: Record<string, string>;
  pieces: CachedPiece[];
  syncedAt: string;
}

interface OpeningRecordFile {
  examId: string;
  centreIndex: number;
  round: number;
  openedAt: number;
  committeeVersion: number;
  openedBy: number[];
  signatures: string[];
  recordedTxHash?: string;
  submitError?: string;
}

interface DisputeFile {
  examId: string;
  custodian: string;
  piece: ReturnType<typeof unlockPieceStruct>;
  signature: string;
  submittedTxHash?: string;
  error?: string;
}

const bigintJson = (_k: string, v: unknown) => (typeof v === 'bigint' ? `0x${v.toString(16)}` : v);

export function createCentreV2(ctx: CentreV2Context) {
  const root = path.join(ctx.dataDir, 'v2');
  fs.mkdirSync(root, { recursive: true });
  const committeePath = path.join(root, 'committee.public.json');
  const examDir = (examId: string) => {
    const d = path.join(root, 'exams', examId);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const readJson = <T>(file: string): T | null =>
    fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as T) : null;
  const writeJson = (file: string, v: unknown) =>
    fs.writeFileSync(file, JSON.stringify(v, bigintJson, 2));

  const loadCommittee = () => readJson<CommitteePublicRecord>(committeePath);
  const loadCache = (examId: string) =>
    readJson<ExamCache>(path.join(examDir(examId), 'cache.json'));
  const timeKeyPath = (examId: string) => path.join(examDir(examId), 'time-key.json');
  const openingPath = (examId: string) => path.join(examDir(examId), 'opening.json');
  const disputesPath = (examId: string) => path.join(examDir(examId), 'disputes.json');
  const blobPath = (examId: string, hash: string) =>
    path.join(examDir(examId), `blob-${hash.replace(/^0x/, '')}.json`);

  const handles = () => {
    const p = connectProtocol(ctx.provider, ctx.addresses);
    return { p, v2: requireV2(p) };
  };

  // ───────────── 1. committee formation ─────────────

  const MemberSchema = z.object({
    role: z.enum([
      'board_observer',
      'centre_superintendent',
      'deputy_superintendent',
      'senior_invigilator',
    ]),
    name: z.string().min(1).max(80),
    pin: z.string().min(6).max(64),
  });

  const formCommittee = async (members: Array<CommitteeMemberSpec & { pin: string }>) => {
    const { publicRecord, credentials } = createOpeningCommittee(
      members.map(({ role, name }) => ({ role, name })),
    );
    try {
      const keyFiles: CommitteeKeyFile[] = [];
      for (let i = 0; i < credentials.length; i++) {
        keyFiles.push(await sealCommitteeCredential(credentials[i]!, members[i]!.pin));
      }
      const observerSlot = publicRecord.members.findIndex((m) => m.role === 'board_observer');
      const txHash = await ctx.withSigner(async (signer) => {
        const v2 = requireV2(connectProtocol(signer, ctx.addresses));
        const tx = await v2.centreOpening.getFunction('proposeCommittee')(
          ctx.centreIndex,
          publicRecord.centrePublicKey,
          publicRecord.members.map((m) => m.signerAddress),
          observerSlot,
        );
        await tx.wait();
        return tx.hash as string;
      });
      writeJson(committeePath, publicRecord);
      return {
        publicRecord,
        keyFiles,
        proposeTxHash: txHash,
        note: 'Board approval required before the committee is active',
      };
    } finally {
      for (const c of credentials) zeroiseCredential(c);
    }
  };

  const committeeStatus = async () => {
    const local = loadCommittee();
    let onChain: {
      active: boolean;
      version: number;
      centrePublicKey: string;
      members: string[];
      observerSlot: number;
    } | null = null;
    let pending = false;
    try {
      const { v2 } = handles();
      const c = (await v2.centreOpening.getFunction('getCommittee')(ctx.centreIndex)) as {
        centrePublicKey: string;
        members: string[];
        observerSlot: bigint;
        version: bigint;
        active: boolean;
      };
      onChain = {
        active: c.active,
        version: Number(c.version),
        centrePublicKey: c.centrePublicKey,
        members: [...c.members],
        observerSlot: Number(c.observerSlot),
      };
      pending = (await v2.centreOpening.getFunction('hasPending')(ctx.centreIndex)) as boolean;
    } catch {
      onChain = null;
    }
    return {
      centreIndex: ctx.centreIndex,
      local: local ? { centrePublicKey: local.centrePublicKey, members: local.members } : null,
      onChain,
      pendingApproval: pending,
      matchesChain: Boolean(
        local &&
        onChain?.active &&
        onChain.centrePublicKey.toLowerCase() === local.centrePublicKey.toLowerCase(),
      ),
    };
  };

  // ───────────── 2. sync (online, any time before release) ─────────────

  const syncExam = async (examId: string) => {
    const committee = loadCommittee();
    if (!committee) throw new Error('No Opening Committee formed at this centre');
    const { p, v2 } = handles();
    const examIdBig = BigInt(examId);
    const exam = (await p.examRegistry.getFunction('getExam')(examIdBig)) as {
      commitmentMerkleRoot: string;
      variantMerkleRoot: string;
    };
    const cfg = (await v2.doubleLockRegistry.getFunction('getConfig')(examIdBig)) as {
      dkgEpoch: bigint;
      beaconId: string;
      timelockRound: bigint;
      releaseTime: bigint;
      configured: boolean;
    };
    if (!cfg.configured) throw new Error(`Exam ${examId} is not a double-lock (v2) exam`);
    const manifest = await fetchVerifiedManifest(ctx.relayUrl, examId, exam.commitmentMerkleRoot);
    const beacon = (await v2.doubleLockRegistry.getFunction('getBeacon')(cfg.beaconId)) as {
      publicKey: string;
      genesisTime: bigint;
      period: bigint;
    };
    const onChainCommittee = (await v2.centreOpening.getFunction('getCommittee')(
      ctx.centreIndex,
    )) as {
      centrePublicKey: string;
      version: bigint;
      active: boolean;
    };
    if (
      !onChainCommittee.active ||
      onChainCommittee.centrePublicKey.toLowerCase() !== committee.centrePublicKey.toLowerCase()
    ) {
      throw new Error('Local Opening Committee is not the approved on-chain committee');
    }

    const verificationKeys: Record<string, string> = {};
    const participants: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
      verificationKeys[i] = pairToHex(
        (await v2.custodianDkg.getFunction('verificationKey')(cfg.dkgEpoch, i)) as bigint[],
      );
      participants[i] = (
        (await v2.custodianDkg.getFunction('participantAt')(cfg.dkgEpoch, i)) as string
      ).toLowerCase();
    }

    // cache this centre's sealed ciphertexts (so opening needs no network)
    for (const entry of manifest.entries.filter((e) => e.centreIndex === ctx.centreIndex)) {
      const file = blobPath(examId, entry.blobHash);
      if (fs.existsSync(file)) continue;
      const res = await fetch(`${ctx.relayUrl}/blobs/${entry.blobHash}`);
      if (!res.ok) throw new Error(`Failed to fetch sealed blob ${entry.blobHash}`);
      const blob = (await res.json()) as { ciphertextB64: string };
      if (
        to0xHex(sha256(new Uint8Array(Buffer.from(blob.ciphertextB64, 'base64')))).toLowerCase() !==
        entry.blobHash.toLowerCase()
      ) {
        throw new Error(`Relay served a blob that does not match ${entry.blobHash}`);
      }
      writeJson(file, blob);
    }

    // unlock pieces addressed to the committee key, each checked against the on-chain delivery hash
    const mb = await fetch(
      `${ctx.relayUrl}/mailboxes/${committee.centrePublicKey}/messages?examId=${encodeURIComponent(examId)}&kind=v2_unlock`,
    );
    if (!mb.ok) throw new Error(`Relay mailbox fetch failed: ${mb.status}`);
    const { messages } = (await mb.json()) as {
      messages: Array<{
        senderPubKeyHex: string;
        envelope: CachedPiece['envelope'];
        centreIndex: number;
      }>;
    };
    const custodianByPub = new Map<string, { address: string; index: number }>();
    for (let i = 1; i <= 5; i++) {
      const info = (await p.custodyRegistry.getFunction('custodians')(participants[i])) as {
        x25519PublicKey: string;
      };
      custodianByPub.set(info.x25519PublicKey.toLowerCase(), {
        address: participants[i]!,
        index: i,
      });
    }
    const pieces: CachedPiece[] = [];
    for (const m of messages) {
      if (m.centreIndex !== ctx.centreIndex) continue;
      const who = custodianByPub.get(m.senderPubKeyHex.toLowerCase());
      if (!who) continue;
      const deliveryHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(m.envelope))));
      const onChain = (
        (await p.examRelease.getFunction('deliveryHashes')(
          examIdBig,
          who.address,
          ctx.centreIndex,
        )) as string
      ).toLowerCase();
      const verifiedOnChain = onChain === deliveryHash.toLowerCase();
      const existing = pieces.findIndex((x) => x.custodian === who.address);
      const record = {
        custodian: who.address,
        custodianIndex: who.index,
        envelope: m.envelope,
        deliveryHash,
        verifiedOnChain,
      };
      if (existing < 0) pieces.push(record);
      else if (verifiedOnChain) pieces[existing] = record;
    }

    const cache: ExamCache = {
      examId,
      manifest,
      variantMerkleRoot: exam.variantMerkleRoot,
      releaseTime: Number(cfg.releaseTime),
      timelockRound: Number(cfg.timelockRound),
      committeeVersion: Number(onChainCommittee.version),
      beacon: {
        publicKey: beacon.publicKey,
        genesisTime: Number(beacon.genesisTime),
        period: Number(beacon.period),
      },
      verificationKeys,
      participants,
      pieces,
      syncedAt: new Date().toISOString(),
    };
    writeJson(path.join(examDir(examId), 'cache.json'), cache);
    return vaultStatus(examId);
  };

  // ───────────── 3. time key ─────────────

  const submitTimeKey = (examId: string, signature: string) => {
    const cache = loadCache(examId);
    if (!cache) throw new Error('Sync this exam before entering the time key');
    const sig = signature.trim().startsWith('0x') ? signature.trim() : `0x${signature.trim()}`;
    if (!beaconVerifyRound(cache.beacon.publicKey, cache.timelockRound, sig)) {
      throw new Error(
        `Invalid time key: not the beacon signature for round ${cache.timelockRound}`,
      );
    }
    writeJson(timeKeyPath(examId), {
      round: cache.timelockRound,
      signature: sig,
      acceptedAt: new Date().toISOString(),
    });
    return vaultStatus(examId);
  };

  const fetchTimeKey = async (examId: string, beaconUrl: string) => {
    const cache = loadCache(examId);
    if (!cache) throw new Error('Sync this exam before fetching the time key');
    const res = await fetch(`${beaconUrl}/public/${cache.timelockRound}`);
    const j = (await res.json()) as { signature?: string; error?: string };
    if (!res.ok || !j.signature) throw new Error(j.error ?? `Beacon returned ${res.status}`);
    return submitTimeKey(examId, j.signature);
  };

  // ───────────── 4. opening ─────────────

  const openExam = async (
    examId: string,
    presented: Array<{ keyFile: CommitteeKeyFile; pin: string }>,
  ) => {
    const committee = loadCommittee();
    const cache = loadCache(examId);
    const timeKey = readJson<{ signature: string }>(timeKeyPath(examId));
    if (!committee) throw new Error('No Opening Committee formed at this centre');
    if (!cache)
      throw new Error('Exam not synced: unlock pieces and sealed paper are not on this machine');
    if (!timeKey)
      throw new Error(`Time lock closed: enter the time key for round ${cache.timelockRound}`);

    const creds: CommitteeCredential[] = [];
    let centreSecretKey: Uint8Array | null = null;
    const toWipe: Uint8Array[] = [];
    try {
      for (const p of presented) {
        try {
          creds.push(await unsealCommitteeCredential(p.keyFile, p.pin));
        } catch {
          throw new Error(
            `Wrong PIN for committee member #${p.keyFile.memberIndex} (${p.keyFile.name})`,
          );
        }
      }
      const opened = openWithCommittee(committee, creds);
      centreSecretKey = opened.centreSecretKey;

      // decrypt & verify unlock pieces
      const piecesBySection = new Map<number, PartialDecryption[]>();
      const network = await ctx.provider.getNetwork().catch(() => null);
      const disputes: DisputeFile[] = [];
      let rejected = 0;
      for (const cp of cache.pieces) {
        let bundle: V2UnlockBundle;
        try {
          const plain = eciesDecrypt(
            centreSecretKey,
            deserializeEciesFromRelay(cp.envelope),
            utf8ToBytes(v2UnlockAad(examId, ctx.centreIndex, cp.custodianIndex)),
          );
          bundle = JSON.parse(bytesToUtf8(plain)) as V2UnlockBundle;
          plain.fill(0);
        } catch {
          rejected++;
          continue;
        }
        if (
          bundle.custodian.toLowerCase() !== cp.custodian ||
          bundle.custodianIndex !== cp.custodianIndex
        ) {
          rejected++;
          continue;
        }
        for (const piece of bundle.pieces as V2UnlockPiece[]) {
          const entry = cache.manifest.entries.find(
            (e) => e.centreIndex === ctx.centreIndex && e.sectionIndex === piece.sectionIndex,
          );
          if (!entry || piece.index !== cp.custodianIndex) {
            rejected++;
            continue;
          }
          const partial = {
            index: piece.index,
            D: piece.D,
            proof: piece.proof,
          } as PartialDecryption;
          if (verifyPartialDecryption(partial, cache.verificationKeys[piece.index]!, entry.U)) {
            const list = piecesBySection.get(piece.sectionIndex) ?? [];
            if (!list.some((x) => x.index === piece.index)) list.push(partial);
            piecesBySection.set(piece.sectionIndex, list);
          } else {
            rejected++;
            // keep the signed false piece as a fraud proof for UnlockDisputes
            const struct = unlockPieceStruct({
              examId,
              centreIndex: ctx.centreIndex,
              sectionIndex: piece.sectionIndex,
              U: entry.U,
              D: piece.D,
              proof: piece.proof,
            });
            if (network && ctx.addresses.unlockDisputes) {
              const signer = verifyTypedData(
                v2Domain('PaperGuardUnlockPiece', network.chainId, ctx.addresses.unlockDisputes),
                UNLOCK_PIECE_TYPES,
                unlockPieceMessage(struct),
                piece.signature,
              );
              if (signer.toLowerCase() === cp.custodian)
                disputes.push({
                  examId,
                  custodian: cp.custodian,
                  piece: struct,
                  signature: piece.signature,
                });
            }
          }
        }
      }
      if (disputes.length > 0) writeJson(disputesPath(examId), disputes);

      const sectionCount = cache.manifest.sectionCount;
      for (let s = 0; s < sectionCount; s++) {
        const got = piecesBySection.get(s)?.length ?? 0;
        if (got < 3) {
          throw new Error(
            `Board release incomplete: section ${s + 1} has ${got} of 3 valid unlock pieces (rejected ${rejected})`,
          );
        }
      }

      const timeSecret = timelockDecrypt(
        cache.beacon.publicKey,
        cache.manifest.timelock as TimelockCiphertext,
        timeKey.signature,
      );
      toWipe.push(timeSecret);
      const assembled = new Map<number, DecryptedPackageLike>();
      for (let s = 0; s < sectionCount; s++) {
        const entry = cache.manifest.entries.find(
          (e) => e.centreIndex === ctx.centreIndex && e.sectionIndex === s,
        )!;
        const ctxBytes = doubleLockContext(examId, ctx.centreIndex, s);
        const officials = combinePartialDecryptions(
          piecesBySection.get(s)!,
          3,
          { U: entry.U, V: entry.V } as ThresholdCiphertext,
          ctxBytes,
        );
        const paperKey = deriveDoubleLockPaperKey(
          officials,
          timeSecret,
          examId,
          ctx.centreIndex,
          s,
        );
        toWipe.push(officials, paperKey);
        const blob = readJson<{ ciphertextB64: string }>(blobPath(examId, entry.blobHash));
        if (!blob) throw new Error(`Sealed paper for section ${s + 1} is not cached; sync again`);
        const sealed = JSON.parse(
          Buffer.from(blob.ciphertextB64, 'base64').toString('utf8'),
        ) as SerializedAesGcm;
        const plain = aes256GcmDecrypt(
          paperKey,
          deserializeAesGcm(sealed),
          utf8ToBytes(v2PaperAad(examId, ctx.centreIndex, s)),
        );
        toWipe.push(plain);
        const leaf = hashStandardLeaf(
          utf8ToBytes(
            JSON.stringify({
              examId,
              centreIndex: ctx.centreIndex,
              sectionIndex: s,
              variantHash: to0xHex(sha256(plain)),
            }),
          ),
        );
        if (
          !StandardMerkleTree.verify(
            cache.variantMerkleRoot as `0x${string}`,
            leaf,
            entry.variantProof as `0x${string}`[],
          )
        ) {
          throw new Error(
            `Opened section ${s + 1} does not match the variant root committed on-chain`,
          );
        }
        assembled.set(s, JSON.parse(bytesToUtf8(plain)) as DecryptedPackageLike);
      }
      ctx.inMemoryPapers.set(examId, assembled);
      ctx.markAssembled(examId, assembled.size, rejected);

      // opening record signed by the members who were present
      let openedAt = cache.releaseTime;
      try {
        const block = await ctx.provider.getBlock('latest');
        if (block) openedAt = Math.max(cache.releaseTime, Number(block.timestamp));
      } catch {
        // offline: the earliest provable opening time is the release time itself
      }
      const signatures: string[] = [];
      if (network && ctx.addresses.centreOpening) {
        const domain = v2Domain(
          'PaperGuardCentreOpening',
          network.chainId,
          ctx.addresses.centreOpening,
        );
        const message = {
          examId: BigInt(examId),
          centreIndex: ctx.centreIndex,
          round: cache.timelockRound,
          openedAt,
          committeeVersion: cache.committeeVersion,
        };
        for (const c of creds) {
          if (opened.openedBy.includes(c.memberIndex)) {
            signatures.push(
              await new Wallet(to0xHex(c.signerPrivateKey)).signTypedData(
                domain,
                PAPER_OPENING_TYPES,
                message,
              ),
            );
          }
        }
      }
      const record: OpeningRecordFile = {
        examId,
        centreIndex: ctx.centreIndex,
        round: cache.timelockRound,
        openedAt,
        committeeVersion: cache.committeeVersion,
        openedBy: opened.openedBy,
        signatures,
      };
      writeJson(openingPath(examId), record);
      await submitOpening(examId).catch(() => undefined);
      if (disputes.length > 0) await submitDisputes(examId).catch(() => undefined);
      return {
        ...(await vaultStatus(examId)),
        openedBy: opened.openedBy,
        rejectedPieces: rejected,
      };
    } finally {
      if (centreSecretKey) zeroise(centreSecretKey);
      for (const c of creds) zeroiseCredential(c);
      zeroise(...toWipe);
    }
  };

  // ───────────── 5. anchoring (when online) ─────────────

  const submitOpening = async (examId: string) => {
    const rec = readJson<OpeningRecordFile>(openingPath(examId));
    if (!rec) throw new Error('Paper has not been opened at this centre');
    if (rec.recordedTxHash) return rec;
    try {
      const txHash = await ctx.withSigner(async (signer) => {
        const v2 = requireV2(connectProtocol(signer, ctx.addresses));
        const tx = await v2.centreOpening.getFunction('recordOpening')(
          BigInt(examId),
          ctx.centreIndex,
          rec.round,
          rec.openedAt,
          rec.signatures,
        );
        await tx.wait();
        return tx.hash as string;
      });
      rec.recordedTxHash = txHash;
      delete rec.submitError;
    } catch (err) {
      rec.submitError = decodeContractError(err);
    }
    writeJson(openingPath(examId), rec);
    return rec;
  };

  const submitDisputes = async (examId: string) => {
    const list = readJson<DisputeFile[]>(disputesPath(examId)) ?? [];
    for (const d of list) {
      if (d.submittedTxHash) continue;
      try {
        d.submittedTxHash = await ctx.withSigner(async (signer) => {
          const v2 = requireV2(connectProtocol(signer, ctx.addresses));
          const tx = await v2.unlockDisputes.getFunction('disputePiece')(
            d.piece,
            d.custodian,
            d.signature,
          );
          await tx.wait();
          return tx.hash as string;
        });
        delete d.error;
      } catch (err) {
        d.error = decodeContractError(err);
      }
    }
    writeJson(disputesPath(examId), list);
    return list;
  };

  // ───────────── status ─────────────

  const vaultStatus = async (examId: string) => {
    const cache = loadCache(examId);
    const timeKey = readJson<{ signature: string; acceptedAt: string }>(timeKeyPath(examId));
    const opening = readJson<OpeningRecordFile>(openingPath(examId));
    const disputes = readJson<DisputeFile[]>(disputesPath(examId)) ?? [];
    let chainNow: number | null = null;
    try {
      const b = await ctx.provider.getBlock('latest');
      chainNow = b ? Number(b.timestamp) : null;
    } catch {
      chainNow = null;
    }
    const committee = await committeeStatus();
    const verifiedPieces = cache?.pieces.filter((p) => p.verifiedOnChain) ?? [];
    return {
      examId,
      centreIndex: ctx.centreIndex,
      synced: Boolean(cache),
      syncedAt: cache?.syncedAt ?? null,
      officials: {
        received: verifiedPieces.length,
        required: 3,
        custodians: (cache?.pieces ?? []).map((p) => ({
          custodianIndex: p.custodianIndex,
          custodian: p.custodian,
          deliveryHash: p.deliveryHash,
          verifiedOnChain: p.verifiedOnChain,
        })),
      },
      timeLock: cache
        ? {
            round: cache.timelockRound,
            releaseTime: cache.releaseTime,
            releaseTimeFromBeacon: beaconRoundTime(cache.beacon, cache.timelockRound),
            chainNow,
            timeKeyAccepted: Boolean(timeKey),
            acceptedAt: timeKey?.acceptedAt ?? null,
          }
        : null,
      committee: {
        formed: Boolean(committee.local),
        active: Boolean(committee.onChain?.active),
        matchesChain: committee.matchesChain,
        members: committee.local?.members ?? [],
      },
      opened: Boolean(ctx.inMemoryPapers.get(examId)?.size) || Boolean(opening),
      inRam: ctx.inMemoryPapers.get(examId)?.size ?? 0,
      opening: opening
        ? {
            openedAt: opening.openedAt,
            openedBy: opening.openedBy,
            recordedTxHash: opening.recordedTxHash ?? null,
            submitError: opening.submitError ?? null,
          }
        : null,
      disputes: disputes.map((d) => ({
        custodian: d.custodian,
        submittedTxHash: d.submittedTxHash ?? null,
        error: d.error ?? null,
      })),
    };
  };

  // ───────────── routes ─────────────

  const registerRoutes = (
    app: FastifyInstance,
    requireConsole: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
    beaconUrl: string,
  ) => {
    const handle = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
      try {
        return await fn();
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    };
    const examParam = (req: FastifyRequest) => {
      const { examId } = req.params as { examId: string };
      if (!/^\d+$/.test(examId)) throw new Error('Invalid examId');
      return examId;
    };

    app.get('/v2/committee', async (_req, reply) => handle(reply, committeeStatus));
    app.post('/v2/committee/form', { preHandler: requireConsole }, async (req, reply) =>
      handle(reply, async () => {
        const body = z.object({ members: z.array(MemberSchema).length(5) }).parse(req.body);
        return formCommittee(body.members);
      }),
    );
    app.get('/v2/exams/:examId/vault', async (req, reply) =>
      handle(reply, () => vaultStatus(examParam(req))),
    );
    app.post('/v2/exams/:examId/sync', { preHandler: requireConsole }, async (req, reply) =>
      handle(reply, () => syncExam(examParam(req))),
    );
    app.post('/v2/exams/:examId/time-key', { preHandler: requireConsole }, async (req, reply) =>
      handle(reply, async () => {
        const body = z
          .object({
            signature: z.string().min(10).optional(),
            fetchFromBeacon: z.boolean().optional(),
          })
          .parse(req.body ?? {});
        if (body.signature) return submitTimeKey(examParam(req), body.signature);
        return fetchTimeKey(examParam(req), beaconUrl);
      }),
    );
    app.post('/v2/exams/:examId/open', { preHandler: requireConsole }, async (req, reply) =>
      handle(reply, async () => {
        const body = z
          .object({
            members: z
              .array(z.object({ keyFile: z.any(), pin: z.string().min(1) }))
              .min(1)
              .max(5),
          })
          .parse(req.body);
        return openExam(
          examParam(req),
          body.members as Array<{ keyFile: CommitteeKeyFile; pin: string }>,
        );
      }),
    );
    app.post(
      '/v2/exams/:examId/submit-opening',
      { preHandler: requireConsole },
      async (req, reply) => handle(reply, () => submitOpening(examParam(req))),
    );
    app.post(
      '/v2/exams/:examId/submit-disputes',
      { preHandler: requireConsole },
      async (req, reply) => handle(reply, () => submitDisputes(examParam(req))),
    );
  };

  return {
    formCommittee,
    committeeStatus,
    syncExam,
    submitTimeKey,
    fetchTimeKey,
    openExam,
    submitOpening,
    submitDisputes,
    vaultStatus,
    registerRoutes,
  };
}
