import { Check, Lock } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface StepItem {
  id: string;
  label: string;
  description?: string;
}

export interface StepperProps {
  steps: readonly StepItem[];
  currentStepId: string;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

export function Stepper({
  steps,
  currentStepId,
  orientation = 'horizontal',
  className,
}: StepperProps) {
  const activeIdx = Math.max(
    0,
    steps.findIndex((s) => s.id === currentStepId),
  );

  if (orientation === 'vertical') {
    return (
      <ol className={cn('flex flex-col gap-3', className)} aria-label="Lifecycle progress">
        {steps.map((step, idx) => {
          const isCompleted = idx < activeIdx;
          const isCurrent = idx === activeIdx;
          return (
            <li
              key={step.id}
              aria-current={isCurrent ? 'step' : undefined}
              className="flex items-start gap-3"
            >
              <div
                className={cn(
                  'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-mono tabular-nums',
                  isCompleted &&
                    'bg-[var(--pg-emerald-bg)] border-[var(--pg-emerald-border)] text-[var(--pg-emerald-text)]',
                  isCurrent &&
                    'bg-[var(--pg-amber-bg)] border-[var(--pg-amber-border)] text-[var(--pg-amber-text)]',
                  !isCompleted &&
                    !isCurrent &&
                    'bg-[var(--pg-surface-elevated)] border-[var(--pg-border)] text-[var(--pg-muted)]',
                )}
              >
                {isCompleted ? <Check className="h-3.5 w-3.5" /> : idx + 1}
              </div>
              <div className="min-w-0">
                <p
                  className={cn(
                    'text-xs font-medium',
                    isCurrent || isCompleted ? 'text-[var(--pg-text)]' : 'text-[var(--pg-muted)]',
                  )}
                >
                  {step.label}
                </p>
                {step.description && (
                  <p className="text-[11px] text-[var(--pg-muted)]">{step.description}</p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <ol
      className={cn('flex items-center gap-1.5 overflow-x-auto py-1', className)}
      aria-label="Lifecycle progress"
    >
      {steps.map((step, idx) => {
        const isCompleted = idx < activeIdx;
        const isCurrent = idx === activeIdx;
        return (
          <li
            key={step.id}
            aria-current={isCurrent ? 'step' : undefined}
            className="flex items-center gap-1.5 shrink-0"
          >
            <div
              className={cn(
                'flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors',
                isCompleted &&
                  'bg-[var(--pg-emerald-bg)] border-[var(--pg-emerald-border)] text-[var(--pg-emerald-text)]',
                isCurrent &&
                  'bg-[var(--pg-surface-elevated)] border-[var(--pg-emerald)] text-[var(--pg-text)] font-medium',
                !isCompleted &&
                  !isCurrent &&
                  'bg-transparent border-[var(--pg-border)] text-[var(--pg-muted)]',
              )}
            >
              <span className="pg-mono text-[10px] tabular-nums">
                {isCompleted ? (
                  <Check className="h-3 w-3 inline" aria-hidden="true" />
                ) : step.id === 'locked' ? (
                  <Lock className="h-3 w-3 inline" aria-hidden="true" />
                ) : (
                  `${idx + 1}.`
                )}
              </span>
              <span>{step.label}</span>
            </div>
            {idx < steps.length - 1 && (
              <span className="h-px w-3 bg-[var(--pg-border-strong)] shrink-0" aria-hidden="true" />
            )}
          </li>
        );
      })}
    </ol>
  );
}
