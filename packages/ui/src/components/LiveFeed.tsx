import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Radio } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { Badge, type BadgeTone } from './Badge.js';
import { EmptyState } from './EmptyState.js';

export interface LiveFeedEntry {
  id: string;
  timestamp: string;
  source: string;
  message: string;
  tone?: BadgeTone;
}

export interface LiveFeedProps {
  entries: readonly LiveFeedEntry[];
  title?: string;
  emptyMessage?: string;
  className?: string;
}

export function LiveFeed({
  entries,
  title = 'Live Event Stream',
  emptyMessage = 'No live events observed yet.',
  className,
}: LiveFeedProps) {
  const reduced = useReducedMotion();

  return (
    <div
      className={cn(
        'rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface)] overflow-hidden',
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-4 py-2.5">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--pg-text)]">
          <Radio className="h-3.5 w-3.5 text-[var(--pg-emerald-text)]" aria-hidden="true" />
          {title}
        </span>
        <span className="pg-mono text-[11px] tabular-nums text-[var(--pg-muted)]">
          {entries.length} events
        </span>
      </div>

      {entries.length === 0 ? (
        <EmptyState title="Awaiting telemetry" description={emptyMessage} className="py-8" />
      ) : (
        <ul className="divide-y divide-[var(--pg-border)] max-h-72 overflow-y-auto">
          <AnimatePresence initial={false}>
            {entries.map((item) => (
              <motion.li
                key={item.id}
                initial={reduced ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? undefined : { opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.16 }}
                className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Badge tone={item.tone ?? 'neutral'} className="shrink-0 mt-0.5">
                    {item.source}
                  </Badge>
                  <span className="text-[var(--pg-text)] leading-relaxed">{item.message}</span>
                </div>
                <time className="pg-mono text-[11px] tabular-nums text-[var(--pg-muted)] shrink-0">
                  {item.timestamp}
                </time>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </div>
  );
}
