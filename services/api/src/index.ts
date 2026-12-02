import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { AbiCoder, JsonRpcProvider, solidityPackedKeccak256 } from 'ethers';
import { Redis } from 'ioredis';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import { ZodError, z } from 'zod';
import { connectProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import { ROLES, type Role } from '@paperguard/shared';
import {
  bytesToHex,
  constantTimeEqual,
  randomBytes,
  sha256,
  to0xHex,
  utf8ToBytes,
} from '@paperguard/crypto';
import {
  buildSiweMessage,
  hashAdmitCode,
  parseAndVerifySiweSignature,
  verifyPasswordScrypt,
  verifyTotpCode,
} from './auth.js';
import {
  AdmitCardJsonResponseSchema,
  AttendancePatchInputSchema,
  AttendanceResponseSchema,
  AuditExamResponseSchema,
  AuditVerifyResponseSchema,
  CandidateLoginInputSchema,
  CandidateLoginResponseSchema,
  CentresListResponseSchema,
  CsvImportInputSchema,
  CsvImportResponseSchema,
  CustodiansListResponseSchema,
  DeliveriesListResponseSchema,
  ErrorResponseSchema,
  EventsListResponseSchema,
  ExamSingleResponseSchema,
  ExamsListResponseSchema,
  HealthResponseSchema,
  PrintedResponseSchema,
  PublicStatusResponseSchema,
  SeatsListResponseSchema,
  SessionMeResponseSchema,
  SiweNonceInputSchema,
  SiweNonceResponseSchema,
  SiweVerifyInputSchema,
  SiweVerifyResponseSchema,
  StaffLoginInputSchema,
  StaffLoginResponseSchema,
  SubmissionInputSchema,
  SubmissionSingleResponseSchema,
  SubmissionsListResponseSchema,
  SystemStatusResponseSchema,
  allowlistResponse,
} from './schemas.js';
import { ApiStorage } from './storage.js';
void AbiCoder;

export * from './schemas.js';
import { registerLeakRelayRoutes } from './v2-leaks.js';
export { createLeakRelayApp, registerLeakRelayRoutes, type LeakRelayConfig } from './v2-leaks.js';

export interface SessionInfo {
  userId: string;
  role: Role;
  subject: string;
}

export interface ApiServerConfig {
  databaseUrl?: string;
  redisUrl: string;
  domain?: string;
  rpcUrl?: string;
  deploymentsPath?: string;
  admitHmacSecret?: string;
  logsDir?: string;
  /** v2 public leak-report relay */
  relayUrl?: string;
  forensicsUrl?: string;
  relayerPrivateKeyHex?: string;
}

function readLogTail(logsDir: string, filename: string, maxLines = 30): string[] {
  const fullPath = path.join(logsDir, filename);
  try {
    if (!fs.existsSync(fullPath)) return [];
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split(/\r?\n/).filter((line) => line.length > 0);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

export async function createApiServer(config: ApiServerConfig): Promise<{
  app: FastifyInstance;
  storage: ApiStorage;
  redis: Redis;
  redisSub: Redis;
  close: () => Promise<void>;
}> {
  const storage = new ApiStorage(config.databaseUrl);
  const redis = new Redis(config.redisUrl);
  const redisSub = new Redis(config.redisUrl);
  const domain = config.domain ?? '127.0.0.1:4000';
  const logsDir = config.logsDir ?? process.env.LOGS_DIR ?? path.resolve(process.cwd(), 'logs');
  const admitHmacKey =
    config.admitHmacSecret ?? process.env.API_ADMIT_SECRET ?? bytesToHex(randomBytes(32));

  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  {
    const depPath = config.deploymentsPath ?? process.env.DEPLOYMENTS_PATH;
    const rpc = config.rpcUrl ?? process.env.RPC_URL;
    if (depPath && rpc) {
      registerLeakRelayRoutes(app, {
        rpcUrl: rpc,
        deploymentsPath: depPath,
        relayUrl: config.relayUrl ?? process.env.RELAY_URL ?? 'http://127.0.0.1:4001',
        forensicsUrl: config.forensicsUrl ?? process.env.FORENSICS_URL ?? 'http://127.0.0.1:4003',
        relayerPrivateKeyHex: config.relayerPrivateKeyHex ?? process.env.API_RELAYER_PRIVATE_KEY,
      });
    }
  }

  // Strict schema validation errors map cleanly to HTTP 400 with allowlisted error payload
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send(
        allowlistResponse(ErrorResponseSchema, {
          error: `Strict allowlist validation failed: ${first?.path.join('.') || 'body'} ${first?.message ?? 'invalid payload'}`,
        }),
      );
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const msg = err instanceof Error ? err.message : 'Internal server error';
    return reply.code(status).send(allowlistResponse(ErrorResponseSchema, { error: msg }));
  });

  const wsClients = new Set<{ send: (data: string) => void }>();
  await redisSub.subscribe('paperguard:events');
  redisSub.on('message', (_channel, message) => {
    for (const client of wsClients) {
      try {
        client.send(message);
      } catch {
        wsClients.delete(client);
      }
    }
  });

  async function issueSession(info: SessionInfo): Promise<string> {
    const token = bytesToHex(randomBytes(32));
    await redis.set(`session:${token}`, JSON.stringify(info), 'EX', 3600);
    return token;
  }

  async function getSession(req: FastifyRequest): Promise<SessionInfo | null> {
    const auth = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;
    const raw = await redis.get(`session:${token}`);
    if (!raw) return null;
    return JSON.parse(raw) as SessionInfo;
  }

  function requireRoles(allowed: readonly Role[]) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const session = await getSession(req);
      if (!session) {
        return reply
          .code(401)
          .send(allowlistResponse(ErrorResponseSchema, { error: 'Authentication required' }));
      }
      if (!allowed.includes(session.role)) {
        return reply.code(403).send(
          allowlistResponse(ErrorResponseSchema, {
            error: `Forbidden for role ${session.role}`,
          }),
        );
      }
      (req as FastifyRequest & { session: SessionInfo }).session = session;
    };
  }

  app.get('/health', async () => {
    await storage.prisma.$queryRaw`SELECT 1`;
    const pong = await redis.ping();
    return allowlistResponse(HealthResponseSchema, {
      ok: true,
      service: 'api',
      version: '0.1.0',
      db: 'ok',
      redis: pong,
    });
  });

  app.get('/system/status', async () => {
    const rpcUrl = config.rpcUrl ?? process.env.RPC_URL ?? 'http://127.0.0.1:8545';
    const probeHttp = async (
      id: string,
      name: string,
      role: string,
      port: number,
      url: string,
      logFile: string,
      isHtmlApp = false,
    ) => {
      const t0 = performance.now();
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        const latencyMs = Number((performance.now() - t0).toFixed(2));
        if (!res.ok) {
          return {
            id,
            name,
            role,
            port,
            url,
            healthy: false,
            version: null,
            latencyMs,
            detail: `HTTP ${res.status}`,
            error: `HTTP ${res.status}`,
            lastLogLines: readLogTail(logsDir, logFile, 30),
          };
        }
        let version: string | null = null;
        let detail: string | null = null;
        if (isHtmlApp) {
          version = '0.1.0';
          detail = 'Vite dev server serving SPA';
        } else {
          const data = (await res.json().catch(() => ({}))) as {
            version?: string;
            service?: string;
          };
          version = data.version ?? '0.1.0';
          detail = data.service ?? 'healthy';
        }
        return {
          id,
          name,
          role,
          port,
          url,
          healthy: true,
          version,
          latencyMs,
          detail,
          error: null,
          lastLogLines: readLogTail(logsDir, logFile, 30),
        };
      } catch (err) {
        return {
          id,
          name,
          role,
          port,
          url,
          healthy: false,
          version: null,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: null,
          error: err instanceof Error ? err.message : 'Unreachable',
          lastLogLines: readLogTail(logsDir, logFile, 30),
        };
      }
    };

    const probePostgres = async () => {
      const t0 = performance.now();
      const dbUrlStr =
        config.databaseUrl ??
        process.env.DATABASE_URL ??
        'postgresql://paperguard:paperguard_dev_password@127.0.0.1:5433/paperguard';
      let pgPortNum = 5433;
      try {
        pgPortNum = Number(new URL(dbUrlStr).port || 5433);
      } catch {
        pgPortNum = 5433;
      }
      try {
        const rows = (await storage.prisma.$queryRaw`SELECT version()`) as Array<{
          version?: string;
        }>;
        const ver = rows[0]?.version?.split(' ').slice(0, 2).join(' ') ?? 'PostgreSQL 16';
        return {
          id: 'postgres',
          name: 'PostgreSQL (Docker)',
          role: 'Database',
          port: pgPortNum,
          url: `postgresql://127.0.0.1:${pgPortNum}/paperguard`,
          healthy: true,
          version: ver,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: 'Connected',
          error: null,
          lastLogLines: readLogTail(logsDir, 'docker.log', 30),
        };
      } catch (err) {
        return {
          id: 'postgres',
          name: 'PostgreSQL (Docker)',
          role: 'Database',
          port: pgPortNum,
          url: `postgresql://127.0.0.1:${pgPortNum}/paperguard`,
          healthy: false,
          version: null,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: null,
          error: err instanceof Error ? err.message : 'DB unreachable',
          lastLogLines: readLogTail(logsDir, 'docker.log', 30),
        };
      }
    };

    const probeRedis = async () => {
      const t0 = performance.now();
      let redisPortNum = 6380;
      try {
        redisPortNum = Number(new URL(config.redisUrl).port || 6380);
      } catch {
        redisPortNum = 6380;
      }
      try {
        const info = await redis.info('server');
        const m = /^redis_version:([^\r\n]+)/m.exec(info);
        return {
          id: 'redis',
          name: 'Redis (Docker)',
          role: 'Session & Pub/Sub',
          port: redisPortNum,
          url: `redis://127.0.0.1:${redisPortNum}`,
          healthy: true,
          version: m ? `Redis ${m[1]}` : 'Redis 7',
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: 'PONG',
          error: null,
          lastLogLines: readLogTail(logsDir, 'docker.log', 30),
        };
      } catch (err) {
        return {
          id: 'redis',
          name: 'Redis (Docker)',
          role: 'Session & Pub/Sub',
          port: redisPortNum,
          url: `redis://127.0.0.1:${redisPortNum}`,
          healthy: false,
          version: null,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: null,
          error: err instanceof Error ? err.message : 'Redis unreachable',
          lastLogLines: readLogTail(logsDir, 'docker.log', 30),
        };
      }
    };

    const probeHardhat = async () => {
      const t0 = performance.now();
      try {
        const [blkRes, verRes] = await Promise.all([
          fetch(rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
            signal: AbortSignal.timeout(1500),
          }),
          fetch(rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              method: 'web3_clientVersion',
              params: [],
              id: 2,
            }),
            signal: AbortSignal.timeout(1500),
          }),
        ]);
        const blkJson = (await blkRes.json()) as { result?: string };
        const verJson = (await verRes.json()) as { result?: string };
        const blockNum = blkJson.result ? parseInt(blkJson.result, 16) : 0;
        return {
          id: 'hardhat',
          name: 'Hardhat EVM Node',
          role: 'Local Test Chain (31337)',
          port: 8545,
          url: rpcUrl,
          healthy: Boolean(blkJson.result),
          version: verJson.result ?? 'HardhatNetwork',
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: `Block #${blockNum}`,
          error: null,
          lastLogLines: readLogTail(logsDir, 'hardhat.log', 30),
        };
      } catch (err) {
        return {
          id: 'hardhat',
          name: 'Hardhat EVM Node',
          role: 'Local Test Chain (31337)',
          port: 8545,
          url: rpcUrl,
          healthy: false,
          version: null,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: null,
          error: err instanceof Error ? err.message : 'RPC unreachable',
          lastLogLines: readLogTail(logsDir, 'hardhat.log', 30),
        };
      }
    };

    const selfApiEntry = {
      id: 'api',
      name: 'PaperGuard API',
      role: 'Read Metadata & Auth',
      port: Number(process.env.API_PORT ?? 4000),
      url: `http://${domain}/health`,
      healthy: true,
      version: '0.1.0',
      latencyMs: 0,
      detail: 'Self (Allowlisted Zod API)',
      error: null,
      lastLogLines: readLogTail(logsDir, 'api.log', 30),
    };

    const results = await Promise.all([
      probePostgres(),
      probeRedis(),
      probeHardhat(),
      Promise.resolve(selfApiEntry),
      probeHttp(
        'relay',
        'Encrypted Relay',
        'Ciphertext & Mailbox',
        4001,
        'http://127.0.0.1:4001/health',
        'relay.log',
      ),
      probeHttp(
        'beacon',
        'Time Beacon',
        'Double-Lock Time Key (v2)',
        4005,
        'http://127.0.0.1:4005/health',
        'beacon.log',
      ),
      probeHttp(
        'board',
        'Board Node',
        'Sealing & Anchoring',
        4002,
        'http://127.0.0.1:4002/health',
        'board.log',
      ),
      probeHttp(
        'forensics',
        'Forensics Engine',
        'RAM Leak Tracing',
        4003,
        'http://127.0.0.1:4003/health',
        'forensics.log',
      ),
      probeHttp(
        'indexer',
        'Chain Indexer',
        'Event Syncer',
        4004,
        'http://127.0.0.1:4004/health',
        'indexer.log',
      ),
      ...[1, 2, 3, 4, 5].map((n) =>
        probeHttp(
          `custodian-${n}`,
          `Custodian Node ${n}`,
          'Quorum Share Re-encryptor',
          4010 + n,
          `http://127.0.0.1:${4010 + n}/health`,
          `custodian-${n}.log`,
        ),
      ),
      ...[0, 1, 2].map((c) =>
        probeHttp(
          `centre-${c}`,
          `Centre Node ${c + 1} (index ${c})`,
          'RAM Decryption & CBT',
          4021 + c,
          `http://127.0.0.1:${4021 + c}/health`,
          `centre-${c}.log`,
        ),
      ),
      probeHttp(
        'portal',
        'Operations Portal',
        'Web App',
        5173,
        'http://127.0.0.1:5173',
        'portal.log',
        true,
      ),
      probeHttp(
        'exam-client',
        'CBT Exam Client',
        'Web App',
        5174,
        'http://127.0.0.1:5174',
        'exam-client.log',
        true,
      ),
      probeHttp(
        'print-station',
        'Offline Print Station',
        'Web App',
        5175,
        'http://127.0.0.1:5175',
        'print-station.log',
        true,
      ),
    ]);

    return allowlistResponse(SystemStatusResponseSchema, {
      checkedAt: new Date().toISOString(),
      healthyCount: results.filter((s) => s.healthy).length,
      totalCount: results.length,
      logsDir,
      services: results,
    });
  });

  // 1. SIWE Wallet Auth (custodians / board / centres)
  app.post('/auth/siwe/nonce', async (req) => {
    const body = SiweNonceInputSchema.parse(req.body);
    const nonce = bytesToHex(randomBytes(16));
    await redis.set(`siwe:nonce:${nonce}`, body.address.toLowerCase(), 'EX', 300);
    const message = buildSiweMessage({
      domain,
      address: body.address,
      statement: 'Sign in to PaperGuard Operations Portal',
      uri: `http://${domain}`,
      chainId: body.chainId,
      nonce,
      issuedAt: new Date().toISOString(),
    });
    return allowlistResponse(SiweNonceResponseSchema, { nonce, message });
  });

  app.post('/auth/siwe/verify', async (req, reply) => {
    const body = SiweVerifyInputSchema.parse(req.body);
    const expectedAddr = await redis.get(`siwe:nonce:${body.nonce}`);
    if (!expectedAddr) {
      return reply
        .code(401)
        .send(allowlistResponse(ErrorResponseSchema, { error: 'Invalid or expired SIWE nonce' }));
    }
    await redis.del(`siwe:nonce:${body.nonce}`);

    let verified: { address: string };
    try {
      verified = parseAndVerifySiweSignature(body.message, body.signature, body.nonce);
    } catch (err) {
      return reply.code(401).send(
        allowlistResponse(ErrorResponseSchema, {
          error: err instanceof Error ? err.message : 'SIWE invalid',
        }),
      );
    }

    if (verified.address.toLowerCase() !== expectedAddr.toLowerCase()) {
      return reply.code(401).send(
        allowlistResponse(ErrorResponseSchema, {
          error: 'Wallet address does not match nonce challenge',
        }),
      );
    }

    const users = await storage.prisma.userAccount.findMany({ where: { active: true } });
    const account = users.find(
      (u) => u.walletAddress?.toLowerCase() === verified.address.toLowerCase(),
    );
    if (!account || !ROLES.includes(account.role as Role)) {
      return reply.code(403).send(
        allowlistResponse(ErrorResponseSchema, {
          error: 'Wallet not registered for any PaperGuard role',
        }),
      );
    }

    const token = await issueSession({
      userId: account.id,
      role: account.role as Role,
      subject: verified.address,
    });
    return allowlistResponse(SiweVerifyResponseSchema, {
      token,
      role: account.role,
      address: verified.address,
    });
  });

  // 2. Staff Password + TOTP Login
  app.post('/auth/staff/login', async (req, reply) => {
    const body = StaffLoginInputSchema.parse(req.body);
    const account = await storage.prisma.userAccount.findUnique({
      where: { username: body.username },
    });
    if (
      !account ||
      !account.active ||
      !account.passwordHash ||
      !account.totpSecret ||
      !verifyPasswordScrypt(body.password, account.passwordHash) ||
      !verifyTotpCode(account.totpSecret, body.totpCode)
    ) {
      return reply.code(401).send(
        allowlistResponse(ErrorResponseSchema, {
          error: 'Invalid credentials or TOTP code',
        }),
      );
    }

    const token = await issueSession({
      userId: account.id,
      role: account.role as Role,
      subject: account.username ?? account.id,
    });
    return allowlistResponse(StaffLoginResponseSchema, {
      token,
      role: account.role,
      username: account.username,
    });
  });

  // 3. Candidate Seat ID + Admit Code Login
  app.post('/auth/candidate/login', async (req, reply) => {
    const body = CandidateLoginInputSchema.parse(req.body);
    const seat = await storage.prisma.candidateSeat.findUnique({
      where: { examId_seatId: { examId: body.examId, seatId: body.seatId } },
    });
    if (!seat) {
      return reply
        .code(401)
        .send(allowlistResponse(ErrorResponseSchema, { error: 'Invalid seatId or admit code' }));
    }
    const candidateHash = hashAdmitCode(body.admitCode);
    if (!constantTimeEqual(utf8ToBytes(candidateHash), utf8ToBytes(seat.admitCodeHash))) {
      return reply
        .code(401)
        .send(allowlistResponse(ErrorResponseSchema, { error: 'Invalid seatId or admit code' }));
    }

    const token = await issueSession({
      userId: seat.id,
      role: 'candidate',
      subject: `${seat.examId}:${seat.seatId}`,
    });
    return allowlistResponse(CandidateLoginResponseSchema, {
      token,
      role: 'candidate',
      examId: seat.examId,
      centreIndex: seat.centreIndex,
      seatId: seat.seatId,
      candidateName: seat.candidateName,
    });
  });

  app.get('/auth/me', async (req, reply) => {
    const session = await getSession(req);
    if (!session) {
      return reply
        .code(401)
        .send(allowlistResponse(ErrorResponseSchema, { error: 'Not authenticated' }));
    }
    return allowlistResponse(SessionMeResponseSchema, session);
  });

  // Public & RBAC-protected read endpoints (explicitly Zod-allowlisted; extra fields stripped)
  app.get('/exams', async () => {
    const exams = await storage.prisma.examRecord.findMany({ orderBy: { updatedAt: 'desc' } });
    return allowlistResponse(ExamsListResponseSchema, { exams });
  });

  app.get('/exams/:examId', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    const exam = await storage.prisma.examRecord.findUnique({ where: { examId } });
    if (!exam) {
      return reply
        .code(404)
        .send(allowlistResponse(ErrorResponseSchema, { error: 'Exam not found' }));
    }
    return allowlistResponse(ExamSingleResponseSchema, { exam });
  });

  app.get('/custodians', async () => {
    const custodians = await storage.prisma.custodianRecord.findMany({
      orderBy: { label: 'asc' },
    });
    return allowlistResponse(CustodiansListResponseSchema, { custodians });
  });

  app.get('/centres', async () => {
    const centres = await storage.prisma.centreRecord.findMany({
      orderBy: { centreIndex: 'asc' },
    });
    return allowlistResponse(CentresListResponseSchema, { centres });
  });

  app.get('/events', async (req) => {
    const { limit } = req.query as { limit?: string };
    const take = Math.min(200, Math.max(1, Number(limit ?? 50) || 50));
    const events = await storage.prisma.chainEvent.findMany({
      orderBy: [{ blockNumber: 'desc' }, { logIndex: 'desc' }],
      take,
    });
    return allowlistResponse(EventsListResponseSchema, { events });
  });

  app.get(
    '/exams/:examId/deliveries',
    { preHandler: requireRoles(['board_admin', 'custodian', 'centre_admin', 'auditor']) },
    async (req) => {
      const { examId } = req.params as { examId: string };
      const deliveries = await storage.prisma.deliveryRecord.findMany({
        where: { examId },
        orderBy: [{ centreIndex: 'asc' }, { custodianAddress: 'asc' }],
      });
      return allowlistResponse(DeliveriesListResponseSchema, { deliveries });
    },
  );

  app.get('/public/status', async () => {
    const exams = await storage.prisma.examRecord.findMany({
      orderBy: { updatedAt: 'desc' },
      select: {
        examId: true,
        title: true,
        state: true,
        approvalCount: true,
        abortVoteCount: true,
        releaseWindowStart: true,
        releaseWindowEnd: true,
        startTime: true,
        endTime: true,
        sectionCount: true,
        centreCount: true,
        paperHash: true,
        codewordMerkleRoot: true,
      },
    });
    return allowlistResponse(PublicStatusResponseSchema, { exams });
  });

  app.get(
    '/exams/:examId/seats',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'print_operator', 'auditor']) },
    async (req) => {
      const { examId } = req.params as { examId: string };
      const q = req.query as {
        search?: string;
        centreIndex?: string;
        status?: string;
        conflictOnly?: string;
        sortBy?: string;
        sortDir?: string;
        page?: string;
        limit?: string;
      };

      const allSeats = await storage.prisma.candidateSeat.findMany({
        where: { examId },
        select: {
          id: true,
          examId: true,
          centreIndex: true,
          seatId: true,
          candidateName: true,
          email: true,
          allocated: true,
          conflictReason: true,
          attendanceStatus: true,
          attendanceMarkedAt: true,
          printedAt: true,
        },
        orderBy: [{ centreIndex: 'asc' }, { seatId: 'asc' }],
      });

      const conflictCount = allSeats.filter(
        (s) => Boolean(s.conflictReason) || !s.allocated,
      ).length;
      const presentCount = allSeats.filter((s) => s.attendanceStatus === 'present').length;
      const printedCount = allSeats.filter((s) => Boolean(s.printedAt)).length;

      let filtered = allSeats;
      if (q.search?.trim()) {
        const needle = q.search.trim().toLowerCase();
        filtered = filtered.filter(
          (s) =>
            s.seatId.toLowerCase().includes(needle) ||
            s.candidateName.toLowerCase().includes(needle) ||
            (s.email?.toLowerCase().includes(needle) ?? false),
        );
      }
      if (q.centreIndex !== undefined && q.centreIndex !== '' && q.centreIndex !== 'all') {
        const ci = Number(q.centreIndex);
        if (Number.isFinite(ci)) filtered = filtered.filter((s) => s.centreIndex === ci);
      }
      if (q.status && q.status !== 'all') {
        filtered = filtered.filter((s) => s.attendanceStatus === q.status);
      }
      if (q.conflictOnly === 'true') {
        filtered = filtered.filter((s) => Boolean(s.conflictReason) || !s.allocated);
      }

      const sortField = q.sortBy ?? 'seatId';
      const dir = q.sortDir === 'desc' ? -1 : 1;
      filtered = [...filtered].sort((a, b) => {
        const av =
          sortField === 'candidateName'
            ? a.candidateName
            : sortField === 'centreIndex'
              ? String(a.centreIndex).padStart(4, '0')
              : sortField === 'attendanceStatus'
                ? a.attendanceStatus
                : a.seatId;
        const bv =
          sortField === 'candidateName'
            ? b.candidateName
            : sortField === 'centreIndex'
              ? String(b.centreIndex).padStart(4, '0')
              : sortField === 'attendanceStatus'
                ? b.attendanceStatus
                : b.seatId;
        return av.localeCompare(bv) * dir;
      });

      const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const page = Math.min(totalPages, Math.max(1, Number(q.page ?? 1) || 1));
      const seats = filtered.slice((page - 1) * limit, page * limit);

      return allowlistResponse(SeatsListResponseSchema, {
        seats,
        total,
        page,
        totalPages,
        conflictCount,
        presentCount,
        printedCount,
      });
    },
  );

  app.post(
    '/exams/:examId/candidates/import',
    { preHandler: requireRoles(['board_admin', 'centre_admin']) },
    async (req, reply) => {
      const { examId } = req.params as { examId: string };
      const body = CsvImportInputSchema.parse(req.body);

      const centres = await storage.prisma.centreRecord.findMany();
      const centreCodeToIdx = new Map<string, number>();
      const validCentreIndices = new Set<number>();
      for (const c of centres) {
        centreCodeToIdx.set(c.code.toUpperCase(), c.centreIndex);
        validCentreIndices.add(c.centreIndex);
      }

      const lines = body.csv
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length === 0) {
        return reply
          .code(400)
          .send(allowlistResponse(ErrorResponseSchema, { error: 'CSV payload is empty' }));
      }

      const headerParts = lines[0]!.split(',').map((h) => h.trim().toLowerCase());
      const hasHeader = headerParts.includes('seatid') || headerParts.includes('candidatename');
      const dataLines = hasHeader ? lines.slice(1) : lines;

      const RowSchema = z.object({
        seatId: z.string().min(2).max(40),
        candidateName: z.string().min(2).max(120),
        email: z.string().email().optional(),
      });

      const existingSeats = await storage.prisma.candidateSeat.findMany({ where: { examId } });
      const existingBySeatId = new Map(existingSeats.map((s) => [s.seatId, s]));
      const seenInCsv = new Set<string>();

      const errors: Array<{ rowNumber: number; seatId: string; field: string; reason: string }> =
        [];
      const generatedAdmitCodes: Array<{ seatId: string; admitCode: string; centreIndex: number }> =
        [];
      let importedCount = 0;
      let conflictCount = 0;

      for (let idx = 0; idx < dataLines.length; idx++) {
        const rowNum = idx + (hasHeader ? 2 : 1);
        const parts = dataLines[idx]!.split(',').map((p) => p.trim());
        const rawSeatId = parts[0] ?? '';
        const rawCentre = parts[1] ?? '';
        const rawName = parts[2] ?? '';
        const rawEmail = parts[3] || undefined;
        const rawAdmitCode = parts[4] || undefined;

        const parsed = RowSchema.safeParse({
          seatId: rawSeatId,
          candidateName: rawName,
          email: rawEmail,
        });
        if (!parsed.success) {
          const first = parsed.error.issues[0];
          errors.push({
            rowNumber: rowNum,
            seatId: rawSeatId || `ROW-${rowNum}`,
            field: first?.path.join('.') || 'row',
            reason: first?.message ?? 'Invalid candidate fields',
          });
          continue;
        }

        let centreIndex: number | undefined;
        if (/^\d+$/.test(rawCentre) && validCentreIndices.has(Number(rawCentre))) {
          centreIndex = Number(rawCentre);
        } else {
          centreIndex = centreCodeToIdx.get(rawCentre.toUpperCase());
        }
        if (centreIndex === undefined) {
          errors.push({
            rowNumber: rowNum,
            seatId: parsed.data.seatId,
            field: 'centreIndex',
            reason: `Unknown centre "${rawCentre}"`,
          });
          continue;
        }

        const isCsvDuplicate = seenInCsv.has(parsed.data.seatId);
        const prior = existingBySeatId.get(parsed.data.seatId);
        const isExistingConflict =
          Boolean(prior) &&
          (prior!.candidateName !== parsed.data.candidateName ||
            prior!.centreIndex !== centreIndex);
        seenInCsv.add(parsed.data.seatId);

        let conflictReason: string | null = null;
        if (isCsvDuplicate) {
          conflictReason = `Duplicate seatId ${parsed.data.seatId} in CSV batch`;
        } else if (isExistingConflict) {
          conflictReason = `Seat collision with existing assignee (${prior!.candidateName})`;
        }
        if (conflictReason) conflictCount++;

        const admitCode =
          rawAdmitCode ?? `ADM-${examId}-${parsed.data.seatId.replace(/[^A-Z0-9]/gi, '')}`;
        await storage.prisma.candidateSeat.upsert({
          where: { examId_seatId: { examId, seatId: parsed.data.seatId } },
          update: {
            centreIndex,
            candidateName: parsed.data.candidateName,
            email: parsed.data.email ?? null,
            admitCodeHash: hashAdmitCode(admitCode),
            allocated: !conflictReason,
            conflictReason,
          },
          create: {
            examId,
            centreIndex,
            seatId: parsed.data.seatId,
            candidateName: parsed.data.candidateName,
            email: parsed.data.email ?? null,
            admitCodeHash: hashAdmitCode(admitCode),
            allocated: !conflictReason,
            conflictReason,
          },
        });
        importedCount++;
        generatedAdmitCodes.push({ seatId: parsed.data.seatId, admitCode, centreIndex });
      }

      return allowlistResponse(CsvImportResponseSchema, {
        importedCount,
        conflictCount,
        errorCount: errors.length,
        errors,
        generatedAdmitCodes,
      });
    },
  );

  app.patch(
    '/exams/:examId/seats/:seatId/attendance',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'print_operator']) },
    async (req, reply) => {
      const { examId, seatId } = req.params as { examId: string; seatId: string };
      const body = AttendancePatchInputSchema.parse(req.body);
      try {
        const seat = await storage.prisma.candidateSeat.update({
          where: { examId_seatId: { examId, seatId } },
          data: {
            attendanceStatus: body.status,
            attendanceMarkedAt: body.status === 'registered' ? null : new Date(),
          },
          select: {
            id: true,
            examId: true,
            centreIndex: true,
            seatId: true,
            candidateName: true,
            attendanceStatus: true,
            attendanceMarkedAt: true,
            printedAt: true,
            conflictReason: true,
          },
        });
        return allowlistResponse(AttendanceResponseSchema, { seat });
      } catch {
        return reply.code(404).send(
          allowlistResponse(ErrorResponseSchema, {
            error: `Seat ${seatId} not found for exam ${examId}`,
          }),
        );
      }
    },
  );

  app.patch(
    '/exams/:examId/seats/:seatId/printed',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'print_operator']) },
    async (req, reply) => {
      const { examId, seatId } = req.params as { examId: string; seatId: string };
      try {
        const seat = await storage.prisma.candidateSeat.update({
          where: { examId_seatId: { examId, seatId } },
          data: { printedAt: new Date() },
          select: { id: true, examId: true, seatId: true, printedAt: true },
        });
        return allowlistResponse(PrintedResponseSchema, { seat });
      } catch {
        return reply
          .code(404)
          .send(allowlistResponse(ErrorResponseSchema, { error: `Seat ${seatId} not found` }));
      }
    },
  );

  app.get(
    '/exams/:examId/seats/:seatId/admit-card',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'print_operator', 'auditor']) },
    async (req, reply) => {
      const { examId, seatId } = req.params as { examId: string; seatId: string };
      const { format } = req.query as { format?: string };
      const seat = await storage.prisma.candidateSeat.findUnique({
        where: { examId_seatId: { examId, seatId } },
      });
      if (!seat) {
        return reply
          .code(404)
          .send(allowlistResponse(ErrorResponseSchema, { error: `Seat ${seatId} not found` }));
      }
      const centre = await storage.prisma.centreRecord.findUnique({
        where: { centreIndex: seat.centreIndex },
      });
      const sigToken = crypto
        .createHmac('sha256', admitHmacKey)
        .update(`${examId}:${seat.seatId}:${seat.centreIndex}`)
        .digest('hex');

      await storage.prisma.candidateSeat.update({
        where: { id: seat.id },
        data: { admitTokenHash: to0xHex(sha256(utf8ToBytes(sigToken))) },
      });

      const qrPayload = JSON.stringify({
        v: 1,
        examId,
        seatId: seat.seatId,
        centreIndex: seat.centreIndex,
        token: sigToken,
      });

      if (format === 'json') {
        const qrDataUrl = await QRCode.toDataURL(qrPayload, { margin: 1, width: 220 });
        return allowlistResponse(AdmitCardJsonResponseSchema, {
          examId,
          seatId: seat.seatId,
          candidateName: seat.candidateName,
          centreCode: centre?.code ?? `CTR-${seat.centreIndex + 1}`,
          centreName: centre?.name ?? `Centre ${seat.centreIndex + 1}`,
          signedToken: sigToken,
          qrPayload,
          qrDataUrl,
        });
      }

      const qrPng = await QRCode.toBuffer(qrPayload, { margin: 1, width: 180 });
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 420]);
      const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
      const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);

      page.drawRectangle({
        x: 24,
        y: 24,
        width: 547,
        height: 372,
        borderColor: rgb(0.15, 0.5, 0.35),
        borderWidth: 1.5,
      });
      page.drawText('PAPERGUARD OFFICIAL ADMIT CARD', {
        x: 42,
        y: 362,
        size: 16,
        font: fontBold,
        color: rgb(0.08, 0.35, 0.25),
      });
      page.drawText(`Exam ID: #${examId}`, { x: 42, y: 325, size: 11, font: fontRegular });
      page.drawText(`Candidate: ${seat.candidateName}`, {
        x: 42,
        y: 300,
        size: 12,
        font: fontBold,
      });
      page.drawText(`Seat ID: ${seat.seatId}`, { x: 42, y: 276, size: 11, font: fontBold });
      page.drawText(
        `Centre: ${centre?.code ?? `CTR-${seat.centreIndex + 1}`} (${centre?.name ?? 'Exam Centre'})`,
        { x: 42, y: 252, size: 11, font: fontRegular },
      );
      page.drawText(`Signed Token Prefix: ${sigToken.slice(0, 24)}...`, {
        x: 42,
        y: 220,
        size: 9,
        font: fontRegular,
      });
      page.drawText('Verify QR token at exam gate. Do not duplicate.', {
        x: 42,
        y: 60,
        size: 9,
        font: fontRegular,
        color: rgb(0.35, 0.35, 0.35),
      });

      const qrImage = await pdf.embedPng(qrPng);
      page.drawImage(qrImage, { x: 385, y: 185, width: 155, height: 155 });

      const pdfBytes = await pdf.save();
      reply.header('Content-Type', 'application/pdf');
      reply.header(
        'Content-Disposition',
        `attachment; filename="admit-${examId}-${seat.seatId}.pdf"`,
      );
      return reply.send(Buffer.from(pdfBytes));
    },
  );

  // Non-secret score summary submitted by centre-node over HTTP
  app.post('/exams/:examId/submissions', async (req) => {
    const { examId } = req.params as { examId: string };
    const body = SubmissionInputSchema.parse(req.body);

    const record = await storage.prisma.examSubmissionSummary.upsert({
      where: { examId_seatId: { examId, seatId: body.seatId } },
      update: {
        centreIndex: body.centreIndex,
        scoreEarned: body.scoreEarned,
        scoreTotal: body.scoreTotal,
        answeredCount: body.answeredCount,
        submittedAt: new Date(),
      },
      create: {
        examId,
        centreIndex: body.centreIndex,
        seatId: body.seatId,
        scoreEarned: body.scoreEarned,
        scoreTotal: body.scoreTotal,
        answeredCount: body.answeredCount,
      },
    });
    return allowlistResponse(SubmissionSingleResponseSchema, { submission: record });
  });

  app.get(
    '/exams/:examId/submissions',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'auditor']) },
    async (req) => {
      const { examId } = req.params as { examId: string };
      const submissions = await storage.prisma.examSubmissionSummary.findMany({
        where: { examId },
        orderBy: { submittedAt: 'desc' },
      });
      return allowlistResponse(SubmissionsListResponseSchema, { submissions });
    },
  );

  app.get(
    '/audit/:examId',
    { preHandler: requireRoles(['auditor', 'board_admin', 'public']) },
    async (req) => {
      const { examId } = req.params as { examId: string };
      const batches = await storage.prisma.auditBatchRecord.findMany({
        where: { examId },
        orderBy: [{ logType: 'asc' }, { batchIndex: 'asc' }],
      });
      const events = await storage.prisma.chainEvent.findMany({
        orderBy: [{ blockNumber: 'asc' }, { logIndex: 'asc' }],
        take: 200,
      });
      return allowlistResponse(AuditExamResponseSchema, { batches, events });
    },
  );

  // Publicly verifies the AuditLog rolling hash accumulator against live contract state
  app.get('/audit/:examId/verify', async (req) => {
    const { examId } = req.params as { examId: string };
    const batches = await storage.prisma.auditBatchRecord.findMany({
      where: { examId },
      orderBy: [{ logType: 'asc' }, { batchIndex: 'asc' }],
    });

    const labels = ['Session Logs', 'Print Logs', 'Custody Logs'];
    const rpcUrl = config.rpcUrl ?? process.env.RPC_URL;
    const depPath = config.deploymentsPath ?? process.env.DEPLOYMENTS_PATH;
    let protocolHandles: ReturnType<typeof connectProtocol> | null = null;
    if (rpcUrl && depPath && fs.existsSync(depPath)) {
      const addresses = JSON.parse(fs.readFileSync(depPath, 'utf8')) as ProtocolAddresses;
      const prov = new JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1 });
      protocolHandles = connectProtocol(prov, addresses);
    }

    const chains: Array<{
      logType: number;
      label: string;
      batchesCount: number;
      computedAccumulator: string;
      onChainAccumulator: string | null;
      validChain: boolean;
      matchesOnChain: boolean | null;
      brokenAtBatchIndex?: number;
    }> = [];

    for (const logType of [0, 1, 2]) {
      const list = batches.filter((b) => b.logType === logType);
      let prev = '0x' + '00'.repeat(32);
      let validChain = true;
      let brokenAtBatchIndex: number | undefined;

      for (const b of list) {
        const expected = solidityPackedKeccak256(
          ['bytes32', 'bytes32', 'uint32', 'uint256'],
          [prev, b.batchMerkleRoot, b.itemCount, b.blockTimestamp],
        );
        if (expected.toLowerCase() !== b.newAccumulator.toLowerCase()) {
          validChain = false;
          brokenAtBatchIndex = b.batchIndex;
          break;
        }
        prev = expected;
      }

      let onChainAccumulator: string | null = null;
      let matchesOnChain: boolean | null = null;
      if (protocolHandles && /^\d+$/.test(examId)) {
        try {
          onChainAccumulator = (await protocolHandles.auditLog.getFunction('accumulators')(
            BigInt(examId),
            logType,
          )) as string;
          matchesOnChain = onChainAccumulator.toLowerCase() === prev.toLowerCase();
        } catch {
          onChainAccumulator = null;
        }
      }

      chains.push({
        logType,
        label: labels[logType]!,
        batchesCount: list.length,
        computedAccumulator: prev,
        onChainAccumulator,
        validChain,
        matchesOnChain,
        brokenAtBatchIndex,
      });
    }

    const verified = chains.every((c) => c.validChain && c.matchesOnChain !== false);
    return allowlistResponse(AuditVerifyResponseSchema, { examId, verified, chains, batches });
  });

  // WebSocket live event stream
  app.get('/ws', { websocket: true }, (socket) => {
    wsClients.add(socket);
    socket.on('close', () => {
      wsClients.delete(socket);
    });
  });

  const close = async () => {
    await app.close();
    await redisSub.quit();
    await redis.quit();
    await storage.close();
  };

  return { app, storage, redis, redisSub, close };
}
