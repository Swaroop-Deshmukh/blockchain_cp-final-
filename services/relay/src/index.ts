import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { RELAY_MESSAGE_KINDS, RelayStorage, type RelayMessageKind } from './storage.js';

export * from './storage.js';

const PutBlobSchema = z.object({
  ciphertextB64: z.string().min(1),
  expectedHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .optional(),
});

const PostMessageSchema = z.object({
  senderPubKeyHex: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  examId: z.string().min(1),
  centreIndex: z.number().int().min(0),
  sectionIndex: z.number().int().min(0),
  kind: z.enum(RELAY_MESSAGE_KINDS),
  envelope: z.object({
    ephemeralPublicKey: z.string().min(1),
    nonce: z.string().min(1),
    ciphertext: z.string().min(1),
    tag: z.string().min(1),
  }),
  deliveryHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
});

export function createRelayApp(dataDir: string): { app: FastifyInstance; storage: RelayStorage } {
  const storage = new RelayStorage(dataDir);
  const app = Fastify({ logger: false });
  void app.register(cors, { origin: true });

  app.get('/health', async () => {
    return { ok: true, service: 'relay', version: '0.1.0', ...storage.getStats() };
  });

  app.post('/blobs', async (req, reply) => {
    const body = PutBlobSchema.parse(req.body);
    try {
      const hash = storage.putBlob(body.ciphertextB64, body.expectedHash);
      return { hash };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid blob' });
    }
  });

  app.get('/blobs/:hash', async (req, reply) => {
    const { hash } = req.params as { hash: string };
    const blob = storage.getBlob(hash);
    if (!blob) {
      return reply.code(404).send({ error: 'Blob not found' });
    }
    return blob;
  });

  app.post('/mailboxes/:recipientPubKeyHex/messages', async (req) => {
    const { recipientPubKeyHex } = req.params as { recipientPubKeyHex: string };
    const body = PostMessageSchema.parse(req.body);
    const saved = storage.postMessage({
      recipientPubKeyHex,
      ...body,
    });
    return saved;
  });

  app.get('/mailboxes/:recipientPubKeyHex/messages', async (req) => {
    const { recipientPubKeyHex } = req.params as { recipientPubKeyHex: string };
    const query = req.query as {
      examId?: string;
      kind?: RelayMessageKind;
    };
    return {
      messages: storage.getMailbox(recipientPubKeyHex, {
        examId: query.examId,
        kind: query.kind,
      }),
    };
  });

  // v2: publish / list sealed-bundle manifests for an exam
  app.post('/exams/:examId/manifests', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    const body = z.object({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).parse(req.body);
    if (!/^\d+$/.test(examId)) return reply.code(400).send({ error: 'Invalid examId' });
    try {
      return { examId, manifests: storage.addManifest(examId, body.hash.toLowerCase()) };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : 'Unknown blob' });
    }
  });

  app.get('/exams/:examId/manifests', async (req) => {
    const { examId } = req.params as { examId: string };
    return { examId, manifests: storage.getManifests(examId) };
  });

  return { app, storage };
}
