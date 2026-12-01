import { PrismaClient } from '@prisma/client';

/**
 * Isolated PostgreSQL storage layer for @paperguard/api.
 * Never stores keys, Feldman shares, or exam plaintext.
 */
export class ApiStorage {
  public readonly prisma: PrismaClient;

  constructor(databaseUrl?: string) {
    this.prisma = new PrismaClient(
      databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined,
    );
  }

  public async close(): Promise<void> {
    await this.prisma.$disconnect();
  }
}
