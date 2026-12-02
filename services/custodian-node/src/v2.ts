import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EventLog, JsonRpcProvider, NonceManager } from 'ethers';
import {
  LIFECYCLE,
  UNLOCK_PIECE_TYPES,
  connectProtocol,
  decodeContractError,
  fetchVerifiedManifest,
  pairToHex,
  pointToPair,
  requireV2,
  unlockPieceMessage,
  unlockPieceStruct,
  v2DkgShareAad,
  v2Domain,
  v2UnlockAad,
  type ProtocolAddresses,
  type V2UnlockBundle,
  type V2UnlockPiece,
} from '@paperguard/contracts-sdk';
import {
  BN254_FR_ORDER,
  bytesToUtf8,
  createKeystore,
  deserializeEciesFromRelay,
  dkgCombineSecretShare,
  dkgCreateDealing,
  dkgVerifyDealtShare,
  eciesDecrypt,
  eciesEncrypt,
  hexToBytes,
  keccak256,
  partialDecrypt,
  serializeEciesForRelay,
  to0xHex,
  unlockKeystore,
  utf8ToBytes,
  verifyPartialDecryption,
  type KeystoreV1,
} from '@paperguard/crypto';

/**
 * Custodian v2: key ceremony (DKG) participation and double-lock unlock pieces.
 *
 * Private material handled here (own dealt polynomial shares, final ceremony share sk_i) is only
 * ever written to disk inside scrypt keystores sealed with the custodian's own passphrase.
 */

export interface CustodianV2Context {
  custodianNumber: number;
  dataDir: string;
  passphrase: string;
  relayUrl: string;
  addresses: ProtocolAddresses;
  provider: JsonRpcProvider;
  evmAddress: string;
  withSecrets: <T>(
    fn: (
      signer: NonceManager,
      x25519SecretKey: Uint8Array,
      x25519PublicKeyHex: `0x${string}`,
    ) => Promise<T>,
  ) => Promise<T>;
  recordTx: (
    action: string,
    examId: string,
    status: 'confirmed' | 'reverted',
    detail: string,
    txHash?: string,
  ) => void;
}

interface DealingFile {
  epoch: string;
  dealerIndex: number;
  commitments: string[];
  shares: Array<{ recipientIndex: number; value: string }>;
}

interface ShareFile {
  epoch: string;
  index: number;
  secretShare: string;
  verificationKey: string;
}

const relayExamKey = (epoch: string) => `dkg-${epoch}`;

