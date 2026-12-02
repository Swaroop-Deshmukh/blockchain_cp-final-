import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { Wallet, type JsonRpcProvider, NonceManager } from 'ethers';
import { z } from 'zod';
import {
  REJECTION_TYPES,
  REPORT_PHASE,
  REPORT_STATE,
  TRACE_CLAIM_TYPES,
  connectProtocol,
  decodeContractError,
  encodeSeatLeafV2,
  requireV2,
  seatHashV2,
  v2Domain,
  v2EvidenceAad,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  StandardMerkleTree,
  bytesToUtf8,
  createKeystore,
  deserializeEciesFromRelay,
  eciesDecrypt,
  generateX25519Keypair,
  hexToBytes,
  keccak256,
  sha256,
  to0xHex,
  unlockKeystore,
  utf8ToBytes,
  zeroise,
  type KeystoreV1,
} from '@paperguard/crypto';
import {
  extractZeroWidthBitBlocks,
  traceLeak,
  withDecryptedTracingReference,
  type EncryptedTracingReference,
} from '@paperguard/watermark';

/**
 * Forensics v2: bounty-report tracing.
 *
 * - Holds the auditors' EVIDENCE key (X25519). Reporters encrypt leaked files to it in their browser;
 *   the leak text never appears on-chain or in plaintext on the relay.
 * - Traces a revealed report (allowed before the exam ends: the revealed on-chain report is the
 *   authorisation), builds the v2 seat claim + Merkle proof, and returns EIP-712 typed data.
 * - Auditors sign that typed data on their OWN devices (portal, encrypted key file). This service
 *   never holds auditor keys; it only submits once >= 2 signatures are attached.
 */

export interface ForensicsV2Context {
  dataDir: string;
  relayUrl: string;
  boardUrl: string;
  evidencePassphrase: string;
  addresses: ProtocolAddresses;
  provider: JsonRpcProvider;
  /** Pays gas for submitting signed attestations (any funded account; it has no authority). */
  submitterPrivateKeyHex?: `0x${string}`;
  extractPdfText: (bytes: Uint8Array) => Promise<string>;
}

interface TraceDraft {
  reportId: string;
  examId: string;
  createdAt: string;
  leakDigest: string;
  inputChars: number;
  topSuspect: { centreIndex: number; centreId: string; score: number; flagged: boolean } | null;
  ranked: Array<{ centreIndex: number; centreId: string; score: number; flagged: boolean }>;
  claim: {
    reportId: string;
    centreIndex: number;
    seatHash: string;
    codewordDigest: string;
    scoreMilli: number;
  } | null;
  accusedSeatId: string | null;
  /** 'seat' when a per-seat invisible mark survived; otherwise the accusation is centre-level. */
  attribution: 'seat' | 'centre';
  leafProof: string[];
  typedData: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    message: Record<string, unknown>;
  } | null;
  rejectTypedData: { domain: Record<string, unknown>; types: Record<string, unknown> };
}

