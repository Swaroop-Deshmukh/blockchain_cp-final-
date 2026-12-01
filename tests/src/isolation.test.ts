import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const servicesRoot = path.resolve(__dirname, '..', '..', 'services');

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('Service & storage isolation', () => {
  it('fails if any service imports another service or its storage module', () => {
    const serviceNames = fs
      .readdirSync(servicesRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    expect(serviceNames.length).toBeGreaterThanOrEqual(6);

    for (const svc of serviceNames) {
      const files = walkTsFiles(path.join(servicesRoot, svc, 'src'));
      expect(files.length).toBeGreaterThan(0);

      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        for (const other of serviceNames) {
          if (other === svc) continue;
          // No cross-service workspace imports (@paperguard/<other>)
          expect(content).not.toMatch(new RegExp(`@paperguard/${other}\\b`));
          // No relative imports reaching into ../<other>/...
          expect(content).not.toMatch(new RegExp(`\\.\\./.*${other}/`));
        }
      }
    }
  });
});