export function createCustodianV2(ctx: CustodianV2Context) {
  const v2Dir = path.join(ctx.dataDir, 'v2');
  fs.mkdirSync(v2Dir, { recursive: true });
  const dealingPath = (epoch: string) => path.join(v2Dir, `dkg-${epoch}-dealing.keystore.json`);
  const sharePath = (epoch: string) => path.join(v2Dir, `dkg-${epoch}-share.keystore.json`);

  const sealJson = async (file: string, value: unknown) => {
    const ks = await createKeystore(utf8ToBytes(JSON.stringify(value)), ctx.passphrase, {
      kdf: 'scrypt',
    });
    fs.writeFileSync(file, JSON.stringify(ks, null, 2));
  };
  const openJson = async <T>(file: string): Promise<T> => {
    const ks = JSON.parse(fs.readFileSync(file, 'utf8')) as KeystoreV1;
    const bytes = await unlockKeystore(ks, ctx.passphrase);
    try {
      return JSON.parse(bytesToUtf8(bytes)) as T;
    } finally {
      bytes.fill(0);
    }
  };

  const readHandles = () => requireV2(connectProtocol(ctx.provider, ctx.addresses));

  const myIndex = async (epoch: string): Promise<number> => {
    const idx = Number(
      await readHandles().custodianDkg.getFunction('indexOf')(BigInt(epoch), ctx.evmAddress),
    );
    if (idx === 0)
      throw new Error(`Custodian ${ctx.custodianNumber} is not a participant of ceremony ${epoch}`);
    return idx;
  };

  const participantPubKeys = async (epoch: string): Promise<Map<number, string>> => {
    const p = connectProtocol(ctx.provider, ctx.addresses);
    const v2 = requireV2(p);
    const out = new Map<number, string>();
    for (let i = 1; i <= 5; i++) {
      const addr = (await v2.custodianDkg.getFunction('participantAt')(BigInt(epoch), i)) as string;
      const info = (await p.custodyRegistry.getFunction('custodians')(addr)) as {
        x25519PublicKey: string;
      };
      out.set(i, info.x25519PublicKey);
    }
    return out;
  };

  /** Phase 1: create my dealing, post commitments on-chain, send private shares via relay. */
  const dkgDeal = async (epoch: string) => {
    const idx = await myIndex(epoch);
    if (fs.existsSync(dealingPath(epoch))) {
      return { epoch, index: idx, alreadyDealt: true };
    }
    const dealing = dkgCreateDealing(idx, 5, 3);
    await sealJson(dealingPath(epoch), {
      epoch,
      dealerIndex: idx,
      commitments: dealing.commitments,
      shares: dealing.shares.map((s) => ({
        recipientIndex: s.recipientIndex,
        value: s.value.toString(16),
      })),
    } satisfies DealingFile);

    return ctx.withSecrets(async (signer, _xSk, myPub) => {
      const v2 = requireV2(connectProtocol(signer, ctx.addresses));
      const tx = await v2.custodianDkg.getFunction('postCommitments')(
        BigInt(epoch),
        dealing.commitments.map(pointToPair),
      );
      await tx.wait();
      ctx.recordTx(
        'dkg_post_commitments',
        `dkg-${epoch}`,
        'confirmed',
        `Posted ceremony commitments as #${idx}`,
        tx.hash,
      );

      const pubs = await participantPubKeys(epoch);
      for (const share of dealing.shares) {
        const recipientPub = pubs.get(share.recipientIndex)!;
        const env = serializeEciesForRelay(
          eciesEncrypt(
            hexToBytes(recipientPub),
            utf8ToBytes(share.value.toString(16)),
            utf8ToBytes(v2DkgShareAad(epoch, idx, share.recipientIndex)),
          ),
        );
        const res = await fetch(`${ctx.relayUrl}/mailboxes/${recipientPub}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            senderPubKeyHex: myPub,
            examId: relayExamKey(epoch),
            centreIndex: idx,
            sectionIndex: share.recipientIndex,
            kind: 'dkg_share',
            envelope: env,
            deliveryHash: to0xHex(keccak256(utf8ToBytes(JSON.stringify(env)))),
          }),
        });
        if (!res.ok) throw new Error(`Relay rejected ceremony share: ${res.status}`);
        share.value = 0n;
      }
      return { epoch, index: idx, alreadyDealt: false, txHash: tx.hash };
    });
  };

  /** Reads and verifies the shares sent to me. Returns verified values by dealer index. */
  const collectShares = async (epoch: string, xSk: Uint8Array, myPub: string) => {
    const idx = await myIndex(epoch);
    const v2 = readHandles();
    const res = await fetch(
      `${ctx.relayUrl}/mailboxes/${myPub}/messages?examId=${encodeURIComponent(relayExamKey(epoch))}&kind=dkg_share`,
    );
    if (!res.ok) throw new Error(`Relay mailbox fetch failed: ${res.status}`);
    const { messages } = (await res.json()) as {
      messages: Array<{
        centreIndex: number;
        sectionIndex: number;
        envelope: Parameters<typeof deserializeEciesFromRelay>[0];
      }>;
    };
    const valid = new Map<number, bigint>();
    const bad: number[] = [];
    const missing: number[] = [];
    for (let dealer = 1; dealer <= 5; dealer++) {
      const posted = (await v2.custodianDkg.getFunction('hasPosted')(
        BigInt(epoch),
        dealer,
      )) as boolean;
      if (!posted) {
        missing.push(dealer);
        continue;
      }
      const commitments = (
        (await v2.custodianDkg.getFunction('getCommitments')(BigInt(epoch), dealer)) as bigint[][]
      ).map((p) => pairToHex(p));
      const msg = messages.find((m) => m.centreIndex === dealer && m.sectionIndex === idx);
      if (!msg) {
        bad.push(dealer);
        continue;
      }
      try {
        const plain = eciesDecrypt(
          xSk,
          deserializeEciesFromRelay(msg.envelope),
          utf8ToBytes(v2DkgShareAad(epoch, dealer, idx)),
        );
        const value = BigInt(`0x${bytesToUtf8(plain)}`);
        plain.fill(0);
        if (
          value > 0n &&
          value < BN254_FR_ORDER &&
          dkgVerifyDealtShare(idx, value, commitments, 5)
        ) {
          valid.set(dealer, value);
        } else {
          bad.push(dealer);
        }
      } catch {
        bad.push(dealer);
      }
    }
    return { idx, valid, bad, missing };
  };

  /** Phase 2: verify received shares; complain about bad dealers or acknowledge (fast path). */
  const dkgVerify = async (epoch: string) =>
    ctx.withSecrets(async (signer, xSk, myPub) => {
      const { idx, valid, bad, missing } = await collectShares(epoch, xSk, myPub);
      const v2 = requireV2(connectProtocol(signer, ctx.addresses));
      const txHashes: string[] = [];
      if (bad.length === 0 && missing.length === 0) {
        const tx = await v2.custodianDkg.getFunction('acknowledgeShares')(BigInt(epoch));
        await tx.wait();
        txHashes.push(tx.hash);
        ctx.recordTx(
          'dkg_acknowledge',
          `dkg-${epoch}`,
          'confirmed',
          'All 5 ceremony shares verified',
          tx.hash,
        );
      } else {
        for (const dealer of bad) {
          try {
            const tx = await v2.custodianDkg.getFunction('complain')(BigInt(epoch), dealer);
            await tx.wait();
            txHashes.push(tx.hash);
            ctx.recordTx(
              'dkg_complain',
              `dkg-${epoch}`,
              'confirmed',
              `Complaint against dealer #${dealer}`,
              tx.hash,
            );
          } catch (err) {
            ctx.recordTx('dkg_complain', `dkg-${epoch}`, 'reverted', decodeContractError(err));
          }
        }
      }
      return { epoch, index: idx, verified: [...valid.keys()], bad, missing, txHashes };
    });

  /** Phase 3: publicly answer complaints against me with the share I owe. */
  const dkgAnswer = async (epoch: string) => {
    const idx = await myIndex(epoch);
    const dealing = await openJson<DealingFile>(dealingPath(epoch));
    return ctx.withSecrets(async (signer) => {
      const v2 = requireV2(connectProtocol(signer, ctx.addresses));
      const answered: number[] = [];
      for (let complainer = 1; complainer <= 5; complainer++) {
        const open = (await v2.custodianDkg.getFunction('openComplaint')(
          BigInt(epoch),
          idx,
          complainer,
        )) as boolean;
        if (!open) continue;
        const owed = dealing.shares.find((s) => s.recipientIndex === complainer)!;
        const tx = await v2.custodianDkg.getFunction('answerComplaint')(
          BigInt(epoch),
          complainer,
          BigInt(`0x${owed.value}`),
        );
        await tx.wait();
        answered.push(complainer);
        ctx.recordTx(
          'dkg_answer',
          `dkg-${epoch}`,
          'confirmed',
          `Answered complaint from #${complainer}`,
          tx.hash,
        );
      }
      return { epoch, index: idx, answered };
    });
  };

  /** Phase 4 (after finalize): derive and seal my ceremony share; check it against the on-chain key. */
  const dkgComplete = async (epoch: string) =>
    ctx.withSecrets(async (_signer, xSk, myPub) => {
      const v2 = readHandles();
      if (!((await v2.custodianDkg.getFunction('isFinalized')(BigInt(epoch))) as boolean)) {
        throw new Error(`Ceremony ${epoch} is not finalized yet`);
      }
      const { idx, valid } = await collectShares(epoch, xSk, myPub);
      // shares a dealer had to reveal publicly after my complaint
      const answers = (await v2.custodianDkg.queryFilter(
        v2.custodianDkg.filters.ComplaintAnswered!(BigInt(epoch), null, idx),
      )) as EventLog[];
      for (const ev of answers) valid.set(Number(ev.args[1]), BigInt(ev.args[3] as bigint));

      const values: bigint[] = [];
      for (let dealer = 1; dealer <= 5; dealer++) {
        const q = (await v2.custodianDkg.getFunction('qualified')(
          BigInt(epoch),
          dealer,
        )) as boolean;
        if (!q) continue;
        const v = valid.get(dealer);
        if (v === undefined)
          throw new Error(`Missing verified share from qualified dealer #${dealer}`);
        values.push(v);
      }
      const secretShare = dkgCombineSecretShare(values);
      const vk = pairToHex(
        (await v2.custodianDkg.getFunction('verificationKey')(BigInt(epoch), idx)) as bigint[],
      );
      // self-check: my share must produce my public verification key
      const probe = partialDecrypt(idx, secretShare, vk);
      if (!verifyPartialDecryption(probe, vk, vk)) {
        throw new Error('Ceremony share does not match the on-chain verification key');
      }
      await sealJson(sharePath(epoch), {
        epoch,
        index: idx,
        secretShare: secretShare.toString(16),
        verificationKey: vk,
      } satisfies ShareFile);
      ctx.recordTx(
        'dkg_complete',
        `dkg-${epoch}`,
        'confirmed',
        `Ceremony share sealed (index #${idx})`,
      );
      return { epoch, index: idx, verificationKey: vk, qualifiedDealers: values.length };
    });

  const dkgStatus = async (epoch: string) => {
    const v2 = readHandles();
    const e = BigInt(epoch);
    const idx = Number(await v2.custodianDkg.getFunction('indexOf')(e, ctx.evmAddress));
    const ep = (await v2.custodianDkg.getFunction('getEpoch')(e)) as {
      dealingEnd: bigint;
      complaintEnd: bigint;
      answerEnd: bigint;
      opened: boolean;
      finalized: boolean;
      qualifiedCount: bigint;
    };
    return {
      epoch,
      index: idx,
      opened: ep.opened,
      finalized: ep.finalized,
      dealingEnd: Number(ep.dealingEnd),
      complaintEnd: Number(ep.complaintEnd),
      answerEnd: Number(ep.answerEnd),
      qualifiedCount: Number(ep.qualifiedCount),
      posted:
        idx > 0 ? ((await v2.custodianDkg.getFunction('hasPosted')(e, idx)) as boolean) : false,
      acknowledged:
        idx > 0 ? ((await v2.custodianDkg.getFunction('acknowledged')(e, idx)) as boolean) : false,
      dealtLocally: fs.existsSync(dealingPath(epoch)),
      shareSealed: fs.existsSync(sharePath(epoch)),
    };
  };

  const isV2Exam = async (examId: string): Promise<boolean> => {
    const p = connectProtocol(ctx.provider, ctx.addresses);
    if (!p.doubleLockRegistry) return false;
    return (await p.doubleLockRegistry.getFunction('isDoubleLock')(BigInt(examId))) as boolean;
  };

  /**
   * Sends my unlock pieces for every centre and section of a Released v2 exam, encrypted to each
   * centre's Opening Committee key, and anchors keccak256(envelope) via ExamRelease.recordDelivery.
   */
  const deliverV2 = async (examId: string, onlyCentre?: number) =>
    ctx.withSecrets(async (signer, _xSk, myPub) => {
      const p = connectProtocol(signer, ctx.addresses);
      const v2 = requireV2(p);
      const examIdBig = BigInt(examId);
      const exam = (await p.examRegistry.getFunction('getExam')(examIdBig)) as {
        state: bigint;
        centreCount: bigint;
        commitmentMerkleRoot: string;
      };
      const st = Number(exam.state);
      if (st !== LIFECYCLE.Released && !(onlyCentre !== undefined && st === LIFECYCLE.Running)) {
        throw new Error(`Exam ${examId} is not Released (state=${st})`);
      }
      const cfg = (await v2.doubleLockRegistry.getFunction('getConfig')(examIdBig)) as {
        dkgEpoch: bigint;
      };
      const epoch = cfg.dkgEpoch.toString();
      if (!fs.existsSync(sharePath(epoch))) {
        throw new Error(
          `No sealed ceremony share for epoch ${epoch}; complete the key ceremony first`,
        );
      }
      const share = await openJson<ShareFile>(sharePath(epoch));
      const sk = BigInt(`0x${share.secretShare}`);
      const manifest = await fetchVerifiedManifest(ctx.relayUrl, examId, exam.commitmentMerkleRoot);
      const network = await ctx.provider.getNetwork();
      const domain = v2Domain(
        'PaperGuardUnlockPiece',
        network.chainId,
        ctx.addresses.unlockDisputes!,
      );

      const txHashes: string[] = [];
      let deliveredCentres = 0;
      const centres =
        onlyCentre !== undefined ? [onlyCentre] : [...Array(Number(exam.centreCount)).keys()];
      for (const c of centres) {
        const committeeKey = (await v2.centreOpening.getFunction('committeeKey')(c)) as string;
        const pieces: V2UnlockPiece[] = [];
        for (const entry of manifest.entries.filter((e) => e.centreIndex === c)) {
          const part = partialDecrypt(share.index, sk, entry.U);
          const struct = unlockPieceStruct({
            examId,
            centreIndex: c,
            sectionIndex: entry.sectionIndex,
            U: entry.U,
            D: part.D,
            proof: part.proof,
          });
          const signature = await signer.signTypedData(
            domain,
            UNLOCK_PIECE_TYPES,
            unlockPieceMessage(struct),
          );
          pieces.push({
            sectionIndex: entry.sectionIndex,
            index: share.index,
            D: part.D,
            proof: part.proof,
            signature,
          });
        }
        const bundle: V2UnlockBundle = {
          version: 2,
          examId,
          centreIndex: c,
          custodian: ctx.evmAddress,
          custodianIndex: share.index,
          pieces,
        };
        const env = serializeEciesForRelay(
          eciesEncrypt(
            hexToBytes(committeeKey),
            utf8ToBytes(JSON.stringify(bundle)),
            utf8ToBytes(v2UnlockAad(examId, c, share.index)),
          ),
        );
        const deliveryHash = to0xHex(keccak256(utf8ToBytes(JSON.stringify(env))));
        const res = await fetch(`${ctx.relayUrl}/mailboxes/${committeeKey}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            senderPubKeyHex: myPub,
            examId,
            centreIndex: c,
            sectionIndex: 0,
            kind: 'v2_unlock',
            envelope: env,
            deliveryHash,
          }),
        });
        if (!res.ok) throw new Error(`Relay rejected unlock pieces for centre ${c}: ${res.status}`);
        deliveredCentres++;

        const existing = (await p.examRelease.getFunction('deliveryHashes')(
          examIdBig,
          ctx.evmAddress,
          c,
        )) as string;
        if (/^0x0+$/.test(existing)) {
          const tx = await p.examRelease.getFunction('recordDelivery')(examIdBig, c, deliveryHash);
          await tx.wait();
          txHashes.push(tx.hash);
          ctx.recordTx(
            'record_delivery',
            examId,
            'confirmed',
            `Unlock pieces sent to Centre ${c + 1} committee`,
            tx.hash,
          );
        }
      }
      return { deliveredCentres, txHashes };
    });

  const registerRoutes = (
    app: FastifyInstance,
    requireConsoleSession: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  ) => {
    const wrap =
      (fn: (epoch: string) => Promise<unknown>) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const { epoch } = req.params as { epoch: string };
        if (!/^\d+$/.test(epoch)) return reply.code(400).send({ error: 'Invalid ceremony epoch' });
        try {
          return await fn(epoch);
        } catch (err) {
          return reply.code(400).send({ error: decodeContractError(err) });
        }
      };
    app.get('/v2/dkg/:epoch/status', wrap(dkgStatus));
    app.post('/v2/dkg/:epoch/deal', { preHandler: requireConsoleSession }, wrap(dkgDeal));
    app.post('/v2/dkg/:epoch/verify', { preHandler: requireConsoleSession }, wrap(dkgVerify));
    app.post('/v2/dkg/:epoch/answer', { preHandler: requireConsoleSession }, wrap(dkgAnswer));
    app.post('/v2/dkg/:epoch/complete', { preHandler: requireConsoleSession }, wrap(dkgComplete));
  };

  return {
    dkgDeal,
    dkgVerify,
    dkgAnswer,
    dkgComplete,
    dkgStatus,
    isV2Exam,
    deliverV2,
    registerRoutes,
  };
}
