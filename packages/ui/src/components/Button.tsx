import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../lib/utils.js';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--pg-primary)] text-[var(--pg-primary-fg)] font-semibold hover:brightness-110 border border-transparent shadow-sm',
  secondary:
    'bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] border border-[var(--pg-border-strong)] hover:border-[var(--pg-muted)]',
  outline:
    'bg-transparent text-[var(--pg-text)] border border-[var(--pg-border)] hover:bg-[var(--pg-surface-elevated)]',
  ghost:
    'bg-transparent text-[var(--pg-muted)] border border-transparent hover:text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)]',
  danger:
    'bg-[var(--pg-red-bg)] text-[var(--pg-red-text)] border border-[var(--pg-red-border)] hover:brightness-110',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'h-8 px-3.5 text-xs rounded-full gap-1.5',
  md: 'h-9 px-4 text-sm rounded-full gap-2',
  lg: 'h-11 px-6 text-sm rounded-full gap-2',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'secondary',
      size = 'md',
      loading,
      disabled,
      children,
      type = 'button',
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={cn(
          'inline-flex items-center justify-center font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pg-cyan)] disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none',
          variantClasses[variant],
          sizeClasses[size],
          className,
        )}
        {...props}
      >
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        {children}
      </button>
    );
  },
);
Button.displayName = 'Button';
