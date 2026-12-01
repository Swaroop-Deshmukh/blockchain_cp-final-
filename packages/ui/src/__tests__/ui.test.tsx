import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ChainBadge,
  CodeHash,
  CommandPalette,
  Countdown,
  DataTable,
  Dialog,
  EmptyState,
  Heatmap,
  HoldToConfirmButton,
  LiveFeed,
  ProgressRing,
  SeededBadge,
  Skeleton,
  StatTile,
  Stepper,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Timeline,
  ToastProvider,
  useToast,
} from '../index.js';

function ToastHarness() {
  const { pushToast } = useToast();
  return (
    <Button onClick={() => pushToast({ title: 'Commitment anchored', tone: 'success' })}>
      Notify
    </Button>
  );
}

describe('packages/ui design system', () => {
  it('renders core primitives: Button, Card, Badge, SeededBadge, Stepper, Countdown, StatTile', () => {
    render(
      <div>
        <Card>
          <CardHeader>
            <CardTitle>Vault</CardTitle>
          </CardHeader>
          <CardContent>
            <Button variant="primary">Lock Paper</Button>
            <Badge tone="emerald" dot>
              Verified
            </Badge>
            <SeededBadge />
            <StatTile label="Custodians" value="5 / 5" badge={{ text: 't=3', tone: 'violet' }} />
          </CardContent>
        </Card>
        <Stepper
          steps={[
            { id: 'draft', label: 'Draft' },
            { id: 'locked', label: 'Locked' },
          ]}
          currentStepId="locked"
        />
        <Countdown targetTimestampMs={1_000_000} nowMs={900_000} label="Window" />
      </div>,
    );

    expect(screen.getByRole('button', { name: 'Lock Paper' })).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByTestId('seeded-badge')).toHaveTextContent('Seeded sample data');
    expect(screen.getByText('00:01:40')).toBeInTheDocument();
    expect(screen.getByText('5 / 5')).toBeInTheDocument();
  });

  it('ChainBadge displays live block & timestamp when RPC responds and Disconnected when RPC fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2a' }), {
          status: 200,
        });
      }
      if (body.method === 'eth_chainId') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x7a69' }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { timestamp: '0x674b0000' } }),
        { status: 200 },
      );
    });

    const { rerender } = render(<ChainBadge pollIntervalMs={60_000} />);
    await waitFor(() => {
      expect(screen.getByTestId('chain-badge')).toHaveAttribute('data-connected', 'true');
    });
    expect(screen.getByText('#42')).toBeInTheDocument();
    expect(screen.getByText('(31337)')).toBeInTheDocument();

    fetchMock.mockRejectedValue(new Error('Connection refused'));
    rerender(<ChainBadge rpcUrl="http://127.0.0.1:9999" pollIntervalMs={60_000} />);
    await waitFor(() => {
      expect(screen.getByTestId('chain-badge')).toHaveAttribute('data-connected', 'false');
    });
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();

    fetchMock.mockRestore();
  });

  it('renders DataTable with sorting and EmptyState when empty', () => {
    const rows = [
      { id: 'c2', name: 'Centre Beta', seats: 12 },
      { id: 'c1', name: 'Centre Alpha', seats: 24 },
    ];
    const { rerender } = render(
      <DataTable
        columns={[
          { key: 'name', header: 'Centre', sortValue: (r) => r.name, render: (r) => r.name },
          { key: 'seats', header: 'Seats', sortValue: (r) => r.seats, render: (r) => r.seats },
        ]}
        data={rows}
        getRowKey={(r) => r.id}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Seats/i }));
    const cells = screen.getAllByRole('cell');
    expect(cells[0]).toHaveTextContent('Centre Beta');

    rerender(
      <DataTable
        columns={[{ key: 'name', header: 'Centre', render: (r: { name: string }) => r.name }]}
        data={[]}
        getRowKey={(_r, i) => String(i)}
        emptyTitle="No centres"
        emptyDescription="Register centres first."
      />,
    );
    expect(screen.getByText('No centres')).toBeInTheDocument();
  });

  it('supports Tabs, Dialog, Toast, CommandPalette, CodeHash, Timeline, Heatmap, ProgressRing, LiveFeed, Skeleton, EmptyState, HoldToConfirmButton', async () => {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();

    render(
      <ToastProvider>
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">Tab A</TabsTrigger>
            <TabsTrigger value="b">Tab B</TabsTrigger>
          </TabsList>
          <TabsContent value="a">Panel A</TabsContent>
          <TabsContent value="b">Panel B</TabsContent>
        </Tabs>

        <Dialog open onOpenChange={onOpenChange} title="Key Escrow">
          Confirm custodian ceremony
        </Dialog>

        <ToastHarness />
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          items={[{ id: '1', label: 'Open Styleguide', onSelect }]}
        />
        <CodeHash value="0x1234567890abcdef1234567890abcdef" />
        <Timeline events={[{ id: 'e1', title: 'Locked', timestamp: '10:00Z', tone: 'emerald' }]} />
        <Heatmap
          rows={['C1']}
          cols={['S1']}
          cells={[{ row: 'C1', col: 'S1', state: 'verified', label: '3/3' }]}
        />
        <ProgressRing value={60} max={100} label="Quorum" />
        <LiveFeed
          entries={[{ id: 'l1', source: 'RPC', timestamp: '10:00', message: 'Block #1' }]}
        />
        <Skeleton className="h-4 w-16" />
        <EmptyState title="Empty" description="Nothing yet" />
        <HoldToConfirmButton label="Emergency Abort" holdDurationMs={50} onConfirm={onConfirm} />
      </ToastProvider>,
    );

    expect(screen.getByText('Panel A')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Tab B' }));
    expect(screen.getByText('Panel B')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Notify' }));
    expect(screen.getByText('Commitment anchored')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /Open Styleguide/i }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByText('60%')).toBeInTheDocument();
  });
});
