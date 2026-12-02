import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  CalendarClock,
  KeyRound,
  Layers,
  Link2,
  Plus,
  ShieldCheck,
  Siren,
} from 'lucide-react';
import { ROLE_LABELS, type Role } from '@paperguard/shared';
import { NextStepGuidePanel } from '../components/NextStepGuidePanel';
import { Badge, Countdown, cn, type ChainStatus } from '@paperguard/ui';
import {
  checkServiceHealth,
  fetchBoardRecords,
  fetchCentres,
  fetchCustodians,
  fetchEvents,
  type ApiChainEvent,
  type ApiExamRecord,
} from '../lib/api.js';
import { formatTimestampIso, formatWeiEth, SERVICE_URLS } from '../lib/config.js';
import { bountySummary } from '../lib/v2.js';

export interface OverviewPageProps {
  role: Role;
  chainStatus: ChainStatus;
  exams: ApiExamRecord[];
  examsLoading?: boolean;
  examsError: Error | null;
  activeExam: ApiExamRecord | null;
  onSelectExam: (examId: string) => void;
}

/** Exam pipeline columns, in lifecycle order (Aborted is shown under Closed with a red tag). */
const PIPELINE: Array<{ id: string; label: string; states: string[]; dot: string }> = [
  { id: 'draft', label: 'Draft', states: ['Draft'], dot: 'bg-[var(--pg-muted)]' },
  { id: 'sealed', label: 'Sealed & locked', states: ['Locked'], dot: 'bg-[var(--pg-violet)]' },
  { id: 'window', label: 'Release window', states: ['WindowOpen'], dot: 'bg-[var(--pg-amber)]' },
  {
    id: 'released',
    label: 'Released to centres',
    states: ['Released'],
    dot: 'bg-[var(--pg-cyan)]',
  },
  { id: 'running', label: 'Exam in progress', states: ['Running'], dot: 'bg-[var(--pg-emerald)]' },
  {
    id: 'closed',
    label: 'Closed & audited',
    states: ['Closed', 'Aborted', 'Audited'],
    dot: 'bg-[var(--pg-muted)]',
  },
];

function getCountdownTarget(
  exam: ApiExamRecord | null,
  chainNowSec: number | null,
): { label: string; targetMs: number } {
  if (!exam) return { label: 'Awaiting Exam', targetMs: (chainNowSec ?? 0) * 1000 };
  const now = chainNowSec ?? 0;
  if (exam.state === 'Draft' || exam.state === 'Locked') {
    return {
      label: now < exam.releaseWindowStart ? 'Release window opens in' : 'Window ready to open',
      targetMs: exam.releaseWindowStart * 1000,
    };
  }
  if (exam.state === 'WindowOpen')
    return { label: 'Release window closes in', targetMs: exam.releaseWindowEnd * 1000 };
  if (exam.state === 'Released')
    return { label: 'Exam starts in', targetMs: exam.startTime * 1000 };
  if (exam.state === 'Running') return { label: 'Exam ends in', targetMs: exam.endTime * 1000 };
  return { label: `State: ${exam.state}`, targetMs: exam.endTime * 1000 };
}

function CustodianAvatars({ approved }: { approved: number }) {
  return (
    <div className="flex -space-x-1.5" aria-label={`${approved} of 5 custodians approved`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pg-surface)] text-[9px] font-semibold',
            n <= approved
              ? 'pg-holo text-[#0d1117]'
              : 'bg-[var(--pg-surface-elevated)] text-[var(--pg-muted)]',
          )}
        >
          C{n}
        </span>
      ))}
    </div>
  );
}

