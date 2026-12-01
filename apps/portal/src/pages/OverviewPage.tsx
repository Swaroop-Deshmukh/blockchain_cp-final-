import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Radio, Server, ShieldCheck } from 'lucide-react';
import { PROTOCOL_CONSTANTS, ROLE_LABELS, type Role } from '@paperguard/shared';
import { NextStepGuidePanel } from '../components/NextStepGuidePanel';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
  Countdown,
  DataTable,
  EmptyState,
  LiveFeed,
  ProgressRing,
  Skeleton,
  StatTile,
  type ChainStatus,
  type LiveFeedEntry,
} from '@paperguard/ui';
import {
  checkServiceHealth,
  fetchCentres,
  fetchEvents,
  type ApiChainEvent,
  type ApiExamRecord,
} from '../lib/api.js';
import { formatTimestampIso, SERVICE_URLS } from '../lib/config.js';

export interface OverviewPageProps {
  role: Role;
  chainStatus: ChainStatus;
  exams: ApiExamRecord[];
  examsLoading?: boolean;
  examsError: Error | null;
  activeExam: ApiExamRecord | null;
  onSelectExam: (examId: string) => void;
}

function getCountdownTarget(
  exam: ApiExamRecord | null,
  chainNowSec: number | null,
): { label: string; targetMs: number } {
  if (!exam) {
    return { label: 'Awaiting Exam', targetMs: (chainNowSec ?? 0) * 1000 };
  }
  const now = chainNowSec ?? 0;
  if (exam.state === 'Draft' || exam.state === 'Locked') {
    return {
      label: now < exam.releaseWindowStart ? 'Opens Release Window In' : 'Window Ready to Open',
      targetMs: exam.releaseWindowStart * 1000,
    };
  }
  if (exam.state === 'WindowOpen') {
    return { label: 'Release Window Closes In', targetMs: exam.releaseWindowEnd * 1000 };
  }
  if (exam.state === 'Released') {
    return { label: 'Exam Starts In', targetMs: exam.startTime * 1000 };
  }
  if (exam.state === 'Running') {
    return { label: 'Exam Ends In', targetMs: exam.endTime * 1000 };
  }
  return { label: `State: ${exam.state}`, targetMs: exam.endTime * 1000 };
}

function mapEventTone(eventName: string): LiveFeedEntry['tone'] {
  if (eventName.includes('Slashed') || eventName.includes('Aborted')) return 'red';
  if (
    eventName.includes('Released') ||
    eventName.includes('Approved') ||
    eventName.includes('Delivery')
  )
    return 'emerald';
  if (eventName.includes('Window') || eventName.includes('Locked')) return 'amber';
  return 'violet';
}

