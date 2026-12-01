import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const portalSrcDir = path.resolve(__dirname, '..');

function collectProdFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...collectProdFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      // StyleguidePage is an intentional design-system showcase page from Phase 1
      if (entry.name === 'StyleguidePage.tsx') continue;
      out.push(full);
    }
  }
  return out;
}

describe('Phase 4 no-hardcoded-results & no-simulation grep check', () => {
  it('fails if production portal code contains hardcoded hashes, fake progress, or mock datasets', () => {
    const files = collectProdFiles(portalSrcDir);
    expect(files.length).toBeGreaterThan(5);

    const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
      { name: 'hardcoded 64-hex hash/digest literal', regex: /0x[0-9a-fA-F]{64}/ },
      {
        name: 'mock/fake/dummy dataset identifier',
        regex: /\b(MOCK_|FAKE_|DUMMY_|SPECIMEN_ROWS|SIMULATED_)\w*/i,
      },
      { name: 'constant confidence score', regex: /confidence\s*[:=]\s*0\.\d+/i },
      { name: 'leak-proof forbidden phrasing', regex: /leak[- ]proof/i },
      {
        name: 'unimplemented Board/Custodian/Centre placeholder',
        regex: /(Coming in Phase 2|Coming in Phase 3)/i,
      },
    ];

    const violations: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(portalSrcDir, file);
      for (const pat of forbiddenPatterns) {
        if (pat.regex.test(text)) {
          violations.push(`${rel}: matched ${pat.name}`);
        }
      }
      // Wizard & Centre Console must not simulate progress timers via setTimeout
      if (rel.endsWith('ExamSetupPage.tsx') || rel.endsWith('CentreConsolePage.tsx')) {
        if (/\bsetTimeout\b/.test(text)) {
          violations.push(`${rel}: forbidden setTimeout timer in interactive ceremony UI`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
