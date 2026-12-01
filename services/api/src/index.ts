import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { ROLES, type Role } from '@paperguard/shared';
import { bytesToHex, constantTimeEqual, randomBytes, utf8ToBytes } from '@paperguard/crypto';
import {
  buildSiweMessage,
  hashAdmitCode,
  parseAndVerifySiweSignature,
  verifyPasswordScrypt,
  verifyTotpCode,
} from './auth.js';
import { ApiStorage } from './storage.js';

export interface SessionInfo {
  userId: string;
  role: Role;
  subject: string;
}

const SiweNonceSchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  chainId: z.number().int().positive().default(31337),
});

const SiweVerifySchema = z.object({
  message: z.string().min(20),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  nonce: z.string().min(8),
});

const StaffLoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  totpCode: z.string().regex(/^\d{6}$/),
});

const CandidateLoginSchema = z.object({
  examId: z.string().min(1),
  seatId: z.string().min(1),
  admitCode: z.string().min(1),
});

// Reject any payload trying to send secret keys, shares, or exam plaintext to the API
const FORBIDDEN_SECRET_FIELDS = new Set([
  'privateKey',
  'secretKey',
  'x25519SecretKey',
  'aesKey',
  'sectionKey',
  'share',
  'shares',
  'plaintext',
  'paperJson',
  'questions',
  'answerKey',
  'codewords',
]);

function containsForbiddenField(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = containsForbiddenField(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_FIELDS.has(k)) return k;
    const hit = containsForbiddenField(v);
    if (hit) return hit;
  }
  return null;
}

export interface ApiServerConfig {
  databaseUrl?: string;
  redisUrl: string;
  domain?: string;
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

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  // Global guard: API must NEVER receive keys, shares, or exam plaintext
  app.addHook('preValidation', async (req, reply) => {
    if (req.body) {
      const forbidden = containsForbiddenField(req.body);
      if (forbidden) {
        return reply.code(400).send({
          error: `Forbidden secret/plaintext field "${forbidden}" rejected by API security boundary`,
        });
      }
    }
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
        return reply.code(401).send({ error: 'Authentication required' });
      }
      if (!allowed.includes(session.role)) {
        return reply.code(403).send({ error: `Forbidden for role ${session.role}` });
      }
      (req as FastifyRequest & { session: SessionInfo }).session = session;
    };
  }

  app.get('/health', async () => {
    await storage.prisma.$queryRaw`SELECT 1`;
    const pong = await redis.ping();
    return { ok: true, service: 'api', db: 'ok', redis: pong };
  });

  // 1. SIWE Wallet Auth (custodians / board / centres)
  app.post('/auth/siwe/nonce', async (req) => {
    const body = SiweNonceSchema.parse(req.body);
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
    return { nonce, message };
  });

  app.post('/auth/siwe/verify', async (req, reply) => {
    const body = SiweVerifySchema.parse(req.body);
    const expectedAddr = await redis.get(`siwe:nonce:${body.nonce}`);
    if (!expectedAddr) {
      return reply.code(401).send({ error: 'Invalid or expired SIWE nonce' });
    }
    await redis.del(`siwe:nonce:${body.nonce}`);

    let verified: { address: string };
    try {
      verified = parseAndVerifySiweSignature(body.message, body.signature, body.nonce);
    } catch (err) {
      return reply.code(401).send({ error: err instanceof Error ? err.message : 'SIWE invalid' });
    }

    if (verified.address.toLowerCase() !== expectedAddr.toLowerCase()) {
      return reply.code(401).send({ error: 'Wallet address does not match nonce challenge' });
    }

    const users = await storage.prisma.userAccount.findMany({ where: { active: true } });
    const account = users.find(
      (u) => u.walletAddress?.toLowerCase() === verified.address.toLowerCase(),
    );
    if (!account || !ROLES.includes(account.role as Role)) {
      return reply.code(403).send({ error: 'Wallet not registered for any PaperGuard role' });
    }

    const token = await issueSession({
      userId: account.id,
      role: account.role as Role,
      subject: verified.address,
    });
    return { token, role: account.role, address: verified.address };
  });

  // 2. Staff Password + TOTP Login
  app.post('/auth/staff/login', async (req, reply) => {
    const body = StaffLoginSchema.parse(req.body);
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
      return reply.code(401).send({ error: 'Invalid credentials or TOTP code' });
    }

    const token = await issueSession({
      userId: account.id,
      role: account.role as Role,
      subject: account.username ?? account.id,
    });
    return { token, role: account.role, username: account.username };
  });

  // 3. Candidate Seat ID + Admit Code Login
  app.post('/auth/candidate/login', async (req, reply) => {
    const body = CandidateLoginSchema.parse(req.body);
    const seat = await storage.prisma.candidateSeat.findUnique({
      where: { examId_seatId: { examId: body.examId, seatId: body.seatId } },
    });
    if (!seat) {
      return reply.code(401).send({ error: 'Invalid seatId or admit code' });
    }
    const candidateHash = hashAdmitCode(body.admitCode);
    if (!constantTimeEqual(utf8ToBytes(candidateHash), utf8ToBytes(seat.admitCodeHash))) {
      return reply.code(401).send({ error: 'Invalid seatId or admit code' });
    }

    const token = await issueSession({
      userId: seat.id,
      role: 'candidate',
      subject: `${seat.examId}:${seat.seatId}`,
    });
    return {
      token,
      role: 'candidate',
      examId: seat.examId,
      centreIndex: seat.centreIndex,
      seatId: seat.seatId,
      candidateName: seat.candidateName,
    };
  });

  app.get('/auth/me', async (req, reply) => {
    const session = await getSession(req);
    if (!session) return reply.code(401).send({ error: 'Not authenticated' });
    return session;
  });

  // Public & RBAC-protected read endpoints (metadata/hashes only, never secrets)
  app.get('/exams', async () => {
    const exams = await storage.prisma.examRecord.findMany({ orderBy: { updatedAt: 'desc' } });
    return { exams };
  });

  app.get('/exams/:examId', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    const exam = await storage.prisma.examRecord.findUnique({ where: { examId } });
    if (!exam) return reply.code(404).send({ error: 'Exam not found' });
    return { exam };
  });

  app.get('/custodians', async () => {
    const custodians = await storage.prisma.custodianRecord.findMany({
      orderBy: { label: 'asc' },
    });
    return { custodians };
  });

  app.get('/centres', async () => {
    const centres = await storage.prisma.centreRecord.findMany({
      orderBy: { centreIndex: 'asc' },
    });
    return { centres };
  });

  app.get('/events', async (req) => {
    const { limit } = req.query as { limit?: string };
    const take = Math.min(200, Math.max(1, Number(limit ?? 50) || 50));
    const events = await storage.prisma.chainEvent.findMany({
      orderBy: [{ blockNumber: 'desc' }, { logIndex: 'desc' }],
      take,
    });
    return { events };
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
      return { deliveries };
    },
  );

  app.get(
    '/exams/:examId/seats',
    { preHandler: requireRoles(['board_admin', 'centre_admin', 'print_operator', 'auditor']) },
    async (req) => {
      const { examId } = req.params as { examId: string };
      const seats = await storage.prisma.candidateSeat.findMany({
        where: { examId },
        select: { id: true, examId: true, centreIndex: true, seatId: true, candidateName: true },
        orderBy: [{ centreIndex: 'asc' }, { seatId: 'asc' }],
      });
      return { seats };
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
      return { batches, events };
    },
  );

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
