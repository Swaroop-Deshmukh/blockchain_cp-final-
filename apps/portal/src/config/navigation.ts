import type { Role } from '@paperguard/shared';

/**
 * The portal is organised by real-world actor ("workspace"); see docs/ui-plan.md.
 * Each workspace has a default skin: HQ and Public are light (holographic HQ), the operational
 * workspaces are dark (control room).
 */
export type WorkspaceId = 'hq' | 'custodian' | 'centre' | 'integrity' | 'public';
export type NavIcon =
  | 'dashboard'
  | 'wizard'
  | 'users'
  | 'key'
  | 'vault'
  | 'hall'
  | 'monitor'
  | 'printer'
  | 'search'
  | 'alert'
  | 'megaphone'
  | 'blocks'
  | 'globe'
  | 'server'
  | 'palette';

export interface WorkspaceDef {
  id: WorkspaceId;
  label: string;
  tagline: string;
  skin: 'light' | 'dark';
}

export const WORKSPACES: readonly WorkspaceDef[] = [
  { id: 'hq', label: 'Exam Board HQ', tagline: 'Plan · seal · oversee', skin: 'light' },
  { id: 'custodian', label: 'Custodian Vaults', tagline: 'Hold · approve · release', skin: 'dark' },
  { id: 'centre', label: 'Examination Centre', tagline: 'Open · conduct · print', skin: 'dark' },
  { id: 'integrity', label: 'Integrity Office', tagline: 'Trace · attest · rule', skin: 'dark' },
  { id: 'public', label: 'Public & Students', tagline: 'Verify · report', skin: 'light' },
];

export interface NavItem {
  id: string;
  label: string;
  path: string;
  phase?: number;
  summary: string;
  roles: readonly Role[];
  workspace: WorkspaceId;
  icon: NavIcon;
}

const ALL: readonly Role[] = [
  'board_admin',
  'custodian',
  'centre_admin',
  'candidate',
  'print_operator',
  'auditor',
  'public',
];

export const PORTAL_NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'overview',
    label: 'HQ Dashboard',
    path: '/',
    summary: 'Exam pipeline, integrity shield, live chain ledger and the next step.',
    roles: ALL,
    workspace: 'hq',
    icon: 'dashboard',
  },
  {
    id: 'exam-setup',
    label: 'Exam Setup & Lock',
    path: '/exams/setup',
    summary: 'Author the paper, seal it (standard or double lock) and anchor every root on-chain.',
    roles: ['board_admin'],
    workspace: 'hq',
    icon: 'wizard',
  },
  {
    id: 'admin',
    label: 'Admin & Candidates',
    path: '/admin',
    summary:
      'Centres directory, CSV candidate import, seat conflict checks, QR admit cards, and attendance.',
    roles: ['board_admin', 'centre_admin'],
    workspace: 'hq',
    icon: 'users',
  },
  {
    id: 'key-ceremony',
    label: 'Key Ceremony',
    path: '/v2/ceremony',
    summary:
      'Custodians jointly create the release key (no one holds it); Board approves centre Opening Committees.',
    roles: ['board_admin', 'custodian'],
    workspace: 'custodian',
    icon: 'key',
  },
  {
    id: 'custody-matrix',
    label: 'Custodian Console',
    path: '/custody/approvals',
    summary: 'Unlock your key, approve the release and send unlock pieces to every centre.',
    roles: ['board_admin', 'custodian'],
    workspace: 'custodian',
    icon: 'vault',
  },
  {
    id: 'centre-opening',
    label: 'Centre Command',
    path: '/centre/opening',
    summary:
      'Double lock: Board release (3 of 5) + time key + Opening Committee (Observer + 2 staff) to open the paper.',
    roles: ['centre_admin', 'board_admin'],
    workspace: 'centre',
    icon: 'hall',
  },
  {
    id: 'centre-vault',
    label: 'Centre Console',
    path: '/centre/vault',
    summary: 'Standard (v1) exams: verify incoming key pieces and rebuild the paper in memory.',
    roles: ['centre_admin', 'board_admin'],
    workspace: 'centre',
    icon: 'vault',
  },
  {
    id: 'exam-client',
    label: 'CBT Exam Client',
    path: '/candidate/cbt',
    summary: 'Locked-down online exam delivery served by centre node with per-seat overlay.',
    roles: ['candidate', 'centre_admin', 'board_admin'],
    workspace: 'centre',
    icon: 'monitor',
  },
  {
    id: 'print-station',
    label: 'Print Station',
    path: '/print/station',
    summary: 'Offline air-gapped per-seat PDF generation, print queue, and reconciliation.',
    roles: ['print_operator', 'centre_admin', 'board_admin'],
    workspace: 'centre',
    icon: 'printer',
  },
  {
    id: 'forensics',
    label: 'Forensics Lab',
    path: '/audit/forensics',
    summary:
      'Decrypt tracing reference post-exam in memory, run Tardos attribution, and verify Merkle proofs.',
    roles: ['auditor', 'board_admin'],
    workspace: 'integrity',
    icon: 'search',
  },
  {
    id: 'leak-board',
    label: 'Leak Bounty Board',
    path: '/leaks/board',
    summary:
      'Leak reports, centre deposits and breach alerts; auditors and grievance committee sign with their own keys.',
    roles: ['auditor', 'board_admin', 'centre_admin', 'public'],
    workspace: 'integrity',
    icon: 'alert',
  },
  {
    id: 'chain-explorer',
    label: 'Chain Explorer',
    path: '/explorer',
    summary: 'Transactions, chain events, AuditLog accumulator verification, and audit timeline.',
    roles: ALL,
    workspace: 'integrity',
    icon: 'blocks',
  },
  {
    id: 'public-status',
    label: 'Public Verification',
    path: '/public/status',
    summary:
      'Publicly verifiable exam state, approval counts, and schedule timestamps (no secrets).',
    roles: ['public', 'auditor', 'board_admin', 'candidate'],
    workspace: 'public',
    icon: 'globe',
  },
  {
    id: 'leak-report',
    label: 'Report a Leak',
    path: '/leaks/report',
    summary:
      'Anonymous, free leak reporting with an on-chain timestamp and a reward for traced leaks.',
    roles: [
      'public',
      'candidate',
      'auditor',
      'board_admin',
      'centre_admin',
      'custodian',
      'print_operator',
    ],
    workspace: 'public',
    icon: 'megaphone',
  },
  {
    id: 'system-status',
    label: 'System Status',
    path: '/system',
    summary: 'Per-service ports, health status, versions, and trailing log lines.',
    roles: ALL,
    workspace: 'hq',
    icon: 'server',
  },
  {
    id: 'styleguide',
    label: 'UI Styleguide',
    path: '/styleguide',
    summary: 'PaperGuard design system components rendered in both skins.',
    roles: ALL,
    workspace: 'hq',
    icon: 'palette',
  },
];

/** Workspace that owns a route (falls back to HQ). */
export function workspaceForPath(pathname: string): WorkspaceDef {
  const match = [...PORTAL_NAV_ITEMS]
    .sort((a, b) => b.path.length - a.path.length)
    .find((i) => (i.path === '/' ? pathname === '/' : pathname.startsWith(i.path)));
  const id =
    match?.workspace ??
    (pathname.startsWith('/forensics')
      ? 'integrity'
      : pathname.startsWith('/public')
        ? 'public'
        : 'hq');
  return WORKSPACES.find((w) => w.id === id)!;
}
