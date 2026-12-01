import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  Send,
  ShieldAlert,
  Unlock,
} from 'lucide-react';
import { PROTOCOL_CONSTANTS } from '@paperguard/shared';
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
  HoldToConfirmButton,
  StatTile,
  type ChainStatus,
  useToast,
} from '@paperguard/ui';
import {
  fetchCentres,
  fetchCustodianStatus,
  invokeCustodianAction,
  lockCustodianConsole,
  unlockCustodianWithSiwe,
  type ApiExamRecord,
} from '../lib/api.js';
import { formatWeiEth } from '../lib/config.js';

export interface CustodianConsolePageProps {
  chainStatus: ChainStatus;
  activeExam: ApiExamRecord | null;
  activeCustodian: number;
  onActiveCustodianChange: (custodianNumber: number) => void;
  custodianTokens: Record<number, { nodeToken: string; apiToken: string }>;
  onCustodianSessionChange: (
    custodianNumber: number,
    session: { nodeToken: string; apiToken: string } | null,
  ) => void;
}

export function CustodianConsolePage({
  chainStatus,
  activeExam,
  activeCustodian,
  onActiveCustodianChange,
  custodianTokens,
  onCustodianSessionChange,
}: CustodianConsolePageProps) {
  const { pushToast } = useToast();
  const queryClient = useQueryClient();
  const [passphrase, setPassphrase] = React.useState('');
  const [unlockBusy, setUnlockBusy] = React.useState(false);
  const [unlockError, setUnlockError] = React.useState<string | null>(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const session = custodianTokens[activeCustodian] ?? null;

  const statusQuery = useQuery({
    queryKey: ['custodian-status', activeCustodian, activeExam?.examId, session?.nodeToken],
    queryFn: () => fetchCustodianStatus(activeCustodian, activeExam?.examId, session?.nodeToken),
    refetchInterval: 3000,
  });

  const centresQuery = useQuery({
    queryKey: ['centres'],
    queryFn: fetchCentres,
  });

  const handleUnlock = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const auth = await unlockCustodianWithSiwe(activeCustodian, passphrase);
      onCustodianSessionChange(activeCustodian, {
        nodeToken: auth.nodeToken,
        apiToken: auth.apiToken,
      });
      setPassphrase('');
      await statusQuery.refetch();
      pushToast({
        title: `Custodian ${activeCustodian} unlocked`,
        description: `Scrypt keystore verified and SIWE authenticated (${auth.address.slice(0, 10)}…)`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unlock failed';
      setUnlockError(msg);
      pushToast({ title: 'Keystore unlock rejected', description: msg, tone: 'error' });
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleLock = async () => {
    await lockCustodianConsole(activeCustodian, session?.nodeToken);
    onCustodianSessionChange(activeCustodian, null);
    await statusQuery.refetch();
    pushToast({
      title: `Custodian ${activeCustodian} locked`,
      description: 'Cleared console authorization token.',
      tone: 'info',
    });
  };

  const runAction = async (
    action: 'approve-and-deliver' | 'deliver' | 'abort-vote',
    successTitle: string,
  ) => {
    if (!activeExam || !session) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await invokeCustodianAction<{
        approvedTxHash?: string;
        txHash?: string;
        deliveryTxHashes?: string[];
        txHashes?: string[];
        state?: number;
        deliveredCentres?: number;
        abortVoteCount?: number;
      }>(activeCustodian, activeExam.examId, action, session.nodeToken);
      await queryClient.invalidateQueries();
      pushToast({
        title: successTitle,
        description: res.txHash
          ? `Confirmed tx ${res.txHash.slice(0, 12)}…`
          : res.approvedTxHash
            ? `Confirmed tx ${res.approvedTxHash.slice(0, 12)}…`
            : `Updated state=${res.state ?? 'ok'}`,
        tone: action === 'abort-vote' ? 'warning' : 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      pushToast({ title: 'On-chain transaction reverted', description: msg, tone: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const st = statusQuery.data;
  const ex = st?.examStatus ?? null;
  const isUnlocked = Boolean(session && st?.unlocked);
  const nowSec = chainStatus.blockTimestampSec ?? 0;
  const nowMsFromChain =
    chainStatus.blockTimestampSec !== null ? chainStatus.blockTimestampSec * 1000 : undefined;

  const windowCountdown = React.useMemo(() => {
    if (!activeExam) return { label: 'No exam selected', targetMs: 0 };
    if (nowSec < activeExam.releaseWindowStart) {
      return { label: 'Release Window Opens In', targetMs: activeExam.releaseWindowStart * 1000 };
    }
    return { label: 'Release Window Closes In', targetMs: activeExam.releaseWindowEnd * 1000 };
  }, [activeExam, nowSec]);

  const centreNames = React.useMemo(() => {
    const map = new Map<number, string>();
    for (const c of centresQuery.data ?? []) {
      map.set(c.centreIndex, `${c.code} · ${c.name}`);
    }
    return map;
  }, [centresQuery.data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[var(--pg-text)]">
            Custodian Console · Independent Node Custody (1–5)
          </h1>
          <p className="text-xs text-[var(--pg-muted)]">
            Each custodian unlocks its own disk scrypt keystore, signs SIWE, and submits on-chain
            approvals &amp; X25519 share deliveries.
          </p>
        </div>

        {/* Custodian 1-5 Switcher */}
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Custodian selector">
          {[1, 2, 3, 4, 5].map((num) => (
            <button
              key={num}
              type="button"
              role="tab"
              aria-selected={activeCustodian === num}
              data-testid={`select-custodian-${num}`}
              onClick={() => {
                setActionError(null);
                setUnlockError(null);
                onActiveCustodianChange(num);
              }}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                activeCustodian === num
                  ? 'border-[var(--pg-emerald)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                  : 'border-[var(--pg-border)] bg-[var(--pg-surface)] text-[var(--pg-muted)] hover:text-[var(--pg-text)]'
              }`}
            >
              Custodian {num}
              {custodianTokens[num] ? ' · Unlocked' : ''}
            </button>
          ))}
        </div>
      </div>

      {/* RPC / Node / Tx Revert Errors */}
      {(!chainStatus.connected || statusQuery.error) && (
        <div
          role="alert"
          data-testid="custodian-error-banner"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Custodian Node / RPC Error</p>
            <p className="mt-0.5">
              {statusQuery.error instanceof Error
                ? statusQuery.error.message
                : 'Hardhat RPC is disconnected.'}
            </p>
          </div>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="custodian-revert-alert"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Contract Transaction Reverted</p>
            <p className="mt-0.5 pg-mono">{actionError}</p>
          </div>
        </div>
      )}

      {/* Keystore Unlock + Window Countdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Custodian {activeCustodian} Keystore &amp; SIWE Session</CardTitle>
              <Badge tone={isUnlocked ? 'emerald' : 'amber'} dot>
                {isUnlocked ? 'UNLOCKED' : 'LOCKED'}
              </Badge>
            </div>
            <CardDescription>
              Passphrase decrypts this node&apos;s scrypt keystore on demand; decrypted keys are
              zeroised immediately after signing.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {st && (
              <div className="flex flex-wrap gap-2">
                <CodeHash value={st.address} label="EVM" />
                <CodeHash value={st.x25519PublicKeyHex} label="X25519" />
              </div>
            )}

            {isUnlocked ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] p-3 text-xs text-[var(--pg-emerald-text)]">
                <span className="inline-flex items-center gap-2 font-medium">
                  <Unlock className="h-4 w-4" aria-hidden="true" />
                  Custodian {activeCustodian} authenticated via scrypt + SIWE
                </span>
                <Button variant="outline" size="sm" onClick={() => void handleLock()}>
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Lock Session</span>
                </Button>
              </div>
            ) : (
              <form onSubmit={(e) => void handleUnlock(e)} className="space-y-3">
                <div>
                  <label
                    htmlFor="custodian-passphrase"
                    className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                  >
                    Custodian {activeCustodian} Keystore Passphrase
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="custodian-passphrase"
                      type="password"
                      required
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="Enter custodian keystore passphrase..."
                      data-testid="custodian-passphrase-input"
                      className="h-9 flex-1 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)]"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      loading={unlockBusy}
                      data-testid="custodian-unlock-btn"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Unlock &amp; Sign In</span>
                    </Button>
                  </div>
                </div>
                {unlockError && (
                  <p role="alert" className="text-xs text-[var(--pg-red-text)]">
                    {unlockError}
                  </p>
                )}
              </form>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Release Window &amp; Custody Actions</CardTitle>
            <CardDescription>
              {activeExam
                ? `Active exam #${activeExam.examId} (${activeExam.state})`
                : 'Deploy an exam first to trigger release approvals.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {activeExam ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <Countdown
                    label={windowCountdown.label}
                    targetTimestampMs={windowCountdown.targetMs}
                    nowMs={nowMsFromChain}
                  />
                  <div className="space-y-1 text-xs">
                    <div>
                      Approvals:{' '}
                      <span className="pg-mono font-semibold text-[var(--pg-text)]">
                        {ex?.approvalCount ?? activeExam.approvalCount} /{' '}
                        {PROTOCOL_CONSTANTS.RELEASE_THRESHOLD}
                      </span>
                    </div>
                    <div>
                      Abort Votes:{' '}
                      <span className="pg-mono font-semibold text-[var(--pg-text)]">
                        {ex?.abortVoteCount ?? activeExam.abortVoteCount} /{' '}
                        {PROTOCOL_CONSTANTS.ABORT_THRESHOLD}
                      </span>
                    </div>
                    <div>
                      My Vote:{' '}
                      <Badge tone={ex?.hasApproved ? 'emerald' : 'neutral'}>
                        {ex?.hasApproved ? 'APPROVED' : 'NOT APPROVED'}
                      </Badge>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--pg-border)]">
                  <HoldToConfirmButton
                    label="Approve & send my key piece"
                    holdingLabel="Signing approval…"
                    holdDurationMs={700}
                    disabled={!isUnlocked || actionBusy || !chainStatus.connected}
                    onConfirm={() =>
                      void runAction('approve-and-deliver', 'Release approval submitted')
                    }
                  />

                  {ex?.hasApproved && ex.state === 3 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={actionBusy}
                      disabled={!isUnlocked || !chainStatus.connected}
                      data-testid="custodian-deliver-btn"
                      onClick={() =>
                        void runAction('deliver', 'Encrypted shares delivered to centres')
                      }
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Deliver Key Pieces to Centres</span>
                    </Button>
                  )}

                  <HoldToConfirmButton
                    label="Cast Emergency Abort Vote"
                    holdingLabel="Confirming abort…"
                    variant="danger"
                    holdDurationMs={900}
                    disabled={!isUnlocked || actionBusy || Boolean(ex?.hasVotedAbort)}
                    onConfirm={() => void runAction('abort-vote', 'Emergency abort vote cast')}
                  />
                </div>
              </>
            ) : (
              <EmptyState
                title="No active exam selected"
                description="Create and lock an exam in the Board Wizard to perform custodian approvals."
              />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Stake/Slash Panel + Per-Centre Delivery Progress */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-4">
          <StatTile
            label="Custodian Stake"
            value={formatWeiEth(st?.stakeWei)}
            hint={st?.eligible ? 'Eligible for quorum & rewards' : 'Below minimum stake / inactive'}
            badge={{
              text: st?.eligible ? 'STAKED' : 'INELIGIBLE',
              tone: st?.eligible ? 'emerald' : 'red',
            }}
          />
          <StatTile
            label="Cumulative Slashed"
            value={formatWeiEth(st?.totalSlashedWei)}
            hint={
              ex?.slashedForExam
                ? 'Slashed for non-delivery on this exam'
                : 'No slashing recorded for this exam'
            }
            badge={{
              text: ex?.slashedForExam ? 'SLASHED' : 'CLEAN',
              tone: ex?.slashedForExam ? 'red' : 'emerald',
            }}
          />
        </div>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Delivery Progress per Centre</CardTitle>
            <CardDescription>
              Live on-chain `ExamRelease.deliveryHashes` anchored by Custodian {activeCustodian} per
              target centre.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!ex ? (
              <EmptyState
                title="Awaiting exam delivery tracking"
                description="Select a deployed exam to inspect per-centre delivery hashes."
              />
            ) : (
              <div className="space-y-2.5">
                {ex.deliveries.map((d) => (
                  <div
                    key={d.centreIndex}
                    data-testid={`custodian-delivery-centre-${d.centreIndex}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3"
                  >
                    <div className="text-xs font-medium text-[var(--pg-text)]">
                      {centreNames.get(d.centreIndex) ?? `Centre ${d.centreIndex + 1}`}
                    </div>
                    <div className="flex items-center gap-2">
                      {d.delivered ? (
                        <>
                          <CodeHash value={d.deliveryHash} label="Delivery" />
                          <Badge tone="emerald">
                            <CheckCircle2 className="h-3 w-3 mr-1" aria-hidden="true" />
                            Delivered
                          </Badge>
                        </>
                      ) : (
                        <Badge tone="neutral">Pending</Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Transaction Log */}
      <Card>
        <CardHeader>
          <CardTitle>Custodian {activeCustodian} Transaction Log</CardTitle>
          <CardDescription>
            Every confirmed or reverted contract call recorded in this custodian node&apos;s
            isolated storage.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(st?.txLog ?? []).length === 0 ? (
            <EmptyState
              title="No transactions recorded on this node yet"
              description="Unlock keystore and submit an approval, share delivery, or abort vote."
            />
          ) : (
            <DataTable
              data={st?.txLog ?? []}
              getRowKey={(r) => r.id}
              columns={[
                {
                  key: 'action',
                  header: 'Action',
                  render: (r) => <span className="pg-mono text-xs">{r.action}</span>,
                },
                {
                  key: 'status',
                  header: 'Result',
                  render: (r) => (
                    <Badge tone={r.status === 'confirmed' ? 'emerald' : 'red'}>{r.status}</Badge>
                  ),
                },
                {
                  key: 'detail',
                  header: 'Detail / Revert',
                  render: (r) => <span className="text-xs text-[var(--pg-text)]">{r.detail}</span>,
                },
                {
                  key: 'txHash',
                  header: 'TX Hash',
                  render: (r) => (r.txHash ? <CodeHash value={r.txHash} /> : '—'),
                },
              ]}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
