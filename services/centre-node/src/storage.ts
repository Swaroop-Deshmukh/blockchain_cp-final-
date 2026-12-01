import fs from 'node:fs';
import path from 'node:path';

export interface CentreAssemblyMetadata {
  examId: string;
  centreIndex: number;
  assembledSections: number;
  rejectedSharesCount: number;
  assembledAt: string;
}

/**
 * Isolated disk storage for a single centre node.
 * Holds ONLY its encrypted keystore and non-sensitive assembly metadata.
 * Decrypted papers and reconstructed keys NEVER touch disk.
 */
export class CentreStorage {
  public readonly keystorePath: string;
  private readonly metaPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.keystorePath = path.join(dataDir, 'keystore.json');
    this.metaPath = path.join(dataDir, 'assembly-meta.json');
    if (!fs.existsSync(this.metaPath)) {
      fs.writeFileSync(this.metaPath, JSON.stringify({}, null, 2), 'utf8');
    }
  }

  public recordAssembly(meta: CentreAssemblyMetadata): void {
    const all = this.getAllMetadata();
    all[meta.examId] = meta;
    fs.writeFileSync(this.metaPath, JSON.stringify(all, null, 2), 'utf8');
  }

  public getAllMetadata(): Record<string, CentreAssemblyMetadata> {
    return JSON.parse(fs.readFileSync(this.metaPath, 'utf8')) as Record<
      string,
      CentreAssemblyMetadata
    >;
  }
}
