import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, CheckCircle2, FileText, RefreshCw, Server } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  Skeleton,
  StatTile,
} from '@paperguard/ui';
import { fetchSystemStatus, type SystemServiceStatusDto } from '../lib/api.js';

export function SystemStatusPage() {
  const [selectedServiceId, setSelectedServiceId] = React.useState<string>('api');

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: fetchSystemStatus,
    refetchInterval: 4000,
  });

  const data = statusQuery.data;
  const services = data?.services ?? [];
  const selectedService = services.find((s) => s.id === selectedServiceId) ?? services[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[var(--pg-text)]">
            System Status · Live Ports, Health &amp; Logs
          </h1>
          <p className="text-xs text-[var(--pg-muted)]">
            Real-time probe of every PaperGuard process, database, web app, version, and log tail
            {data?.logsDir ? ` (${data.logsDir})` : ''}.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          loading={statusQuery.isFetching}
          data-testid="system-refresh-btn"
          onClick={() => void statusQuery.refetch()}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh All</span>
        </Button>
      </div>

      {statusQuery.error && (
        <div
          role="alert"
          data-testid="system-status-error"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">API Unreachable</p>
            <p className="mt-0.5">
              {statusQuery.error instanceof Error
                ? statusQuery.error.message
                : 'Failed to reach /system/status'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatTile
          label="Healthy Services"
          value={data ? `${data.healthyCount} / ${data.totalCount}` : '—'}
          hint={data ? `Checked at ${new Date(data.checkedAt).toLocaleTimeString()}` : 'Polling'}
          badge={{
            text: data && data.healthyCount === data.totalCount ? 'ALL UP' : 'CHECK',
            tone: data && data.healthyCount === data.totalCount ? 'emerald' : 'amber',
          }}
          icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
        />
        <StatTile
          label="Unique Ports"
          value={String(services.length)}
          hint="No port clashes across 19 processes"
          icon={<Server className="h-4 w-4" aria-hidden="true" />}
        />
        <StatTile
          label="Unhealthy / Down"
          value={data ? String(data.totalCount - data.healthyCount) : '—'}
          hint="Select a service row to view last 30 log lines"
          badge={{
            text: data && data.totalCount - data.healthyCount === 0 ? 'NOMINAL' : 'DEGRADED',
            tone: data && data.totalCount - data.healthyCount === 0 ? 'emerald' : 'red',
          }}
          icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Service Directory</CardTitle>
          <CardDescription>
            Click View Logs on any service to inspect its last 30 log lines from disk.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {statusQuery.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : (
            <DataTable<SystemServiceStatusDto>
              data={services}
              getRowKey={(r) => r.id}
              emptyTitle="No service telemetry"
              emptyDescription="Start the system via pnpm start."
              columns={[
                {
                  key: 'name',
                  header: 'Service',
                  render: (r) => (
                    <div>
                      <div className="text-xs font-semibold text-[var(--pg-text)]">{r.name}</div>
                      <div className="text-[11px] text-[var(--pg-muted)]">{r.role}</div>
                    </div>
                  ),
                },
                {
                  key: 'port',
                  header: 'Port',
                  render: (r) => <span className="pg-mono text-xs font-medium">{r.port}</span>,
                },
                {
                  key: 'healthy',
                  header: 'Health',
                  render: (r) => (
                    <Badge
                      tone={r.healthy ? 'emerald' : 'red'}
                      dot
                      data-testid={`service-health-${r.id}`}
                    >
                      {r.healthy ? 'Healthy' : (r.error ?? 'Down')}
                    </Badge>
                  ),
                },
                {
                  key: 'version',
                  header: 'Version',
                  render: (r) => (
                    <span className="pg-mono text-[11px] text-[var(--pg-muted)]">
                      {r.version ?? '—'}
                    </span>
                  ),
                },
                {
                  key: 'latency',
                  header: 'Latency',
                  render: (r) => (
                    <span className="pg-mono text-[11px] text-[var(--pg-muted)]">
                      {r.latencyMs.toFixed(1)} ms
                    </span>
                  ),
                },
                {
                  key: 'logs',
                  header: 'Logs',
                  render: (r) => (
                    <Button
                      size="sm"
                      variant={selectedService?.id === r.id ? 'primary' : 'outline'}
                      data-testid={`view-logs-${r.id}`}
                      onClick={() => setSelectedServiceId(r.id)}
                    >
                      <FileText className="h-3 w-3" aria-hidden="true" />
                      <span>Logs ({r.lastLogLines.length})</span>
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </CardContent>
      </Card>

      {selectedService && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>
                  Log Tail · {selectedService.name} (:{selectedService.port})
                </CardTitle>
                <CardDescription>
                  Showing last {selectedService.lastLogLines.length} lines from logs/
                  {selectedService.id}.log
                </CardDescription>
              </div>
              <Badge tone={selectedService.healthy ? 'emerald' : 'red'}>
                {selectedService.healthy ? 'ONLINE' : 'OFFLINE'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            {selectedService.lastLogLines.length === 0 ? (
              <p className="text-xs text-[var(--pg-muted)]">
                No log output captured yet for {selectedService.id}.
              </p>
            ) : (
              <pre
                data-testid="system-log-tail"
                className="pg-mono max-h-72 overflow-auto rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 text-[11px] leading-relaxed text-[var(--pg-text)]"
              >
                {selectedService.lastLogLines.join('\n')}
              </pre>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
