import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const artifactsDir = path.resolve(__dirname, '../../../contracts/artifacts/contracts');
const outFile = path.resolve(__dirname, '../src/abis.ts');

const targets = [
  ['CustodyRegistry', 'CustodyRegistry.sol/CustodyRegistry.json'],
  ['ExamRegistry', 'ExamRegistry.sol/ExamRegistry.json'],
  ['ExamRelease', 'ExamRelease.sol/ExamRelease.json'],
  ['AuditLog', 'AuditLog.sol/AuditLog.json'],
  ['MerkleVerifier', 'MerkleVerifier.sol/MerkleVerifier.json'],
  ['CustodianDkg', 'v2/CustodianDkg.sol/CustodianDkg.json'],
  ['DoubleLockRegistry', 'v2/DoubleLockRegistry.sol/DoubleLockRegistry.json'],
  ['UnlockDisputes', 'v2/UnlockDisputes.sol/UnlockDisputes.json'],
  ['CentreOpening', 'v2/CentreOpening.sol/CentreOpening.json'],
  ['LeakBounty', 'v2/LeakBounty.sol/LeakBounty.json'],
];

const chunks = ['// Auto-generated from contracts/artifacts by scripts/sync-abis.mjs\n'];

for (const [name, relPath] of targets) {
  const fullPath = path.join(artifactsDir, relPath);
  const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  chunks.push(
    `export const ${name}Artifact = ${JSON.stringify({ abi: raw.abi, bytecode: raw.bytecode })} as const;\n`,
  );
}

fs.writeFileSync(outFile, chunks.join('\n'), 'utf8');
