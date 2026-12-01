import fs from 'node:fs';
import path from 'node:path';

export interface CustodianDeliveryRecord {
  examId: string;
  centreIndex: number;
  deliveryHash: string;
  txHash: string;
  recordedAt: string;
}

/**
 * Isolated disk storage for a single custodian node.
 * Holds only its encrypted keystore and public delivery tx metadata (never plaintext or raw shares).
 */
export class CustodianStorage {
  public readonly keystorePath: string;
  private readonly deliveriesPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.keystorePath = path.join(dataDir, 'keystore.json');
    this.deliveriesPath = path.join(dataDir, 'deliveries.json');
    if (!fs.existsSync(this.deliveriesPath)) {
      fs.writeFileSync(this.deliveriesPath, JSON.stringify([], null, 2), 'utf8');
    }
  }

  public recordDelivery(entry: CustodianDeliveryRecord): void {
    const existing = this.getDeliveries();
    existing.push(entry);
    fs.writeFileSync(this.deliveriesPath, JSON.stringify(existing, null, 2), 'utf8');
  }

  public getDeliveries(): CustodianDeliveryRecord[] {
    return JSON.parse(fs.readFileSync(this.deliveriesPath, 'utf8')) as CustodianDeliveryRecord[];
  }
}
