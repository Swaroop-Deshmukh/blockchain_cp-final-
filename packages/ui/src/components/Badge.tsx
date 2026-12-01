import * as React from 'react';
import { cn } from '../lib/utils.js';

export type BadgeTone = 'neutral' | 'emerald' | 'amber' | 'red' | 'violet';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

const toneClasses: Record<BadgeTone, string> = {
  neutral:
    'bg-[var(--pg-surface-elevated)] text-[var(--pg-muted)] border-[var(--pg-border-strong)]',
  emerald:
    'bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)] border-[var(--pg-emerald-border)]',
  amber: 'bg-[var(--pg-amber-bg)] text-[var(--pg-amber-text)] border-[var(--pg-amber-border)]',
  red: 'bg-[var(--pg-red-bg)] text-[var(--pg-red-text)] border-[var(--pg-red-border)]',
  violet: 'bg-[var(--pg-violet-bg)] text-[var(--pg-violet-text)] border-[var(--pg-violet-border)]',
};

const dotClasses: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--pg-muted)]',
  emerald: 'bg-[var(--pg-emerald)]',
  amber: 'bg-[var(--pg-amber)]',
  red: 'bg-[var(--pg-red)]',
  violet: 'bg-[var(--pg-violet)]',
};

export function Badge({
  className,
  tone = 'neutral',
  dot = false,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide whitespace-nowrap',
        toneClasses[tone],
        className,
      )}
      {...props}
    >
      {dot && <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', dotClasses[tone])} />}
      {children}
    </span>
  );
}
