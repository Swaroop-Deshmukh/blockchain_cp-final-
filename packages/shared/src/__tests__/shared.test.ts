import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_LABELS,
  LIFECYCLE_STATES,
  PROTOCOL_CONSTANTS,
  ROLE_LABELS,
  ROLES,
} from '../index.js';

describe('packages/shared constants', () => {
  it('defines all 7 product roles and 7 lifecycle states', () => {
    expect(ROLES).toHaveLength(7);
    for (const r of ROLES) {
      expect(ROLE_LABELS[r]).toBeTruthy();
    }
    expect(LIFECYCLE_STATES).toEqual([
      'draft',
      'locked',
      'window_open',
      'released',
      'running',
      'closed',
      'audited',
    ]);
    for (const s of LIFECYCLE_STATES) {
      expect(LIFECYCLE_LABELS[s]).toBeTruthy();
    }
  });

  it('locks fixed security protocol parameters', () => {
    expect(PROTOCOL_CONSTANTS.CUSTODIAN_COUNT).toBe(5);
    expect(PROTOCOL_CONSTANTS.RELEASE_THRESHOLD).toBe(3);
    expect(PROTOCOL_CONSTANTS.ABORT_THRESHOLD).toBe(4);
    expect(PROTOCOL_CONSTANTS.CENTRE_COUNT).toBe(3);
    expect(PROTOCOL_CONSTANTS.MIN_SEATS).toBe(12);
    expect(PROTOCOL_CONSTANTS.DEV_CHAIN_ID).toBe(31337);
  });
});
