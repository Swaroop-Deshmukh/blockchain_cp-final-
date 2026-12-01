import * as React from 'react';
import { FastForward, RotateCcw, Users, Wrench } from 'lucide-react';
import { ROLE_LABELS, ROLES, type Role } from '@paperguard/shared';
import { Badge, Button, type ChainStatus, useToast } from '@paperguard/ui';
import { useQueryClient } from '@tanstack/react-query';
import { devSkipChainTime } from '../lib/config.js';
import type { ApiExamRecord } from '../lib/api.js';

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
  const [customSeconds, setCustomSeconds] = React.useState('60');
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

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
    onResetLocalState();
    await queryClient.invalidateQueries();
    pushToast({
      title: 'Dev portal state reset',
      description: 'Cleared local console tokens and refreshed live RPC/API queries.',
      tone: 'info',
    });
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
