export const ROLES = [
  'board_admin',
  'custodian',
  'centre_admin',
  'candidate',
  'print_operator',
  'auditor',
  'public',
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  board_admin: 'Board Admin',
  custodian: 'Custodian',
  centre_admin: 'Centre Admin',
  candidate: 'Candidate',
  print_operator: 'Print Operator',
  auditor: 'Auditor',
  public: 'Public',
};

export const LIFECYCLE_STATES = [
  'draft',
  'locked',
  'window_open',
  'released',
  'running',
  'closed',
  'audited',
] as const;

export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const LIFECYCLE_LABELS: Record<LifecycleState, string> = {
  draft: 'Draft',
  locked: 'Locked',
  window_open: 'Window open',
  released: 'Released',
  running: 'Running',
  closed: 'Closed',
  audited: 'Audited',
};

export const PROTOCOL_CONSTANTS = {
  CUSTODIAN_COUNT: 5,
  RELEASE_THRESHOLD: 3,
  ABORT_THRESHOLD: 4,
  CENTRE_COUNT: 3,
  MIN_SEATS: 12,
  DEV_CHAIN_ID: 31337,
} as const;

export interface ExamSummary {
  id: string;
  code: string;
  title: string;
  lifecycle: LifecycleState;
  centreCount: number;
  sectionCount: number;
  windowOpensAt?: string;
}
