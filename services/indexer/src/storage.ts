import crypto from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

/**
 * Isolated PostgreSQL storage adapter for @paperguard/indexer.
 * Uses idempotent (txHash, logIndex) event deduplication and cursor checkpointing.
 */
export class IndexerStorage {
  public readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  public async getCursorBlock(cursorId = 'primary'): Promise<number> {
    const res = await this.pool.query<{ lastBlock: number }>(
      `SELECT "lastBlock" FROM "IndexerCursor" WHERE id = $1`,
      [cursorId],
    );
    return res.rows[0]?.lastBlock ?? -1;
  }

  public async setCursorBlock(blockNumber: number, cursorId = 'primary'): Promise<void> {
    await this.pool.query(
      `INSERT INTO "IndexerCursor" (id, "lastBlock", "updatedAt")
       VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET "lastBlock" = GREATEST("IndexerCursor"."lastBlock", EXCLUDED."lastBlock"), "updatedAt" = NOW()`,
      [cursorId, blockNumber],
    );
  }

  public async applyEventIdempotent(
    ev: {
      txHash: string;
      logIndex: number;
      blockNumber: number;
      contractName: string;
      eventName: string;
      args: Record<string, unknown>;
    },
    project: (client: PoolClient) => Promise<void>,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const insertRes = await client.query(
        `INSERT INTO "ChainEvent" (id, "txHash", "logIndex", "blockNumber", "contractName", "eventName", "argsJson", "createdAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT ("txHash", "logIndex") DO NOTHING
         RETURNING id`,
        [
          crypto.randomUUID(),
          ev.txHash,
          ev.logIndex,
          ev.blockNumber,
          ev.contractName,
          ev.eventName,
          JSON.stringify(ev.args),
        ],
      );

      if (insertRes.rowCount === 0) {
        await client.query('COMMIT');
        return false;
      }

      await project(client);
      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}
