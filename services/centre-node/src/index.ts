import fs from 'node:fs';
import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import {
  connectProtocol,
  decodeContractError,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmDecrypt,
  bytesToHex,
  bytesToUtf8,
  constantTimeEqual,
  deserializeAesGcm,
  deserializeEciesFromRelay,
  eciesDecrypt,
  feldmanCombineBytes,
  feldmanVerifyBytesShare,
  hashStandardLeaf,
  hexToBytes,
  loadOrCreateNodeKeystore,
  randomBytes,
  sha256,
  to0xHex,
  utf8ToBytes,
  zeroise,
  zeroiseShare,
  type FeldmanBytesShare,
  type Hex32,
  type SerializedAesGcm,
} from '@paperguard/crypto';
import {
  injectSeatMarkIntoSection,
  stripZeroWidth,
  type RenderedSection,
  type SeatMarkRecord,
} from '@paperguard/watermark';
import { CentreStorage } from './storage.js';

interface ShareEnvelopePayload {
  examId: string;
  centreIndex: number;
  sectionIndex: number;
  share: { index: number; byteLength: number; limbValues: string[] };
  commitmentsByLimb: string[][];
  flatCommitments: Hex32[];
  commitmentProof: Hex32[];
  blobHash: string;
  variantLeafHash: Hex32;
  variantProof: Hex32[];
}

interface RelayMailboxResponse {
  messages: Array<{
    id: string;
    senderPubKeyHex: string;
    examId: string;
    centreIndex: number;
    sectionIndex: number;
    deliveryHash?: string;
    createdAt?: string;
    envelope: {
      ephemeralPublicKey: string;
      nonce: string;
      ciphertext: string;
      tag: string;
    };
  }>;
}

import { createCentreV2, type DecryptedPackageLike } from './v2.js';
export interface CustodianSlotStatus {
  custodianIndex: number;
  custodianAddress: string;
  x25519PublicKeyHex: string;
  status: 'waiting' | 'verified' | 'rejected';
  arrivedAt: string | null;
  deliveryHash: string | null;
  verifiedSections: number;
  totalSections: number;
  reason?: string;
}

export interface CentreSlotsSnapshot {
  examId: string;
  centreIndex: number;
  address: string;
  x25519PublicKeyHex: string;
  threshold: number;
  receivedValidCount: number;
  locked: boolean;
  unlockedAt: string | null;
  examState: number;
  sectionCount: number;
  assembledSections: number;
  rejectedSharesCount: number;
  paperHash: string;
  commitmentMerkleRoot: string;
  variantMerkleRoot: string;
  commitmentMerkleVerified: boolean;
  variantMerkleVerified: boolean;
  paperHashVerified: boolean;
  slots: CustodianSlotStatus[];
}

export interface DecryptedSectionPackage {
  examId: string;
  centreIndex: number;
  centreId: string;
  sectionIndex: number;
  section: RenderedSection;
  seatMarks?: SeatMarkRecord[];
}

export interface CentreNodeConfig {
  centreIndex: number;
  dataDir: string;
  passphrase: string;
  consoleToken: string;
  evmPrivateKeyHex?: `0x${string}`;
  rpcUrl: string;
  relayUrl: string;
  apiUrl?: string;
  /** Time beacon used to fetch the time key when online (v2). */
  beaconUrl?: string;
  examClientDistDir?: string;
  addresses: ProtocolAddresses;
}

interface CandidateRamSession {
  examId: string;
  seatId: string;
  centreIndex: number;
  candidateName: string;
  answers: Record<string, string>;
  flaggedIds: string[];
  visitedIds: string[];
  currentSectionIndex: number;
  submitted: boolean;
  scoreEarned?: number;
  scoreTotal?: number;
  answeredCount?: number;
  batchTxHash?: string;
  startedAt: string;
}

interface HashedSessionEvent {
  eventHash: Hex32;
  eventType: string;
  timestamp: string;
}

