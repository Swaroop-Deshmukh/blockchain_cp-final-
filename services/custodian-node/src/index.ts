import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import { connectProtocol, type ProtocolAddresses } from '@paperguard/contracts-sdk';
import {
  CommitmentMerkleTree,
  bytesToUtf8,
  deserializeEciesFromRelay,
  eciesDecrypt,
  eciesEncrypt,
  feldmanVerifyBytesShare,
  hexToBytes,
  keccak256,
  loadOrCreateNodeKeystore,
  serializeEciesForRelay,
  to0xHex,
  utf8ToBytes,
  zeroise,
  zeroiseShare,
  type FeldmanBytesShare,
  type Hex32,
} from '@paperguard/crypto';
import { CustodianStorage } from './storage.js';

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
        const tx = await protocol.examRelease.getFunction('approveRelease')(examIdBig);
        txHash = tx.hash;
        await tx.wait();
      }
      const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
      };
      return { approved: true, txHash, state: Number(exam.state) };
    });
  };

  const deliverShares = async (examId: string) => {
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
      }

      return { deliveredCentres: deliveriesByCentre.size, txHashes };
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

  app.get('/health', async () => ({
    ok: true,
    service: `custodian-node-${config.custodianNumber}`,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
  }));

  app.post('/exams/:examId/approve', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await approveRelease(examId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/exams/:examId/deliver', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await deliverShares(examId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/exams/:examId/approve-and-deliver', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    try {
      return await approveAndDeliver(examId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return {
    app,
    storage,
    address: identity.evmAddress,
    x25519PublicKeyHex: identity.x25519PublicKeyHex,
    approveRelease,
    deliverShares,
    approveAndDeliver,
  };
}
