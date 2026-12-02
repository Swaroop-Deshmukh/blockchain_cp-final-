import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Gavel, Scale, Search } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatTile,
} from '@paperguard/ui';
import { formatTimestampIso, formatWeiEth } from '../lib/config.js';
import {
  bountyReports,
  bountySummary,
  finalizeReport,
  signWithKeyFile,
  submitAttestation,
  submitRejection,
  submitRuling,
  traceDraft,
  traceReport,
  type ReportView,
  type TraceDraft,
} from '../lib/v2.js';

/**
 * Leak Bounty Board: public list of leak reports, the published penalty/reward schedule, centre
 * deposits and live alerts. Auditors and Grievance Committee members sign here with their OWN
 * encrypted key files — nothing is signed by a server.
 */

const PHASE_LABEL: Record<string, string> = {
  PreRelease: 'Before release time → breach alert (no centre could open it)',
  PreStart: 'Release → exam start → centre staff responsible (full deposit)',
  DuringExam: 'During exam → seat at that centre (partial)',
  None: '—',
};
const STATE_TONE: Record<string, 'neutral' | 'emerald' | 'amber' | 'red' | 'violet'> = {
  Committed: 'neutral',
  Revealed: 'amber',
  Attested: 'violet',
  Challenged: 'amber',
  Finalized: 'emerald',
  Rejected: 'red',
  Duplicate: 'neutral',
};
const inputCls =
  'h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2 text-xs text-[var(--pg-text)]';

function SignerBox(props: {
  label: string;
  onSign: (keyFileJson: string, password: string) => Promise<void>;
  busy: boolean;
}) {
  const [file, setFile] = React.useState<string | null>(null);
  const [pw, setPw] = React.useState('');
  return (
    <div className="space-y-1 rounded-md border border-[var(--pg-border)] p-2">
      <div className="text-[11px] text-[var(--pg-muted)]">{props.label}</div>
      <input
        aria-label={`${props.label} key file`}
        type="file"
        accept="application/json"
        className="text-[10px]"
        onChange={async (e) => setFile((await e.target.files?.[0]?.text()) ?? null)}
      />
      <input
        aria-label={`${props.label} password`}
        type="password"
        placeholder="Key file password"
        className={inputCls}
        value={pw}
        onChange={(e) => setPw(e.target.value)}
      />
      <Button
        size="sm"
        disabled={!file || !pw}
        loading={props.busy}
        onClick={() => void props.onSign(file!, pw)}
      >
        Sign
      </Button>
    </div>
  );
}

