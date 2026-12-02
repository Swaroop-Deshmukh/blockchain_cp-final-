import type { FastifyInstance } from 'fastify';
import type { JsonRpcProvider, NonceManager } from 'ethers';
import { z } from 'zod';
import {
  LIFECYCLE,
  REPORT_STATE,
  connectProtocol,
  decodeContractError,
  encodeSeatLeafV2,
  pairToHex,
  requireV2,
  seatHashV2,
  v2EntryCommitments,
  v2PaperAad,
  type ProtocolAddresses,
  type V2ExamManifest,
  type V2SealedEntry,
} from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  StandardMerkleTree,
  aes256GcmEncrypt,
  deriveDoubleLockPaperKey,
  doubleLockContext,
  hashStandardLeaf,
  randomBytes,
  serializeAesGcm,
  sha256,
  thresholdEncrypt,
  timelockEncrypt,
  to0xHex,
  utf8ToBytes,
  zeroise,
  type Hex32,
} from '@paperguard/crypto';
import {
  encryptTracingReference,
  generateExamVariants,
  validateExamPaper,
} from '@paperguard/watermark';
import type { BoardStorage } from './storage.js';

/**
 * Board v2 sealing ("double lock"). Needs ONLY public inputs — the custodians' group public key and
 * the beacon public key from the chain — so it can run on an air-gapped machine.
 *
 *  K(c,s) = HKDF(officialsSecret(c,s) || timeSecret)
 *  officialsSecret(c,s) → threshold-ElGamal to the custodian group key (3 of 5 to open)
 *  timeSecret           → time-locked to the beacon round at release time (T−60 min by default)
 *
 * No custodian shares are produced or distributed: custodians unlock with their ceremony shares.
 */

export const V2_PIPELINE_STEPS: Array<{ stepId: string; label: string }> = [
  { stepId: 'validate_paper', label: 'Validate paper schema & generate watermarks' },
  { stepId: 'read_public_keys', label: 'Read custodian group key & time beacon from chain' },
  { stepId: 'codeword_tree', label: 'Build seat codeword Merkle tree (v2 leaves)' },
  { stepId: 'seal_sections', label: 'Seal every paper with the double lock & upload ciphertexts' },
  { stepId: 'publish_manifest', label: 'Publish sealed-bundle manifest to relay' },
  { stepId: 'chain_create', label: 'Anchor ExamCreated on ExamRegistry' },
  { stepId: 'chain_codeword_root', label: 'Commit codeword Merkle root (pre-distribution)' },
  { stepId: 'chain_commitments', label: 'Commit sealed-bundle & variant Merkle roots' },
  { stepId: 'chain_double_lock', label: 'Register double lock (ceremony + time round)' },
  { stepId: 'chain_lock', label: 'Lock exam state on chain' },
  { stepId: 'tracing_ref_and_zeroise', label: 'Encrypt tracing ref & zeroise memory buffers' },
];

export const PrepareV2Schema = z.object({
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
  releaseMode: z.literal('double_lock').optional(),
  /** Seconds before startTime when the paper may open (default 3600 = T−60 min). */
  releaseLeadSeconds: z.number().int().positive().optional(),
  beaconId: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .optional(),
  dkgEpoch: z.string().regex(/^\d+$/).optional(),
});
export type PrepareV2Input = z.infer<typeof PrepareV2Schema>;

export interface V2PrepareResult {
  examId: string;
  releaseMode: 'double_lock';
  paperHash: Hex32;
  codewordMerkleRoot: Hex32;
  commitmentMerkleRoot: Hex32;
  variantMerkleRoot: Hex32;
  dkgEpoch: string;
  beaconId: string;
  timelockRound: number;
  releaseTime: number;
  manifestHash: string;
  txHashes: string[];
}

