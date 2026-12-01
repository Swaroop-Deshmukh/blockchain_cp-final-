import * as React from 'react';
import { cn } from '../lib/utils.js';
import { Badge, type BadgeTone } from './Badge.js';

export interface StatTileProps {
  label: string;
  value: string | number;
  hint?: string;
  badge?: { text: string; tone?: BadgeTone };
  icon?: React.ReactNode;
  className?: string;
}

export function StatTile({ label, value, hint, badge, icon, className }: StatTileProps) {
  return (
    <div
      className={cn(
        'flex flex-col justify-between gap-2 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--pg-muted)]">
          {label}
        </span>
        {icon && <span className="text-[var(--pg-muted)]">{icon}</span>}
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="pg-mono text-2xl font-semibold tracking-tight tabular-nums text-[var(--pg-text)]">
          {value}
        </span>
        {badge && <Badge tone={badge.tone ?? 'neutral'}>{badge.text}</Badge>}
      </div>
      {hint && <p className="text-[11px] text-[var(--pg-muted)]">{hint}</p>}
    </div>
  );
}