function ExamCard({
  exam,
  mode,
  active,
  onSelect,
}: {
  exam: ApiExamRecord;
  mode: string | undefined;
  active: boolean;
  onSelect: () => void;
}) {
  const quorum = Math.min(exam.approvalCount, 3);
  const showQuorum = ['Locked', 'WindowOpen', 'Released', 'Running'].includes(exam.state);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'pg-card w-full rounded-2xl border bg-[var(--pg-surface)] p-3.5 text-left transition-transform hover:-translate-y-0.5 cursor-pointer',
        active ? 'pg-holo-border border-transparent' : 'border-[var(--pg-border)]',
      )}
    >
      <div className="flex flex-wrap gap-1.5">
        {mode === 'double_lock' ? (
          <span className="pg-holo rounded-full px-2 py-0.5 text-[10px] font-semibold text-[#0d1117]">
            Double lock
          </span>
        ) : (
          <span className="rounded-full bg-[var(--pg-surface-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--pg-muted)]">
            Standard
          </span>
        )}
        {exam.state === 'Aborted' && <Badge tone="red">Aborted</Badge>}
        {exam.state === 'Audited' && <Badge tone="emerald">Audited</Badge>}
      </div>
      <div className="mt-2 text-[13px] font-semibold leading-snug text-[var(--pg-text)]">
        {exam.title || `Exam ${exam.examId}`}
      </div>
      <div className="pg-mono mt-0.5 text-[11px] text-[var(--pg-muted)]">
        #{exam.examId} · {exam.sectionCount} section{exam.sectionCount === 1 ? '' : 's'}
      </div>
      {showQuorum && (
        <div className="mt-3">
          <div className="flex items-center justify-between text-[10px] text-[var(--pg-muted)]">
            <span>Release quorum</span>
            <span className="pg-mono text-[var(--pg-text)]">{quorum}/3</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--pg-surface-elevated)]">
            <div
              className="pg-holo h-full rounded-full"
              style={{ width: `${(quorum / 3) * 100}%` }}
            />
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <CustodianAvatars approved={exam.approvalCount} />
        <div className="flex items-center gap-2 text-[10px] text-[var(--pg-muted)]">
          <span className="inline-flex items-center gap-1">
            <Building2 className="h-3 w-3" aria-hidden="true" />
            {exam.centreCount}
          </span>
          <span className="inline-flex items-center gap-1">
            <CalendarClock className="h-3 w-3" aria-hidden="true" />
            {formatTimestampIso(exam.startTime).slice(5, 16)}
          </span>
        </div>
      </div>
    </button>
  );
}

