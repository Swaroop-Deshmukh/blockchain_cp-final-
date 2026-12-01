import * as React from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { EmptyState } from './EmptyState.js';
import { Skeleton } from './Skeleton.js';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  sortValue?: (row: T) => string | number;
  render: (row: T) => React.ReactNode;
  className?: string;
}

export interface DataTableProps<T> {
  columns: readonly DataTableColumn<T>[];
  data: readonly T[];
  getRowKey: (row: T, index: number) => string;
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}

export function DataTable<T>({
  columns,
  data,
  getRowKey,
  loading = false,
  emptyTitle = 'No records yet',
  emptyDescription = 'Live entries will appear here once data is recorded.',
  className,
}: DataTableProps<T>) {
  const [sortState, setSortState] = React.useState<{ key: string; dir: 'asc' | 'desc' } | null>(
    null,
  );

  const sortedData = React.useMemo(() => {
    if (!sortState) return data;
    const col = columns.find((c) => c.key === sortState.key);
    if (!col?.sortValue) return data;
    const getVal = col.sortValue;
    return [...data].sort((a, b) => {
      const av = getVal(a);
      const bv = getVal(b);
      if (av < bv) return sortState.dir === 'asc' ? -1 : 1;
      if (av > bv) return sortState.dir === 'asc' ? 1 : -1;
      return 0;
    });
  }, [columns, data, sortState]);

  const toggleSort = (col: DataTableColumn<T>) => {
    if (!col.sortValue) return;
    setSortState((prev) => {
      if (!prev || prev.key !== col.key) return { key: col.key, dir: 'asc' };
      if (prev.dir === 'asc') return { key: col.key, dir: 'desc' };
      return null;
    });
  };

  if (loading) {
    return (
      <div className={cn('rounded-lg border border-[var(--pg-border)] p-4 space-y-2', className)}>
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <div
        className={cn(
          'rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface)]',
          className,
        )}
      >
        <EmptyState title={emptyTitle} description={emptyDescription} />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'w-full overflow-x-auto rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface)]',
        className,
      )}
    >
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-[var(--pg-border)] bg-[var(--pg-surface-elevated)]">
            {columns.map((col) => {
              const isSorted = sortState?.key === col.key;
              return (
                <th
                  key={col.key}
                  scope="col"
                  className={cn(
                    'px-4 py-2.5 font-medium uppercase tracking-wider text-[11px] text-[var(--pg-muted)] whitespace-nowrap',
                    col.align === 'right' && 'text-right',
                    col.className,
                  )}
                >
                  {col.sortValue ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(col)}
                      className="inline-flex items-center gap-1 hover:text-[var(--pg-text)] cursor-pointer"
                    >
                      <span>{col.header}</span>
                      {isSorted &&
                        (sortState.dir === 'asc' ? (
                          <ArrowUp className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ArrowDown className="h-3 w-3" aria-hidden="true" />
                        ))}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--pg-border)]">
          {sortedData.map((row, idx) => (
            <tr
              key={getRowKey(row, idx)}
              className="hover:bg-[var(--pg-surface-elevated)] transition-colors"
            >
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={cn(
                    'px-4 py-3 text-[var(--pg-text)] align-middle',
                    col.align === 'right' && 'text-right',
                    col.className,
                  )}
                >
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
