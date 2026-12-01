import * as React from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface CommandItem {
  id: string;
  label: string;
  group?: string;
  shortcut?: string;
  keywords?: string;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly CommandItem[];
  placeholder?: string;
}

export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = 'Jump to view, switch role, or run command...',
}: CommandPaletteProps) {
  const [query, setQuery] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = `${item.label} ${item.group ?? ''} ${item.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  React.useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (open && e.key === 'Escape') {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [open, onOpenChange]);

  React.useEffect(() => {
    if (open) {
      setQuery('');
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) =>
        filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex]!.onSelect();
      onOpenChange(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-black/65 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--pg-border)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--pg-muted)] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label="Command search"
            className="w-full bg-transparent text-sm text-[var(--pg-text)] placeholder:text-[var(--pg-muted)] focus:outline-none"
          />
          <kbd className="pg-mono rounded border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--pg-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5" role="listbox">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-[var(--pg-muted)]">
              No matching commands.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    item.onSelect();
                    onOpenChange(false);
                  }}
                  className={cn(
                    'flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs transition-colors cursor-pointer',
                    selected
                      ? 'bg-[var(--pg-surface-elevated)] text-[var(--pg-text)]'
                      : 'text-[var(--pg-muted)] hover:text-[var(--pg-text)]',
                  )}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.group && (
                      <span className="rounded border border-[var(--pg-border)] px-1.5 py-0.5 text-[10px] text-[var(--pg-muted)]">
                        {item.group}
                      </span>
                    )}
                    <span className="truncate font-medium">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.shortcut && (
                      <span className="pg-mono text-[10px] text-[var(--pg-muted)]">
                        {item.shortcut}
                      </span>
                    )}
                    {selected && (
                      <CornerDownLeft className="h-3 w-3 text-[var(--pg-emerald-text)]" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
