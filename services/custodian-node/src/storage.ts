import fs from 'node:fs';
import path from 'node:path';

export interface CustodianDeliveryRecord {
  examId: string;
  centreIndex: number;
  deliveryHash: string;
  txHash: string;
  recordedAt: string;
}

export interface CustodianTxRecord {
  id: string;
  examId: string;
  action: 'approve_release' | 'record_delivery' | 'emergency_abort' | (string & {});
  status: 'confirmed' | 'reverted';
  txHash?: string;
  detail: string;
  timestamp: string;
}

/**
 * Isolated disk storage for a single custodian node.
 * Holds only its encrypted keystore and public delivery tx metadata (never plaintext or raw shares).
 */
export class CustodianStorage {
  public readonly keystorePath: string;
  private readonly deliveriesPath: string;
  private readonly txLogPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.keystorePath = path.join(dataDir, 'keystore.json');
    this.deliveriesPath = path.join(dataDir, 'deliveries.json');
    this.txLogPath = path.join(dataDir, 'tx-log.json');
    if (!fs.existsSync(this.deliveriesPath)) {
      fs.writeFileSync(this.deliveriesPath, JSON.stringify([], null, 2), 'utf8');
    }
    if (!fs.existsSync(this.txLogPath)) {
      fs.writeFileSync(this.txLogPath, JSON.stringify([], null, 2), 'utf8');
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

  public recordTx(entry: CustodianTxRecord): void {
    const existing = this.getTxLog();
    existing.unshift(entry);
    fs.writeFileSync(this.txLogPath, JSON.stringify(existing.slice(0, 200), null, 2), 'utf8');
  }

  public getTxLog(): CustodianTxRecord[] {
    return JSON.parse(fs.readFileSync(this.txLogPath, 'utf8')) as CustodianTxRecord[];
  }
}
