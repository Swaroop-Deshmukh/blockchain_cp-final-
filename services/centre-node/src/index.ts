import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import { connectProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmDecrypt,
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
    envelope: {
      ephemeralPublicKey: string;
      nonce: string;
      ciphertext: string;
      tag: string;
    };
  }>;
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

  const assembleExam = async (examId: string) => {
    return withSecrets(async (signer, xSk, myPubKeyHex) => {
      const protocol = connectProtocol(signer, config.addresses);
      const examIdBig = BigInt(examId);
      const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
        sectionCount: bigint;
        commitmentMerkleRoot: Hex32;
        variantMerkleRoot: Hex32;
      };

      if (Number(exam.state) < 3 || Number(exam.state) === 6) {
        throw new Error(
          `Exam ${examId} is not in Released/Running state (state=${Number(exam.state)})`,
        );
      }

      const mbRes = await fetch(
        `${config.relayUrl}/mailboxes/${myPubKeyHex}/messages?examId=${encodeURIComponent(examId)}&kind=custodian_to_centre`,
      );
      if (!mbRes.ok) {
        throw new Error(`Relay mailbox fetch failed: ${mbRes.status}`);
      }
      const { messages } = (await mbRes.json()) as RelayMailboxResponse;

      const messagesBySection = new Map<number, typeof messages>();
      for (const m of messages) {
        if (m.centreIndex !== config.centreIndex) continue;
        const arr = messagesBySection.get(m.sectionIndex) ?? [];
        arr.push(m);
        messagesBySection.set(m.sectionIndex, arr);
      }

      const sectionCount = Number(exam.sectionCount);
      const assembledMap = new Map<number, DecryptedSectionPackage>();
      let rejectedSharesCount = 0;

      for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex++) {
        const secMsgs = messagesBySection.get(sectionIndex) ?? [];
        const validShares: FeldmanBytesShare[] = [];
        const seenIndices = new Set<number>();
        let blobHash: string | null = null;
        let variantProof: Hex32[] | null = null;

        for (const msg of secMsgs) {
          let plainShareBytes: Uint8Array | null = null;
          try {
            // Try candidate custodian index 1..5 in AAD (or parse index after trying? AAD includes share.index)
            // Note: envelope sender is custodian, try matching share index 1..5 in AAD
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
              rejectedSharesCount++;
              continue;
            }
            if (parsed.centreIndex !== config.centreIndex || parsed.sectionIndex !== sectionIndex) {
              rejectedSharesCount++;
              continue;
            }
            if (seenIndices.has(parsed.share.index)) {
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
              rejectedSharesCount++;
              continue;
            }

            seenIndices.add(share.index);
            validShares.push(share);
            blobHash = blobHash ?? parsed.blobHash;
            variantProof = variantProof ?? parsed.variantProof;
          } finally {
            zeroise(plainShareBytes);
          }
        }

        if (validShares.length < 3 || !blobHash || !variantProof) {
          for (const s of validShares) zeroiseShare(s);
          throw new Error(
            `Insufficient valid shares for centre=${config.centreIndex} section=${sectionIndex}: need 3, got ${validShares.length} (rejected=${rejectedSharesCount})`,
          );
        }

        let reconstructedKey: Uint8Array | null = null;
        let decryptedBytes: Uint8Array | null = null;
        try {
          reconstructedKey = feldmanCombineBytes(validShares.slice(0, 3), 3, 5);
          const blobRes = await fetch(`${config.relayUrl}/blobs/${blobHash}`);
          if (!blobRes.ok) {
            throw new Error(`Failed to fetch blob ${blobHash}`);
          }
          const blob = (await blobRes.json()) as { ciphertextB64: string };
          const sealed = JSON.parse(
            Buffer.from(blob.ciphertextB64, 'base64').toString('utf8'),
          ) as SerializedAesGcm;
          const paperAad = utf8ToBytes(
            `paperguard:paper:v1:${examId}:${config.centreIndex}:${sectionIndex}`,
          );
          decryptedBytes = aes256GcmDecrypt(reconstructedKey, deserializeAesGcm(sealed), paperAad);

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
            variantProof,
          );
          if (!validVariant) {
            throw new Error(
              `Variant Merkle verification failed for centre=${config.centreIndex} section=${sectionIndex}`,
            );
          }

          const decryptedPkg = JSON.parse(bytesToUtf8(decryptedBytes)) as DecryptedSectionPackage;
          assembledMap.set(sectionIndex, decryptedPkg);
        } finally {
          zeroise(reconstructedKey, decryptedBytes);
          for (const s of validShares) zeroiseShare(s);
        }
      }

      inMemoryPapers.set(examId, assembledMap);
      storage.recordAssembly({
        examId,
        centreIndex: config.centreIndex,
        assembledSections: assembledMap.size,
        rejectedSharesCount,
        assembledAt: new Date().toISOString(),
      });

      return {
        examId,
        centreIndex: config.centreIndex,
        assembledSections: assembledMap.size,
        rejectedSharesCount,
      };
    });
  };

  const app = Fastify({ logger: false });

  app.get('/health', async () => ({
    ok: true,
    service: `centre-node-${config.centreIndex}`,
    centreIndex: config.centreIndex,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
  }));

  app.post('/exams/:examId/assemble', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await assembleExam(examId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Strictly authenticated console endpoint: ONLY place decrypted paper is returned
  app.get('/console/exams/:examId', async (req, reply) => {
    const auth = req.headers.authorization;
    const expected = `Bearer ${config.consoleToken}`;
    if (!auth || !constantTimeEqual(utf8ToBytes(auth), utf8ToBytes(expected))) {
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
