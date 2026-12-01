import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface CodeHashProps {
  value: string;
  truncate?: boolean;
  label?: string;
  className?: string;
}

function shortenHash(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

export function CodeHash({ value, truncate = true, label, className }: CodeHashProps) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2 py-0.5 text-[11px] text-[var(--pg-text)] pg-mono tabular-nums',
        className,
      )}
      title={value}
    >
      {label && <span className="text-[var(--pg-muted)]">{label}</span>}
      <span>{truncate ? shortenHash(value) : value}</span>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`Copy ${label ?? 'hash'}`}
        className="text-[var(--pg-muted)] hover:text-[var(--pg-text)] cursor-pointer"
      >
        {copied ? (
          <Check className="h-3 w-3 text-[var(--pg-emerald-text)]" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
    </span>
  );
}