export function LeakBountyBoardPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<TraceDraft | null>(null);
  const [auditSigs, setAuditSigs] = React.useState<Record<string, string>>({});
  const [rejectSigs, setRejectSigs] = React.useState<Record<string, string>>({});
  const [rulingSigs, setRulingSigs] = React.useState<{
    upheld: boolean;
    sigs: Record<string, string>;
  }>({ upheld: true, sigs: {} });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const summaryQuery = useQuery({
    queryKey: ['v2-bounty-summary'],
    queryFn: bountySummary,
    refetchInterval: 5000,
  });
  const reportsQuery = useQuery({
    queryKey: ['v2-bounty-reports'],
    queryFn: bountyReports,
    refetchInterval: 5000,
  });
  const summary = summaryQuery.data;
  const reports = reportsQuery.data?.reports ?? [];
  const report: ReportView | undefined = reports.find((r) => r.reportId === selected);

  React.useEffect(() => {
    setDraft(null);
    setAuditSigs({});
    setRejectSigs({});
    setRulingSigs({ upheld: true, sigs: {} });
    if (selected)
      void traceDraft(selected)
        .then(setDraft)
        .catch(() => undefined);
  }, [selected]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['v2-bounty-reports'] });
      await qc.invalidateQueries({ queryKey: ['v2-bounty-summary'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const domain = summary
    ? {
        name: 'PaperGuardLeakBounty',
        version: '1',
        chainId: summary.chainId,
        verifyingContract: summary.leakBounty,
      }
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Leak Bounty Board
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-[var(--pg-muted)]">
            Every report&apos;s on-chain timestamp decides who could have leaked it. A traced leak
            slashes the responsible centre&apos;s security deposit; the reporter&apos;s reward is
            always smaller than the penalty, so leaking and then reporting never pays.
          </p>
        </div>
        <Badge tone="violet">2-of-3 auditors · 2-of-3 grievance committee</Badge>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-[var(--pg-border)] p-3 text-xs text-[var(--pg-red-text)]"
        >
          {error}
        </div>
      )}

      {(summary?.alerts.length ?? 0) > 0 && (
        <Card>
          <CardContent className="space-y-1 pt-5">
            {summary!.alerts.map((a) => (
              <div
                key={`${a.kind}-${a.reportId}`}
                className="flex items-center gap-2 text-xs text-[var(--pg-red-text)]"
              >
                <AlertTriangle className="h-4 w-4" />
                {a.kind === 'BreachAlert'
                  ? `BREACH ALERT · exam ${a.examId}: Centre ${a.centreIndex + 1}'s copy leaked BEFORE release time — investigate sealing room / custodians; consider emergency abort (report #${a.reportId})`
                  : `ABORT RECOMMENDED · exam ${a.examId}: leak from Centre ${a.centreIndex + 1} before the exam started (report #${a.reportId})`}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {summary && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <StatTile label="Bounty pool" value={formatWeiEth(summary.bountyPoolWei)} />
          <StatTile label="Centre deposit" value={formatWeiEth(summary.params.centreBondWei)} />
          <StatTile
            label="Reward · before release"
            value={formatWeiEth(summary.params.rewardPreReleaseWei)}
          />
          <StatTile
            label="Reward · before start"
            value={formatWeiEth(summary.params.rewardPreStartWei)}
          />
          <StatTile
            label="Slash / reward · during exam"
            value={`${formatWeiEth(summary.params.slashDuringExamWei)} / ${formatWeiEth(summary.params.rewardDuringExamWei)}`}
          />
          <StatTile
            label="Challenge window"
            value={`${Math.round(summary.params.challengeWindowSeconds / 3600)} h`}
          />
          {summary.centres.map((c) => (
            <StatTile
              key={c.centreIndex}
              label={`Centre ${c.centreIndex + 1} deposit`}
              value={formatWeiEth(c.bondWei)}
              hint={
                c.pendingReports > 0
                  ? `${c.pendingReports} report(s) pending`
                  : c.bonded
                    ? 'bonded'
                    : 'NOT bonded'
              }
            />
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-1">
          <CardHeader>
            <CardTitle className="text-sm">Reports</CardTitle>
            <CardDescription>Newest first. Leak text is never public.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {reports.length === 0 && (
              <div className="text-xs text-[var(--pg-muted)]">No reports yet.</div>
            )}
            {reports.map((r) => (
              <button
                key={r.reportId}
                type="button"
                onClick={() => setSelected(r.reportId)}
                className={`w-full rounded-md border p-2 text-left text-xs ${selected === r.reportId ? 'border-[var(--pg-emerald)]' : 'border-[var(--pg-border)]'}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--pg-text)]">
                    #{r.reportId} · exam {r.examId}
                  </span>
                  <Badge tone={STATE_TONE[r.state] ?? 'neutral'}>{r.state}</Badge>
                </div>
                <div className="mt-1 text-[11px] text-[var(--pg-muted)]">
                  committed {formatTimestampIso(r.committedAt)}
                  {r.centreIndex !== null ? ` · Centre ${r.centreIndex + 1}` : ''}
                </div>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm">
              {report ? `Report #${report.reportId}` : 'Select a report'}
            </CardTitle>
            {report && (
              <CardDescription>{PHASE_LABEL[report.phase] ?? report.phase}</CardDescription>
            )}
          </CardHeader>
          {report && domain && (
            <CardContent className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>State: {report.state}</div>
                <div>
                  Reward: {formatWeiEth(report.rewardWei)}
                  {report.rewardClaimed ? ' (claimed)' : ''}
                </div>
                <div>
                  Challenge deadline:{' '}
                  {report.challengeDeadline ? formatTimestampIso(report.challengeDeadline) : '—'}
                </div>
                <div>Score: {(report.scoreMilli / 1000).toFixed(3)}</div>
              </div>

              {report.state === 'Revealed' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 font-semibold text-[var(--pg-text)]">
                    <Search className="h-4 w-4" /> Auditors
                  </div>
                  <Button
                    loading={busy === 'trace'}
                    onClick={() =>
                      run('trace', async () => setDraft(await traceReport(report.reportId)))
                    }
                  >
                    Run forensic trace
                  </Button>
                  {draft?.topSuspect && (
                    <div className="rounded-md border border-[var(--pg-border)] p-2">
                      Top suspect: {draft.topSuspect.centreId} (Centre{' '}
                      {draft.topSuspect.centreIndex + 1}) · score{' '}
                      {draft.topSuspect.score.toFixed(3)} ·{' '}
                      {draft.attribution === 'seat'
                        ? `seat ${draft.accusedSeatId}`
                        : 'centre-level (no seat mark survived)'}
                    </div>
                  )}
                  {draft?.typedData && (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                      {[1, 2, 3].map((n) => (
                        <SignerBox
                          key={n}
                          label={`Auditor ${n} — attest`}
                          busy={busy === `sign-a${n}`}
                          onSign={(f, pw) =>
                            run(`sign-a${n}`, async () => {
                              const { address, signature } = await signWithKeyFile(
                                f,
                                pw,
                                draft.typedData!.domain,
                                draft.typedData!.types,
                                draft.typedData!.message,
                              );
                              setAuditSigs((s) => ({ ...s, [address]: signature }));
                            })
                          }
                        />
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      disabled={Object.keys(auditSigs).length < 2}
                      loading={busy === 'attest'}
                      onClick={() =>
                        run('attest', () =>
                          submitAttestation(report.reportId, Object.values(auditSigs)),
                        )
                      }
                    >
                      Submit attestation ({Object.keys(auditSigs).length}/2)
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    {[1, 2, 3].map((n) => (
                      <SignerBox
                        key={n}
                        label={`Auditor ${n} — reject as fake`}
                        busy={busy === `sign-r${n}`}
                        onSign={(f, pw) =>
                          run(`sign-r${n}`, async () => {
                            const { address, signature } = await signWithKeyFile(
                              f,
                              pw,
                              domain,
                              {
                                Rejection: [
                                  { name: 'reportId', type: 'uint256' },
                                  { name: 'fake', type: 'bool' },
                                ],
                              },
                              { reportId: BigInt(report.reportId), fake: true },
                            );
                            setRejectSigs((s) => ({ ...s, [address]: signature }));
                          })
                        }
                      />
                    ))}
                  </div>
                  <Button
                    variant="danger"
                    disabled={Object.keys(rejectSigs).length < 2}
                    loading={busy === 'reject'}
                    onClick={() =>
                      run('reject', () =>
                        submitRejection(report.reportId, true, Object.values(rejectSigs)),
                      )
                    }
                  >
                    Reject report ({Object.keys(rejectSigs).length}/2)
                  </Button>
                </div>
              )}

              {report.state === 'Challenged' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 font-semibold text-[var(--pg-text)]">
                    <Scale className="h-4 w-4" /> Grievance Committee ruling
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant={rulingSigs.upheld ? 'primary' : 'outline'}
                      size="sm"
                      onClick={() => setRulingSigs({ upheld: true, sigs: {} })}
                    >
                      Uphold accusation
                    </Button>
                    <Button
                      variant={!rulingSigs.upheld ? 'primary' : 'outline'}
                      size="sm"
                      onClick={() => setRulingSigs({ upheld: false, sigs: {} })}
                    >
                      Overturn
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    {[1, 2, 3].map((n) => (
                      <SignerBox
                        key={n}
                        label={`Member ${n}`}
                        busy={busy === `sign-g${n}`}
                        onSign={(f, pw) =>
                          run(`sign-g${n}`, async () => {
                            const { address, signature } = await signWithKeyFile(
                              f,
                              pw,
                              domain,
                              {
                                Ruling: [
                                  { name: 'reportId', type: 'uint256' },
                                  { name: 'upheld', type: 'bool' },
                                ],
                              },
                              { reportId: BigInt(report.reportId), upheld: rulingSigs.upheld },
                            );
                            setRulingSigs((s) => ({
                              ...s,
                              sigs: { ...s.sigs, [address]: signature },
                            }));
                          })
                        }
                      />
                    ))}
                  </div>
                  <Button
                    variant="primary"
                    disabled={Object.keys(rulingSigs.sigs).length < 2}
                    loading={busy === 'ruling'}
                    onClick={() =>
                      run('ruling', () =>
                        submitRuling(
                          report.reportId,
                          rulingSigs.upheld,
                          Object.values(rulingSigs.sigs),
                        ),
                      )
                    }
                  >
                    <Gavel className="mr-1 h-4 w-4" /> Submit ruling (
                    {Object.keys(rulingSigs.sigs).length}/2)
                  </Button>
                </div>
              )}

              {report.state === 'Attested' && (
                <Button
                  variant="primary"
                  loading={busy === 'finalize'}
                  onClick={() => run('finalize', () => finalizeReport(report.reportId))}
                >
                  Finalize (after challenge window or upheld ruling)
                </Button>
              )}
            </CardContent>
          )}
        </Card>
      </div>
    </div>
  );
}
