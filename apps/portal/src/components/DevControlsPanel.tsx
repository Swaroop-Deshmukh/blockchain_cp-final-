import * as React from 'react';
import { Download, FastForward, FileWarning, RotateCcw, Users, Wrench } from 'lucide-react';
import { ROLE_LABELS, ROLES, type Role } from '@paperguard/shared';
import { Badge, Button, type ChainStatus, useToast } from '@paperguard/ui';
import { useQueryClient } from '@tanstack/react-query';
import { devSkipChainTime } from '../lib/config.js';
import { simulateCentreLeak, type ApiExamRecord, type SimulateLeakResult } from '../lib/api.js';

export interface DevControlsPanelProps {
  chainStatus: ChainStatus;
  role: Role;
  onRoleChange: (role: Role) => void;
  activeCustodian: number;
  onActiveCustodianChange: (custodianNumber: number) => void;
  activeCentre: number;
  onActiveCentreChange: (centreIndex: number) => void;
  activeExam: ApiExamRecord | null;
  onResetLocalState: () => void;
}

export function DevControlsPanel({
  chainStatus,
  role,
  onRoleChange,
  activeCustodian,
  onActiveCustodianChange,
  activeCentre,
  onActiveCentreChange,
  activeExam,
  onResetLocalState,
}: DevControlsPanelProps) {
  const { pushToast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [leakOpen, setLeakOpen] = React.useState(false);
  const [customSeconds, setCustomSeconds] = React.useState('60');
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Dev-only leak generator state (calls centre-node RAM endpoint on chainId 31337)
  const [leakCentre, setLeakCentre] = React.useState<number>(activeCentre);
  const [leakExamId, setLeakExamId] = React.useState<string>(activeExam?.examId ?? '202601');
  const [leakSeatId, setLeakSeatId] = React.useState<string>('');
  const [leakCredential, setLeakCredential] = React.useState<string>('');
  const [stripInvisible, setStripInvisible] = React.useState(false);
  const [retypeLeak, setRetypeLeak] = React.useState(false);
  const [partialEnabled, setPartialEnabled] = React.useState(false);
  const [partialK, setPartialK] = React.useState('5');
  const [leakBusy, setLeakBusy] = React.useState(false);
  const [leakError, setLeakError] = React.useState<string | null>(null);
  const [leakOutput, setLeakOutput] = React.useState<SimulateLeakResult | null>(null);

  React.useEffect(() => {
    if (activeExam?.examId) {
      setLeakExamId(activeExam.examId);
    }
  }, [activeExam?.examId]);

  // Strict guard: Dev Controls exist ONLY on chainId 31337
  if (!chainStatus.connected || chainStatus.chainId !== 31337) {
    return null;
  }

  const handleSkipTime = async (seconds: number) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextTs = await devSkipChainTime(seconds);
      await queryClient.invalidateQueries();
      pushToast({
        title: `Chain time advanced +${seconds}s`,
        description: `Hardhat block timestamp is now ${new Date(nextTs * 1000).toISOString()}`,
        tone: 'warning',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      pushToast({ title: 'RPC skip time failed', description: msg, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleJumpToWindow = async () => {
    if (!activeExam || chainStatus.blockTimestampSec === null) return;
    const delta = activeExam.releaseWindowStart - chainStatus.blockTimestampSec + 5;
    if (delta <= 0) {
      pushToast({
        title: 'Already inside or past release window start',
        description: `Chain time ${chainStatus.blockTimestampSec} >= ${activeExam.releaseWindowStart}`,
        tone: 'info',
      });
      return;
    }
    await handleSkipTime(delta);
  };

  const handleReset = async () => {
    setErrorMsg(null);
    setLeakOutput(null);
    setLeakError(null);
    onResetLocalState();
    await queryClient.invalidateQueries();
    pushToast({
      title: 'Dev portal state reset',
      description: 'Cleared local console tokens and refreshed live RPC/API queries.',
      tone: 'info',
    });
  };

  const handleGenerateLeak = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setLeakBusy(true);
    setLeakError(null);
    try {
      let res: SimulateLeakResult;
      const partialCount = partialEnabled ? Math.max(1, Number(partialK) || 5) : undefined;
      try {
        res = await simulateCentreLeak(leakCentre, leakExamId.trim(), {
          passphrase: leakCredential,
          seatId: leakSeatId.trim() || undefined,
          stripInvisible,
          retype: retypeLeak,
          partialCount,
        });
      } catch {
        res = await simulateCentreLeak(leakCentre, leakExamId.trim(), {
          consoleToken: leakCredential,
          seatId: leakSeatId.trim() || undefined,
          stripInvisible,
          retype: retypeLeak,
          partialCount,
        });
      }
      setLeakOutput(res);
      pushToast({
        title: `Generated leak excerpt from Centre ${leakCentre + 1} RAM`,
        description: `${res.includedQuestions}/${res.totalQuestions} questions (${res.leakedText.length} chars).`,
        tone: 'warning',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLeakError(msg);
      pushToast({ title: 'Leak generator failed', description: msg, tone: 'error' });
    } finally {
      setLeakBusy(false);
    }
  };

  const handleDownloadLeak = () => {
    if (!leakOutput) return;
    const blob = new Blob([leakOutput.leakedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const seatSuffix = leakOutput.seatId ? `-${leakOutput.seatId}` : '';
    a.download = `leak-exam-${leakOutput.examId}-centre-${leakOutput.centreIndex}${seatSuffix}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="dev-controls-bar"
      className="border-t border-[var(--pg-amber-border)] bg-[var(--pg-amber-bg)]/40 px-4 py-2 lg:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="amber">DEV CONTROLS · chainId 31337 ONLY</Badge>
          <span className="pg-mono text-[11px] text-[var(--pg-text)]">
            Chain time:{' '}
            {chainStatus.blockTimestampSec !== null
              ? `${chainStatus.blockTimestampSec}s (${new Date(chainStatus.blockTimestampSec * 1000).toISOString().slice(11, 19)}Z)`
              : '—'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={busy}
            data-testid="dev-skip-60"
            onClick={() => void handleSkipTime(60)}
          >
            <FastForward className="h-3 w-3" aria-hidden="true" />
            <span>Skip +60s</span>
          </Button>
          {activeExam && (
            <Button
              variant="outline"
              size="sm"
              loading={busy}
              data-testid="dev-jump-window"
              onClick={() => void handleJumpToWindow()}
            >
              <FastForward className="h-3 w-3" aria-hidden="true" />
              <span>Jump to Window</span>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            data-testid="dev-reset-btn"
            onClick={() => void handleReset()}
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>Reset</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="dev-simulate-leak-toggle"
            aria-expanded={leakOpen}
            onClick={() => setLeakOpen((v) => !v)}
          >
            <FileWarning className="h-3 w-3" aria-hidden="true" />
            <span>Simulate a leak</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="dev-controls-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Wrench className="h-3 w-3" aria-hidden="true" />
            <span>{open ? 'Hide Dev Tools' : 'More Dev Tools'}</span>
          </Button>
        </div>
      </div>

      {leakOpen && (
        <form
          onSubmit={(e) => void handleGenerateLeak(e)}
          data-testid="dev-simulate-leak-panel"
          className="mt-3 space-y-3 rounded-lg border border-[var(--pg-amber-border)] bg-[var(--pg-surface)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[var(--pg-text)]">
                Dev Leak Generator (Real In-Memory Variant · chainId 31337)
              </div>
              <div className="text-[11px] text-[var(--pg-muted)]">
                Extracts the live assembled exam variant from Centre Node RAM with optional attack
                transforms so you can test Forensics Lab immediately.
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div>
              <label
                htmlFor="dev-leak-exam"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Exam ID
              </label>
              <input
                id="dev-leak-exam"
                type="text"
                required
                value={leakExamId}
                onChange={(e) => setLeakExamId(e.target.value.replace(/[^\d]/g, ''))}
                className="pg-mono h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 text-xs text-[var(--pg-text)]"
              />
            </div>

            <div>
              <label
                htmlFor="dev-leak-centre"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Target Centre Node
              </label>
              <select
                id="dev-leak-centre"
                value={leakCentre}
                onChange={(e) => setLeakCentre(Number(e.target.value))}
                className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 text-xs text-[var(--pg-text)]"
              >
                <option value={0}>Centre 1 (CTR-NORTH-01 · idx 0)</option>
                <option value={1}>Centre 2 (CTR-WEST-02 · idx 1)</option>
                <option value={2}>Centre 3 (CTR-SOUTH-03 · idx 2)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="dev-leak-seat"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Seat ID (optional)
              </label>
              <input
                id="dev-leak-seat"
                type="text"
                placeholder="e.g. SEAT-001"
                value={leakSeatId}
                onChange={(e) => setLeakSeatId(e.target.value)}
                className="pg-mono h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 text-xs text-[var(--pg-text)]"
              />
            </div>

            <div>
              <label
                htmlFor="dev-leak-pass"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Centre Passphrase / Token
              </label>
              <input
                id="dev-leak-pass"
                type="password"
                required
                placeholder="Centre keystore passphrase"
                value={leakCredential}
                onChange={(e) => setLeakCredential(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 text-xs text-[var(--pg-text)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--pg-text)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={stripInvisible}
                onChange={(e) => setStripInvisible(e.target.checked)}
                data-testid="dev-leak-strip-zw"
              />
              <span>Strip invisible characters</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={retypeLeak}
                onChange={(e) => setRetypeLeak(e.target.checked)}
                data-testid="dev-leak-retype"
              />
              <span>Retype (normalise spacing)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={partialEnabled}
                onChange={(e) => setPartialEnabled(e.target.checked)}
                data-testid="dev-leak-partial"
              />
              <span>Partial K questions:</span>
            </label>
            {partialEnabled && (
              <input
                type="number"
                min={1}
                value={partialK}
                onChange={(e) => setPartialK(e.target.value)}
                data-testid="dev-leak-partial-k"
                className="pg-mono h-7 w-16 rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2 text-xs"
              />
            )}

            <Button
              type="submit"
              size="sm"
              variant="secondary"
              loading={leakBusy}
              data-testid="dev-generate-leak-btn"
            >
              Generate Leak From Real Variant
            </Button>

            {leakOutput && (
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={handleDownloadLeak}
                data-testid="dev-download-leak-btn"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                <span>
                  Download Leak (.txt · {leakOutput.includedQuestions}/{leakOutput.totalQuestions}{' '}
                  Qs)
                </span>
              </Button>
            )}
          </div>

          {leakError && (
            <p role="alert" className="text-xs text-[var(--pg-red-text)]">
              {leakError}
            </p>
          )}

          {leakOutput && (
            <textarea
              readOnly
              rows={4}
              value={leakOutput.leakedText}
              data-testid="dev-leak-preview"
              className="pg-mono w-full rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] p-2 text-[11px] text-[var(--pg-text)]"
            />
          )}
        </form>
      )}

      {open && (
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 border-t border-[var(--pg-border)] pt-3">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor="dev-custom-seconds"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Custom RPC evm_increaseTime (sec)
              </label>
              <input
                id="dev-custom-seconds"
                type="number"
                min={1}
                value={customSeconds}
                onChange={(e) => setCustomSeconds(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              onClick={() => void handleSkipTime(Number(customSeconds) || 60)}
            >
              Skip
            </Button>
          </div>

          <div>
            <label
              htmlFor="dev-role-select"
              className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
            >
              Quick Role Switcher (31337)
            </label>
            <select
              id="dev-role-select"
              value={role}
              onChange={(e) => onRoleChange(e.target.value as Role)}
              className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface)] px-2.5 text-xs text-[var(--pg-text)]"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor="dev-custodian-select"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                <Users className="h-3 w-3 inline mr-1" aria-hidden="true" />
                Active Custodian Slot
              </label>
              <select
                id="dev-custodian-select"
                value={activeCustodian}
                onChange={(e) => onActiveCustodianChange(Number(e.target.value))}
                className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface)] px-2.5 text-xs text-[var(--pg-text)]"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    Custodian {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1">
              <label
                htmlFor="dev-centre-select"
                className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
              >
                Active Centre Node
              </label>
              <select
                id="dev-centre-select"
                value={activeCentre}
                onChange={(e) => onActiveCentreChange(Number(e.target.value))}
                className="h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface)] px-2.5 text-xs text-[var(--pg-text)]"
              >
                {[0, 1, 2].map((c) => (
                  <option key={c} value={c}>
                    Centre {c + 1} (index {c})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="mt-2 text-xs text-[var(--pg-red-text)]">
          Dev RPC error: {errorMsg}
        </p>
      )}
    </div>
  );
}
