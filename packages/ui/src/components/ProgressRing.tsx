import { motion, useReducedMotion } from 'framer-motion';
import { cn } from '../lib/utils.js';

export interface ProgressRingProps {
  value: number;
  max?: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
  tone?: 'emerald' | 'amber' | 'red' | 'violet';
  className?: string;
}

const strokeColor = {
  emerald: 'var(--pg-emerald)',
  amber: 'var(--pg-amber)',
  red: 'var(--pg-red)',
  violet: 'var(--pg-violet)',
} as const;

export function ProgressRing({
  value,
  max = 100,
  size = 64,
  strokeWidth = 6,
  label,
  tone = 'emerald',
  className,
}: ProgressRingProps) {
  const reduced = useReducedMotion();
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div
      className={cn('inline-flex flex-col items-center gap-1.5', className)}
      role="progressbar"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-label={label ?? 'Progress'}
    >
      <div
        className="relative inline-flex items-center justify-center"
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--pg-border-strong)"
            strokeWidth={strokeWidth}
          />
          <motion.circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor[tone]}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            initial={reduced ? false : { strokeDashoffset: circumference }}
            animate={{ strokeDashoffset: dashOffset }}
            transition={{ duration: reduced ? 0 : 0.45, ease: 'easeOut' }}
          />
        </svg>
        <span className="absolute pg-mono text-xs font-semibold tabular-nums text-[var(--pg-text)]">
          {Math.round(ratio * 100)}%
        </span>
      </div>
      {label && <span className="text-[11px] text-[var(--pg-muted)]">{label}</span>}
    </div>
  );
}
