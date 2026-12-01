import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link2, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
  DataTable,
  EmptyState,
  Skeleton,
  Timeline,
  useToast,
} from '@paperguard/ui';
import {
  fetchEvents,
  verifyAuditChain,
  type ApiChainEvent,
  type ApiExamRecord,
  type AuditChainVerification,
} from '../lib/api.js';

export interface ChainExplorerPageProps {
  activeExam: ApiExamRecord | null;
}

export function ChainExplorerPage({ activeExam }: ChainExplorerPageProps) {
  const { pushToast } = useToast();
  const [search, setSearch] = React.useState('');
  const [contractFilter, setContractFilter] = React.useState('all');
  const [verification, setVerification] = React.useState<AuditChainVerification | null>(null);
  const [verifying, setVerifying] = React.useState(false);

  const eventsQuery = useQuery({
    queryKey: ['explorer-events'],
    queryFn: () => fetchEvents(100),
    refetchInterval: 4000,
  });

  const filteredEvents = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return (eventsQuery.data ?? []).filter((ev) => {
      if (contractFilter !== 'all' && ev.contractName !== contractFilter) return false;
      if (!q) return true;
      return (
        ev.eventName.toLowerCase().includes(q) ||
        ev.txHash.toLowerCase().includes(q) ||
        ev.contractName.toLowerCase().includes(q)
      );
    });
  }, [eventsQuery.data, search, contractFilter]);

  async function handleVerifyAudit() {
    if (!activeExam) return;
    setVerifying(true);
    try {
      const res = await verifyAuditChain(activeExam.examId);
      setVerification(res);
      pushToast({
        title: res.verified ? 'AuditLog Hash Chain Verified' : 'AuditLog Chain Verification Failed',
        description: res.verified
          ? `Computed accumulators match on-chain AuditLog contract.`
          : 'Mismatch detected between indexed batches and on-chain accumulator.',
        tone: res.verified ? 'success' : 'error',
      });
    } catch (err) {
      pushToast({
        title: 'Verification request failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setVerifying(false);
    }
  }

  const timelineEvents = React.useMemo(
    () =>
      filteredEvents.slice(0, 20).map((ev) => ({
        id: ev.id,
        title: `${ev.contractName}.${ev.eventName}`,
        timestamp: `Block #${ev.blockNumber} · ${ev.createdAt}`,
        detail: ev.argsJson.slice(0, 120),
        txHash: ev.txHash,
        tone:
          ev.eventName.includes('Slash') || ev.eventName.includes('Abort')
            ? ('red' as const)
            : ev.eventName.includes('Released') ||
                ev.eventName.includes('Approved') ||
                ev.eventName.includes('Anchored')
              ? ('emerald' as const)
              : ('violet' as const),
      })),
    [filteredEvents],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
          Chain Explorer &amp; Audit Timeline
        </h1>
        <p className="mt-1 text-sm text-[var(--pg-muted)]">
          Inspect indexed smart-contract transactions, verify rolling AuditLog accumulators against
          Hardhat on-chain state, and trace lifecycle chronology.
        </p>
      </div>

      {/* AuditLog Accumulator Panel */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[var(--pg-accent)]" />
                AuditLog Rolling Hash Chain Verification
              </CardTitle>
              <CardDescription>
                {activeExam
                  ? `Recomputes keccak256(prev || batchMerkleRoot || itemCount || blockTimestamp) for ${activeExam.examId} and checks AuditLog.accumulators.`
                  : 'Select an exam in the top bar to verify its session & print log accumulators.'}
              </CardDescription>
            </div>
            <Button
              disabled={!activeExam || verifying}
              onClick={() => void handleVerifyAudit()}
              data-testid="verify-audit-chain-btn"
            >
              {verifying ? 'Verifying On-Chain...' : 'Verify Audit Chain'}
            </Button>
          </div>
        </CardHeader>
        {verification && (
          <CardContent className="space-y-4">
            <div className="flex items-center gap-2">
              {verification.verified ? (
                <ShieldCheck className="h-4 w-4 text-[var(--pg-emerald-text)]" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-[var(--pg-red-text)]" />
              )}
              <Badge
                tone={verification.verified ? 'emerald' : 'red'}
                data-testid="audit-verify-badge"
              >
                {verification.verified
                  ? 'VERIFIED AGAINST ON-CHAIN ACCUMULATOR'
                  : 'ACCUMULATOR MISMATCH'}
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {verification.chains.map((ch) => (
                <div
                  key={ch.logType}
                  className="rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between font-medium">
                    <span>{ch.label}</span>
                    <Badge tone={ch.validChain && ch.matchesOnChain !== false ? 'emerald' : 'red'}>
                      {ch.batchesCount} batches
                    </Badge>
                  </div>
                  <div className="text-[11px] text-[var(--pg-muted)]">
                    Computed: <CodeHash value={ch.computedAccumulator} />
                  </div>
                  {ch.onChainAccumulator && (
                    <div className="text-[11px] text-[var(--pg-muted)]">
                      On-Chain: <CodeHash value={ch.onChainAccumulator} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>Indexed Transactions &amp; Contract Events</CardTitle>
            <CardDescription>
              Live events synchronized from Hardhat by services/indexer.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-3 items-end">
              <div className="min-w-56 flex-1">
                <label
                  htmlFor="explorer-search"
                  className="mb-1 block text-xs text-[var(--pg-muted)]"
                >
                  Filter by event name or tx hash
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--pg-muted)]" />
                  <input
                    id="explorer-search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Released, BatchAnchored, 0x..."
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] pl-8 pr-3 py-1.5 text-sm text-[var(--pg-text)]"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="explorer-contract"
                  className="mb-1 block text-xs text-[var(--pg-muted)]"
                >
                  Contract
                </label>
                <select
                  id="explorer-contract"
                  value={contractFilter}
                  onChange={(e) => setContractFilter(e.target.value)}
                  className="rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-2 text-sm text-[var(--pg-text)]"
                >
                  <option value="all">All Contracts</option>
                  <option value="ExamRegistry">ExamRegistry</option>
                  <option value="AuditLog">AuditLog</option>
                </select>
              </div>
            </div>

            {eventsQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : (
              <DataTable<ApiChainEvent>
                data={filteredEvents.slice(0, 30)}
                getRowKey={(ev) => ev.id}
                emptyTitle="No events matching filters"
                emptyDescription="Waiting for chain transactions."
                columns={[
                  {
                    key: 'blockNumber',
                    header: 'Block',
                    render: (ev) => <span className="pg-mono text-xs">#{ev.blockNumber}</span>,
                  },
                  {
                    key: 'contractName',
                    header: 'Contract',
                    render: (ev) => <Badge tone="neutral">{ev.contractName}</Badge>,
                  },
                  {
                    key: 'eventName',
                    header: 'Event',
                    render: (ev) => <span className="text-xs font-medium">{ev.eventName}</span>,
                  },
                  {
                    key: 'txHash',
                    header: 'Tx Hash',
                    render: (ev) => <CodeHash value={ev.txHash} />,
                  },
                ]}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Audit Timeline</CardTitle>
            <CardDescription>Chronological record of recent blocks and anchors.</CardDescription>
          </CardHeader>
          <CardContent>
            {timelineEvents.length === 0 ? (
              <EmptyState title="Timeline empty" description="No transactions recorded yet." />
            ) : (
              <Timeline events={timelineEvents} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
