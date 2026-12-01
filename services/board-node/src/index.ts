import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { connectProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmEncrypt,
  eciesEncrypt,
  feldmanSplitBytes,
  hashStandardLeaf,
  hexToBytes,
  keccak256,
  loadOrCreateNodeKeystore,
  randomBytes,
  serializeAesGcm,
  serializeEciesForRelay,
  sha256,
  to0xHex,
  utf8ToBytes,
  zeroise,
  zeroiseShare,
  type Hex32,
} from '@paperguard/crypto';
import {
  encryptTracingReference,
  generateExamVariants,
  validateExamPaper,
} from '@paperguard/watermark';
import { BoardStorage } from './storage.js';

const PrepareExamSchema = z.object({
  examId: z.string().regex(/^\d+$/),
  paper: z.unknown(),
  centreIds: z.array(z.string().min(1)).min(1),
  seatsPerCentre: z.array(z.string().min(1)).min(1),
  schedule: z.object({
    releaseWindowStart: z.number().int().positive(),
    releaseWindowEnd: z.number().int().positive(),
    startTime: z.number().int().positive(),
    endTime: z.number().int().positive(),
  }),
});

export interface BoardNodeConfig {
  dataDir: string;
  passphrase: string;
  evmPrivateKeyHex?: `0x${string}`;
  rpcUrl: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
}

