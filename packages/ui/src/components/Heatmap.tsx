import { cn } from '../lib/utils.js';

export type HeatmapState = 'empty' | 'pending' | 'verified' | 'warning' | 'error';

export interface HeatmapCell {
  row: string;
  col: string;
  state: HeatmapState;
  label?: string;
}

export interface HeatmapProps {
  rows: readonly string[];
  cols: readonly string[];
  cells: readonly HeatmapCell[];
  className?: string;
}

const cellClass: Record<HeatmapState, string> = {
  empty: 'bg-[var(--pg-surface-elevated)] border-[var(--pg-border)] text-[var(--pg-muted)]',
  pending: 'bg-[var(--pg-violet-bg)] border-[var(--pg-violet-border)] text-[var(--pg-violet-text)]',
  verified:
    'bg-[var(--pg-emerald-bg)] border-[var(--pg-emerald-border)] text-[var(--pg-emerald-text)]',
  warning: 'bg-[var(--pg-amber-bg)] border-[var(--pg-amber-border)] text-[var(--pg-amber-text)]',
  error: 'bg-[var(--pg-red-bg)] border-[var(--pg-red-border)] text-[var(--pg-red-text)]',
};

export function Heatmap({ rows, cols, cells, className }: HeatmapProps) {
  const cellMap = new Map<string, HeatmapCell>();
  for (const c of cells) {
    cellMap.set(`${c.row}::${c.col}`, c);
  }

  return (
    <div className={cn('overflow-x-auto', className)}>
      <div
        className="inline-grid gap-1.5 text-[11px]"
        style={{ gridTemplateColumns: `auto repeat(${cols.length}, minmax(3rem, 1fr))` }}
        role="grid"
      >
        <div role="row" className="contents">
          <div role="columnheader" aria-label="Custodian" />
          {cols.map((col) => (
            <div
              key={col}
              role="columnheader"
              className="pg-mono px-1.5 py-1 text-center text-[10px] font-medium text-[var(--pg-muted)]"
            >
              {col}
            </div>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row} role="row" className="contents">
            <div
              role="rowheader"
              className="pg-mono flex items-center pr-2 text-[11px] text-[var(--pg-muted)]"
            >
              {row}
            </div>
            {cols.map((col) => {
              const cell = cellMap.get(`${row}::${col}`);
              const state = cell?.state ?? 'empty';
              return (
                <div
                  key={`${row}-${col}`}
                  role="gridcell"
                  title={`${row} / ${col}: ${cell?.label ?? state}`}
                  className={cn(
                    'flex h-8 items-center justify-center rounded border pg-mono text-[10px] font-medium tabular-nums',
                    cellClass[state],
                  )}
                >
                  {cell?.label ?? '—'}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
