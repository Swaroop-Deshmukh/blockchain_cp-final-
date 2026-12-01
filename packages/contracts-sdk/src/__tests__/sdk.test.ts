import { describe, expect, it } from 'vitest';
import {
  AuditLogArtifact,
  CustodyRegistryArtifact,
  ExamRegistryArtifact,
  ExamReleaseArtifact,
  MerkleVerifierArtifact,
  decodeContractError,
} from '../index.js';

describe('packages/contracts-sdk', () => {
  it('exports compiled ABIs and decodes custom errors', () => {
    expect(CustodyRegistryArtifact.abi.length).toBeGreaterThan(0);
    expect(ExamRegistryArtifact.abi.length).toBeGreaterThan(0);
    expect(ExamReleaseArtifact.abi.length).toBeGreaterThan(0);
    expect(AuditLogArtifact.abi.length).toBeGreaterThan(0);
    expect(MerkleVerifierArtifact.abi.length).toBeGreaterThan(0);

    expect(decodeContractError(new Error('Plain error'))).toBe('Plain error');
  });
});