export async function createBoardNode(config: BoardNodeConfig): Promise<{
  app: FastifyInstance;
  storage: BoardStorage;
  address: string;
  x25519PublicKeyHex: `0x${string}`;
  prepareAndLock: (input: z.infer<typeof PrepareExamSchema>) => Promise<{
    examId: string;
    paperHash: Hex32;
    codewordMerkleRoot: Hex32;
    commitmentMerkleRoot: Hex32;
    variantMerkleRoot: Hex32;
    txHashes: string[];
  }>;
}> {
  const storage = new BoardStorage(config.dataDir);
  const identity = await loadOrCreateNodeKeystore({
    keystorePath: storage.keystorePath,
    passphrase: config.passphrase,
    evmPrivateKeyHex: config.evmPrivateKeyHex,
    includeTracingKey: true,
    kdf: 'scrypt',
  });

  const provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });

  async function withBoardSigner<T>(
    fn: (signer: NonceManager, tracingKey: Uint8Array, boardPubKey: `0x${string}`) => Promise<T>,
  ): Promise<T> {
    const material = await identity.unlockSecrets();
    const tracingKey = hexToBytes(material.tracingMasterKeyHex!);
    const wallet = new NonceManager(new Wallet(material.evmPrivateKeyHex, provider));
    try {
      return await fn(wallet, tracingKey, material.x25519PublicKeyHex);
    } finally {
      material.evmPrivateKeyHex = '0x0';
      material.x25519SecretKeyHex = '0x0';
      zeroise(tracingKey);
    }
  }

  async function postJson<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  const prepareAndLock = async (rawInput: z.infer<typeof PrepareExamSchema>) => {
    const input = PrepareExamSchema.parse(rawInput);
    const paper = validateExamPaper(input.paper);
    const masterSeed = randomBytes(32);

    const sensitiveBuffers: Uint8Array[] = [masterSeed];
    const txHashes: string[] = [];

    try {
      return await withBoardSigner(async (signer, tracingKey, boardPubKey) => {
        const protocol = connectProtocol(signer, config.addresses);
        const custodianAddrs = (await protocol.custodyRegistry.getFunction(
          'getCustodians',
        )()) as string[];
        if (custodianAddrs.length !== 5) {
          throw new Error(`Expected 5 registered custodians, found ${custodianAddrs.length}`);
        }

        const custodianPubKeys: `0x${string}`[] = [];
        for (const addr of custodianAddrs) {
          const info = (await protocol.custodyRegistry.getFunction('custodians')(addr)) as {
            x25519PublicKey: `0x${string}`;
          };
          custodianPubKeys.push(info.x25519PublicKey);
        }

        const { variants, tracingReference } = generateExamVariants(paper, {
          masterSeed,
          centreIds: input.centreIds,
          seatsPerCentre: input.seatsPerCentre,
          assumedColluders: 3,
          codeLength: 160,
        });

        // Build codeword-table Merkle tree (committed BEFORE distribution)
        const codewordLeaves: Uint8Array[] = [];
        for (const v of variants) {
          for (const sm of v.seatMarks) {
            codewordLeaves.push(
              utf8ToBytes(
                JSON.stringify({
                  examId: input.examId,
                  centreId: v.centreId,
                  seatId: sm.seatId,
                  codewordDigest: to0xHex(sha256(utf8ToBytes(sm.seatCodewordHex))),
                }),
              ),
            );
          }
        }
        const codewordTree = StandardMerkleTree.fromEncodedLeaves(codewordLeaves);

        // Encrypt per-(centre, section) variant with CSPRNG K(c,s), split K, upload ciphertext to relay
        const commitmentEntries: Array<{
          centreIndex: number;
          sectionIndex: number;
          commitments: Hex32[];
        }> = [];
        const variantLeafHashes: Hex32[] = [];
        const variantLeafPayloadByKey = new Map<
          string,
          { blobHash: string; variantLeafHash: Hex32 }
        >();
        const splitsByKey = new Map<string, ReturnType<typeof feldmanSplitBytes>>();

        for (const v of variants) {
          for (let sectionIndex = 0; sectionIndex < v.sections.length; sectionIndex++) {
            const section = v.sections[sectionIndex]!;
            const key = randomBytes(32);
            const variantBytes = utf8ToBytes(
              JSON.stringify({
                examId: input.examId,
                centreIndex: v.centreIndex,
                centreId: v.centreId,
                sectionIndex,
                section,
              }),
            );
            sensitiveBuffers.push(key, variantBytes);

            const aad = utf8ToBytes(
              `paperguard:paper:v1:${input.examId}:${v.centreIndex}:${sectionIndex}`,
            );
            const enc = aes256GcmEncrypt(key, variantBytes, aad);
            const ciphertextB64 = Buffer.from(JSON.stringify(serializeAesGcm(enc))).toString(
              'base64',
            );
            const expectedBlobHash = to0xHex(
              sha256(new Uint8Array(Buffer.from(ciphertextB64, 'base64'))),
            );
            const uploaded = await postJson<{ hash: string }>(`${config.relayUrl}/blobs`, {
              ciphertextB64,
              expectedHash: expectedBlobHash,
            });

            const variantHash = to0xHex(sha256(variantBytes));
            const leafHash = hashStandardLeaf(
              utf8ToBytes(
                JSON.stringify({
                  examId: input.examId,
                  centreIndex: v.centreIndex,
                  sectionIndex,
                  variantHash,
                }),
              ),
            );
            variantLeafHashes.push(leafHash);

            const split = feldmanSplitBytes(key, 5, 3);
            const mapKey = `${v.centreIndex}:${sectionIndex}`;
            variantLeafPayloadByKey.set(mapKey, {
              blobHash: uploaded.hash,
              variantLeafHash: leafHash,
            });
            splitsByKey.set(mapKey, split);
            commitmentEntries.push({
              centreIndex: v.centreIndex,
              sectionIndex,
              commitments: split.flatCommitments,
            });

            zeroise(key, variantBytes);
          }
        }

        const commitmentTree = new CommitmentMerkleTree(commitmentEntries);
        const variantTree = StandardMerkleTree.fromLeafHashes(variantLeafHashes);
        const paperHash = to0xHex(
          sha256(
            utf8ToBytes(
              JSON.stringify({
                variantRoot: variantTree.root,
                sectionCount: paper.sections.length,
              }),
            ),
          ),
        );

        // Encrypt & post each custodian's shares to relay BEFORE lock
        let variantIdx = 0;
        for (const v of variants) {
          for (let sectionIndex = 0; sectionIndex < v.sections.length; sectionIndex++) {
            const mapKey = `${v.centreIndex}:${sectionIndex}`;
            const split = splitsByKey.get(mapKey)!;
            const meta = variantLeafPayloadByKey.get(mapKey)!;
            const commitmentProof = commitmentTree.getProof(v.centreIndex, sectionIndex);
            const variantProof = variantTree.getProof(variantIdx++);

            for (let custIdx = 0; custIdx < 5; custIdx++) {
              const share = split.shares[custIdx]!;
              const sharePayload = utf8ToBytes(
                JSON.stringify({
                  examId: input.examId,
                  centreIndex: v.centreIndex,
                  sectionIndex,
                  share: {
                    index: share.index,
                    byteLength: share.byteLength,
                    limbValues: share.limbValues.map((x) => x.toString(16)),
                  },
                  commitmentsByLimb: split.commitmentsByLimb,
                  flatCommitments: split.flatCommitments,
                  commitmentProof,
                  blobHash: meta.blobHash,
                  variantLeafHash: meta.variantLeafHash,
                  variantProof,
                }),
              );
              sensitiveBuffers.push(sharePayload);

              const custPubKeyHex = custodianPubKeys[custIdx]!;
              const aad = utf8ToBytes(
                `paperguard:b2c:${input.examId}:${v.centreIndex}:${sectionIndex}:${custIdx + 1}`,
              );
              const envelope = eciesEncrypt(hexToBytes(custPubKeyHex), sharePayload, aad);
              const serializedEnv = serializeEciesForRelay(envelope);
              const deliveryHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(serializedEnv))));

              await postJson(`${config.relayUrl}/mailboxes/${custPubKeyHex}/messages`, {
                senderPubKeyHex: boardPubKey,
                examId: input.examId,
                centreIndex: v.centreIndex,
                sectionIndex,
                kind: 'board_to_custodian',
                envelope: serializedEnv,
                deliveryHash,
              });
              zeroise(sharePayload);
              zeroiseShare(share);
            }
          }
        }

        // Anchor on-chain: createExam -> commitCodewordRoot -> setExamCommitments -> lockExam
        const examIdBig = BigInt(input.examId);
        const tx1 = await protocol.examRegistry.getFunction('createExam')(
          examIdBig,
          paperHash,
          paper.sections.length,
          variants.length,
          input.schedule.releaseWindowStart,
          input.schedule.releaseWindowEnd,
          input.schedule.startTime,
          input.schedule.endTime,
        );
        txHashes.push(tx1.hash);
        await tx1.wait();

        const tx2 = await protocol.examRegistry.getFunction('commitCodewordRoot')(
          examIdBig,
          codewordTree.root,
        );
        txHashes.push(tx2.hash);
        await tx2.wait();

        const tx3 = await protocol.examRegistry.getFunction('setExamCommitments')(
          examIdBig,
          commitmentTree.root,
          variantTree.root,
        );
        txHashes.push(tx3.hash);
        await tx3.wait();

        const tx4 = await protocol.examRegistry.getFunction('lockExam')(examIdBig);
        txHashes.push(tx4.hash);
        await tx4.wait();

        // Store ONLY encrypted tracing reference on disk
        const encryptedRef = encryptTracingReference(tracingReference, tracingKey);
        storage.saveEncryptedTracingReference(input.examId, encryptedRef);

        // Zeroise in-memory tracing reference codewords
        for (const cw of tracingReference.codebook.codewords) cw.fill(0);
        for (const sig of tracingReference.centreSignatures) sig.zeroWidthTagBits.fill(0);

        storage.savePublicExamRecord({
          examId: input.examId,
          paperHash,
          codewordMerkleRoot: codewordTree.root,
          commitmentMerkleRoot: commitmentTree.root,
          variantMerkleRoot: variantTree.root,
          txHashes,
          createdAt: new Date().toISOString(),
        });

        return {
          examId: input.examId,
          paperHash,
          codewordMerkleRoot: codewordTree.root,
          commitmentMerkleRoot: commitmentTree.root,
          variantMerkleRoot: variantTree.root,
          txHashes,
        };
      });
    } finally {
      zeroise(...sensitiveBuffers);
    }
  };

  const app = Fastify({ logger: false });

  app.get('/health', async () => ({
    ok: true,
    service: 'board-node',
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
  }));

  app.post('/exams/prepare-and-lock', async (req, reply) => {
    try {
      return await prepareAndLock(req.body as z.infer<typeof PrepareExamSchema>);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  for (const action of [
    ['open-window', 'openReleaseWindow'],
    ['start', 'startExam'],
    ['close', 'closeExam'],
  ] as const) {
    app.post(`/exams/:examId/${action[0]}`, async (req, reply) => {
      const { examId } = req.params as { examId: string };
      try {
        return await withBoardSigner(async (signer) => {
          const protocol = connectProtocol(signer, config.addresses);
          const tx = await protocol.examRegistry.getFunction(action[1])(BigInt(examId));
          await tx.wait();
          return { examId, txHash: tx.hash };
        });
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  return {
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    prepareAndLock,
  };
}
