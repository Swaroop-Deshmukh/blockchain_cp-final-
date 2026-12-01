import * as React from 'react';
import { Clock } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface CountdownProps {
  targetTimestampMs: number;
  nowMs?: number;
  label?: string;
  warnBelowSeconds?: number;
  className?: string;
}

function formatDuration(totalSec: number): { hh: string; mm: string; ss: string } {
  const clamped = Math.max(0, Math.floor(totalSec));
  const hh = String(Math.floor(clamped / 3600)).padStart(2, '0');
  const mm = String(Math.floor((clamped % 3600) / 60)).padStart(2, '0');
  const ss = String(clamped % 60).padStart(2, '0');
  return { hh, mm, ss };
}

export function Countdown({
  targetTimestampMs,
  nowMs,
  label,
  warnBelowSeconds = 300,
  className,
}: CountdownProps) {
  const [currentNow, setCurrentNow] = React.useState(() => nowMs ?? Date.now());

  React.useEffect(() => {
    if (nowMs !== undefined) {
      setCurrentNow(nowMs);
      return;
    }
    const id = window.setInterval(() => {
      setCurrentNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [nowMs]);

  const remainingSec = Math.max(0, Math.floor((targetTimestampMs - currentNow) / 1000));
  const { hh, mm, ss } = formatDuration(remainingSec);
  const isExpired = remainingSec === 0;
  const isWarning = !isExpired && remainingSec <= warnBelowSeconds;

  return (
    <div
      className={cn(
        'inline-flex flex-col gap-1 rounded-lg border px-4 py-3 bg-[var(--pg-surface)]',
        isExpired
          ? 'border-[var(--pg-red-border)]'
          : isWarning
            ? 'border-[var(--pg-amber-border)]'
            : 'border-[var(--pg-border)]',
        className,
      )}
    >
      {label && (
        <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[var(--pg-muted)]">
          <Clock className="h-3 w-3" aria-hidden="true" />
          {label}
        </span>
      )}
      <div
        className={cn(
          'pg-mono text-2xl sm:text-3xl font-semibold tracking-tight tabular-nums',
          isExpired
            ? 'text-[var(--pg-red-text)]'
            : isWarning
              ? 'text-[var(--pg-amber-text)]'
              : 'text-[var(--pg-text)]',
        )}
        aria-live="off"
      >
        {hh}:{mm}:{ss}
      </div>
    </div>
  );
}
