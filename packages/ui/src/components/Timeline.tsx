import { motion, useReducedMotion } from 'framer-motion';
import { cn } from '../lib/utils.js';
import { CodeHash } from './CodeHash.js';

export type TimelineTone = 'neutral' | 'emerald' | 'amber' | 'red' | 'violet';

export interface TimelineEvent {
  id: string;
  title: string;
  timestamp: string;
  detail?: string;
  txHash?: string;
  tone?: TimelineTone;
}

export interface TimelineProps {
  events: readonly TimelineEvent[];
  className?: string;
}

const dotColor: Record<TimelineTone, string> = {
  neutral: 'bg-[var(--pg-muted)]',
  emerald: 'bg-[var(--pg-emerald)]',
  amber: 'bg-[var(--pg-amber)]',
  red: 'bg-[var(--pg-red)]',
  violet: 'bg-[var(--pg-violet)]',
};

export function Timeline({ events, className }: TimelineProps) {
  const reduced = useReducedMotion();

  return (
    <ol className={cn('relative space-y-4 pl-5', className)}>
      <span
        className="absolute left-[7px] top-2 bottom-2 w-px bg-[var(--pg-border-strong)]"
        aria-hidden="true"
      />
      {events.map((ev, idx) => {
        const tone = ev.tone ?? 'neutral';
        return (
          <motion.li
            key={ev.id}
            initial={reduced ? false : { opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: reduced ? 0 : 0.18, delay: reduced ? 0 : idx * 0.03 }}
            className="relative"
          >
            <span
              className={cn(
                'absolute -left-5 top-1.5 h-3.5 w-3.5 rounded-full border-2 border-[var(--pg-bg)]',
                dotColor[tone],
              )}
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-xs font-medium text-[var(--pg-text)]">{ev.title}</p>
              <time className="pg-mono text-[11px] tabular-nums text-[var(--pg-muted)]">
                {ev.timestamp}
              </time>
            </div>
            {ev.detail && <p className="mt-0.5 text-xs text-[var(--pg-muted)]">{ev.detail}</p>}
            {ev.txHash && (
              <div className="mt-1.5">
                <CodeHash value={ev.txHash} label="tx" />
              </div>
            )}
          </motion.li>
        );
      })}
    </ol>
  );
}
