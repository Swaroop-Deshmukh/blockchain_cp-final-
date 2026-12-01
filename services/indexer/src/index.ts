import crypto from 'node:crypto';
import { Interface, JsonRpcProvider, type Log } from 'ethers';
import { Redis } from 'ioredis';
import type { PoolClient } from 'pg';
import {
  AuditLogArtifact,
  CustodyRegistryArtifact,
  ExamRegistryArtifact,
  ExamReleaseArtifact,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import { IndexerStorage } from './storage.js';

export interface IndexerConfig {
  rpcUrl: string;
  databaseUrl: string;
  redisUrl: string;
  addresses: ProtocolAddresses;
  cursorId?: string;
}

export class ChainIndexer {
  public readonly storage: IndexerStorage;
  private readonly provider: JsonRpcProvider;
  private readonly redis: Redis;
  private readonly cursorId: string;
  private readonly interfaces: Array<{ name: string; address: string; iface: Interface }>;

  constructor(private readonly config: IndexerConfig) {
    this.storage = new IndexerStorage(config.databaseUrl);
    this.provider = new JsonRpcProvider(config.rpcUrl);
    this.redis = new Redis(config.redisUrl);
    this.cursorId = config.cursorId ?? 'primary';

    this.interfaces = [
      {
        name: 'CustodyRegistry',
        address: config.addresses.custodyRegistry.toLowerCase(),
        iface: new Interface(
          CustodyRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0],
        ),
      },
      {
        name: 'ExamRegistry',
        address: config.addresses.examRegistry.toLowerCase(),
        iface: new Interface(
          ExamRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0],
        ),
      },
      {
        name: 'ExamRelease',
        address: config.addresses.examRelease.toLowerCase(),
        iface: new Interface(ExamReleaseArtifact.abi as ConstructorParameters<typeof Interface>[0]),
      },
      {
        name: 'AuditLog',
        address: config.addresses.auditLog.toLowerCase(),
        iface: new Interface(AuditLogArtifact.abi as ConstructorParameters<typeof Interface>[0]),
      },
    ];
  }

  public async syncOnce(): Promise<{ fromBlock: number; toBlock: number; indexedCount: number }> {
    const latest = await this.provider.getBlockNumber();
    const lastBlock = await this.storage.getCursorBlock(this.cursorId);
    const fromBlock = lastBlock + 1;
    if (fromBlock > latest) {
      return { fromBlock, toBlock: latest, indexedCount: 0 };
    }

    const logs: Log[] = await this.provider.getLogs({
      fromBlock,
      toBlock: latest,
      address: this.interfaces.map((i) => i.address),
    });

    let indexedCount = 0;
    for (const log of logs) {
      const target = this.interfaces.find((i) => i.address === log.address.toLowerCase());
      if (!target) continue;

      let parsed;
      try {
        parsed = target.iface.parseLog({ topics: [...log.topics], data: log.data });
      } catch {
        continue;
      }
      if (!parsed) continue;

      const argsObj: Record<string, unknown> = {};
      parsed.fragment.inputs.forEach((input, idx) => {
        const val = parsed.args[idx];
        argsObj[input.name || `arg${idx}`] = typeof val === 'bigint' ? val.toString() : val;
      });

      const blockTimestamps = new Map<number, number>();
      let batchBlockTs = 0;
      if (target.name === 'AuditLog' && parsed.name === 'BatchAnchored') {
        const cached = blockTimestamps.get(log.blockNumber);
        if (cached !== undefined) {
          batchBlockTs = cached;
        } else {
          const blk = await this.provider.getBlock(log.blockNumber);
          batchBlockTs = Number(blk?.timestamp ?? 0);
          blockTimestamps.set(log.blockNumber, batchBlockTs);
        }
      }

      const inserted = await this.storage.applyEventIdempotent(
        {
          txHash: log.transactionHash,
          logIndex: log.index,
          blockNumber: log.blockNumber,
          contractName: target.name,
          eventName: parsed.name,
          args: argsObj,
        },
        async (client) => {
          await this.projectEvent(
            client,
            target.name,
            parsed.name,
            argsObj,
            log.transactionHash,
            batchBlockTs,
          );
        },
      );

      if (inserted) {
        indexedCount++;
        await this.redis.publish(
          'paperguard:events',
          JSON.stringify({
            contractName: target.name,
            eventName: parsed.name,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
            args: argsObj,
          }),
        );
      }
    }

    await this.storage.setCursorBlock(latest, this.cursorId);
    return { fromBlock, toBlock: latest, indexedCount };
  }

  private async projectEvent(
    client: PoolClient,
    contractName: string,
    eventName: string,
    args: Record<string, unknown>,
    txHash: string,
    blockTimestamp = 0,
  ): Promise<void> {
    if (contractName === 'CustodyRegistry') {
      if (eventName === 'CustodianRegistered') {
        const addr = String(args.custodian).toLowerCase();
        await client.query(
          `INSERT INTO "CustodianRecord" (address, label, "x25519PublicKey", "stakeWei", "totalSlashedWei", "registeredTxHash", "updatedAt")
           VALUES ($1, $2, $3, '0', '0', $4, NOW())
           ON CONFLICT (address) DO UPDATE SET "x25519PublicKey" = EXCLUDED."x25519PublicKey", "registeredTxHash" = EXCLUDED."registeredTxHash", "updatedAt" = NOW()`,
          [addr, `Custodian ${addr.slice(0, 8)}`, String(args.x25519PublicKey), txHash],
        );
      } else if (eventName === 'CustodianKeyRotated') {
        await client.query(
          `UPDATE "CustodianRecord" SET "x25519PublicKey" = $2, "updatedAt" = NOW() WHERE address = $1`,
          [String(args.custodian).toLowerCase(), String(args.newX25519PublicKey)],
        );
      } else if (eventName === 'StakeDeposited' || eventName === 'StakeWithdrawn') {
        await client.query(
          `UPDATE "CustodianRecord" SET "stakeWei" = $2, "updatedAt" = NOW() WHERE address = $1`,
          [String(args.custodian).toLowerCase(), String(args.newStake)],
        );
      } else if (eventName === 'CustodianSlashed') {
        const addr = String(args.custodian).toLowerCase();
        const cur = await client.query<{ totalSlashedWei: string }>(
          `SELECT "totalSlashedWei" FROM "CustodianRecord" WHERE address = $1`,
          [addr],
        );
        const nextTotal = BigInt(cur.rows[0]?.totalSlashedWei ?? '0') + BigInt(String(args.amount));
        await client.query(
          `UPDATE "CustodianRecord" SET "stakeWei" = $2, "totalSlashedWei" = $3, "updatedAt" = NOW() WHERE address = $1`,
          [addr, String(args.remainingStake), nextTotal.toString()],
        );
      } else if (eventName === 'CentreRegistered') {
        const idx = Number(args.centreIndex);
        const addr = String(args.account).toLowerCase();
        await client.query(
          `INSERT INTO "CentreRecord" ("centreIndex", code, name, city, "accountAddress", "x25519PublicKey", "registeredTxHash", "updatedAt")
           VALUES ($1, $2, $3, 'Local', $4, $5, $6, NOW())
           ON CONFLICT ("centreIndex") DO UPDATE SET "accountAddress" = EXCLUDED."accountAddress", "x25519PublicKey" = EXCLUDED."x25519PublicKey", "registeredTxHash" = EXCLUDED."registeredTxHash", "updatedAt" = NOW()`,
          [idx, `CTR-${idx + 1}`, `Centre ${idx + 1}`, addr, String(args.x25519PublicKey), txHash],
        );
      } else if (eventName === 'CentreKeyUpdated') {
        await client.query(
          `UPDATE "CentreRecord" SET "x25519PublicKey" = $2, "updatedAt" = NOW() WHERE "centreIndex" = $1`,
          [Number(args.centreIndex), String(args.newX25519PublicKey)],
        );
      }
    } else if (contractName === 'ExamRegistry') {
      const examId = String(args.examId);
      if (eventName === 'ExamCreated') {
        await client.query(
          `INSERT INTO "ExamRecord" ("examId", title, "paperHash", "sectionCount", "centreCount", "releaseWindowStart", "releaseWindowEnd", "startTime", "endTime", state, "approvalCount", "abortVoteCount", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Draft', 0, 0, NOW())
           ON CONFLICT ("examId") DO UPDATE SET "paperHash" = EXCLUDED."paperHash", "updatedAt" = NOW()`,
          [
            examId,
            `Exam #${examId}`,
            String(args.paperHash),
            Number(args.sectionCount),
            Number(args.centreCount),
            Number(args.releaseWindowStart),
            Number(args.releaseWindowEnd),
            Number(args.startTime),
            Number(args.endTime),
          ],
        );
      } else if (eventName === 'CodewordRootCommitted') {
        await client.query(
          `UPDATE "ExamRecord" SET "codewordMerkleRoot" = $2, "updatedAt" = NOW() WHERE "examId" = $1`,
          [examId, String(args.codewordMerkleRoot)],
        );
      } else if (eventName === 'ExamCommitmentsSet') {
        await client.query(
          `UPDATE "ExamRecord" SET "commitmentMerkleRoot" = $2, "variantMerkleRoot" = $3, "updatedAt" = NOW() WHERE "examId" = $1`,
          [examId, String(args.commitmentMerkleRoot), String(args.variantMerkleRoot)],
        );
      } else if (eventName === 'PostExamVerificationPublished') {
        await client.query(
          `UPDATE "ExamRecord" SET "tracingReferenceHash" = $2, "updatedAt" = NOW() WHERE "examId" = $1`,
          [examId, String(args.tracingReferenceHash)],
        );
      } else {
        const stateMap: Record<string, string> = {
          ExamLocked: 'Locked',
          ReleaseWindowOpened: 'WindowOpen',
          ExamReleased: 'Released',
          ExamStarted: 'Running',
          ExamClosed: 'Closed',
          ExamAborted: 'Aborted',
          ExamAudited: 'Audited',
        };
        const nextState = stateMap[eventName];
        if (nextState) {
          await client.query(
            `UPDATE "ExamRecord" SET state = $2, "updatedAt" = NOW() WHERE "examId" = $1`,
            [examId, nextState],
          );
        }
      }
    } else if (contractName === 'ExamRelease') {
      const examId = String(args.examId);
      if (eventName === 'ReleaseApproved') {
        await client.query(
          `UPDATE "ExamRecord" SET "approvalCount" = $2, "updatedAt" = NOW() WHERE "examId" = $1`,
          [examId, Number(args.newApprovalCount)],
        );
      } else if (eventName === 'EmergencyAbortVoteCast') {
        await client.query(
          `UPDATE "ExamRecord" SET "abortVoteCount" = $2, "updatedAt" = NOW() WHERE "examId" = $1`,
          [examId, Number(args.newAbortCount)],
        );
      } else if (eventName === 'DeliveryRecorded') {
        await client.query(
          `INSERT INTO "DeliveryRecord" (id, "examId", "custodianAddress", "centreIndex", "deliveryHash", "txHash", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT ("examId", "custodianAddress", "centreIndex") DO NOTHING`,
          [
            crypto.randomUUID(),
            examId,
            String(args.custodian).toLowerCase(),
            Number(args.centreIndex),
            String(args.deliveryHash),
            txHash,
          ],
        );
      }
    } else if (contractName === 'AuditLog' && eventName === 'BatchAnchored') {
      await client.query(
        `INSERT INTO "AuditBatchRecord" (id, "examId", "logType", "batchIndex", "batchMerkleRoot", "newAccumulator", "itemCount", "blockTimestamp", "loggerAddress", "txHash", "createdAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
         ON CONFLICT ("examId", "logType", "batchIndex") DO NOTHING`,
        [
          crypto.randomUUID(),
          String(args.examId),
          Number(args.logType),
          Number(args.batchIndex),
          String(args.batchMerkleRoot),
          String(args.newAccumulator),
          Number(args.itemCount),
          blockTimestamp,
          String(args.logger).toLowerCase(),
          txHash,
        ],
      );
    }
  }

  public async close(): Promise<void> {
    await this.redis.quit();
    await this.storage.close();
  }
}