function LedgerBlock({ ev, last }: { ev: ApiChainEvent; last: boolean }) {
  const tone =
    ev.eventName.includes('Slashed') ||
    ev.eventName.includes('Aborted') ||
    ev.eventName.includes('Breach')
      ? 'text-[var(--pg-red-text)]'
      : ev.eventName.includes('Released') ||
          ev.eventName.includes('Approved') ||
          ev.eventName.includes('Opened')
        ? 'text-[var(--pg-emerald-text)]'
        : 'text-[var(--pg-cyan)]';
  return (
    <li className="relative flex gap-3 pb-3">
      <div className="flex flex-col items-center">
        <span className="pg-mono flex h-8 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] text-[10px] text-[var(--pg-text)]">
          #{ev.blockNumber}
        </span>
        {!last && (
          <span aria-hidden="true" className="mt-1 w-px flex-1 bg-[var(--pg-border-strong)]" />
        )}
      </div>
      <div className="min-w-0 pt-1">
        <div className={cn('text-xs font-semibold', tone)}>
          {ev.contractName}.{ev.eventName}
        </div>
        <div className="pg-mono truncate text-[10px] text-[var(--pg-muted)]">{ev.txHash}</div>
      </div>
    </li>
  );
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
  const custodiansQuery = useQuery({
    queryKey: ['custodians'],
    queryFn: fetchCustodians,
    refetchInterval: 8000,
  });
  const recordsQuery = useQuery({
    queryKey: ['board-records'],
    queryFn: fetchBoardRecords,
    refetchInterval: 6000,
  });
  const shieldQuery = useQuery({
    queryKey: ['v2-bounty-summary'],
    queryFn: bountySummary,
    refetchInterval: 6000,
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

  const modeByExam = React.useMemo(() => {
    const m = new Map<string, string | undefined>();
    for (const r of recordsQuery.data ?? [])
      m.set(r.examId, (r as { releaseMode?: string }).releaseMode);
    return m;
  }, [recordsQuery.data]);

  const healthyCentresCount = (centreHealthQuery.data ?? []).filter((h) => h.ok).length;
  const countdownMeta = getCountdownTarget(activeExam, chainStatus.blockTimestampSec);
  const shield = shieldQuery.data;
  const bonded = shield?.centres.filter((c) => c.bonded).length ?? null;
  const events = eventsQuery.data ?? [];
  const stakedCustodians = (custodiansQuery.data ?? []).filter(
    (c) => BigInt(c.stakeWei || '0') > 0n,
  ).length;

  const kpis = [
    { label: 'Exams on chain', value: String(exams.length), icon: Layers },
    {
      label: 'Centres online',
      value: `${healthyCentresCount}/${SERVICE_URLS.centres.length}`,
      icon: Building2,
    },
    {
      label: 'Custodians staked',
      value: custodiansQuery.data ? `${stakedCustodians}/${custodiansQuery.data.length}` : '—',
      icon: KeyRound,
    },
    { label: 'Leak alerts', value: shield ? String(shield.alerts.length) : '—', icon: Siren },
  ];

  return (
    <div className="space-y-6">
      {/* errors */}
      {!chainStatus.connected && (
        <div
          role="alert"
          data-testid="rpc-error-banner"
          className="flex items-start gap-3 rounded-2xl border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Blockchain RPC Disconnected</p>
            <p className="mt-0.5">
              Cannot reach the chain at {SERVICE_URLS.rpc}. Countdowns and contract actions resume
              when it recovers ({chainStatus.error ?? 'Connection refused'}).
            </p>
          </div>
        </div>
      )}
      {(examsError || eventsQuery.error || centresQuery.error) && (
        <div
          role="alert"
          data-testid="api-error-banner"
          className="flex items-start gap-3 rounded-2xl border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Backend Service Error</p>
            <p className="mt-0.5">
              {(examsError ?? eventsQuery.error ?? centresQuery.error)?.message ??
                'Failed to load indexed telemetry'}
            </p>
          </div>
        </div>
      )}

      <section className="pg-card rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4">
        <div className="mb-3 flex items-center justify-between px-1">
          <div>
            <h2 className="text-base font-semibold text-[var(--pg-text)]">Examination centres</h2>
            <p className="text-xs text-[var(--pg-muted)]">
              Live node health, security deposit and on-chain account of every centre.
            </p>
          </div>
        </div>
        {(centresQuery.data ?? []).length === 0 ? (
          <p className="px-1 py-4 text-xs text-[var(--pg-muted)]">No registered centres found.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {(centresQuery.data ?? []).map((centre) => {
              const health = centreHealthQuery.data?.[centre.centreIndex];
              const up = Boolean(health?.ok);
              const bond = shield?.centres.find((c) => c.centreIndex === centre.centreIndex);
              return (
                <div
                  key={centre.centreIndex}
                  data-testid={`centre-health-${centre.centreIndex}`}
                  className="flex flex-col gap-3 rounded-2xl bg-[var(--pg-surface-elevated)] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="pg-mono text-[10px] text-[var(--pg-muted)]">
                        {centre.code}
                      </div>
                      <div className="truncate text-sm font-semibold text-[var(--pg-text)]">
                        {centre.name}
                      </div>
                      <div className="text-[11px] text-[var(--pg-muted)]">{centre.city}</div>
                    </div>
                    <Badge tone={up ? 'emerald' : 'red'} dot>
                      {up ? `ONLINE (${health?.latencyMs ?? 0}ms)` : 'OFFLINE'}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--pg-muted)]">
                      Deposit{' '}
                      <span className="pg-mono text-[var(--pg-text)]">
                        {bond ? formatWeiEth(bond.bondWei) : '—'}
                      </span>
                    </span>
                    <Link
                      to="/centre/opening"
                      className="font-medium text-[var(--pg-cyan)] hover:underline"
                    >
                      Centre Command
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="space-y-5 xl:col-span-8">
          {/* hero */}
          <section className="flex flex-col gap-4">
            <div className="max-w-2xl space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={activeExam ? 'emerald' : 'neutral'} dot>
                  {activeExam
                    ? `Exam #${activeExam.examId} · ${activeExam.state}`
                    : 'No Active Exam'}
                </Badge>
                <Badge tone="violet">Role: {ROLE_LABELS[role]}</Badge>
              </div>
              <h1 className="text-3xl font-semibold tracking-tight text-[var(--pg-text)] sm:text-4xl">
                Exam Board <span className="pg-holo-text">HQ</span>
              </h1>
              <p className="text-sm leading-relaxed text-[var(--pg-muted)]">
                Every paper is sealed to five independent custodians and a public time key, opened
                only by an on-site committee, and every step is written to the chain. Live data from
                the chain, the indexer and every node.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 whitespace-nowrap">
              <Link
                to="/exams/setup"
                className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--pg-primary)] px-5 text-sm font-semibold text-[var(--pg-primary-fg)] hover:brightness-110"
              >
                <Plus className="h-4 w-4" aria-hidden="true" /> Seal a new exam
              </Link>
              <Link
                to="/public/status"
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] px-5 text-sm font-medium text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)]"
              >
                Public view <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </section>

          {/* KPIs */}
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {kpis.map((k) => (
              <div
                key={k.label}
                className="pg-card rounded-2xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--pg-muted)]">{k.label}</span>
                  <k.icon className="h-4 w-4 text-[var(--pg-muted)]" aria-hidden="true" />
                </div>
                <div className="mt-2 text-2xl font-semibold tracking-tight text-[var(--pg-text)]">
                  {k.value}
                </div>
              </div>
            ))}
          </section>
        </div>
        <div className="xl:col-span-4">
          <div className="pg-holo relative overflow-hidden rounded-3xl p-5 text-[#0d1117] shadow-lg">
            <div
              aria-hidden="true"
              className="absolute -right-8 -top-8 h-32 w-32 rounded-full bg-white/40 blur-2xl"
            />
            <div className="relative space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Integrity Shield
              </div>
              <div className="text-2xl font-semibold leading-tight">
                {activeExam ? `Exam #${activeExam.examId}` : 'No active exam'}
              </div>
              <div className="text-xs font-medium">
                {activeExam
                  ? `${activeExam.state} · quorum ${Math.min(activeExam.approvalCount, 3)}/3`
                  : 'Seal an exam to begin'}
              </div>
              {activeExam && (
                <div className="rounded-2xl bg-white/55 p-2.5 backdrop-blur">
                  <Countdown
                    label={countdownMeta.label}
                    targetTimestampMs={countdownMeta.targetMs}
                    nowMs={
                      chainStatus.blockTimestampSec !== null
                        ? chainStatus.blockTimestampSec * 1000
                        : undefined
                    }
                    data-testid="mission-countdown"
                  />
                </div>
              )}
              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-white/55 p-2">
                  <dt className="font-medium">Bounty pool</dt>
                  <dd className="pg-mono text-sm font-semibold">
                    {shield ? formatWeiEth(shield.bountyPoolWei) : '—'}
                  </dd>
                </div>
                <div className="rounded-xl bg-white/55 p-2">
                  <dt className="font-medium">Centres bonded</dt>
                  <dd className="pg-mono text-sm font-semibold">
                    {bonded !== null ? `${bonded}/${shield!.centres.length}` : '—'}
                  </dd>
                </div>
              </dl>
              <Link
                to="/leaks/board"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#0d1117] px-4 text-xs font-semibold text-white"
              >
                Open bounty board <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="pg-card min-w-0 rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
            <div>
              <h2 className="text-base font-semibold text-[var(--pg-text)]">Exam pipeline</h2>
              <p className="text-xs text-[var(--pg-muted)]">
                Each card is an exam; each column is an on-chain state.
              </p>
            </div>
            <span className="pg-mono text-[11px] text-[var(--pg-muted)]">
              {examsLoading ? 'syncing…' : `${exams.length} exam${exams.length === 1 ? '' : 's'}`}
            </span>
          </div>
          {exams.length === 0 && !examsLoading ? (
            <div className="rounded-2xl border border-dashed border-[var(--pg-border-strong)] p-10 text-center">
              <div className="text-sm font-semibold text-[var(--pg-text)]">
                No exams anchored on chain yet
              </div>
              <p className="mt-1 text-xs text-[var(--pg-muted)]">
                Seal the first paper in the Exam Wizard — it appears here the moment its roots land
                on-chain.
              </p>
            </div>
          ) : (
            <div className="-mx-1 overflow-x-auto pb-1">
              <div className="grid auto-cols-[minmax(168px,1fr)] grid-flow-col gap-3 px-1">
                {PIPELINE.map((col) => {
                  const list = exams.filter((e) => col.states.includes(e.state));
                  return (
                    <div
                      key={col.id}
                      className="min-h-[220px] rounded-2xl bg-[var(--pg-surface-elevated)] p-2.5"
                    >
                      <div className="mb-2 flex items-center justify-between px-1">
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--pg-text)]">
                          <span
                            aria-hidden="true"
                            className={cn('h-2 w-2 rounded-full', col.dot)}
                          />
                          {col.label}
                        </span>
                        <span className="pg-mono text-[10px] text-[var(--pg-muted)]">
                          {list.length}
                        </span>
                      </div>
                      <div className="space-y-2">
                        {list.map((ex) => (
                          <ExamCard
                            key={ex.examId}
                            exam={ex}
                            mode={modeByExam.get(ex.examId)}
                            active={activeExam?.examId === ex.examId}
                            onSelect={() => onSelectExam(ex.examId)}
                          />
                        ))}
                        {list.length === 0 && (
                          <div className="rounded-xl border border-dashed border-[var(--pg-border)] px-2 py-4 text-center text-[11px] text-[var(--pg-muted)]">
                            —
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="xl:col-span-4">
          <NextStepGuidePanel
            exam={activeExam}
            chainTimestampSec={chainStatus.blockTimestampSec}
            healthyCentresCount={healthyCentresCount}
          />
        </div>
        <div className="pg-card rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4 xl:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--pg-text)]">
              <Link2 className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" /> Chain ledger
            </h2>
            <Link
              to="/explorer"
              className="text-[11px] font-medium text-[var(--pg-cyan)] hover:underline"
            >
              Explorer
            </Link>
          </div>
          {events.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--pg-muted)]">
              No chain events indexed yet.
            </p>
          ) : (
            <ol className="max-h-80 overflow-y-auto pr-1">
              {events.slice(0, 12).map((ev, i, arr) => (
                <LedgerBlock key={ev.id} ev={ev} last={i === arr.length - 1} />
              ))}
            </ol>
          )}
        </div>
        <div className="pg-card rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4 xl:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--pg-text)]">Custodians</h2>
            <Link
              to="/v2/ceremony"
              className="text-[11px] font-medium text-[var(--pg-cyan)] hover:underline"
            >
              Key ceremony
            </Link>
          </div>
          <ul className="space-y-2">
            {(custodiansQuery.data ?? []).map((c, i) => (
              <li key={c.address} className="flex items-center gap-2.5">
                <span className="pg-holo flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-[#0d1117]">
                  C{i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-[var(--pg-text)]">
                    {c.label || `Custodian ${i + 1}`}
                  </div>
                  <div className="pg-mono truncate text-[10px] text-[var(--pg-muted)]">
                    {c.address}
                  </div>
                </div>
                <span className="pg-mono text-[10px] text-[var(--pg-muted)]">
                  {formatWeiEth(c.stakeWei)}
                </span>
              </li>
            ))}
            {(custodiansQuery.data ?? []).length === 0 && (
              <li className="text-xs text-[var(--pg-muted)]">No custodians indexed yet.</li>
            )}
          </ul>
        </div>
      </section>
    </div>
  );
}
