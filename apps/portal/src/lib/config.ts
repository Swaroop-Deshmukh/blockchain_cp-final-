import type { LifecycleState } from '@paperguard/shared';

function parseCsvEnv(raw: string | undefined, fallback: string[]): string[] {
  if (!raw || raw.trim().length === 0) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

export const SERVICE_URLS = {
  rpc: env.VITE_RPC_URL ?? 'http://127.0.0.1:8545',
  api: env.VITE_API_URL ?? 'http://127.0.0.1:4000',
  relay: env.VITE_RELAY_URL ?? 'http://127.0.0.1:4001',
  board: env.VITE_BOARD_URL ?? 'http://127.0.0.1:4002',
  forensics: env.VITE_FORENSICS_URL ?? 'http://127.0.0.1:4003',
  indexer: env.VITE_INDEXER_URL ?? 'http://127.0.0.1:4004',
  examClient: env.VITE_EXAM_CLIENT_URL ?? 'http://127.0.0.1:5174',
  printStation: env.VITE_PRINT_STATION_URL ?? 'http://127.0.0.1:5175',
  custodians: parseCsvEnv(env.VITE_CUSTODIAN_URLS, [
    'http://127.0.0.1:4011',
    'http://127.0.0.1:4012',
    'http://127.0.0.1:4013',
    'http://127.0.0.1:4014',
    'http://127.0.0.1:4015',
  ]),
  centres: parseCsvEnv(env.VITE_CENTRE_URLS, [
    'http://127.0.0.1:4021',
    'http://127.0.0.1:4022',
    'http://127.0.0.1:4023',
  ]),
} as const;

export function getApiWsUrl(): string {
  return SERVICE_URLS.api.replace(/^http/, 'ws') + '/ws';
}

export async function rpcCall<T>(method: string, params: unknown[] = []): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(SERVICE_URLS.rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { result?: T; error?: { message: string } };
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    if (payload.result === undefined) {
      throw new Error(`RPC ${method} returned empty result`);
    }
    return payload.result;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function devSkipChainTime(seconds: number): Promise<number> {
  const chainHex = await rpcCall<string>('eth_chainId', []);
  const chainId = Number.parseInt(chainHex, 16);
  if (chainId !== 31337) {
    throw new Error(`Dev time skip is restricted to chainId 31337 (got ${chainId})`);
  }
  const delta = Math.max(1, Math.floor(seconds));
  await rpcCall('evm_increaseTime', [delta]);
  await rpcCall('evm_mine', []);
  const block = await rpcCall<{ timestamp: string }>('eth_getBlockByNumber', ['latest', false]);
  return Number.parseInt(block.timestamp, 16);
}

export function mapContractStateToLifecycle(state: string | number | undefined): LifecycleState {
  if (typeof state === 'number') {
    const byIndex: LifecycleState[] = [
      'draft',
      'locked',
      'window_open',
      'released',
      'running',
      'closed',
      'closed',
      'audited',
    ];
    return byIndex[state] ?? 'draft';
  }
  switch (state) {
    case 'Locked':
      return 'locked';
    case 'WindowOpen':
      return 'window_open';
    case 'Released':
      return 'released';
    case 'Running':
      return 'running';
    case 'Closed':
    case 'Aborted':
      return 'closed';
    case 'Audited':
      return 'audited';
    default:
      return 'draft';
  }
}

export function formatWeiEth(weiStr: string | undefined): string {
  if (!weiStr) return '0.0000 ETH';
  try {
    const wei = BigInt(weiStr);
    const whole = wei / 10n ** 18n;
    const rem = (wei % 10n ** 18n) / 10n ** 14n;
    return `${whole}.${String(rem).padStart(4, '0')} ETH`;
  } catch {
    return '0.0000 ETH';
  }
}

export function formatTimestampIso(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '—';
  return new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}
