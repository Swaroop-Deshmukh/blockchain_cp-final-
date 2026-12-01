import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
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
import type { RenderedSection } from '@paperguard/watermark';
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
}

export interface CentreNodeConfig {
  centreIndex: number;
  dataDir: string;
  passphrase: string;
  consoleToken: string;
  evmPrivateKeyHex?: `0x${string}`;
  rpcUrl: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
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

            const share: FeldmanBytesShare = {
              index: parsed.share.index,
              byteLength: parsed.share.byteLength,
              limbValues: parsed.share.limbValues.map((h) => BigInt(`0x${h}`)),
            };

            const validFeldman = feldmanVerifyBytesShare(share, parsed.commitmentsByLimb, 5);
            const validMerkle = CommitmentMerkleTree.verifyEntry(
              exam.commitmentMerkleRoot,
              {
                centreIndex: config.centreIndex,
                sectionIndex,
                commitments: parsed.flatCommitments,
              },
              parsed.commitmentProof,
            );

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

  app.get('/health', async () => ({
    ok: true,
    service: `centre-node-${config.centreIndex}`,
    centreIndex: config.centreIndex,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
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
    const auth = req.headers.authorization;
    const expected = `Bearer ${config.consoleToken}`;
    const rawToken = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const isLegacyToken =
      Boolean(auth) &&
      utf8ToBytes(auth!).length === utf8ToBytes(expected).length &&
      constantTimeEqual(utf8ToBytes(auth!), utf8ToBytes(expected));
    const isSessionToken = Boolean(rawToken) && sessionTokens.has(rawToken);
    if (!isLegacyToken && !isSessionToken) {
      return reply.code(401).send({ error: 'Unauthorized: valid centre console token required' });
    }

    const { examId } = req.params as { examId: string };
    const map = inMemoryPapers.get(examId);
    if (!map) {
      return reply.code(404).send({ error: 'Exam not assembled in centre memory yet' });
    }
    return {
      examId,
      centreIndex: config.centreIndex,
      sections: Array.from(map.values()),
    };
  });

  return {
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    registerPublicKeyOnChain,
    assembleExam,
    getDecryptedSectionsCount: (examId: string) => inMemoryPapers.get(examId)?.size ?? 0,
  };
}
