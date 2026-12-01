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
  {
    id: 'exam-setup',
    label: 'Exam Setup & Lock',
    path: '/exams/setup',
    phase: 2,
    summary:
      'Author paper sections, run BN254 Feldman split (n=5, t=3), and anchor commitment Merkle root.',
    roles: ['board_admin'],
  },
  {
    id: 'custody-matrix',
    label: 'Custodian Approvals',
    path: '/custody/approvals',
    phase: 3,
    summary:
      'Staked custodian nodes verify shares, re-encrypt to centre X25519 keys, and post deliveries.',
    roles: ['board_admin', 'custodian'],
  },
  {
    id: 'centre-vault',
    label: 'Centre Release Node',
    path: '/centre/vault',
    phase: 3,
    summary:
      'Verify incoming shares against on-chain commitments and reconstruct K(c,s) in memory.',
    roles: ['centre_admin', 'board_admin'],
  },
  {
    id: 'exam-client',
    label: 'CBT Exam Client',
    path: '/candidate/cbt',
    phase: 4,
    summary: 'Locked-down online exam delivery with per-seat screen watermark overlay.',
    roles: ['candidate', 'centre_admin'],
  },
  {
    id: 'print-station',
    label: 'Print Station',
    path: '/print/station',
    phase: 4,
    summary: 'In-memory PDF generation with per-seat layout marks and QR verification.',
    roles: ['print_operator', 'centre_admin'],
  },
  {
    id: 'forensics',
    label: 'Leak Forensics',
    path: '/audit/forensics',
    phase: 5,
    summary:
      'Decrypt tracing reference post-exam in memory and run multi-layer Tardos attribution.',
    roles: ['auditor', 'board_admin'],
  },
  {
    id: 'public-status',
    label: 'Public Verification',
    path: '/public/status',
    phase: 5,
    summary: 'Publicly verifiable Merkle roots, custodian slashing ledger, and exam status.',
    roles: ['public', 'auditor', 'board_admin', 'candidate'],
  },
];