export function OverviewPage({
  role,
  chainStatus,
  exams,
  examsLoading = false,
  examsError,
  activeExam,
  onSelectExam,
}: OverviewPageProps) {
  const centresQuery = useQuery({
    queryKey: ['centres'],
    queryFn: fetchCentres,
    refetchInterval: 5000,
  });

  const centreHealthQuery = useQuery({
    queryKey: ['centre-health'],
    queryFn: () =>
      Promise.all(
        SERVICE_URLS.centres.map((url, idx) => checkServiceHealth(url, `centre-node-${idx}`)),
      ),
    refetchInterval: 4000,
  });

  const eventsQuery = useQuery({
    queryKey: ['chain-events'],
    queryFn: () => fetchEvents(40),
    refetchInterval: 3000,
  });

  const feedEntries: LiveFeedEntry[] = React.useMemo(() => {
    const events: ApiChainEvent[] = eventsQuery.data ?? [];
    return events.map((ev) => ({
      id: ev.id,
      timestamp: `#${ev.blockNumber}`,
      source: ev.contractName,
      message: `${ev.eventName} · ${ev.txHash.slice(0, 10)}…`,
      tone: mapEventTone(ev.eventName),
    }));
  }, [eventsQuery.data]);

  const countdownMeta = getCountdownTarget(activeExam, chainStatus.blockTimestampSec);
  const nowMsFromChain =
    chainStatus.blockTimestampSec !== null ? chainStatus.blockTimestampSec * 1000 : undefined;

  const healthyCentresCount = (centreHealthQuery.data ?? []).filter((h) => h.ok).length;

  return (
    <div className="space-y-6">
      <NextStepGuidePanel
        exam={activeExam}
        chainTimestampSec={chainStatus.blockTimestampSec}
        healthyCentresCount={healthyCentresCount}
      />
      {/* Chain / API Real Error Banners */}
      {!chainStatus.connected && (
        <div
          role="alert"
          data-testid="rpc-error-banner"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Blockchain RPC Disconnected</p>
            <p className="mt-0.5">
              Cannot reach Hardhat RPC at {SERVICE_URLS.rpc}. Chain countdowns and contract actions
              cannot proceed until RPC recovers ({chainStatus.error ?? 'Connection refused'}).
            </p>
          </div>
        </div>
      )}

      {(examsError || eventsQuery.error || centresQuery.error) && (
        <div
          role="alert"
          data-testid="api-error-banner"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Backend Service Error</p>
            <p className="mt-0.5">
              {(examsError ?? eventsQuery.error ?? centresQuery.error)?.message ??
                'Failed to load indexed telemetry'}
            </p>
          </div>
        </div>
      )}

      {/* Hero Banner */}
      <Card className="overflow-hidden">
        <div className="p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={activeExam ? 'emerald' : 'neutral'} dot>
                {activeExam ? `Exam #${activeExam.examId} · ${activeExam.state}` : 'No Active Exam'}
              </Badge>
              <Badge tone="violet">Role: {ROLE_LABELS[role]}</Badge>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--pg-text)]">
              PaperGuard Mission Control
            </h1>
            <p className="text-sm text-[var(--pg-muted)] leading-relaxed">
              Leak-resistant and leak-traceable custody orchestration. Live telemetry below is
              sourced directly from chain RPC, Fastify indexer API, and independent custodian &amp;
              centre node health checks.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {activeExam && (
              <Countdown
                label={countdownMeta.label}
                targetTimestampMs={countdownMeta.targetMs}
                nowMs={nowMsFromChain}
                data-testid="mission-countdown"
              />
            )}
            <Link to="/exams/setup">
              <Button variant="primary">
                <span>Open Exam Wizard</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        </div>
      </Card>

      {/* Live Telemetry Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatTile
          label="Chain RPC Block"
          value={chainStatus.connected ? `#${chainStatus.blockNumber}` : 'Disconnected'}
          hint={
            chainStatus.connected
              ? `Chain ID ${chainStatus.chainId ?? '—'} · ${formatTimestampIso(chainStatus.blockTimestampSec)}`
              : `RPC offline at ${SERVICE_URLS.rpc}`
          }
          badge={{
            text: chainStatus.connected ? 'LIVE' : 'OFFLINE',
            tone: chainStatus.connected ? 'emerald' : 'red',
          }}
          icon={<Radio className="h-4 w-4" aria-hidden="true" />}
        />

        <Card className="p-4 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-[11px] uppercase tracking-wider text-[var(--pg-muted)]">
              Custodian Approvals
            </div>
            <div className="pg-mono text-2xl font-semibold text-[var(--pg-text)] tabular-nums">
              {activeExam
                ? `${activeExam.approvalCount} / ${PROTOCOL_CONSTANTS.RELEASE_THRESHOLD}`
                : '0 / 3'}
            </div>
            <div className="text-[11px] text-[var(--pg-muted)]">
              {activeExam
                ? `${activeExam.abortVoteCount}/${PROTOCOL_CONSTANTS.ABORT_THRESHOLD} abort votes`
                : 'Threshold 3 of 5 custodians'}
            </div>
          </div>
          <ProgressRing
            value={activeExam?.approvalCount ?? 0}
            max={PROTOCOL_CONSTANTS.RELEASE_THRESHOLD}
            size={64}
            tone={
              (activeExam?.approvalCount ?? 0) >= PROTOCOL_CONSTANTS.RELEASE_THRESHOLD
                ? 'emerald'
                : 'violet'
            }
            label="Quorum"
          />
        </Card>

        <StatTile
          label="Centre Nodes Online"
          value={`${healthyCentresCount} / ${SERVICE_URLS.centres.length}`}
          hint="Live GET /health across centre nodes"
          badge={{
            text: healthyCentresCount === SERVICE_URLS.centres.length ? 'HEALTHY' : 'DEGRADED',
            tone: healthyCentresCount === SERVICE_URLS.centres.length ? 'emerald' : 'amber',
          }}
          icon={<Server className="h-4 w-4" aria-hidden="true" />}
        />

        <StatTile
          label="Indexed Exams"
          value={String(exams.length)}
          hint={
            activeExam?.codewordMerkleRoot
              ? `Codeword Root ${activeExam.codewordMerkleRoot.slice(0, 10)}…`
              : 'From Postgres ChainIndexer'
          }
          badge={{ text: activeExam?.state ?? 'READY', tone: 'violet' }}
          icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
        />
      </div>

      {/* Centre Node Real Health + Live Chain Event Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Centre Nodes Live Health</CardTitle>
            <CardDescription>
              Direct health checks to centre-node processes (`:4021..4023/health`) paired with
              CustodyRegistry addresses.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {centresQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : (centresQuery.data ?? []).length === 0 ? (
              <EmptyState
                title="No registered centres found"
                description="Run bootstrap/seed or register centres on CustodyRegistry."
              />
            ) : (
              (centresQuery.data ?? []).map((centre) => {
                const health = centreHealthQuery.data?.[centre.centreIndex];
                const up = Boolean(health?.ok);
                return (
                  <div
                    key={centre.centreIndex}
                    data-testid={`centre-health-${centre.centreIndex}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--pg-text)]">
                          {centre.code} · {centre.name}
                        </span>
                        <Badge tone={up ? 'emerald' : 'red'} dot>
                          {up ? `ONLINE (${health?.latencyMs ?? 0}ms)` : 'OFFLINE'}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--pg-muted)]">
                        <span>{centre.city}</span>
                        <CodeHash value={centre.accountAddress} label="EVM" />
                      </div>
                    </div>
                    <Link to="/centre/vault">
                      <Button variant="outline" size="sm">
                        Open Console
                      </Button>
                    </Link>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <LiveFeed
          title="Real Chain Event Feed (Postgres + WebSocket)"
          entries={feedEntries}
          emptyMessage="No contract events indexed yet. Anchor an exam in the Exam Wizard or run a protocol tx."
        />
      </div>

      {/* Exam Registry Table */}
      <Card>
        <CardHeader>
          <CardTitle>On-Chain Exam Directory</CardTitle>
          <CardDescription>
            Every row reflects indexed ExamCreated / ExamLocked / ReleaseApproved / ExamReleased
            events.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {examsLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : exams.length === 0 ? (
            <EmptyState
              title="No exams anchored on chain yet"
              description="Use the Board Exam Wizard to upload a paper, run BN254 Feldman splitting, and lock an exam."
              action={
                <Link to="/exams/setup">
                  <Button variant="primary" size="sm">
                    Launch Exam Wizard
                  </Button>
                </Link>
              }
            />
          ) : (
            <DataTable
              data={exams}
              getRowKey={(r) => r.examId}
              columns={[
                {
                  key: 'id',
                  header: 'Exam ID',
                  render: (r) => (
                    <button
                      type="button"
                      onClick={() => onSelectExam(r.examId)}
                      className="pg-mono text-xs font-semibold text-[var(--pg-emerald-text)] hover:underline cursor-pointer"
                    >
                      #{r.examId}
                    </button>
                  ),
                },
                {
                  key: 'state',
                  header: 'State',
                  render: (r) => (
                    <Badge
                      tone={
                        r.state === 'Released' || r.state === 'Running'
                          ? 'emerald'
                          : r.state === 'Aborted'
                            ? 'red'
                            : 'amber'
                      }
                    >
                      {r.state}
                    </Badge>
                  ),
                },
                {
                  key: 'approvals',
                  header: 'Approvals',
                  render: (r) => <span className="pg-mono">{r.approvalCount} / 3</span>,
                },
                {
                  key: 'window',
                  header: 'Release Window (UTC)',
                  render: (r) => (
                    <span className="pg-mono text-[11px] text-[var(--pg-muted)]">
                      {formatTimestampIso(r.releaseWindowStart)} →{' '}
                      {formatTimestampIso(r.releaseWindowEnd)}
                    </span>
                  ),
                },
                {
                  key: 'paperHash',
                  header: 'Paper Hash',
                  render: (r) => <CodeHash value={r.paperHash} />,
                },
              ]}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
