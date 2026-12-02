import fs from 'node:fs';
import path from 'node:path';
import type { EncryptedTracingReference } from '@paperguard/watermark';

export interface BoardExamRecord {
  examId: string;
  paperHash: string;
  codewordMerkleRoot: string;
  commitmentMerkleRoot: string;
  variantMerkleRoot: string;
  txHashes: string[];
  createdAt: string;
  releaseMode?: 'legacy' | 'double_lock';
  dkgEpoch?: string;
  beaconId?: string;
  timelockRound?: number;
  releaseTime?: number;
  manifestHash?: string;
}

/**
 * Isolated disk storage for board-node.
 * Stores ONLY public exam metadata and encrypted tracing references (never keys or plaintext).
 */
export class BoardStorage {
  public readonly keystorePath: string;
  private readonly tracingDir: string;
  private readonly examsDir: string;

  constructor(private readonly dataDir: string) {
    this.keystorePath = path.join(dataDir, 'keystore.json');
    this.tracingDir = path.join(dataDir, 'tracing-refs');
    this.examsDir = path.join(dataDir, 'exams');
    fs.mkdirSync(this.tracingDir, { recursive: true });
    fs.mkdirSync(this.examsDir, { recursive: true });
  }

  public saveEncryptedTracingReference(examId: string, ref: EncryptedTracingReference): void {
    fs.writeFileSync(
      path.join(this.tracingDir, `${examId}.enc.json`),
      JSON.stringify(ref, null, 2),
      'utf8',
    );
  }

  public loadEncryptedTracingReference(examId: string): EncryptedTracingReference | null {
    const file = path.join(this.tracingDir, `${examId}.enc.json`);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as EncryptedTracingReference;
  }

  public savePublicExamRecord(record: BoardExamRecord): void {
    fs.writeFileSync(
      path.join(this.examsDir, `${record.examId}.public.json`),
      JSON.stringify(record, null, 2),
      'utf8',
    );
  }

  public loadPublicExamRecord(examId: string): BoardExamRecord | null {
    const file = path.join(this.examsDir, `${examId}.public.json`);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as BoardExamRecord;
  }

  public loadAllPublicExamRecords(): BoardExamRecord[] {
    if (!fs.existsSync(this.examsDir)) return [];
    return fs
      .readdirSync(this.examsDir)
      .filter((f) => f.endsWith('.public.json'))
      .map(
        (f) => JSON.parse(fs.readFileSync(path.join(this.examsDir, f), 'utf8')) as BoardExamRecord,
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