export interface BoardV2Context {
  relayUrl: string;
  addresses: ProtocolAddresses;
  provider: JsonRpcProvider;
  storage: BoardStorage;
  defaultBeaconId?: string;
  withBoardSigner: <T>(
    fn: (signer: NonceManager, tracingKey: Uint8Array, boardPubKey: `0x${string}`) => Promise<T>,
  ) => Promise<T>;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}: ${await res.text()}`);
  return (await res.json()) as T;
}

export function createBoardV2(ctx: BoardV2Context) {
  const prepareAndLockV2 = async (
    rawInput: PrepareV2Input,
    onProgress?: (step: {
      stepId: string;
      label: string;
      status: 'running' | 'done' | 'failed';
      detail?: string;
      txHash?: string;
      timestamp: string;
    }) => void,
  ): Promise<V2PrepareResult> => {
    const emit = (
      stepId: string,
      status: 'running' | 'done' | 'failed',
      extra?: { detail?: string; txHash?: string },
    ) =>
      onProgress?.({
        stepId,
        label: V2_PIPELINE_STEPS.find((s) => s.stepId === stepId)?.label ?? stepId,
        status,
        detail: extra?.detail,
        txHash: extra?.txHash,
        timestamp: new Date().toISOString(),
      });

    emit('validate_paper', 'running');
    const input = PrepareV2Schema.parse(rawInput);
    const paper = validateExamPaper(input.paper);
    const masterSeed = randomBytes(32);
    const timeSecret = randomBytes(32);
    const sensitive: Uint8Array[] = [masterSeed, timeSecret];
    const txHashes: string[] = [];

    try {
      return await ctx.withBoardSigner(async (signer, tracingKey) => {
        const protocol = connectProtocol(signer, ctx.addresses);
        const v2 = requireV2(protocol);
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

        // ── public keys from the chain ──
        emit('read_public_keys', 'running');
        const dkgEpoch =
          input.dkgEpoch ??
          ((await v2.custodianDkg.getFunction('currentEpoch')()) as bigint).toString();
        if (!((await v2.custodianDkg.getFunction('isFinalized')(BigInt(dkgEpoch))) as boolean)) {
          throw new Error(`Custodian key ceremony ${dkgEpoch} is not finalized`);
        }
        const groupPublicKey = pairToHex(
          (await v2.custodianDkg.getFunction('groupPublicKey')(BigInt(dkgEpoch))) as bigint[],
        );
        const beaconId = input.beaconId ?? ctx.defaultBeaconId;
        if (!beaconId) throw new Error('No beaconId configured');
        const beacon = (await v2.doubleLockRegistry.getFunction('getBeacon')(beaconId)) as {
          publicKey: string;
          registered: boolean;
        };
        if (!beacon.registered) throw new Error(`Beacon ${beaconId} is not registered on-chain`);
        const releaseAt = input.schedule.startTime - (input.releaseLeadSeconds ?? 3600);
        if (releaseAt <= input.schedule.releaseWindowEnd) {
          throw new Error(
            'Release time must fall after the custodian window closes (releaseWindowEnd)',
          );
        }
        const timelockRound = Number(
          await v2.doubleLockRegistry.getFunction('roundAt')(beaconId, releaseAt),
        );
        const releaseTime = Number(
          await v2.doubleLockRegistry.getFunction('roundTime')(beaconId, timelockRound),
        );
        if (releaseTime <= input.schedule.releaseWindowEnd) {
          throw new Error('Beacon round time falls inside the custodian window; increase the gap');
        }
        emit('read_public_keys', 'done', {
          detail: `ceremony #${dkgEpoch} · beacon round ${timelockRound}`,
        });

        // ── seat codeword tree (v2 leaves: seat IDs never on-chain) ──
        emit('codeword_tree', 'running');
        const centreIndexById = new Map(
          tracingReference.centreSignatures.map((cs) => [cs.centreId, cs.centreIndex]),
        );
        const seatTable = tracingReference.seatCodewordTable ?? [];
        const codewordTree = StandardMerkleTree.fromEncodedLeaves(
          seatTable.map((e) =>
            encodeSeatLeafV2(
              input.examId,
              centreIndexById.get(e.centreId)!,
              seatHashV2(input.examId, e.seatId, e.codewordDigest),
              e.codewordDigest,
            ),
          ),
        );
        emit('codeword_tree', 'done', { detail: `${seatTable.length} seats committed` });

        // ── seal ──
        emit('seal_sections', 'running');
        const timelock = timelockEncrypt(beacon.publicKey, timelockRound, timeSecret);
        const entries: V2SealedEntry[] = [];
        const variantLeafHashes: Hex32[] = [];
        for (const v of variants) {
          for (let sectionIndex = 0; sectionIndex < v.sections.length; sectionIndex++) {
            const variantBytes = utf8ToBytes(
              JSON.stringify({
                examId: input.examId,
                centreIndex: v.centreIndex,
                centreId: v.centreId,
                sectionIndex,
                section: v.sections[sectionIndex]!,
                seatMarks: sectionIndex === 0 ? v.seatMarks : undefined,
              }),
            );
            const officialsSecret = randomBytes(32);
            const ct = thresholdEncrypt(
              groupPublicKey,
              officialsSecret,
              doubleLockContext(input.examId, v.centreIndex, sectionIndex),
            );
            const paperKey = deriveDoubleLockPaperKey(
              officialsSecret,
              timeSecret,
              input.examId,
              v.centreIndex,
              sectionIndex,
            );
            sensitive.push(variantBytes, officialsSecret, paperKey);
            const enc = aes256GcmEncrypt(
              paperKey,
              variantBytes,
              utf8ToBytes(v2PaperAad(input.examId, v.centreIndex, sectionIndex)),
            );
            const ciphertextB64 = Buffer.from(JSON.stringify(serializeAesGcm(enc))).toString(
              'base64',
            );
            const uploaded = await postJson<{ hash: string }>(`${ctx.relayUrl}/blobs`, {
              ciphertextB64,
              expectedHash: to0xHex(sha256(new Uint8Array(Buffer.from(ciphertextB64, 'base64')))),
            });
            const variantLeafHash = hashStandardLeaf(
              utf8ToBytes(
                JSON.stringify({
                  examId: input.examId,
                  centreIndex: v.centreIndex,
                  sectionIndex,
                  variantHash: to0xHex(sha256(variantBytes)),
                }),
              ),
            );
            variantLeafHashes.push(variantLeafHash);
            const entry: V2SealedEntry = {
              centreIndex: v.centreIndex,
              sectionIndex,
              U: ct.U,
              V: ct.V,
              blobHash: uploaded.hash,
              variantLeafHash,
              variantProof: [],
              commitments: [],
              commitmentProof: [],
            };
            entry.commitments = v2EntryCommitments(entry, timelock);
            entries.push(entry);
            zeroise(officialsSecret, paperKey, variantBytes);
          }
        }
        const commitmentTree = new CommitmentMerkleTree(
          entries.map((e) => ({
            centreIndex: e.centreIndex,
            sectionIndex: e.sectionIndex,
            commitments: e.commitments as Hex32[],
          })),
        );
        const variantTree = StandardMerkleTree.fromLeafHashes(variantLeafHashes);
        entries.forEach((e, i) => {
          e.commitmentProof = commitmentTree.getProof(e.centreIndex, e.sectionIndex);
          e.variantProof = variantTree.getProof(i);
        });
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
        emit('seal_sections', 'done', { detail: `${entries.length} sections double-locked` });

        // ── manifest ──
        emit('publish_manifest', 'running');
        const manifest: V2ExamManifest = {
          version: 2,
          examId: input.examId,
          dkgEpoch,
          beaconId,
          timelock,
          sectionCount: paper.sections.length,
          centreCount: variants.length,
          entries,
        };
        const manifestB64 = Buffer.from(JSON.stringify(manifest)).toString('base64');
        const { hash: manifestHash } = await postJson<{ hash: string }>(`${ctx.relayUrl}/blobs`, {
          ciphertextB64: manifestB64,
        });
        await postJson(`${ctx.relayUrl}/exams/${input.examId}/manifests`, { hash: manifestHash });
        emit('publish_manifest', 'done', { detail: manifestHash });

        // ── chain ──
        const examIdBig = BigInt(input.examId);
        const send = async (
          stepId: string,
          fn: () => Promise<{ hash: string; wait: () => Promise<unknown> }>,
        ) => {
          emit(stepId, 'running');
          const tx = await fn();
          txHashes.push(tx.hash);
          await tx.wait();
          emit(stepId, 'done', { txHash: tx.hash });
        };
        await send('chain_create', () =>
          protocol.examRegistry.getFunction('createExam')(
            examIdBig,
            paperHash,
            paper.sections.length,
            variants.length,
            input.schedule.releaseWindowStart,
            input.schedule.releaseWindowEnd,
            input.schedule.startTime,
            input.schedule.endTime,
          ),
        );
        await send('chain_codeword_root', () =>
          protocol.examRegistry.getFunction('commitCodewordRoot')(examIdBig, codewordTree.root),
        );
        await send('chain_commitments', () =>
          protocol.examRegistry.getFunction('setExamCommitments')(
            examIdBig,
            commitmentTree.root,
            variantTree.root,
          ),
        );
        await send('chain_double_lock', () =>
          v2.doubleLockRegistry.getFunction('configureExam')(
            examIdBig,
            BigInt(dkgEpoch),
            beaconId,
            timelockRound,
          ),
        );
        await send('chain_lock', () => protocol.examRegistry.getFunction('lockExam')(examIdBig));

        emit('tracing_ref_and_zeroise', 'running');
        ctx.storage.saveEncryptedTracingReference(
          input.examId,
          encryptTracingReference(tracingReference, tracingKey),
        );
        for (const cw of tracingReference.codebook.codewords) cw.fill(0);
        for (const sig of tracingReference.centreSignatures) sig.zeroWidthTagBits.fill(0);
        ctx.storage.savePublicExamRecord({
          examId: input.examId,
          paperHash,
          codewordMerkleRoot: codewordTree.root,
          commitmentMerkleRoot: commitmentTree.root,
          variantMerkleRoot: variantTree.root,
          txHashes,
          createdAt: new Date().toISOString(),
          releaseMode: 'double_lock',
          dkgEpoch,
          beaconId,
          timelockRound,
          releaseTime,
          manifestHash,
        });
        emit('tracing_ref_and_zeroise', 'done', {
          detail: 'Encrypted tracing reference saved; secrets zeroised',
        });

        return {
          examId: input.examId,
          releaseMode: 'double_lock' as const,
          paperHash,
          codewordMerkleRoot: codewordTree.root,
          commitmentMerkleRoot: commitmentTree.root,
          variantMerkleRoot: variantTree.root,
          dkgEpoch,
          beaconId,
          timelockRound,
          releaseTime,
          manifestHash,
          txHashes,
        };
      });
    } finally {
      zeroise(...sensitive);
    }
  };

  const registerRoutes = (app: FastifyInstance) => {
    /** Board opens a custodian key ceremony (start of a custodian term). */
    app.post('/v2/dkg/open', async (req, reply) => {
      const body = z
        .object({
          dealingPeriod: z.number().int().positive().default(3600),
          complaintPeriod: z.number().int().positive().default(3600),
          answerPeriod: z.number().int().positive().default(3600),
        })
        .parse(req.body ?? {});
      try {
        return await ctx.withBoardSigner(async (signer) => {
          const v2 = requireV2(connectProtocol(signer, ctx.addresses));
          const tx = await v2.custodianDkg.getFunction('openEpoch')(
            body.dealingPeriod,
            body.complaintPeriod,
            body.answerPeriod,
          );
          await tx.wait();
          const epoch = (
            (await v2.custodianDkg.getFunction('currentEpoch')()) as bigint
          ).toString();
          return { epoch, txHash: tx.hash };
        });
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });

    app.post('/v2/dkg/:epoch/finalize', async (req, reply) => {
      const { epoch } = req.params as { epoch: string };
      try {
        return await ctx.withBoardSigner(async (signer) => {
          const v2 = requireV2(connectProtocol(signer, ctx.addresses));
          const tx = await v2.custodianDkg.getFunction('finalize')(BigInt(epoch));
          await tx.wait();
          const pk = pairToHex(
            (await v2.custodianDkg.getFunction('groupPublicKey')(BigInt(epoch))) as bigint[],
          );
          return { epoch, txHash: tx.hash, groupPublicKey: pk };
        });
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });

    /** Board approves a centre's proposed Opening Committee (the board appoints the Observer). */
    app.post('/v2/committees/:centreIndex/approve', async (req, reply) => {
      const { centreIndex } = req.params as { centreIndex: string };
      try {
        return await ctx.withBoardSigner(async (signer) => {
          const v2 = requireV2(connectProtocol(signer, ctx.addresses));
          const tx = await v2.centreOpening.getFunction('approveCommittee')(Number(centreIndex));
          await tx.wait();
          return { centreIndex: Number(centreIndex), txHash: tx.hash };
        });
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });

    app.post('/v2/exams/prepare-and-lock', async (req, reply) => {
      try {
        return await prepareAndLockV2(req.body as PrepareV2Input);
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });

    /**
     * Releases the encrypted tracing reference to forensics either after the exam (as in v1) OR as soon
     * as a leak report for this exam has been revealed on-chain — a leak before the exam must be
     * traced immediately so custodians can vote an emergency abort.
     */
    app.post('/v2/exams/:examId/release-tracing', async (req, reply) => {
      const { examId } = req.params as { examId: string };
      const body = z.object({ reportId: z.string().regex(/^\d+$/) }).parse(req.body ?? {});
      const encRef = ctx.storage.loadEncryptedTracingReference(examId);
      if (!encRef)
        return reply.code(404).send({ error: `No encrypted tracing reference for exam ${examId}` });
      try {
        return await ctx.withBoardSigner(async (_signer, tracingKey) => {
          const p = connectProtocol(ctx.provider, ctx.addresses);
          const v2 = requireV2(p);
          const report = (await v2.leakBounty.getFunction('getReport')(BigInt(body.reportId))) as {
            examId: bigint;
            state: bigint;
          };
          const state = REPORT_STATE[Number(report.state)];
          if (
            report.examId.toString() !== examId ||
            (state !== 'Revealed' && state !== 'Attested' && state !== 'Challenged')
          ) {
            return reply.code(403).send({
              error: `Report ${body.reportId} is not a revealed leak report for exam ${examId}`,
            });
          }
          const exam = (await p.examRegistry.getFunction('getExam')(BigInt(examId))) as {
            state: bigint;
          };
          if (Number(exam.state) === LIFECYCLE.Draft)
            return reply.code(403).send({ error: 'Exam is still Draft' });
          return {
            examId,
            reportId: body.reportId,
            tracingReferenceHash: to0xHex(sha256(utf8ToBytes(JSON.stringify(encRef)))),
            encryptedReference: encRef,
            tracingKeyHex: to0xHex(tracingKey),
          };
        });
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    });
  };

  return { prepareAndLockV2, registerRoutes };
}
