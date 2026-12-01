import fs from 'node:fs';
import path from 'node:path';
import type { TraceResult } from '@paperguard/watermark';

export interface ForensicMerkleProofCheck {
  accusedCentreId: string;
  accusedSeatId: string;
  codewordDigest: string;
  leafHash: `0x${string}`;
  proof: `0x${string}`[];
  onChainCodewordRoot: `0x${string}`;
  localTreeMatchesOnChainRoot: boolean;
  onChainMerkleVerified: boolean;
}

export interface ForensicTraceReport {
  reportId: string;
  examId: string;
  createdAt: string;
  inputKind: 'text' | 'pdf';
  inputChars: number;
  tracingReferenceHash: `0x${string}`;
  publishTxHash?: string;
  trace: TraceResult;
  merkleVerification: ForensicMerkleProofCheck | null;
}

/**
 * Isolated storage for services/forensics.
 * Stores ONLY finalized non-secret trace reports (never decrypted tracing references or keys).
 */
export class ForensicsStorage {
  private readonly reportsDir: string;

  constructor(dataDir: string) {
    this.reportsDir = path.join(dataDir, 'reports');
    fs.mkdirSync(this.reportsDir, { recursive: true });
  }

  public saveReport(report: ForensicTraceReport): void {
    fs.writeFileSync(
      path.join(this.reportsDir, `${report.reportId}.json`),
      JSON.stringify(report, null, 2),
      'utf8',
    );
  }

  public loadReport(reportId: string): ForensicTraceReport | null {
    const p = path.join(this.reportsDir, `${reportId}.json`);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8')) as ForensicTraceReport;
  }

  public listReports(): ForensicTraceReport[] {
    if (!fs.existsSync(this.reportsDir)) return [];
    return fs
      .readdirSync(this.reportsDir)
      .filter((f) => f.endsWith('.json'))
      .map(
        (f) =>
          JSON.parse(fs.readFileSync(path.join(this.reportsDir, f), 'utf8')) as ForensicTraceReport,
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
