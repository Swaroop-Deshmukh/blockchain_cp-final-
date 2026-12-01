import * as React from 'react';
import { ShieldCheck } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface HoldToConfirmButtonProps {
  label: string;
  holdingLabel?: string;
  holdDurationMs?: number;
  onConfirm: () => void;
  disabled?: boolean;
  variant?: 'emerald' | 'danger';
  className?: string;
}

export function HoldToConfirmButton({
  label,
  holdingLabel = 'Hold to confirm…',
  holdDurationMs = 1200,
  onConfirm,
  disabled = false,
  variant = 'emerald',
  className,
}: HoldToConfirmButtonProps) {
  const [holding, setHolding] = React.useState(false);
  const [progress, setProgress] = React.useState(0);
  const rafRef = React.useRef<number | null>(null);
  const startRef = React.useRef<number>(0);
  const firedRef = React.useRef<boolean>(false);

  const stopHold = React.useCallback(() => {
    setHolding(false);
    setProgress(0);
    firedRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startHold = React.useCallback(() => {
    if (disabled || holding) return;
    setHolding(true);
    firedRef.current = false;
    startRef.current = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startRef.current;
      const pct = Math.min(1, elapsed / holdDurationMs);
      setProgress(pct);
      if (pct >= 1) {
        if (!firedRef.current) {
          firedRef.current = true;
          onConfirm();
        }
        stopHold();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [disabled, holdDurationMs, holding, onConfirm, stopHold]);

  React.useEffect(() => () => stopHold(), [stopHold]);

  const fillColor = variant === 'danger' ? 'bg-[var(--pg-red)]/25' : 'bg-[var(--pg-emerald)]/25';

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={startHold}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onPointerCancel={stopHold}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          startHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          stopHold();
        }
      }}
      aria-label={`${label} (hold ${Math.round(holdDurationMs / 1000)}s to confirm)`}
      className={cn(
        'relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-md border px-4 py-2 text-xs font-semibold select-none cursor-pointer transition-colors disabled:opacity-50 disabled:pointer-events-none',
        variant === 'danger'
          ? 'border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] text-[var(--pg-red-text)]'
          : 'border-[var(--pg-emerald-border)] bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] hover:border-[var(--pg-emerald)]',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('absolute inset-y-0 left-0 transition-none', fillColor)}
        style={{ width: `${Math.round(progress * 100)}%` }}
      />
      <ShieldCheck className="relative h-3.5 w-3.5" aria-hidden="true" />
      <span className="relative">
        {holding ? `${holdingLabel} ${Math.round(progress * 100)}%` : label}
      </span>
    </button>
  );
}
