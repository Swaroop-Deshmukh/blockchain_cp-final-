import type { Role } from '@paperguard/shared';

export interface NavItem {
  id: string;
  label: string;
  path: string;
  phase?: number;
  summary: string;
  roles: readonly Role[];
}

export const PORTAL_NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'overview',
    label: 'Mission Control',
    path: '/',
    summary: 'Real-time RPC status, lifecycle state, and active exam guardrails.',
    roles: [
      'board_admin',
      'custodian',
      'centre_admin',
      'candidate',
      'print_operator',
      'auditor',
      'public',
    ],
  },
  {
    id: 'admin',
    label: 'Admin & Candidates',
    path: '/admin',
    summary:
      'Centres directory, CSV candidate import, seat conflict checks, QR admit cards, and attendance.',
    roles: ['board_admin', 'centre_admin'],
  },
  {
    id: 'exam-setup',
    label: 'Exam Setup & Lock',
    path: '/exams/setup',
    summary:
      'Author paper sections, run BN254 Feldman split (n=5, t=3), and anchor commitment Merkle root.',
    roles: ['board_admin'],
  },
  {
    id: 'custody-matrix',
    label: 'Custodian Console',
    path: '/custody/approvals',
    summary:
      'Staked custodian nodes verify shares, re-encrypt to centre X25519 keys, and post deliveries.',
    roles: ['board_admin', 'custodian'],
  },
  {
    id: 'centre-vault',
    label: 'Centre Console',
    path: '/centre/vault',
    summary:
      'Verify incoming shares against on-chain commitments and reconstruct K(c,s) in memory.',
    roles: ['centre_admin', 'board_admin'],
  },
  {
    id: 'exam-client',
    label: 'CBT Exam Client',
    path: '/candidate/cbt',
    summary: 'Locked-down online exam delivery served by centre node with per-seat overlay.',
    roles: ['candidate', 'centre_admin', 'board_admin'],
  },
  {
    id: 'print-station',
    label: 'Print Station',
    path: '/print/station',
    summary: 'Offline air-gapped per-seat PDF generation, print queue, and reconciliation.',
    roles: ['print_operator', 'centre_admin', 'board_admin'],
  },
  {
    id: 'forensics',
    label: 'Forensics Lab',
    path: '/audit/forensics',
    summary:
      'Decrypt tracing reference post-exam in memory, run Tardos attribution, and verify Merkle proofs.',
    roles: ['auditor', 'board_admin'],
  },
  {
    id: 'chain-explorer',
    label: 'Chain Explorer',
    path: '/explorer',
    summary: 'Transactions, chain events, AuditLog accumulator verification, and audit timeline.',
    roles: [
      'board_admin',
      'custodian',
      'centre_admin',
      'candidate',
      'print_operator',
      'auditor',
      'public',
    ],
  },
  {
    id: 'public-status',
    label: 'Public Verification',
    path: '/public/status',
    summary:
      'Publicly verifiable exam state, approval counts, and schedule timestamps (no secrets).',
    roles: ['public', 'auditor', 'board_admin', 'candidate'],
  },
  {
    id: 'system-status',
    label: 'System Status',
    path: '/system',
    summary: 'Per-service ports, health status, versions, and trailing log lines.',
    roles: [
      'board_admin',
      'custodian',
      'centre_admin',
      'candidate',
      'print_operator',
      'auditor',
      'public',
    ],
  },
  {
    id: 'styleguide',
    label: 'UI Styleguide',
    path: '/styleguide',
    summary: 'PaperGuard design system components rendered in dark & light themes.',
    roles: [
      'board_admin',
      'custodian',
      'centre_admin',
      'candidate',
      'print_operator',
      'auditor',
      'public',
    ],
  },
];
