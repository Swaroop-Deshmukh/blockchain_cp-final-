import { Link } from 'react-router-dom';
import { ArrowRight, Lock, Radio, ShieldCheck } from 'lucide-react';
import { PROTOCOL_CONSTANTS, ROLE_LABELS, type Role } from '@paperguard/shared';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  StatTile,
  type ChainStatus,
} from '@paperguard/ui';

export interface OverviewPageProps {
  role: Role;
  chainStatus: ChainStatus;
}

export function OverviewPage({ role, chainStatus }: OverviewPageProps) {
  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <Card className="overflow-hidden">
        <div className="p-6 sm:p-8 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="emerald" dot>
                Phase 1 Foundation
              </Badge>
              <Badge tone="violet">Role: {ROLE_LABELS[role]}</Badge>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--pg-text)]">
              PaperGuard Mission Control
            </h1>
            <p className="text-sm text-[var(--pg-muted)] leading-relaxed">
              Leak-resistant and leak-traceable custody for high-stakes CBT &amp; print exams. Live
              telemetry below reflects your real local Hardhat node; on-chain exam contracts and
              node services arrive in Phases 2–5.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 shrink-0">
            <Link to="/styleguide">
              <Button variant="primary">
                <span>Open Styleguide</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        </div>
      </Card>

      {/* Live RPC + Protocol Guardrails */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatTile
          label="Chain RPC Block"
          value={chainStatus.connected ? `#${chainStatus.blockNumber}` : 'Disconnected'}
          hint={
            chainStatus.connected
              ? `Chain ID ${chainStatus.chainId ?? '—'} · Live eth_blockNumber`
              : 'Start Hardhat RPC on :8545'
          }
          badge={{
            text: chainStatus.connected ? 'LIVE' : 'OFFLINE',
            tone: chainStatus.connected ? 'emerald' : 'red',
          }}
          icon={<Radio className="h-4 w-4" aria-hidden="true" />}
        />
        <StatTile
          label="Custodian Quorum"
          value={`${PROTOCOL_CONSTANTS.RELEASE_THRESHOLD} of ${PROTOCOL_CONSTANTS.CUSTODIAN_COUNT}`}
          hint={`Emergency abort threshold: ${PROTOCOL_CONSTANTS.ABORT_THRESHOLD} of ${PROTOCOL_CONSTANTS.CUSTODIAN_COUNT}`}
          badge={{ text: 'BN254 VSS', tone: 'violet' }}
          icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
        />
        <StatTile
          label="Configured Scope"
          value={`${PROTOCOL_CONSTANTS.CENTRE_COUNT} Centres`}
          hint={`1–2 sections · ${PROTOCOL_CONSTANTS.MIN_SEATS}+ seats per centre`}
          badge={{ text: 'FIXED', tone: 'neutral' }}
          icon={<Lock className="h-4 w-4" aria-hidden="true" />}
        />
        <StatTile
          label="Deployed Contracts"
          value="0"
          hint="ExamRegistry & Escrow arrive in Phase 2"
          badge={{ text: 'PHASE 2', tone: 'amber' }}
        />
      </div>

      {/* Honest Empty State — No Fake Exams */}
      <Card>
        <CardHeader>
          <CardTitle>Active Exams &amp; Custody Deliveries</CardTitle>
          <CardDescription>
            Live index of on-chain exam commitments and custodian share deliveries (no seeded
            telemetry).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <EmptyState
            title="No exams anchored on chain yet"
            description="ExamRegistry smart contracts, custodian stake deposits, and X25519 relay deliveries are scheduled for Phases 2 and 3. Visit the UI Styleguide to inspect every PaperGuard component in dark and light mode."
            action={
              <Link to="/styleguide">
                <Button variant="secondary" size="sm">
                  Inspect Design System
                </Button>
              </Link>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
