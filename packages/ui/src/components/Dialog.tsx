import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
}: DialogProps) {
  const titleId = React.useId();
  const descId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className={cn(
          'w-full max-w-lg rounded-xl border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] shadow-2xl',
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--pg-border)] px-5 py-4">
          <div>
            <h2 id={titleId} className="text-sm font-semibold text-[var(--pg-text)]">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-1 text-xs text-[var(--pg-muted)]">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => onOpenChange(false)}
            className="rounded-md p-1 text-[var(--pg-muted)] hover:bg-[var(--pg-surface-elevated)] hover:text-[var(--pg-text)] cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="p-5 text-sm text-[var(--pg-text)]">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-[var(--pg-border)] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