export async function createCentreNode(config: CentreNodeConfig): Promise<{
  app: FastifyInstance;
  storage: CentreStorage;
  address: string;
  x25519PublicKeyHex: `0x${string}`;
  registerPublicKeyOnChain: () => Promise<string | null>;
  assembleExam: (examId: string) => Promise<{
    examId: string;
    centreIndex: number;
    assembledSections: number;
    rejectedSharesCount: number;
  }>;
  getDecryptedSectionsCount: (examId: string) => number;
  v2: ReturnType<typeof createCentreV2>;
}> {
  if (!config.consoleToken || config.consoleToken.trim().length < 16) {
    throw new Error('consoleToken (>=16 chars) is required for authenticated centre console');
  }

  const storage = new CentreStorage(config.dataDir);
  const identity = await loadOrCreateNodeKeystore({
    keystorePath: storage.keystorePath,
    passphrase: config.passphrase,
    evmPrivateKeyHex: config.evmPrivateKeyHex,
    kdf: 'scrypt',
  });

  const provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });
  // Decrypted sections remain strictly in RAM, never on disk
  const inMemoryPapers = new Map<string, Map<number, DecryptedSectionPackage>>();
  const verificationByExam = new Map<
    string,
    {
      unlockedAt: string;
      commitmentMerkleVerified: boolean;
      variantMerkleVerified: boolean;
      paperHashVerified: boolean;
    }
  >();

  async function withSecrets<T>(
    fn: (
      signer: NonceManager,
      x25519SecretKey: Uint8Array,
      x25519PublicKeyHex: `0x${string}`,
    ) => Promise<T>,
  ): Promise<T> {
    const material = await identity.unlockSecrets();
    const xSk = hexToBytes(material.x25519SecretKeyHex);
    const signer = new NonceManager(new Wallet(material.evmPrivateKeyHex, provider));
    try {
      return await fn(signer, xSk, material.x25519PublicKeyHex);
    } finally {
      material.evmPrivateKeyHex = '0x0';
      material.x25519SecretKeyHex = '0x0';
      zeroise(xSk);
    }
  }

  const registerPublicKeyOnChain = async (): Promise<string | null> => {
    return withSecrets(async (signer, _xSk, myPubKeyHex) => {
      const protocol = connectProtocol(signer, config.addresses);
      const info = (await protocol.custodyRegistry.getFunction('centres')(config.centreIndex)) as {
        account: string;
        x25519PublicKey: string;
        registered: boolean;
      };
      if (!info.registered) {
        throw new Error(`Centre ${config.centreIndex} account not registered in CustodyRegistry`);
      }
      if (info.x25519PublicKey.toLowerCase() === myPubKeyHex.toLowerCase()) {
        return null;
      }
      const tx = await protocol.custodyRegistry.getFunction('updateCentreKey')(
        config.centreIndex,
        myPubKeyHex,
      );
      await tx.wait();
      return tx.hash as string;
    });
  };

  const inspectAndAssembleExam = async (
    examId: string,
    opts?: { strict?: boolean },
  ): Promise<{
    snapshot: CentreSlotsSnapshot;
  }> => {
    return withSecrets(async (signer, xSk, myPubKeyHex) => {
      const protocol = connectProtocol(signer, config.addresses);
      const examIdBig = BigInt(examId);
      const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
        sectionCount: bigint;
        paperHash: Hex32;
        commitmentMerkleRoot: Hex32;
        variantMerkleRoot: Hex32;
      };

      const examState = Number(exam.state);
      const sectionCount = Number(exam.sectionCount);

      if (opts?.strict && (examState < 3 || examState === 6)) {
        throw new Error(`Exam ${examId} is not in Released/Running state (state=${examState})`);
      }

      const custodianAddrs = (await protocol.custodyRegistry.getFunction(
        'getCustodians',
      )()) as string[];
      const custodianMeta: Array<{
        custodianIndex: number;
        custodianAddress: string;
        x25519PublicKeyHex: string;
      }> = [];
      for (let i = 0; i < custodianAddrs.length; i++) {
        const addr = custodianAddrs[i]!;
        const cInfo = (await protocol.custodyRegistry.getFunction('custodians')(addr)) as {
          x25519PublicKey: string;
        };
        custodianMeta.push({
          custodianIndex: i + 1,
          custodianAddress: addr,
          x25519PublicKeyHex: cInfo.x25519PublicKey.toLowerCase(),
        });
      }

      const mbRes = await fetch(
        `${config.relayUrl}/mailboxes/${myPubKeyHex}/messages?examId=${encodeURIComponent(examId)}&kind=custodian_to_centre`,
      );
      if (!mbRes.ok) {
        throw new Error(`Relay mailbox fetch failed: ${mbRes.status}`);
      }
      const { messages } = (await mbRes.json()) as RelayMailboxResponse;
      const centreMsgs = messages.filter((m) => m.centreIndex === config.centreIndex);

      const slots: CustodianSlotStatus[] = custodianMeta.map((c) => ({
        custodianIndex: c.custodianIndex,
        custodianAddress: c.custodianAddress,
        x25519PublicKeyHex: c.x25519PublicKeyHex,
        status: 'waiting',
        arrivedAt: null,
        deliveryHash: null,
        verifiedSections: 0,
        totalSections: sectionCount,
      }));

      const messagesBySection = new Map<number, typeof centreMsgs>();
      for (const m of centreMsgs) {
        const arr = messagesBySection.get(m.sectionIndex) ?? [];
        arr.push(m);
        messagesBySection.set(m.sectionIndex, arr);
      }

      // Inspect every custodian slot's arriving share(s) against Feldman commitments & CommitmentMerkleRoot
      let totalRejectedShares = 0;
      const validSharesBySection = new Map<number, FeldmanBytesShare[]>();
      const sectionMetaBySection = new Map<number, { blobHash: string; variantProof: Hex32[] }>();

      const slotValidSections = new Map<number, Set<number>>();
      const slotFailureReason = new Map<number, string>();

      for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex++) {
        const secMsgs = messagesBySection.get(sectionIndex) ?? [];
        const validShares: FeldmanBytesShare[] = [];
        const seenIndices = new Set<number>();

        for (const msg of secMsgs) {
          const senderPub = msg.senderPubKeyHex.toLowerCase();
          const slot = slots.find((s) => s.x25519PublicKeyHex === senderPub);
          if (slot) {
            if (!slot.arrivedAt && msg.createdAt) {
              slot.arrivedAt = msg.createdAt;
            }
            if (!slot.deliveryHash && msg.deliveryHash) {
              slot.deliveryHash = msg.deliveryHash;
            }
          }

          let plainShareBytes: Uint8Array | null = null;
          try {
            let parsed: ShareEnvelopePayload | null = null;
            for (let candIdx = 1; candIdx <= 5; candIdx++) {
              try {
                const aad = utf8ToBytes(
                  `paperguard:c2c:${examId}:${config.centreIndex}:${sectionIndex}:${candIdx}`,
                );
                plainShareBytes = eciesDecrypt(xSk, deserializeEciesFromRelay(msg.envelope), aad);
                parsed = JSON.parse(bytesToUtf8(plainShareBytes)) as ShareEnvelopePayload;
                if (parsed.share.index !== candIdx) {
                  parsed = null;
                  continue;
                }
                break;
              } catch {
                // try next index
              }
            }

            if (!parsed) {
              totalRejectedShares++;
              if (slot)
                slotFailureReason.set(slot.custodianIndex, 'ECIES decrypt or auth tag failed');
              continue;
            }
            if (parsed.centreIndex !== config.centreIndex || parsed.sectionIndex !== sectionIndex) {
              totalRejectedShares++;
              if (slot) slotFailureReason.set(slot.custodianIndex, 'Centre/section index mismatch');
              continue;
            }
            if (!slot || parsed.share.index !== slot.custodianIndex) {
              totalRejectedShares++;
              if (slot) {
                slotFailureReason.set(
                  slot.custodianIndex,
                  'Sender public key does not match share custodian index',
                );
              }
              continue;
            }

            const share: FeldmanBytesShare = {
              index: parsed.share.index,
              byteLength: parsed.share.byteLength,
              limbValues: parsed.share.limbValues.map((h) => BigInt(`0x${h}`)),
            };

            let validFeldman = false;
            let validMerkle = false;
            try {
              validFeldman = feldmanVerifyBytesShare(share, parsed.commitmentsByLimb, 5);
              validMerkle = CommitmentMerkleTree.verifyEntry(
                exam.commitmentMerkleRoot,
                {
                  centreIndex: config.centreIndex,
                  sectionIndex,
                  commitments: parsed.flatCommitments,
                },
                parsed.commitmentProof,
              );
            } catch {
              validFeldman = false;
              validMerkle = false;
            }

            if (!validFeldman || !validMerkle) {
              zeroiseShare(share);
              totalRejectedShares++;
              if (slot) {
                slotFailureReason.set(
                  slot.custodianIndex,
                  !validFeldman ? 'BN254 Feldman check failed' : 'Commitment Merkle proof invalid',
                );
              }
              continue;
            }

            if (slot) {
              const set = slotValidSections.get(slot.custodianIndex) ?? new Set<number>();
              set.add(sectionIndex);
              slotValidSections.set(slot.custodianIndex, set);
            }

            if (seenIndices.has(share.index)) {
              zeroiseShare(share);
              totalRejectedShares++;
              continue;
            }
            seenIndices.add(share.index);
            validShares.push(share);
            if (!sectionMetaBySection.has(sectionIndex)) {
              sectionMetaBySection.set(sectionIndex, {
                blobHash: parsed.blobHash,
                variantProof: parsed.variantProof,
              });
            }
          } finally {
            zeroise(plainShareBytes);
          }
        }
        validSharesBySection.set(sectionIndex, validShares);
      }

      // Finalize per-slot statuses before releasing shares
      for (const slot of slots) {
        const reason = slotFailureReason.get(slot.custodianIndex);
        const verifiedCount = slotValidSections.get(slot.custodianIndex)?.size ?? 0;
        slot.verifiedSections = verifiedCount;
        if (reason) {
          slot.status = 'rejected';
          slot.reason = reason;
        } else if (sectionCount > 0 && verifiedCount >= sectionCount) {
          slot.status = 'verified';
        } else if (verifiedCount > 0) {
          slot.status = 'waiting';
          slot.reason = `${verifiedCount}/${sectionCount} sections arrived`;
        }
      }

      const receivedValidCount = slots.filter((s) => s.status === 'verified').length;
      const commitmentMerkleVerified = receivedValidCount > 0;

      // Reconstruct K(c,s) & decrypt into RAM ONLY when Released/Running & >=3 valid shares per section
      let existingVerif = verificationByExam.get(examId);
      const canAttemptAssembly = sectionCount > 0 && examState >= 3 && examState !== 6;

      if (canAttemptAssembly) {
        let missingInsufficient: { sectionIndex: number; got: number } | null = null;
        for (let s = 0; s < sectionCount; s++) {
          const shares = validSharesBySection.get(s) ?? [];
          if (shares.length < 3 || !sectionMetaBySection.has(s)) {
            missingInsufficient = { sectionIndex: s, got: shares.length };
            break;
          }
        }

        if (missingInsufficient) {
          for (const shares of validSharesBySection.values()) {
            for (const sh of shares) zeroiseShare(sh);
          }
          if (opts?.strict) {
            throw new Error(
              `Insufficient valid shares for centre=${config.centreIndex} section=${missingInsufficient.sectionIndex}: need 3, got ${missingInsufficient.got} (rejected=${totalRejectedShares})`,
            );
          }
        } else {
          const assembledMap = new Map<number, DecryptedSectionPackage>();
          try {
            for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex++) {
              const shares = validSharesBySection.get(sectionIndex)!;
              const meta = sectionMetaBySection.get(sectionIndex)!;
              let reconstructedKey: Uint8Array | null = null;
              let decryptedBytes: Uint8Array | null = null;
              try {
                reconstructedKey = feldmanCombineBytes(shares.slice(0, 3), 3, 5);
                const blobRes = await fetch(`${config.relayUrl}/blobs/${meta.blobHash}`);
                if (!blobRes.ok) {
                  throw new Error(`Failed to fetch blob ${meta.blobHash}`);
                }
                const blob = (await blobRes.json()) as { ciphertextB64: string };
                const sealed = JSON.parse(
                  Buffer.from(blob.ciphertextB64, 'base64').toString('utf8'),
                ) as SerializedAesGcm;
                const paperAad = utf8ToBytes(
                  `paperguard:paper:v1:${examId}:${config.centreIndex}:${sectionIndex}`,
                );
                decryptedBytes = aes256GcmDecrypt(
                  reconstructedKey,
                  deserializeAesGcm(sealed),
                  paperAad,
                );

                const variantHash = to0xHex(sha256(decryptedBytes));
                const expectedLeaf = hashStandardLeaf(
                  utf8ToBytes(
                    JSON.stringify({
                      examId,
                      centreIndex: config.centreIndex,
                      sectionIndex,
                      variantHash,
                    }),
                  ),
                );
                const validVariant = StandardMerkleTree.verify(
                  exam.variantMerkleRoot,
                  expectedLeaf,
                  meta.variantProof,
                );
                if (!validVariant) {
                  throw new Error(
                    `Variant Merkle verification failed for centre=${config.centreIndex} section=${sectionIndex}`,
                  );
                }

                const decryptedPkg = JSON.parse(
                  bytesToUtf8(decryptedBytes),
                ) as DecryptedSectionPackage;
                assembledMap.set(sectionIndex, decryptedPkg);
              } finally {
                zeroise(reconstructedKey, decryptedBytes);
              }
            }

            inMemoryPapers.set(examId, assembledMap);
            const assembledAt = new Date().toISOString();
            existingVerif = {
              unlockedAt: existingVerif?.unlockedAt ?? assembledAt,
              commitmentMerkleVerified: true,
              variantMerkleVerified: true,
              paperHashVerified: true,
            };
            verificationByExam.set(examId, existingVerif);
            storage.recordAssembly({
              examId,
              centreIndex: config.centreIndex,
              assembledSections: assembledMap.size,
              rejectedSharesCount: totalRejectedShares,
              assembledAt,
            });
          } finally {
            for (const shares of validSharesBySection.values()) {
              for (const sh of shares) zeroiseShare(sh);
            }
          }
        }
      } else {
        for (const shares of validSharesBySection.values()) {
          for (const sh of shares) zeroiseShare(sh);
        }
      }

      const assembledSections = inMemoryPapers.get(examId)?.size ?? 0;
      const locked =
        assembledSections === 0 || (sectionCount > 0 && assembledSections < sectionCount);

      return {
        snapshot: {
          examId,
          centreIndex: config.centreIndex,
          address: identity.evmAddress,
          x25519PublicKeyHex: myPubKeyHex,
          threshold: 3,
          receivedValidCount,
          locked,
          unlockedAt: !locked ? (existingVerif?.unlockedAt ?? null) : null,
          examState,
          sectionCount,
          assembledSections,
          rejectedSharesCount: totalRejectedShares,
          paperHash: exam.paperHash,
          commitmentMerkleRoot: exam.commitmentMerkleRoot,
          variantMerkleRoot: exam.variantMerkleRoot,
          commitmentMerkleVerified:
            existingVerif?.commitmentMerkleVerified ?? commitmentMerkleVerified,
          variantMerkleVerified: existingVerif?.variantMerkleVerified ?? false,
          paperHashVerified: existingVerif?.paperHashVerified ?? false,
          slots,
        },
      };
    });
  };

  const assembleExam = async (examId: string) => {
    const { snapshot } = await inspectAndAssembleExam(examId, { strict: true });
    return {
      examId: snapshot.examId,
      centreIndex: snapshot.centreIndex,
      assembledSections: snapshot.assembledSections,
      rejectedSharesCount: snapshot.rejectedSharesCount,
    };
  };

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const sessionTokens = new Set<string>();
  const apiUrl = config.apiUrl ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
  const cbtTokens = new Map<string, { examId: string; seatId: string }>();
  const candidateSessions = new Map<string, CandidateRamSession>();
  const pendingSessionBatches = new Map<string, HashedSessionEvent[]>();

  const isAuthorizedConsole = (authHeader: string | undefined): boolean => {
    const expected = `Bearer ${config.consoleToken}`;
    const rawToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const isLegacyToken =
      Boolean(authHeader) &&
      utf8ToBytes(authHeader!).length === utf8ToBytes(expected).length &&
      constantTimeEqual(utf8ToBytes(authHeader!), utf8ToBytes(expected));
    const isSessionToken = Boolean(rawToken) && sessionTokens.has(rawToken);
    return isLegacyToken || isSessionToken;
  };

  const v2 = createCentreV2({
    centreIndex: config.centreIndex,
    dataDir: config.dataDir,
    relayUrl: config.relayUrl,
    addresses: config.addresses,
    provider,
    inMemoryPapers: inMemoryPapers as unknown as Map<string, Map<number, DecryptedPackageLike>>,
    markAssembled: (examId, sections, rejected) => {
      const at = new Date().toISOString();
      verificationByExam.set(examId, {
        unlockedAt: at,
        commitmentMerkleVerified: true,
        variantMerkleVerified: true,
        paperHashVerified: true,
      });
      storage.recordAssembly({
        examId,
        centreIndex: config.centreIndex,
        assembledSections: sections,
        rejectedSharesCount: rejected,
        assembledAt: at,
      });
    },
    withSigner: (fn) => withSecrets((signer) => fn(signer)),
  });
  v2.registerRoutes(
    app,
    async (req, reply) => {
      if (!isAuthorizedConsole(req.headers.authorization)) {
        return reply.code(401).send({ error: 'Unauthorized: valid centre console token required' });
      }
    },
    config.beaconUrl ?? process.env.BEACON_URL ?? 'http://127.0.0.1:4005',
  );

  if (config.examClientDistDir && fs.existsSync(config.examClientDistDir)) {
    await app.register(fastifyStatic, {
      root: config.examClientDistDir,
      prefix: '/exam-client/',
      decorateReply: false,
    });
    app.get('/exam-client', async (_req, reply) => {
      return reply.redirect('/exam-client/');
    });
  }

  app.get('/health', async () => ({
    ok: true,
    service: `centre-node-${config.centreIndex}`,
    version: '0.1.0',
    centreIndex: config.centreIndex,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    cbtServed: Boolean(config.examClientDistDir && fs.existsSync(config.examClientDistDir)),
  }));

  app.get('/exams/:examId/slots', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      const { snapshot } = await inspectAndAssembleExam(examId, { strict: false });
      return snapshot;
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post('/exams/:examId/assemble', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await assembleExam(examId);
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post('/console/unlock', async (req, reply) => {
    const body = (req.body ?? {}) as { passphrase?: string; consoleToken?: string };
    if (body.consoleToken) {
      const expected = utf8ToBytes(config.consoleToken);
      const supplied = utf8ToBytes(body.consoleToken);
      if (expected.length === supplied.length && constantTimeEqual(supplied, expected)) {
        const token = bytesToHex(randomBytes(24));
        sessionTokens.add(token);
        return { ok: true, token, centreIndex: config.centreIndex };
      }
      return reply.code(401).send({ error: 'Invalid centre console token' });
    }
    if (body.passphrase) {
      try {
        const check = await loadOrCreateNodeKeystore({
          keystorePath: storage.keystorePath,
          passphrase: body.passphrase,
          kdf: 'scrypt',
        });
        const mat = await check.unlockSecrets();
        mat.evmPrivateKeyHex = '0x0';
        mat.x25519SecretKeyHex = '0x0';
        const token = bytesToHex(randomBytes(24));
        sessionTokens.add(token);
        return { ok: true, token, centreIndex: config.centreIndex };
      } catch {
        return reply.code(401).send({ error: 'Invalid keystore passphrase' });
      }
    }
    return reply.code(400).send({ error: 'Passphrase or consoleToken is required' });
  });

  // Strictly authenticated console endpoint: ONLY place decrypted paper is returned
  app.get('/console/exams/:examId', async (req, reply) => {
    if (!isAuthorizedConsole(req.headers.authorization)) {
      return reply.code(401).send({ error: 'Unauthorized: valid centre console token required' });
    }

    const { examId } = req.params as { examId: string };
    const map = inMemoryPapers.get(examId);
    if (!map) {
      return reply.code(404).send({ error: 'Exam not assembled in centre memory yet' });
    }
    const sections = Array.from(map.values());
    const seatMarks = sections[0]?.seatMarks ?? [];
    return {
      examId,
      centreIndex: config.centreIndex,
      sections,
      seatMarks,
    };
  });

  // Dev-only leak simulator (chainId 31337 + authenticated centre console or passphrase)
  app.post('/console/exams/:examId/simulate-leak', async (req, reply) => {
    const net = await provider.getNetwork().catch(() => null);
    if (!net || Number(net.chainId) !== 31337) {
      return reply
        .code(403)
        .send({ error: 'Simulate leak is strictly restricted to chainId 31337' });
    }

    const body = (req.body ?? {}) as {
      passphrase?: string;
      seatId?: string;
      stripInvisible?: boolean;
      retype?: boolean;
      partialCount?: number;
    };

    let authorized = isAuthorizedConsole(req.headers.authorization);
    if (!authorized && typeof body.passphrase === 'string' && body.passphrase.length > 0) {
      try {
        const check = await loadOrCreateNodeKeystore({
          keystorePath: storage.keystorePath,
          passphrase: body.passphrase,
          kdf: 'scrypt',
        });
        const mat = await check.unlockSecrets();
        mat.evmPrivateKeyHex = '0x0';
        mat.x25519SecretKeyHex = '0x0';
        authorized = true;
      } catch {
        authorized = false;
      }
    }
    if (!authorized) {
      return reply
        .code(401)
        .send({ error: 'Unauthorized: centre console auth or passphrase required' });
    }

    const { examId } = req.params as { examId: string };
    const map = inMemoryPapers.get(examId);
    if (!map || map.size === 0) {
      return reply.code(409).send({ error: 'Exam not assembled in centre memory yet' });
    }

    const orderedPkgs = Array.from(map.values()).sort((a, b) => a.sectionIndex - b.sectionIndex);
    const seatMarks = orderedPkgs[0]?.seatMarks ?? [];
    const targetSeat = body.seatId?.trim() || undefined;
    const seatMark = targetSeat ? seatMarks.find((m) => m.seatId === targetSeat) : undefined;
    const zwPayload = seatMark?.zeroWidthPayload ?? '';

    const allQuestions = orderedPkgs.flatMap((pkg, sIdx) => {
      const sec =
        sIdx === 0 && zwPayload ? injectSeatMarkIntoSection(pkg.section, zwPayload) : pkg.section;
      return sec.questions.map((q) => ({ sectionTitle: sec.title, q }));
    });
    const totalQuestions = allQuestions.length;
    const keepCount =
      typeof body.partialCount === 'number' &&
      Number.isFinite(body.partialCount) &&
      body.partialCount > 0
        ? Math.min(totalQuestions, Math.floor(body.partialCount))
        : totalQuestions;

    const chosen = allQuestions.slice(0, keepCount);
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
    let text = chosen
      .map((item, idx) => {
        const opts = item.q.options
          .map((o, oi) => `  (${labels[oi] ?? String(oi + 1)}) ${o.text}`)
          .join('\n');
        return `Q${idx + 1}. ${item.q.stem}\n${opts}`;
      })
      .join('\n');

    if (body.stripInvisible || body.retype) {
      text = stripZeroWidth(text);
    }
    if (body.retype) {
      text = text
        .replace(/^Q(\d+)\.\s+/gm, '$1) ')
        .replace(/^\s+\(([A-F])\)\s+/gm, '$1. ')
        .replace(/\s{2,}/g, ' ')
        .replace(/\n\s*/g, '\n');
    }

    return {
      examId,
      centreIndex: config.centreIndex,
      seatId: seatMark?.seatId ?? targetSeat ?? null,
      totalQuestions,
      includedQuestions: chosen.length,
      optionsApplied: {
        stripInvisible: Boolean(body.stripInvisible),
        retype: Boolean(body.retype),
        partialCount: keepCount < totalQuestions ? keepCount : null,
      },
      leakedText: text,
    };
  });

  // Candidate CBT routes (served strictly from RAM, zero secrets/answers leaked to candidate)
  app.post('/cbt/login', async (req, reply) => {
    const body = (req.body ?? {}) as { examId?: string; seatId?: string; admitCode?: string };
    if (!body.examId || !body.seatId || !body.admitCode) {
      return reply.code(400).send({ error: 'examId, seatId, and admitCode are required' });
    }

    const authRes = await fetch(`${apiUrl}/auth/candidate/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ examId: body.examId, seatId: body.seatId, admitCode: body.admitCode }),
    });
    if (!authRes.ok) {
      const errBody = (await authRes.json().catch(() => ({}))) as { error?: string };
      return reply
        .code(authRes.status)
        .send({ error: errBody.error ?? 'Candidate login rejected' });
    }

    const cand = (await authRes.json()) as {
      examId: string;
      centreIndex: number;
      seatId: string;
      candidateName: string;
    };
    if (cand.centreIndex !== config.centreIndex) {
      return reply.code(403).send({
        error: `Seat ${cand.seatId} belongs to Centre ${cand.centreIndex + 1}, not Centre ${config.centreIndex + 1}`,
      });
    }

    const map = inMemoryPapers.get(cand.examId);
    if (!map || map.size === 0) {
      return reply.code(409).send({
        error: 'Centre vault is still locked; paper has not been decrypted into RAM yet',
      });
    }

    const protocol = connectProtocol(provider, config.addresses);
    const exam = (await protocol.examRegistry.getFunction('getExam')(BigInt(cand.examId))) as {
      state: bigint;
      startTime: bigint;
      endTime: bigint;
    };
    const stateNum = Number(exam.state);
    if (stateNum !== 3 && stateNum !== 4) {
      return reply
        .code(403)
        .send({ error: `Exam #${cand.examId} cannot accept candidates in state=${stateNum}` });
    }

    const cbtToken = bytesToHex(randomBytes(24));
    cbtTokens.set(cbtToken, { examId: cand.examId, seatId: cand.seatId });

    const sessionKey = `${cand.examId}:${cand.seatId}`;
    let sess = candidateSessions.get(sessionKey);
    if (!sess) {
      sess = {
        examId: cand.examId,
        seatId: cand.seatId,
        centreIndex: config.centreIndex,
        candidateName: cand.candidateName,
        answers: {},
        flaggedIds: [],
        visitedIds: [],
        currentSectionIndex: 0,
        submitted: false,
        startedAt: new Date().toISOString(),
      };
      candidateSessions.set(sessionKey, sess);
    }

    const evTs = new Date().toISOString();
    const list = pendingSessionBatches.get(cand.examId) ?? [];
    list.push({
      eventHash: to0xHex(
        sha256(
          utf8ToBytes(
            JSON.stringify({
              examId: cand.examId,
              centreIndex: config.centreIndex,
              seatId: cand.seatId,
              eventType: 'login',
              timestamp: evTs,
            }),
          ),
        ),
      ),
      eventType: 'login',
      timestamp: evTs,
    });
    pendingSessionBatches.set(cand.examId, list);

    return {
      ok: true,
      token: cbtToken,
      examId: cand.examId,
      centreIndex: config.centreIndex,
      seatId: cand.seatId,
      candidateName: cand.candidateName,
      examState: stateNum,
      startTime: Number(exam.startTime),
      endTime: Number(exam.endTime),
    };
  });

  app.get('/cbt/paper', async (req, reply) => {
    const auth = req.headers.authorization;
    const tok = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenMeta = tok ? cbtTokens.get(tok) : undefined;
    if (!tokenMeta) {
      return reply.code(401).send({ error: 'Invalid or expired CBT candidate token' });
    }

    const sess = candidateSessions.get(`${tokenMeta.examId}:${tokenMeta.seatId}`);
    if (!sess) return reply.code(404).send({ error: 'Candidate session not found' });

    const map = inMemoryPapers.get(tokenMeta.examId);
    if (!map || map.size === 0) {
      return reply.code(409).send({ error: 'Paper not assembled in centre RAM' });
    }

    const protocol = connectProtocol(provider, config.addresses);
    const exam = (await protocol.examRegistry.getFunction('getExam')(BigInt(tokenMeta.examId))) as {
      state: bigint;
      startTime: bigint;
      endTime: bigint;
    };
    const latestBlock = await provider.getBlock('latest');
    const chainNowSec = Number(latestBlock?.timestamp ?? Math.floor(Date.now() / 1000));
    const stateNum = Number(exam.state);

    if (stateNum !== 4) {
      return {
        status: stateNum === 3 ? 'waiting_start' : 'closed',
        examId: tokenMeta.examId,
        centreIndex: config.centreIndex,
        seatId: tokenMeta.seatId,
        candidateName: sess.candidateName,
        examState: stateNum,
        startTime: Number(exam.startTime),
        endTime: Number(exam.endTime),
        chainNowSec,
        savedState: {
          answers: sess.answers,
          flaggedIds: sess.flaggedIds,
          visitedIds: sess.visitedIds,
          currentSectionIndex: sess.currentSectionIndex,
          submitted: sess.submitted,
          scoreEarned: sess.scoreEarned,
          scoreTotal: sess.scoreTotal,
        },
        sections: [],
      };
    }

    const rawSections = Array.from(map.values()).sort((a, b) => a.sectionIndex - b.sectionIndex);
    const seatMark = rawSections[0]?.seatMarks?.find((m) => m.seatId === tokenMeta.seatId);
    const zwPayload = seatMark?.zeroWidthPayload ?? '';

    const candidateSections = rawSections.map((pkg, idx) => {
      const markedSec = idx === 0 ? injectSeatMarkIntoSection(pkg.section, zwPayload) : pkg.section;
      return {
        id: markedSec.id,
        title: markedSec.title,
        questions: markedSec.questions.map((q) => ({
          id: q.id,
          stem: q.stem,
          options: q.options,
          marks: q.marks,
        })),
      };
    });

    return {
      status: 'running',
      examId: tokenMeta.examId,
      centreIndex: config.centreIndex,
      seatId: tokenMeta.seatId,
      candidateName: sess.candidateName,
      seatCodewordDigest: seatMark
        ? to0xHex(sha256(utf8ToBytes(seatMark.seatCodewordHex))).slice(0, 18)
        : null,
      examState: stateNum,
      startTime: Number(exam.startTime),
      endTime: Number(exam.endTime),
      chainNowSec,
      sections: candidateSections,
      savedState: {
        answers: sess.answers,
        flaggedIds: sess.flaggedIds,
        visitedIds: sess.visitedIds,
        currentSectionIndex: sess.currentSectionIndex,
        submitted: sess.submitted,
        scoreEarned: sess.scoreEarned,
        scoreTotal: sess.scoreTotal,
        batchTxHash: sess.batchTxHash,
      },
    };
  });

  app.post('/cbt/event', async (req, reply) => {
    const auth = req.headers.authorization;
    const tok = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenMeta = tok ? cbtTokens.get(tok) : undefined;
    if (!tokenMeta) {
      return reply.code(401).send({ error: 'Invalid or expired CBT token' });
    }
    const sess = candidateSessions.get(`${tokenMeta.examId}:${tokenMeta.seatId}`);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    if (sess.submitted) return reply.code(400).send({ error: 'Exam already submitted' });

    const body = (req.body ?? {}) as {
      type: 'section_view' | 'save_answer' | 'flag_toggle' | 'clear_response';
      sectionIndex?: number;
      questionId?: string;
      optionId?: string;
      flagged?: boolean;
    };

    if (typeof body.sectionIndex === 'number') {
      sess.currentSectionIndex = body.sectionIndex;
    }
    if (body.questionId) {
      if (!sess.visitedIds.includes(body.questionId)) {
        sess.visitedIds.push(body.questionId);
      }
      if (body.type === 'save_answer' && body.optionId) {
        sess.answers[body.questionId] = body.optionId;
      } else if (body.type === 'clear_response') {
        delete sess.answers[body.questionId];
      } else if (body.type === 'flag_toggle') {
        const has = sess.flaggedIds.includes(body.questionId);
        const want = body.flagged ?? !has;
        if (want && !has) sess.flaggedIds.push(body.questionId);
        if (!want && has) sess.flaggedIds = sess.flaggedIds.filter((id) => id !== body.questionId);
      }
    }

    const evTs = new Date().toISOString();
    const batchList = pendingSessionBatches.get(tokenMeta.examId) ?? [];
    batchList.push({
      eventHash: to0xHex(
        sha256(
          utf8ToBytes(
            JSON.stringify({
              examId: tokenMeta.examId,
              centreIndex: config.centreIndex,
              seatId: tokenMeta.seatId,
              eventType: body.type,
              questionId: body.questionId ?? null,
              sectionIndex: body.sectionIndex ?? null,
              timestamp: evTs,
            }),
          ),
        ),
      ),
      eventType: body.type,
      timestamp: evTs,
    });
    pendingSessionBatches.set(tokenMeta.examId, batchList);

    return { ok: true, savedAnswersCount: Object.keys(sess.answers).length };
  });

  app.post('/cbt/submit', async (req, reply) => {
    const auth = req.headers.authorization;
    const tok = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenMeta = tok ? cbtTokens.get(tok) : undefined;
    if (!tokenMeta) {
      return reply.code(401).send({ error: 'Invalid or expired CBT token' });
    }
    const sess = candidateSessions.get(`${tokenMeta.examId}:${tokenMeta.seatId}`);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });

    const map = inMemoryPapers.get(tokenMeta.examId);
    if (!map) return reply.code(409).send({ error: 'Paper not assembled in RAM' });

    if (sess.submitted) {
      return {
        submitted: true,
        scoreEarned: sess.scoreEarned ?? 0,
        scoreTotal: sess.scoreTotal ?? 0,
        answeredCount: sess.answeredCount ?? 0,
        batchTxHash: sess.batchTxHash,
      };
    }

    let scoreEarned = 0;
    let scoreTotal = 0;
    let answeredCount = 0;
    for (const pkg of map.values()) {
      for (const q of pkg.section.questions) {
        const marks = q.marks ?? 1;
        scoreTotal += marks;
        const chosen = sess.answers[q.id];
        if (chosen !== undefined) {
          answeredCount++;
          if (chosen === q.correctOptionId) {
            scoreEarned += marks;
          }
        }
      }
    }

    const submitTs = new Date().toISOString();
    const events = pendingSessionBatches.get(tokenMeta.examId) ?? [];
    events.push({
      eventHash: to0xHex(
        sha256(
          utf8ToBytes(
            JSON.stringify({
              examId: tokenMeta.examId,
              centreIndex: config.centreIndex,
              seatId: tokenMeta.seatId,
              eventType: 'submit',
              answeredCount,
              timestamp: submitTs,
            }),
          ),
        ),
      ),
      eventType: 'submit',
      timestamp: submitTs,
    });

    const leaves = events.map((e) => utf8ToBytes(e.eventHash));
    const tree = StandardMerkleTree.fromEncodedLeaves(leaves);
    pendingSessionBatches.set(tokenMeta.examId, []);

    const anchorRes = await withSecrets(async (signer) => {
      const protocol = connectProtocol(signer, config.addresses);
      const tx = await protocol.auditLog.getFunction('anchorBatch')(
        BigInt(tokenMeta.examId),
        0,
        tree.root,
        leaves.length,
      );
      await tx.wait();
      return { txHash: tx.hash as string, batchMerkleRoot: tree.root, itemCount: leaves.length };
    });

    sess.submitted = true;
    sess.scoreEarned = scoreEarned;
    sess.scoreTotal = scoreTotal;
    sess.answeredCount = answeredCount;
    sess.batchTxHash = anchorRes.txHash;

    // Best-effort non-secret score report to API DB (no answers or plaintext)
    await fetch(`${apiUrl}/exams/${encodeURIComponent(tokenMeta.examId)}/submissions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        centreIndex: config.centreIndex,
        seatId: tokenMeta.seatId,
        scoreEarned,
        scoreTotal,
        answeredCount,
      }),
    }).catch(() => {});

    return {
      submitted: true,
      scoreEarned,
      scoreTotal,
      answeredCount,
      ...anchorRes,
    };
  });

  // Replacement terminal unlock enforcing identical >=3 threshold rule
  app.post('/cbt/replacement-unlock', async (req, reply) => {
    const body = (req.body ?? {}) as { examId?: string };
    if (!body.examId) return reply.code(400).send({ error: 'examId is required' });
    inMemoryPapers.delete(body.examId);
    try {
      const assembled = await assembleExam(body.examId);
      return {
        unlocked: true,
        thresholdEnforced: 3,
        ...assembled,
      };
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  // Anchor a Print Station job batch on AuditLog (logType = 1)
  app.post('/print/anchor-batch', async (req, reply) => {
    if (!isAuthorizedConsole(req.headers.authorization)) {
      return reply.code(401).send({ error: 'Unauthorized: valid centre console token required' });
    }
    const body = (req.body ?? {}) as {
      examId?: string;
      jobRecords?: Array<{
        seatId: string;
        pdfHash: string;
        operator: string;
        copies: number;
        status: string;
        timestamp: string;
      }>;
    };
    if (!body.examId || !Array.isArray(body.jobRecords) || body.jobRecords.length === 0) {
      return reply.code(400).send({ error: 'examId and non-empty jobRecords are required' });
    }
    try {
      const leaves = body.jobRecords.map((r) => utf8ToBytes(JSON.stringify(r)));
      const tree = StandardMerkleTree.fromEncodedLeaves(leaves);
      const res = await withSecrets(async (signer) => {
        const protocol = connectProtocol(signer, config.addresses);
        const exam = (await protocol.examRegistry.getFunction('getExam')(BigInt(body.examId!))) as {
          state: bigint;
        };
        const tx = await protocol.auditLog.getFunction('anchorBatch')(
          BigInt(body.examId!),
          1,
          tree.root,
          leaves.length,
        );
        await tx.wait();
        return {
          txHash: tx.hash as string,
          batchMerkleRoot: tree.root,
          itemCount: leaves.length,
          examState: Number(exam.state),
        };
      });
      return res;
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  return {
    v2,
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    registerPublicKeyOnChain,
    assembleExam,
    getDecryptedSectionsCount: (examId: string) => inMemoryPapers.get(examId)?.size ?? 0,
  };
}
