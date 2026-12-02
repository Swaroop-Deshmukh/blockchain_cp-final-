import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import {
  connectProtocol,
  decodeContractError,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmEncrypt,
  bytesToHex,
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
import { PrepareV2Schema, V2_PIPELINE_STEPS, createBoardV2, type PrepareV2Input } from './v2.js';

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

export interface BoardProgressStep {
  stepId: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
  txHash?: string;
  timestamp: string;
}

export interface BoardPrepareResult {
  examId: string;
  paperHash: Hex32;
  codewordMerkleRoot: Hex32;
  commitmentMerkleRoot: Hex32;
  variantMerkleRoot: Hex32;
  txHashes: string[];
}

export interface BoardJobRecord {
  jobId: string;
  examId: string;
  status: 'running' | 'completed' | 'failed';
  steps: BoardProgressStep[];
  result?: BoardPrepareResult;
  error?: string;
}

const BOARD_PIPELINE_STEPS: Array<{ stepId: string; label: string }> = [
  { stepId: 'validate_paper', label: 'Validate paper schema & generate watermarks' },
  { stepId: 'codeword_tree', label: 'Build Tardos codeword Merkle tree' },
  { stepId: 'encrypt_and_upload', label: 'Generate K(c,s), AES-256-GCM encrypt & upload blobs' },
  {
    stepId: 'feldman_and_mailbox',
    label: 'Feldman-split K(c,s) (n=5, t=3) & deliver custodian shares',
  },
  { stepId: 'chain_create', label: 'Anchor ExamCreated on ExamRegistry' },
  { stepId: 'chain_codeword_root', label: 'Commit codeword Merkle root (pre-distribution)' },
  { stepId: 'chain_commitments', label: 'Commit Feldman & variant Merkle roots' },
  { stepId: 'chain_lock', label: 'Lock exam state on chain' },
  { stepId: 'tracing_ref_and_zeroise', label: 'Encrypt tracing ref & zeroise memory buffers' },
];

export interface BoardNodeConfig {
  dataDir: string;
  passphrase: string;
  evmPrivateKeyHex?: `0x${string}`;
  rpcUrl: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
  /** Beacon registered on DoubleLockRegistry used for v2 exams. */
  beaconId?: string;
}

export async function createBoardNode(config: BoardNodeConfig): Promise<{
  app: FastifyInstance;
  storage: BoardStorage;
  address: string;
  x25519PublicKeyHex: `0x${string}`;
  prepareAndLock: (
    input: z.infer<typeof PrepareExamSchema>,
    onProgress?: (step: BoardProgressStep) => void,
  ) => Promise<BoardPrepareResult>;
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

  const v2 = createBoardV2({
    relayUrl: config.relayUrl,
    addresses: config.addresses,
    provider,
    storage,
    defaultBeaconId: config.beaconId ?? config.addresses.beaconId,
    withBoardSigner,
  });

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

  const prepareAndLock = async (
    rawInput: z.infer<typeof PrepareExamSchema>,
    onProgress?: (step: BoardProgressStep) => void,
  ): Promise<BoardPrepareResult> => {
    const emit = (
      stepId: string,
      status: 'running' | 'done' | 'failed',
      extra?: { detail?: string; txHash?: string },
    ) => {
      const def = BOARD_PIPELINE_STEPS.find((s) => s.stepId === stepId);
      onProgress?.({
        stepId,
        label: def?.label ?? stepId,
        status,
        detail: extra?.detail,
        txHash: extra?.txHash,
        timestamp: new Date().toISOString(),
      });
    };

    emit('validate_paper', 'running');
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
        emit('validate_paper', 'done', {
          detail: `${variants.length} centre variants · ${paper.sections.length} section(s)`,
        });

        emit('codeword_tree', 'running');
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
        emit('codeword_tree', 'done', {
          detail: `${codewordLeaves.length} seat codewords hashed`,
        });

        emit('encrypt_and_upload', 'running');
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
        const totalBlobs = variants.reduce((acc, v) => acc + v.sections.length, 0);
        let uploadedBlobs = 0;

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
                seatMarks: sectionIndex === 0 ? v.seatMarks : undefined,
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
            uploadedBlobs++;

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
        emit('encrypt_and_upload', 'done', {
          detail: `${uploadedBlobs}/${totalBlobs} encrypted ciphertexts uploaded`,
        });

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

        emit('feldman_and_mailbox', 'running');
        // Encrypt & post each custodian's shares to relay BEFORE lock
        let variantIdx = 0;
        let envelopesPosted = 0;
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
              envelopesPosted++;
              zeroise(sharePayload);
              zeroiseShare(share);
            }
          }
        }
        emit('feldman_and_mailbox', 'done', {
          detail: `${envelopesPosted} ECIES share envelopes routed to relay mailboxes`,
        });

        // Anchor on-chain: createExam -> commitCodewordRoot -> setExamCommitments -> lockExam
        const examIdBig = BigInt(input.examId);
        emit('chain_create', 'running');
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
        emit('chain_create', 'done', { txHash: tx1.hash });

        emit('chain_codeword_root', 'running');
        const tx2 = await protocol.examRegistry.getFunction('commitCodewordRoot')(
          examIdBig,
          codewordTree.root,
        );
        txHashes.push(tx2.hash);
        await tx2.wait();
        emit('chain_codeword_root', 'done', { txHash: tx2.hash });

        emit('chain_commitments', 'running');
        const tx3 = await protocol.examRegistry.getFunction('setExamCommitments')(
          examIdBig,
          commitmentTree.root,
          variantTree.root,
        );
        txHashes.push(tx3.hash);
        await tx3.wait();
        emit('chain_commitments', 'done', { txHash: tx3.hash });

        emit('chain_lock', 'running');
        const tx4 = await protocol.examRegistry.getFunction('lockExam')(examIdBig);
        txHashes.push(tx4.hash);
        await tx4.wait();
        emit('chain_lock', 'done', { txHash: tx4.hash });

        emit('tracing_ref_and_zeroise', 'running');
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
        emit('tracing_ref_and_zeroise', 'done', {
          detail: 'Encrypted tracing reference saved; secret buffers zeroised',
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
  await app.register(cors, { origin: true });

  const jobs = new Map<string, BoardJobRecord>();
  const jobListeners = new Map<string, Set<(job: BoardJobRecord) => void>>();

  const notifyJob = (jobId: string) => {
    const job = jobs.get(jobId);
    if (!job) return;
    const listeners = jobListeners.get(jobId);
    if (listeners) {
      for (const fn of listeners) fn(job);
    }
  };

  app.get('/health', async () => ({
    ok: true,
    service: 'board-node',
    version: '0.1.0',
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
  }));

  app.get('/protocol', async () => ({
    addresses: config.addresses,
    boardAddress: identity.evmAddress,
  }));

  app.post('/console/unlock', async (req, reply) => {
    const body = (req.body ?? {}) as { passphrase?: string; siweMessage?: string };
    if (!body.passphrase || typeof body.passphrase !== 'string') {
      return reply.code(400).send({ error: 'Passphrase is required' });
    }
    try {
      const check = await loadOrCreateNodeKeystore({
        keystorePath: storage.keystorePath,
        passphrase: body.passphrase,
        kdf: 'scrypt',
      });
      let siweSignature: string | undefined;
      const mat = await check.unlockSecrets();
      try {
        if (body.siweMessage) {
          siweSignature = await new Wallet(mat.evmPrivateKeyHex).signMessage(body.siweMessage);
        }
      } finally {
        mat.evmPrivateKeyHex = '0x0';
        mat.x25519SecretKeyHex = '0x0';
        mat.tracingMasterKeyHex = undefined;
      }
      const token = bytesToHex(randomBytes(24));
      return { ok: true, token, address: identity.evmAddress, siweSignature };
    } catch {
      return reply.code(401).send({ error: 'Invalid board keystore passphrase' });
    }
  });

  app.get('/exams/records', async () => ({
    records: storage.loadAllPublicExamRecords(),
  }));

  app.post('/exams/prepare-and-lock', async (req, reply) => {
    try {
      return await prepareAndLock(req.body as z.infer<typeof PrepareExamSchema>);
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post('/exams/prepare-and-lock/start', async (req, reply) => {
    let parsedInput: z.infer<typeof PrepareExamSchema>;
    const isDoubleLock =
      (req.body as { releaseMode?: string } | null)?.releaseMode === 'double_lock';
    try {
      parsedInput = isDoubleLock
        ? PrepareV2Schema.parse(req.body)
        : PrepareExamSchema.parse(req.body);
      validateExamPaper(parsedInput.paper);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }

    const jobId = `job-${parsedInput.examId}-${Date.now()}`;
    const job: BoardJobRecord = {
      jobId,
      examId: parsedInput.examId,
      status: 'running',
      steps: (isDoubleLock ? V2_PIPELINE_STEPS : BOARD_PIPELINE_STEPS).map((s) => ({
        stepId: s.stepId,
        label: s.label,
        status: 'pending',
        timestamp: new Date().toISOString(),
      })),
    };
    jobs.set(jobId, job);

    const runner = isDoubleLock
      ? (input: typeof parsedInput, cb: (ev: BoardProgressStep) => void) =>
          v2.prepareAndLockV2(input as PrepareV2Input, cb) as unknown as Promise<BoardPrepareResult>
      : prepareAndLock;
    void runner(parsedInput, (ev) => {
      const idx = job.steps.findIndex((s) => s.stepId === ev.stepId);
      if (idx >= 0) {
        job.steps[idx] = ev;
      } else {
        job.steps.push(ev);
      }
      notifyJob(jobId);
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        notifyJob(jobId);
      })
      .catch((err) => {
        job.status = 'failed';
        job.error = decodeContractError(err);
        const runningStep = job.steps.find((s) => s.status === 'running');
        if (runningStep) {
          runningStep.status = 'failed';
          runningStep.detail = job.error;
        }
        notifyJob(jobId);
      });

    return reply.code(202).send({ jobId, examId: parsedInput.examId });
  });

  app.get('/jobs/:jobId', async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    const job = jobs.get(jobId);
    if (!job) return reply.code(404).send({ error: 'Job not found' });
    return job;
  });

  app.get('/jobs/:jobId/stream', async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    const job = jobs.get(jobId);
    if (!job) return reply.code(404).send({ error: 'Job not found' });

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    const writeSnapshot = (snapshot: BoardJobRecord) => {
      reply.raw.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      if (snapshot.status === 'completed' || snapshot.status === 'failed') {
        cleanup();
        reply.raw.end();
      }
    };

    const listeners = jobListeners.get(jobId) ?? new Set();
    jobListeners.set(jobId, listeners);
    const onUpdate = (updated: BoardJobRecord) => writeSnapshot(updated);
    const cleanup = () => {
      listeners.delete(onUpdate);
      req.raw.off('close', cleanup);
    };

    listeners.add(onUpdate);
    req.raw.on('close', cleanup);
    writeSnapshot(job);
    return reply;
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
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });
  }

  v2.registerRoutes(app);

  // Strictly post-exam: releases encrypted tracing reference + ephemeral verification key ONLY after Closed & endTime
  app.post('/exams/:examId/release-tracing', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    const encRef = storage.loadEncryptedTracingReference(examId);
    if (!encRef) {
      return reply
        .code(404)
        .send({ error: `No encrypted tracing reference found for exam ${examId}` });
    }
    try {
      return await withBoardSigner(async (signer, tracingKey) => {
        const protocol = connectProtocol(signer, config.addresses);
        const examIdBig = BigInt(examId);
        const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
          state: bigint;
          endTime: bigint;
          tracingReferenceHash: Hex32;
          paperHash: Hex32;
        };
        const stateNum = Number(exam.state);
        if (stateNum !== 5 && stateNum !== 7) {
          return reply.code(403).send({
            error: `Tracing reference locked until exam is Closed/Audited (state=${stateNum})`,
          });
        }
        const latestBlock = await provider.getBlock('latest');
        const chainNow = Number(latestBlock?.timestamp ?? 0);
        if (chainNow < Number(exam.endTime)) {
          return reply.code(403).send({
            error: `ExamNotEnded: chainTime=${chainNow} < endTime=${Number(exam.endTime)}`,
          });
        }

        const tracingReferenceHash = to0xHex(sha256(utf8ToBytes(JSON.stringify(encRef))));
        let publishTxHash: string | undefined;
        if (exam.tracingReferenceHash === '0x' + '00'.repeat(32)) {
          const secDigest = to0xHex(sha256(utf8ToBytes(`${examId}:${exam.paperHash}`)));
          const tx = await protocol.examRegistry.getFunction('publishPostExamVerification')(
            examIdBig,
            0,
            secDigest,
            tracingReferenceHash,
          );
          publishTxHash = tx.hash;
          await tx.wait();
        }

        return {
          examId,
          tracingReferenceHash,
          publishTxHash,
          encryptedReference: encRef,
          tracingKeyHex: to0xHex(tracingKey),
        };
      });
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  return {
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    prepareAndLock,
  };
}
