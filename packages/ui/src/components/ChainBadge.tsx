import * as React from 'react';
import { RefreshCw, Unplug } from 'lucide-react';
import { cn } from '../lib/utils.js';

export interface ChainStatus {
  connected: boolean;
  blockNumber: number | null;
  chainId: number | null;
  blockTimestampSec: number | null;
  error?: string;
}

export interface ChainBadgeProps {
  rpcUrl?: string;
  pollIntervalMs?: number;
  className?: string;
  onStatusChange?: (status: ChainStatus) => void;
}

async function jsonRpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { result?: T; error?: { message: string } };
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    if (payload.result === undefined) {
      throw new Error('Missing RPC result');
    }
    return payload.result;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function ChainBadge({
  rpcUrl = 'http://127.0.0.1:8545',
  pollIntervalMs = 3000,
  className,
  onStatusChange,
}: ChainBadgeProps) {
  const [status, setStatus] = React.useState<ChainStatus>({
    connected: false,
    blockNumber: null,
    chainId: null,
    blockTimestampSec: null,
  });
  const [checking, setChecking] = React.useState(false);

  const poll = React.useCallback(async () => {
    setChecking(true);
    try {
      const [blockHex, chainHex, latestBlock] = await Promise.all([
        jsonRpc<string>(rpcUrl, 'eth_blockNumber', []),
        jsonRpc<string>(rpcUrl, 'eth_chainId', []),
        jsonRpc<{ timestamp?: string } | null>(rpcUrl, 'eth_getBlockByNumber', ['latest', false]),
      ]);
      const blockNumber = Number.parseInt(blockHex, 16);
      const chainId = Number.parseInt(chainHex, 16);
      const blockTimestampSec = latestBlock?.timestamp
        ? Number.parseInt(latestBlock.timestamp, 16)
        : null;
      const next: ChainStatus = {
        connected: true,
        blockNumber: Number.isFinite(blockNumber) ? blockNumber : 0,
        chainId: Number.isFinite(chainId) ? chainId : null,
        blockTimestampSec:
          blockTimestampSec !== null && Number.isFinite(blockTimestampSec)
            ? blockTimestampSec
            : null,
      };
      setStatus(next);
      onStatusChange?.(next);
    } catch (err) {
      const next: ChainStatus = {
        connected: false,
        blockNumber: null,
        chainId: null,
        blockTimestampSec: null,
        error: err instanceof Error ? err.message : 'RPC unreachable',
      };
      setStatus(next);
      onStatusChange?.(next);
    } finally {
      setChecking(false);
    }
  }, [onStatusChange, rpcUrl]);

  React.useEffect(() => {
    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [poll, pollIntervalMs]);

  if (!status.connected) {
    return (
      <div
        data-testid="chain-badge"
        data-connected="false"
        className={cn(
          'inline-flex items-center gap-2 rounded-full border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] px-2.5 py-1 text-xs text-[var(--pg-red-text)]',
          className,
        )}
      >
        <Unplug className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="font-medium">Disconnected</span>
        <button
          type="button"
          onClick={() => void poll()}
          disabled={checking}
          aria-label="Retry chain connection"
          className="inline-flex items-center gap-1 rounded border border-[var(--pg-red-border)] px-1.5 py-0.5 text-[10px] font-medium hover:brightness-110 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={cn('h-2.5 w-2.5', checking && 'animate-spin')} aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  const timeLabel =
    status.blockTimestampSec !== null
      ? new Date(status.blockTimestampSec * 1000).toISOString().slice(11, 19) + 'Z'
      : '--:--:--Z';

  return (
    <div
      data-testid="chain-badge"
      data-connected="true"
      className={cn(
        'inline-flex items-center gap-2 rounded-full border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] px-3 py-1 text-xs',
        className,
      )}
    >
      <span className="h-2 w-2 rounded-full bg-[var(--pg-emerald)] shrink-0" aria-hidden="true" />
      <span className="pg-mono tabular-nums text-[var(--pg-violet-text)] font-medium">
        #{status.blockNumber}
      </span>
      <span className="text-[var(--pg-border-strong)]" aria-hidden="true">
        |
      </span>
      <span className="pg-mono tabular-nums text-[var(--pg-muted)]">{timeLabel}</span>
      {status.chainId !== null && (
        <span className="hidden sm:inline pg-mono tabular-nums text-[10px] text-[var(--pg-muted)]">
          ({status.chainId})
        </span>
      )}
    </div>
  );
}
