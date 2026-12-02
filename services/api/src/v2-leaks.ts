import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { JsonRpcProvider, NonceManager, Wallet, type EventLog } from 'ethers';
import { z } from 'zod';
import {
  REPORT_PHASE,
  REPORT_STATE,
  connectProtocol,
  decodeContractError,
  requireV2,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import { keccak256, to0xHex, utf8ToBytes } from '@paperguard/crypto';
import { ErrorResponseSchema, allowlistResponse } from './schemas.js';

/**
 * Public leak-reporting relay (v2).
 *
 * A whistleblower needs no wallet and no ETH: their browser creates a throw-away "Report Key",
 * computes the commitment and encrypts the leaked file to the auditors' evidence key. This API only
 * pays gas. It cannot read the evidence, cannot change the commitment (it binds the Report Key), and
 * cannot claim the reward (only the Report Key's signature can). Anyone with a wallet can also call
 * LeakBounty directly, so the board cannot silently suppress a report.
 */

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const sig = z.string().regex(/^0x[0-9a-fA-F]{130}$/);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const CommitBody = z.object({ examId: z.string().regex(/^\d+$/), commitment: hex32 }).strict();
const EvidenceBody = z
  .object({
    examId: z.string().regex(/^\d+$/),
    envelope: z
      .object({
        ephemeralPublicKey: z.string().min(1).max(200),
        nonce: z.string().min(1).max(100),
        ciphertext: z
          .string()
          .min(1)
          .max(16 * 1024 * 1024),
        tag: z.string().min(1).max(100),
      })
      .strict(),
  })
  .strict();
const RevealBody = z
  .object({
    reportId: z.string().regex(/^\d+$/),
    leakDigest: hex32,
    salt: hex32,
    reporter: address,
    evidenceHash: hex32,
    signature: sig,
  })
  .strict();
const ClaimBody = z
  .object({ reportId: z.string().regex(/^\d+$/), payTo: address, signature: sig })
  .strict();
const RulingBody = z
  .object({ upheld: z.boolean(), signatures: z.array(sig).min(2).max(3) })
  .strict();

const TxResponse = z.object({ reportId: z.string(), txHash: z.string() });
const CommitResponse = z.object({
  reportId: z.string(),
  txHash: z.string(),
  committedAt: z.number(),
});
const EvidenceResponse = z.object({ evidenceHash: z.string() });
const ReportView = z.object({
  reportId: z.string(),
  examId: z.string(),
  committedAt: z.number(),
  state: z.string(),
  phase: z.string(),
  reporter: z.string(),
  centreIndex: z.number().nullable(),
  seatHash: z.string().nullable(),
  scoreMilli: z.number(),
  challengeDeadline: z.number(),
  challengeUpheld: z.boolean(),
  rewardWei: z.string(),
  rewardClaimed: z.boolean(),
});
const ReportsResponse = z.object({ reports: z.array(ReportView) });
const SummaryResponse = z.object({
  leakBounty: z.string(),
  chainId: z.number(),
  evidencePublicKey: z.string().nullable(),
  bountyPoolWei: z.string(),
  treasuryBalanceWei: z.string(),
  params: z.object({
    centreBondWei: z.string(),
    slashDuringExamWei: z.string(),
    rewardPreReleaseWei: z.string(),
    rewardPreStartWei: z.string(),
    rewardDuringExamWei: z.string(),
    challengeBondWei: z.string(),
    challengeWindowSeconds: z.number(),
  }),
  centres: z.array(
    z.object({
      centreIndex: z.number(),
      bondWei: z.string(),
      bonded: z.boolean(),
      pendingReports: z.number(),
    }),
  ),
  alerts: z.array(
    z.object({
      kind: z.enum(['BreachAlert', 'AbortRecommended']),
      examId: z.string(),
      centreIndex: z.number(),
      reportId: z.string(),
    }),
  ),
});

export interface LeakRelayConfig {
  rpcUrl: string;
  deploymentsPath: string;
  relayUrl: string;
  forensicsUrl: string;
  relayerPrivateKeyHex?: string;
  /** Max write requests per IP per minute. */
  rateLimitPerMinute?: number;
}

export function registerLeakRelayRoutes(app: FastifyInstance, config: LeakRelayConfig): void {
  const loadAddresses = (): ProtocolAddresses | null =>
    fs.existsSync(config.deploymentsPath)
      ? (JSON.parse(fs.readFileSync(config.deploymentsPath, 'utf8')) as ProtocolAddresses)
      : null;
  const provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });
  let relayer: NonceManager | null = null;
  const getRelayer = () => {
    if (!config.relayerPrivateKeyHex)
      throw new Error('Leak relay is not configured with a gas-paying key');
    relayer ??= new NonceManager(new Wallet(config.relayerPrivateKeyHex, provider));
    return relayer;
  };
  const writeHandles = () => {
    const a = loadAddresses();
    if (!a?.leakBounty) throw new Error('v2 leak bounty is not deployed');
    return { a, v2: requireV2(connectProtocol(getRelayer(), a)) };
  };
  const readHandles = () => {
    const a = loadAddresses();
    if (!a?.leakBounty) throw new Error('v2 leak bounty is not deployed');
    return { a, v2: requireV2(connectProtocol(provider, a)) };
  };

  // simple per-IP sliding-window limiter for the public write endpoints
  const hits = new Map<string, number[]>();
  const limit = config.rateLimitPerMinute ?? 20;
  const rateLimited = (req: FastifyRequest) => {
    const now = Date.now();
    const list = (hits.get(req.ip) ?? []).filter((t) => now - t < 60_000);
    list.push(now);
    hits.set(req.ip, list);
    return list.length > limit;
  };

  const fail = (reply: FastifyReply, err: unknown, code = 400) => {
    // a reverted or rejected relay tx must not leave the local nonce ahead of the chain
    relayer?.reset();
    return reply
      .code(code)
      .send(allowlistResponse(ErrorResponseSchema, { error: decodeContractError(err) }));
  };

  const evidenceKey = async (): Promise<string | null> => {
    try {
      const res = await fetch(`${config.forensicsUrl}/v2/evidence-key`);
      if (!res.ok) return null;
      return ((await res.json()) as { evidencePublicKey: string }).evidencePublicKey;
    } catch {
      return null;
    }
  };

  const toView = (id: bigint, r: Record<string, unknown> & { state: bigint; phase: bigint }) => ({
    reportId: id.toString(),
    examId: (r.examId as bigint).toString(),
    committedAt: Number(r.committedAt),
    state: REPORT_STATE[Number(r.state)] ?? 'None',
    phase: REPORT_PHASE[Number(r.phase)] ?? 'None',
    reporter: r.reporter as string,
    centreIndex: Number(r.state) >= 3 ? Number(r.centreIndex) : null,
    seatHash: Number(r.state) >= 3 ? (r.seatHash as string) : null,
    scoreMilli: Number(r.scoreMilli),
    challengeDeadline: Number(r.challengeDeadline),
    challengeUpheld: Boolean(r.challengeUpheld),
    rewardWei: (r.reward as bigint).toString(),
    rewardClaimed: Boolean(r.rewardClaimed),
  });

  app.get('/v2/leaks/summary', async (_req, reply) => {
    try {
      const { a, v2 } = readHandles();
      const bounty = v2.leakBounty;
      const p = (await bounty.getFunction('params')()) as bigint[];
      const centres = [];
      for (let c = 0; c < 3; c++) {
        centres.push({
          centreIndex: c,
          bondWei: ((await bounty.getFunction('bonds')(c)) as bigint).toString(),
          bonded: (await bounty.getFunction('isBonded')(c)) as boolean,
          pendingReports: Number(await bounty.getFunction('pendingAgainst')(c)),
        });
      }
      const alerts = [
        ...((await bounty.queryFilter(bounty.filters.BreachAlert!())) as EventLog[]).map((e) => ({
          kind: 'BreachAlert' as const,
          examId: (e.args[0] as bigint).toString(),
          centreIndex: Number(e.args[1]),
          reportId: (e.args[2] as bigint).toString(),
        })),
        ...((await bounty.queryFilter(bounty.filters.AbortRecommended!())) as EventLog[]).map(
          (e) => ({
            kind: 'AbortRecommended' as const,
            examId: (e.args[0] as bigint).toString(),
            centreIndex: Number(e.args[1]),
            reportId: (e.args[2] as bigint).toString(),
          }),
        ),
      ];
      return allowlistResponse(SummaryResponse, {
        leakBounty: a.leakBounty!,
        chainId: a.chainId,
        evidencePublicKey: await evidenceKey(),
        bountyPoolWei: ((await bounty.getFunction('bountyPool')()) as bigint).toString(),
        treasuryBalanceWei: ((await bounty.getFunction('treasuryBalance')()) as bigint).toString(),
        params: {
          centreBondWei: p[0]!.toString(),
          slashDuringExamWei: p[1]!.toString(),
          rewardPreReleaseWei: p[2]!.toString(),
          rewardPreStartWei: p[3]!.toString(),
          rewardDuringExamWei: p[4]!.toString(),
          challengeBondWei: p[5]!.toString(),
          challengeWindowSeconds: Number(p[6]),
        },
        centres,
        alerts,
      });
    } catch (err) {
      return fail(reply, err, 503);
    }
  });

  app.get('/v2/leaks/reports', async (_req, reply) => {
    try {
      const { v2 } = readHandles();
      const count = (await v2.leakBounty.getFunction('reportCount')()) as bigint;
      const reports = [];
      for (let i = count; i >= 1n && reports.length < 200; i--) {
        reports.push(toView(i, (await v2.leakBounty.getFunction('getReport')(i)) as never));
      }
      return allowlistResponse(ReportsResponse, { reports });
    } catch (err) {
      return fail(reply, err, 503);
    }
  });

  app.get('/v2/leaks/reports/:reportId', async (req, reply) => {
    try {
      const { reportId } = z.object({ reportId: z.string().regex(/^\d+$/) }).parse(req.params);
      const { v2 } = readHandles();
      return allowlistResponse(
        ReportView,
        toView(
          BigInt(reportId),
          (await v2.leakBounty.getFunction('getReport')(BigInt(reportId))) as never,
        ),
      );
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/v2/leaks/commit', async (req, reply) => {
    if (rateLimited(req))
      return fail(
        reply,
        new Error('Too many reports from this address; try again in a minute'),
        429,
      );
    try {
      const body = CommitBody.parse(req.body);
      const { v2 } = writeHandles();
      const tx = await v2.leakBounty.getFunction('commitLeak')(
        BigInt(body.examId),
        body.commitment,
      );
      const rc = await tx.wait();
      const ev = rc!.logs
        .map((l: { topics: string[]; data: string }) => {
          try {
            return v2.leakBounty.interface.parseLog(l);
          } catch {
            return null;
          }
        })
        .find((e: { name?: string } | null) => e?.name === 'LeakCommitted');
      return allowlistResponse(CommitResponse, {
        reportId: (ev!.args[0] as bigint).toString(),
        txHash: tx.hash,
        committedAt: Number(ev!.args[3]),
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/v2/leaks/evidence', async (req, reply) => {
    if (rateLimited(req))
      return fail(reply, new Error('Too many uploads; try again in a minute'), 429);
    try {
      const body = EvidenceBody.parse(req.body);
      const key = await evidenceKey();
      if (!key) throw new Error('Auditors evidence key unavailable');
      const evidenceHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(body.envelope))));
      const res = await fetch(`${config.relayUrl}/mailboxes/${key}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          senderPubKeyHex: body.envelope.ephemeralPublicKey.startsWith('0x')
            ? body.envelope.ephemeralPublicKey
            : `0x${body.envelope.ephemeralPublicKey}`,
          examId: body.examId,
          centreIndex: 0,
          sectionIndex: 0,
          kind: 'leak_evidence',
          envelope: body.envelope,
          deliveryHash: evidenceHash,
        }),
      });
      if (!res.ok) throw new Error(`Relay rejected evidence: ${res.status}`);
      return allowlistResponse(EvidenceResponse, { evidenceHash });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/v2/leaks/reveal', async (req, reply) => {
    if (rateLimited(req)) return fail(reply, new Error('Too many requests'), 429);
    try {
      const b = RevealBody.parse(req.body);
      const { v2 } = writeHandles();
      const tx = await v2.leakBounty.getFunction('revealLeak')(
        BigInt(b.reportId),
        b.leakDigest,
        b.salt,
        b.reporter,
        b.evidenceHash,
        b.signature,
      );
      await tx.wait();
      return allowlistResponse(TxResponse, { reportId: b.reportId, txHash: tx.hash });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/v2/leaks/claim', async (req, reply) => {
    try {
      const b = ClaimBody.parse(req.body);
      const { v2 } = writeHandles();
      const tx = await v2.leakBounty.getFunction('claimReward')(
        BigInt(b.reportId),
        b.payTo,
        b.signature,
      );
      await tx.wait();
      return allowlistResponse(TxResponse, { reportId: b.reportId, txHash: tx.hash });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/v2/leaks/reports/:reportId/finalize', async (req, reply) => {
    try {
      const { reportId } = z.object({ reportId: z.string().regex(/^\d+$/) }).parse(req.params);
      const { v2 } = writeHandles();
      const tx = await v2.leakBounty.getFunction('finalize')(BigInt(reportId));
      await tx.wait();
      return allowlistResponse(TxResponse, { reportId, txHash: tx.hash });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Grievance Committee ruling: members sign in their own browsers; anyone may submit. */
  app.post('/v2/leaks/reports/:reportId/ruling', async (req, reply) => {
    try {
      const { reportId } = z.object({ reportId: z.string().regex(/^\d+$/) }).parse(req.params);
      const b = RulingBody.parse(req.body);
      const { v2 } = writeHandles();
      const tx = await v2.leakBounty.getFunction('resolveChallenge')(
        BigInt(reportId),
        b.upheld,
        b.signatures,
      );
      await tx.wait();
      return allowlistResponse(TxResponse, { reportId, txHash: tx.hash });
    } catch (err) {
      return fail(reply, err);
    }
  });
}

/** Standalone public leak-report relay (used by tests and by deployments that run it separately). */
export async function createLeakRelayApp(config: LeakRelayConfig): Promise<FastifyInstance> {
  const { default: Fastify } = await import('fastify');
  const { default: cors } = await import('@fastify/cors');
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  registerLeakRelayRoutes(app, config);
  return app;
}