export async function createForensicsV2(ctx: ForensicsV2Context) {
  const dir = path.join(ctx.dataDir, 'v2');
  fs.mkdirSync(path.join(dir, 'drafts'), { recursive: true });
  const ksPath = path.join(dir, 'evidence-keystore.json');
  const pubPath = path.join(dir, 'evidence-public.json');
  if (!fs.existsSync(ksPath)) {
    const kp = generateX25519Keypair();
    fs.writeFileSync(
      ksPath,
      JSON.stringify(
        await createKeystore(kp.secretKey, ctx.evidencePassphrase, { kdf: 'scrypt' }),
        null,
        2,
      ),
    );
    fs.writeFileSync(
      pubPath,
      JSON.stringify({ evidencePublicKey: to0xHex(kp.publicKey) }, null, 2),
    );
    zeroise(kp.secretKey);
  }
  const evidencePublicKey = (
    JSON.parse(fs.readFileSync(pubPath, 'utf8')) as { evidencePublicKey: string }
  ).evidencePublicKey;
  // fail fast on a wrong passphrase
  zeroise(
    await unlockKeystore(
      JSON.parse(fs.readFileSync(ksPath, 'utf8')) as KeystoreV1,
      ctx.evidencePassphrase,
    ),
  );

  const draftPath = (reportId: string) => path.join(dir, 'drafts', `${reportId}.json`);

  const readReport = async (reportId: string) => {
    const v2 = requireV2(connectProtocol(ctx.provider, ctx.addresses));
    const r = (await v2.leakBounty.getFunction('getReport')(BigInt(reportId))) as {
      examId: bigint;
      committedAt: bigint;
      state: bigint;
      phase: bigint;
      reporter: string;
      leakDigest: string;
      evidenceHash: string;
      centreIndex: bigint;
      seatHash: string;
      scoreMilli: bigint;
      challengeDeadline: bigint;
      reward: bigint;
    };
    return { v2, r, state: REPORT_STATE[Number(r.state)]!, phase: REPORT_PHASE[Number(r.phase)]! };
  };

  const decryptEvidence = async (
    examId: string,
    evidenceHash: string,
  ): Promise<{ text: string; kind: 'text' | 'pdf' }> => {
    const res = await fetch(
      `${ctx.relayUrl}/mailboxes/${evidencePublicKey}/messages?examId=${encodeURIComponent(examId)}&kind=leak_evidence`,
    );
    if (!res.ok) throw new Error(`Relay evidence fetch failed: ${res.status}`);
    const { messages } = (await res.json()) as {
      messages: Array<{ envelope: Parameters<typeof deserializeEciesFromRelay>[0] }>;
    };
    const msg = messages.find(
      (m) =>
        to0xHex(keccak256(utf8ToBytes(JSON.stringify(m.envelope)))).toLowerCase() ===
        evidenceHash.toLowerCase(),
    );
    if (!msg) throw new Error('Evidence blob for this report was not found on the relay');
    const sk = await unlockKeystore(
      JSON.parse(fs.readFileSync(ksPath, 'utf8')) as KeystoreV1,
      ctx.evidencePassphrase,
    );
    try {
      const plain = eciesDecrypt(
        sk,
        deserializeEciesFromRelay(msg.envelope),
        utf8ToBytes(v2EvidenceAad(examId)),
      );
      const payload = JSON.parse(bytesToUtf8(plain)) as {
        text?: string;
        pdfBase64?: string;
        mimeType?: string;
      };
      plain.fill(0);
      if (payload.mimeType?.startsWith('image/')) {
        throw new Error(
          'Image OCR is not supported; evidence must be text or a selectable-text PDF',
        );
      }
      if (payload.pdfBase64) {
        return {
          text: await ctx.extractPdfText(new Uint8Array(Buffer.from(payload.pdfBase64, 'base64'))),
          kind: 'pdf',
        };
      }
      return { text: payload.text ?? '', kind: 'text' };
    } finally {
      zeroise(sk);
    }
  };

  const traceReport = async (reportId: string): Promise<TraceDraft> => {
    const { r, state } = await readReport(reportId);
    if (state !== 'Revealed')
      throw new Error(`Report ${reportId} is ${state}; only Revealed reports can be traced`);
    const examId = r.examId.toString();
    const evidence = await decryptEvidence(examId, r.evidenceHash);
    // The leak digest committed on-chain is sha256 of the exact leaked text the reporter submitted
    const digest = to0xHex(sha256(utf8ToBytes(evidence.text)));
    if (evidence.kind === 'text' && digest.toLowerCase() !== r.leakDigest.toLowerCase()) {
      throw new Error('Evidence does not match the leak digest committed on-chain');
    }

    const rel = await fetch(`${ctx.boardUrl}/v2/exams/${examId}/release-tracing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reportId }),
    });
    const relJson = (await rel.json()) as {
      encryptedReference?: EncryptedTracingReference;
      tracingKeyHex?: string;
      error?: string;
    };
    if (!rel.ok || !relJson.encryptedReference || !relJson.tracingKeyHex) {
      throw new Error(relJson.error ?? 'Board refused to release the tracing reference');
    }
    const p = connectProtocol(ctx.provider, ctx.addresses);
    const exam = (await p.examRegistry.getFunction('getExam')(r.examId)) as {
      codewordMerkleRoot: string;
    };
    const network = await ctx.provider.getNetwork();
    const domain = v2Domain(
      'PaperGuardLeakBounty',
      Number(network.chainId),
      ctx.addresses.leakBounty!,
    ) as Record<string, unknown>;
    const key = hexToBytes(relJson.tracingKeyHex);
    try {
      const draft = await withDecryptedTracingReference(
        relJson.encryptedReference,
        key,
        async (ref) => {
          const trace = traceLeak(evidence.text, ref);
          const top = trace.rankedSuspects[0] ?? null;
          let claim: TraceDraft['claim'] = null;
          let leafProof: string[] = [];
          let accusedSeatId: string | null = null;
          let seatLevel = false;
          if (top && ref.seatCodewordTable?.length) {
            const idxById = new Map(ref.centreSignatures.map((c) => [c.centreId, c.centreIndex]));
            const leaves = ref.seatCodewordTable.map((e) => ({
              e,
              centreIndex: idxById.get(e.centreId)!,
              seatHash: seatHashV2(examId, e.seatId, e.codewordDigest),
            }));
            const tree = StandardMerkleTree.fromEncodedLeaves(
              leaves.map((l) =>
                encodeSeatLeafV2(examId, l.centreIndex, l.seatHash, l.e.codewordDigest),
              ),
            );
            if (tree.root.toLowerCase() !== exam.codewordMerkleRoot.toLowerCase()) {
              throw new Error('Tracing reference does not reproduce the on-chain codeword root');
            }
            // Seat-level attribution is exact when a per-seat zero-width payload survives in the leak:
            // sha256(bits) must equal the seat's committed codeword digest. Otherwise the claim is
            // centre-level and is anchored to the centre's first committed seat.
            const blockDigests = new Set(
              extractZeroWidthBitBlocks(evidence.text).map((bits) =>
                to0xHex(sha256(utf8ToBytes(bits.join('')))).toLowerCase(),
              ),
            );
            let i = leaves.findIndex(
              (l) =>
                l.centreIndex === top.centreIndex &&
                blockDigests.has(l.e.codewordDigest.toLowerCase()),
            );
            seatLevel = i >= 0;
            if (i < 0) i = leaves.findIndex((l) => l.centreIndex === top.centreIndex);
            const leaf = leaves[i]!;
            accusedSeatId = leaf.e.seatId;
            leafProof = tree.getProof(i);
            claim = {
              reportId,
              centreIndex: leaf.centreIndex,
              seatHash: leaf.seatHash,
              codewordDigest: leaf.e.codewordDigest,
              scoreMilli: Math.max(0, Math.round(top.score * 1000)),
            };
          }
          return {
            reportId,
            examId,
            createdAt: new Date().toISOString(),
            leakDigest: r.leakDigest,
            inputChars: evidence.text.length,
            topSuspect: top
              ? {
                  centreIndex: top.centreIndex,
                  centreId: top.centreId,
                  score: top.score,
                  flagged: top.flagged,
                }
              : null,
            ranked: trace.rankedSuspects.map((s) => ({
              centreIndex: s.centreIndex,
              centreId: s.centreId,
              score: s.score,
              flagged: s.flagged,
            })),
            claim,
            accusedSeatId: seatLevel ? accusedSeatId : null,
            attribution: seatLevel ? ('seat' as const) : ('centre' as const),
            leafProof,
            typedData: claim ? { domain, types: TRACE_CLAIM_TYPES, message: claim } : null,
            rejectTypedData: { domain, types: REJECTION_TYPES },
          } satisfies TraceDraft;
        },
      );
      fs.writeFileSync(draftPath(reportId), JSON.stringify(draft, null, 2));
      return draft;
    } finally {
      zeroise(key);
    }
  };

  const submitter = () => {
    if (!ctx.submitterPrivateKeyHex)
      throw new Error('No submitter key configured on forensics node');
    return new NonceManager(new Wallet(ctx.submitterPrivateKeyHex, ctx.provider));
  };

  const submitAttestation = async (reportId: string, signatures: string[]) => {
    const draft = fs.existsSync(draftPath(reportId))
      ? (JSON.parse(fs.readFileSync(draftPath(reportId), 'utf8')) as TraceDraft)
      : null;
    if (!draft?.claim) throw new Error('No trace claim for this report; run the trace first');
    const v2 = requireV2(connectProtocol(submitter(), ctx.addresses));
    const tx = await v2.leakBounty.getFunction('attestTrace')(
      { ...draft.claim, reportId: BigInt(draft.claim.reportId) },
      draft.leafProof,
      signatures,
    );
    await tx.wait();
    return { reportId, txHash: tx.hash as string };
  };

  const submitRejection = async (reportId: string, fake: boolean, signatures: string[]) => {
    const v2 = requireV2(connectProtocol(submitter(), ctx.addresses));
    const tx = await v2.leakBounty.getFunction('rejectReport')(BigInt(reportId), fake, signatures);
    await tx.wait();
    return { reportId, txHash: tx.hash as string };
  };

  const registerRoutes = (app: FastifyInstance) => {
    const handle = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
      try {
        return await fn();
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    };
    const reportIdOf = (params: unknown) => {
      const { reportId } = params as { reportId: string };
      if (!/^\d+$/.test(reportId)) throw new Error('Invalid reportId');
      return reportId;
    };
    app.get('/v2/evidence-key', async () => ({ evidencePublicKey }));
    app.post('/v2/reports/:reportId/trace', async (req, reply) =>
      handle(reply, () => traceReport(reportIdOf(req.params))),
    );
    app.get('/v2/reports/:reportId/draft', async (req, reply) =>
      handle(reply, async () => {
        const id = reportIdOf(req.params);
        if (!fs.existsSync(draftPath(id))) throw new Error('No trace draft yet');
        return JSON.parse(fs.readFileSync(draftPath(id), 'utf8')) as TraceDraft;
      }),
    );
    app.post('/v2/reports/:reportId/attest', async (req, reply) =>
      handle(reply, async () => {
        const body = z
          .object({
            signatures: z
              .array(z.string().regex(/^0x[0-9a-fA-F]+$/))
              .min(2)
              .max(3),
          })
          .parse(req.body);
        return submitAttestation(reportIdOf(req.params), body.signatures);
      }),
    );
    app.post('/v2/reports/:reportId/reject', async (req, reply) =>
      handle(reply, async () => {
        const body = z
          .object({
            fake: z.boolean(),
            signatures: z
              .array(z.string().regex(/^0x[0-9a-fA-F]+$/))
              .min(2)
              .max(3),
          })
          .parse(req.body);
        return submitRejection(reportIdOf(req.params), body.fake, body.signatures);
      }),
    );
  };

  return { evidencePublicKey, traceReport, submitAttestation, submitRejection, registerRoutes };
}
