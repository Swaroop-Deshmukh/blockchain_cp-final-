import * as React from 'react';
import { ShieldAlert } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center px-6 py-10 gap-2.5',
        className,
      )}
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] text-[var(--pg-muted)]">
        {icon ?? <ShieldAlert className="h-4 w-4" aria-hidden="true" />}
      </div>
      <p className="text-sm font-medium text-[var(--pg-text)]">{title}</p>
      <p className="max-w-sm text-xs text-[var(--pg-muted)] leading-relaxed">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
