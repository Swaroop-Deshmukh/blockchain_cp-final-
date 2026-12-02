import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import {
  connectProtocol,
  decodeContractError,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  bytesToHex,
  bytesToUtf8,
  deserializeEciesFromRelay,
  eciesDecrypt,
  eciesEncrypt,
  feldmanVerifyBytesShare,
  hexToBytes,
  keccak256,
  loadOrCreateNodeKeystore,
  randomBytes,
  serializeEciesForRelay,
  to0xHex,
  utf8ToBytes,
  zeroise,
  zeroiseShare,
  type FeldmanBytesShare,
  type Hex32,
} from '@paperguard/crypto';
import { CustodianStorage } from './storage.js';
import { createCustodianV2 } from './v2.js';

interface BoardToCustodianPayload {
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

export interface CustodianNodeConfig {
  custodianNumber: number;
  dataDir: string;
  passphrase: string;
  evmPrivateKeyHex?: `0x${string}`;
  rpcUrl: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
}

export async function createCustodianNode(config: CustodianNodeConfig): Promise<{
  app: FastifyInstance;
  storage: CustodianStorage;
  address: string;
  x25519PublicKeyHex: `0x${string}`;
  approveRelease: (
    examId: string,
  ) => Promise<{ approved: boolean; txHash?: string; state: number }>;
  deliverShares: (examId: string) => Promise<{ deliveredCentres: number; txHashes: string[] }>;
  v2: ReturnType<typeof createCustodianV2>;
  approveAndDeliver: (examId: string) => Promise<{
    approvedTxHash?: string;
    state: number;
    deliveredCentres: number;
    deliveryTxHashes: string[];
  }>;
}> {
  const storage = new CustodianStorage(config.dataDir);
  const identity = await loadOrCreateNodeKeystore({
    keystorePath: storage.keystorePath,
    passphrase: config.passphrase,
    evmPrivateKeyHex: config.evmPrivateKeyHex,
    kdf: 'scrypt',
  });

  const provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });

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

  const v2 = createCustodianV2({
    custodianNumber: config.custodianNumber,
    dataDir: config.dataDir,
    passphrase: config.passphrase,
    relayUrl: config.relayUrl,
    addresses: config.addresses,
    provider,
    evmAddress: identity.evmAddress,
    withSecrets,
    recordTx: (action, examId, status, detail, txHash) =>
      storage.recordTx({
        id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        examId,
        action,
        status,
        txHash,
        detail,
        timestamp: new Date().toISOString(),
      }),
  });

  const approveRelease = async (examId: string) => {
    return withSecrets(async (signer) => {
      const protocol = connectProtocol(signer, config.addresses);
      const examIdBig = BigInt(examId);
      const already = (await protocol.examRelease.getFunction('hasApproved')(
        examIdBig,
        identity.evmAddress,
      )) as boolean;

      let txHash: string | undefined;
      if (!already) {
        try {
          const tx = await protocol.examRelease.getFunction('approveRelease')(examIdBig);
          txHash = tx.hash;
          await tx.wait();
          storage.recordTx({
            id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
            examId,
            action: 'approve_release',
            status: 'confirmed',
            txHash,
            detail: 'Approved release on ExamRelease',
            timestamp: new Date().toISOString(),
          });
        } catch (err) {
          const msg = decodeContractError(err);
          storage.recordTx({
            id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
            examId,
            action: 'approve_release',
            status: 'reverted',
            detail: msg,
            timestamp: new Date().toISOString(),
          });
          throw new Error(msg);
        }
      }
      const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
      };
      return { approved: true, txHash, state: Number(exam.state) };
    });
  };

  const deliverShares = async (examId: string) => {
    if (await v2.isV2Exam(examId)) return v2.deliverV2(examId);
    return withSecrets(async (signer, xSk, myPubKeyHex) => {
      const protocol = connectProtocol(signer, config.addresses);
      const examIdBig = BigInt(examId);
      const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
        centreCount: bigint;
        commitmentMerkleRoot: Hex32;
      };

      // Strict protocol rule: re-encrypt and deliver ONLY after contract is Released (state == 3)
      if (Number(exam.state) !== 3) {
        throw new Error(`Exam ${examId} is not Released (state=${Number(exam.state)})`);
      }

      const mbRes = await fetch(
        `${config.relayUrl}/mailboxes/${myPubKeyHex}/messages?examId=${encodeURIComponent(examId)}&kind=board_to_custodian`,
      );
      if (!mbRes.ok) {
        throw new Error(`Relay mailbox fetch failed: ${mbRes.status}`);
      }
      const { messages } = (await mbRes.json()) as RelayMailboxResponse;

      const deliveriesByCentre = new Map<number, string[]>();
      const centrePubCache = new Map<number, Uint8Array>();

      for (const msg of messages) {
        const aadIn = utf8ToBytes(
          `paperguard:b2c:${examId}:${msg.centreIndex}:${msg.sectionIndex}:${config.custodianNumber}`,
        );
        const plainBytes = eciesDecrypt(xSk, deserializeEciesFromRelay(msg.envelope), aadIn);
        let parsed: BoardToCustodianPayload | null = null;
        let share: FeldmanBytesShare | null = null;

        try {
          parsed = JSON.parse(bytesToUtf8(plainBytes)) as BoardToCustodianPayload;
          share = {
            index: parsed.share.index,
            byteLength: parsed.share.byteLength,
            limbValues: parsed.share.limbValues.map((h) => BigInt(`0x${h}`)),
          };

          // Verify share against BN254 commitments & on-chain commitment Merkle root before forwarding
          const validShare = feldmanVerifyBytesShare(share, parsed.commitmentsByLimb, 5);
          const validMerkle = CommitmentMerkleTree.verifyEntry(
            exam.commitmentMerkleRoot,
            {
              centreIndex: parsed.centreIndex,
              sectionIndex: parsed.sectionIndex,
              commitments: parsed.flatCommitments,
            },
            parsed.commitmentProof,
          );
          if (!validShare || !validMerkle) {
            throw new Error(
              `Custodian ${config.custodianNumber} rejected invalid share/commitment for (${parsed.centreIndex}, ${parsed.sectionIndex})`,
            );
          }

          let centrePub = centrePubCache.get(parsed.centreIndex);
          let centrePubHex: string;
          if (!centrePub) {
            const cInfo = (await protocol.custodyRegistry.getFunction('centres')(
              parsed.centreIndex,
            )) as { x25519PublicKey: `0x${string}`; registered: boolean };
            if (!cInfo.registered) {
              throw new Error(`Centre ${parsed.centreIndex} not registered on-chain`);
            }
            centrePub = hexToBytes(cInfo.x25519PublicKey);
            centrePubCache.set(parsed.centreIndex, centrePub);
            centrePubHex = cInfo.x25519PublicKey;
          } else {
            centrePubHex = to0xHex(centrePub);
          }

          const outAad = utf8ToBytes(
            `paperguard:c2c:${examId}:${parsed.centreIndex}:${parsed.sectionIndex}:${share.index}`,
          );
          const outEnvelope = serializeEciesForRelay(eciesEncrypt(centrePub, plainBytes, outAad));
          const envHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(outEnvelope))));

          const postRes = await fetch(`${config.relayUrl}/mailboxes/${centrePubHex}/messages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              senderPubKeyHex: myPubKeyHex,
              examId,
              centreIndex: parsed.centreIndex,
              sectionIndex: parsed.sectionIndex,
              kind: 'custodian_to_centre',
              envelope: outEnvelope,
              deliveryHash: envHash,
            }),
          });
          if (!postRes.ok) {
            throw new Error(`Failed to post custodian_to_centre message: ${postRes.status}`);
          }

          const list = deliveriesByCentre.get(parsed.centreIndex) ?? [];
          list.push(envHash);
          deliveriesByCentre.set(parsed.centreIndex, list);
        } finally {
          zeroise(plainBytes);
          if (share) zeroiseShare(share);
        }
      }

      const txHashes: string[] = [];
      for (const [centreIndex, hashes] of deliveriesByCentre.entries()) {
        const existingHash = (await protocol.examRelease.getFunction('deliveryHashes')(
          examIdBig,
          identity.evmAddress,
          centreIndex,
        )) as string;
        if (existingHash !== '0x' + '00'.repeat(32)) {
          continue;
        }
        const deliveryHash = to0xHex(keccak256(utf8ToBytes(hashes.sort().join(':'))));
        const tx = await protocol.examRelease.getFunction('recordDelivery')(
          examIdBig,
          centreIndex,
          deliveryHash,
        );
        txHashes.push(tx.hash);
        await tx.wait();
        storage.recordDelivery({
          examId,
          centreIndex,
          deliveryHash,
          txHash: tx.hash,
          recordedAt: new Date().toISOString(),
        });
        storage.recordTx({
          id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          examId,
          action: 'record_delivery',
          status: 'confirmed',
          txHash: tx.hash,
          detail: `Recorded delivery hash for Centre ${centreIndex + 1}`,
          timestamp: new Date().toISOString(),
        });
      }

      return { deliveredCentres: deliveriesByCentre.size, txHashes };
    });
  };

  const voteEmergencyAbort = async (examId: string) => {
    return withSecrets(async (signer) => {
      const protocol = connectProtocol(signer, config.addresses);
      const examIdBig = BigInt(examId);
      try {
        const tx = await protocol.examRelease.getFunction('voteEmergencyAbort')(examIdBig);
        await tx.wait();
        const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
          state: bigint;
        };
        const abortVoteCount = Number(
          await protocol.examRelease.getFunction('abortVoteCount')(examIdBig),
        );
        storage.recordTx({
          id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          examId,
          action: 'emergency_abort',
          status: 'confirmed',
          txHash: tx.hash,
          detail: `Cast emergency abort vote (${abortVoteCount}/4)`,
          timestamp: new Date().toISOString(),
        });
        return { voted: true, txHash: tx.hash, abortVoteCount, state: Number(exam.state) };
      } catch (err) {
        const msg = decodeContractError(err);
        storage.recordTx({
          id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          examId,
          action: 'emergency_abort',
          status: 'reverted',
          detail: msg,
          timestamp: new Date().toISOString(),
        });
        throw new Error(msg);
      }
    });
  };

  const approveAndDeliver = async (examId: string) => {
    const appRes = await approveRelease(examId);
    if (appRes.state !== 3) {
      return {
        approvedTxHash: appRes.txHash,
        state: appRes.state,
        deliveredCentres: 0,
        deliveryTxHashes: [],
      };
    }
    const delRes = await deliverShares(examId);
    return {
      approvedTxHash: appRes.txHash,
      state: appRes.state,
      deliveredCentres: delRes.deliveredCentres,
      deliveryTxHashes: delRes.txHashes,
    };
  };

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const consoleTokens = new Map<string, { issuedAt: number }>();

  const requireConsoleSession = async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token || !consoleTokens.has(token)) {
      return reply
        .code(401)
        .send({ error: 'Keystore locked: unlock with custodian passphrase first' });
    }
  };

  app.get('/health', async () => ({
    ok: true,
    service: `custodian-node-${config.custodianNumber}`,
    version: '0.1.0',
    custodianNumber: config.custodianNumber,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
  }));

  app.post('/console/unlock', async (req, reply) => {
    const body = (req.body ?? {}) as { passphrase?: string; siweMessage?: string };
    if (!body.passphrase || typeof body.passphrase !== 'string') {
      return reply.code(400).send({ error: 'Passphrase is required' });
    }
    try {
      const verifiedId = await loadOrCreateNodeKeystore({
        keystorePath: storage.keystorePath,
        passphrase: body.passphrase,
        kdf: 'scrypt',
      });
      let siweSignature: string | undefined;
      const material = await verifiedId.unlockSecrets();
      try {
        if (body.siweMessage) {
          siweSignature = await new Wallet(material.evmPrivateKeyHex).signMessage(body.siweMessage);
        }
      } finally {
        material.evmPrivateKeyHex = '0x0';
        material.x25519SecretKeyHex = '0x0';
      }
      const token = bytesToHex(randomBytes(24));
      consoleTokens.set(token, { issuedAt: Date.now() });
      return {
        ok: true,
        token,
        custodianNumber: config.custodianNumber,
        address: identity.evmAddress,
        siweSignature,
      };
    } catch {
      return reply.code(401).send({ error: 'Invalid keystore passphrase' });
    }
  });

  app.post('/console/lock', async (req) => {
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (token) consoleTokens.delete(token);
    else consoleTokens.clear();
    return { ok: true };
  });

  app.get('/status', async (req, reply) => {
    const { examId } = req.query as { examId?: string };
    try {
      const protocol = connectProtocol(provider, config.addresses);
      const info = (await protocol.custodyRegistry.getFunction('custodians')(
        identity.evmAddress,
      )) as {
        x25519PublicKey: string;
        stake: bigint;
        totalSlashed: bigint;
        registered: boolean;
        active: boolean;
      };
      const eligible = (await protocol.custodyRegistry.getFunction('isEligibleCustodian')(
        identity.evmAddress,
      )) as boolean;

      let examStatus: null | {
        examId: string;
        state: number;
        releaseWindowStart: number;
        releaseWindowEnd: number;
        hasApproved: boolean;
        hasVotedAbort: boolean;
        approvalCount: number;
        abortVoteCount: number;
        slashedForExam: boolean;
        deliveries: Array<{ centreIndex: number; deliveryHash: string; delivered: boolean }>;
      } = null;

      if (examId && /^\d+$/.test(examId)) {
        const examIdBig = BigInt(examId);
        const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
          state: bigint;
          centreCount: bigint;
          releaseWindowStart: bigint;
          releaseWindowEnd: bigint;
        };
        if (Number(exam.centreCount) > 0) {
          const [hasApproved, hasVotedAbort, approvalCount, abortVoteCount, slashedForExam] =
            await Promise.all([
              protocol.examRelease.getFunction('hasApproved')(examIdBig, identity.evmAddress),
              protocol.examRelease.getFunction('hasVotedAbort')(examIdBig, identity.evmAddress),
              protocol.examRelease.getFunction('approvalCount')(examIdBig),
              protocol.examRelease.getFunction('abortVoteCount')(examIdBig),
              protocol.examRelease.getFunction('slashedForExam')(examIdBig, identity.evmAddress),
            ]);
          const deliveries: Array<{
            centreIndex: number;
            deliveryHash: string;
            delivered: boolean;
          }> = [];
          const zeroHash = '0x' + '00'.repeat(32);
          for (let c = 0; c < Number(exam.centreCount); c++) {
            const dh = (await protocol.examRelease.getFunction('deliveryHashes')(
              examIdBig,
              identity.evmAddress,
              c,
            )) as string;
            deliveries.push({
              centreIndex: c,
              deliveryHash: dh,
              delivered: dh.toLowerCase() !== zeroHash,
            });
          }
          examStatus = {
            examId,
            state: Number(exam.state),
            releaseWindowStart: Number(exam.releaseWindowStart),
            releaseWindowEnd: Number(exam.releaseWindowEnd),
            hasApproved: Boolean(hasApproved),
            hasVotedAbort: Boolean(hasVotedAbort),
            approvalCount: Number(approvalCount),
            abortVoteCount: Number(abortVoteCount),
            slashedForExam: Boolean(slashedForExam),
            deliveries,
          };
        }
      }

      const auth = req.headers.authorization;
      const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';

      return {
        ok: true,
        custodianNumber: config.custodianNumber,
        address: identity.evmAddress,
        x25519PublicKeyHex: identity.x25519PublicKeyHex,
        unlocked: bearer ? consoleTokens.has(bearer) : false,
        registered: info.registered,
        active: info.active,
        eligible,
        stakeWei: info.stake.toString(),
        totalSlashedWei: info.totalSlashed.toString(),
        examStatus,
        txLog: storage.getTxLog(),
      };
    } catch (err) {
      return reply.code(503).send({ error: decodeContractError(err) });
    }
  });

  app.post('/exams/:examId/approve', { preHandler: requireConsoleSession }, async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await approveRelease(examId);
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post('/exams/:examId/deliver', { preHandler: requireConsoleSession }, async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await deliverShares(examId);
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post(
    '/exams/:examId/approve-and-deliver',
    { preHandler: requireConsoleSession },
    async (req, reply) => {
      const { examId } = req.params as { examId: string };
      try {
        return await approveAndDeliver(examId);
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    },
  );

  app.post(
    '/exams/:examId/abort-vote',
    { preHandler: requireConsoleSession },
    async (req, reply) => {
      const { examId } = req.params as { examId: string };
      try {
        return await voteEmergencyAbort(examId);
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    },
  );

  // Re-encrypt and post custodian shares to a replacement centre node's current on-chain X25519 key
  app.post(
    '/exams/:examId/redeliver/:centreIndex',
    { preHandler: requireConsoleSession },
    async (req, reply) => {
      const { examId, centreIndex } = req.params as { examId: string; centreIndex: string };
      const targetCentre = Number(centreIndex);
      if (await v2.isV2Exam(examId)) {
        try {
          const res = await v2.deliverV2(examId, targetCentre);
          return { examId, centreIndex: targetCentre, repostedSections: res.deliveredCentres };
        } catch (err) {
          return reply.code(400).send({ error: decodeContractError(err) });
        }
      }
      try {
        return await withSecrets(async (signer, xSk, myPubKeyHex) => {
          const protocol = connectProtocol(signer, config.addresses);
          const examIdBig = BigInt(examId);
          const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
            state: bigint;
            commitmentMerkleRoot: Hex32;
          };
          if (Number(exam.state) !== 3 && Number(exam.state) !== 4) {
            throw new Error(
              `Exam ${examId} must be Released or Running (state=${Number(exam.state)})`,
            );
          }
          const approved = (await protocol.examRelease.getFunction('hasApproved')(
            examIdBig,
            identity.evmAddress,
          )) as boolean;
          if (!approved) {
            throw new Error(`Custodian ${config.custodianNumber} has not approved exam ${examId}`);
          }

          const mbRes = await fetch(
            `${config.relayUrl}/mailboxes/${myPubKeyHex}/messages?examId=${encodeURIComponent(examId)}&kind=board_to_custodian`,
          );
          if (!mbRes.ok) throw new Error(`Relay mailbox fetch failed: ${mbRes.status}`);
          const { messages } = (await mbRes.json()) as RelayMailboxResponse;
          const targetMsgs = messages.filter((m) => m.centreIndex === targetCentre);

          const cInfo = (await protocol.custodyRegistry.getFunction('centres')(targetCentre)) as {
            x25519PublicKey: `0x${string}`;
            registered: boolean;
          };
          if (!cInfo.registered) throw new Error(`Centre ${targetCentre} not registered`);
          const centrePub = hexToBytes(cInfo.x25519PublicKey);

          let repostedSections = 0;
          for (const msg of targetMsgs) {
            const aadIn = utf8ToBytes(
              `paperguard:b2c:${examId}:${msg.centreIndex}:${msg.sectionIndex}:${config.custodianNumber}`,
            );
            const plainBytes = eciesDecrypt(xSk, deserializeEciesFromRelay(msg.envelope), aadIn);
            try {
              const parsed = JSON.parse(bytesToUtf8(plainBytes)) as BoardToCustodianPayload;
              const outAad = utf8ToBytes(
                `paperguard:c2c:${examId}:${parsed.centreIndex}:${parsed.sectionIndex}:${parsed.share.index}`,
              );
              const outEnvelope = serializeEciesForRelay(
                eciesEncrypt(centrePub, plainBytes, outAad),
              );
              const envHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(outEnvelope))));
              await fetch(`${config.relayUrl}/mailboxes/${cInfo.x25519PublicKey}/messages`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  senderPubKeyHex: myPubKeyHex,
                  examId,
                  centreIndex: parsed.centreIndex,
                  sectionIndex: parsed.sectionIndex,
                  kind: 'custodian_to_centre',
                  envelope: outEnvelope,
                  deliveryHash: envHash,
                }),
              });
              repostedSections++;
            } finally {
              zeroise(plainBytes);
            }
          }
          return { examId, centreIndex: targetCentre, repostedSections };
        });
      } catch (err) {
        return reply.code(400).send({ error: decodeContractError(err) });
      }
    },
  );

  v2.registerRoutes(app, requireConsoleSession);

  return {
    v2,
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    approveRelease,
    deliverShares,
    approveAndDeliver,
  };
}
