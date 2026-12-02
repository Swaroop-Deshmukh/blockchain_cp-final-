import * as React from 'react';
import { Shield, Terminal } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ChainBadge,
  CodeHash,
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
  useToast,
} from '@paperguard/ui';

interface SpecimenRow {
  centre: string;
  section: string;
  shares: number;
  status: string;
  merkleLeaf: string;
}

const SPECIMEN_ROWS: SpecimenRow[] = [
  {
    centre: 'Centre North-01',
    section: 'Sec A',
    shares: 3,
    status: 'Quorum Met',
    merkleLeaf: '0x94c8e2a418f3d67b9c210e58f74d33a0b2c812e9f1407a52d11b8f09c3a7e412',
  },
  {
    centre: 'Centre West-02',
    section: 'Sec A',
    shares: 2,
    status: 'Awaiting 1',
    merkleLeaf: '0x31b90f45cc71e82d904a5b2c1d6e7f8a9012c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
  },
  {
    centre: 'Centre South-03',
    section: 'Sec B',
    shares: 4,
    status: 'Verified',
    merkleLeaf: '0x7e21d9b04a55f661c829b3d4e5f60718293a4b5c6d7e8f901122334455667788',
  },
];

function StyleguideShowcase({ themeLabel }: { themeLabel: string }) {
  const { pushToast } = useToast();
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [confirmCount, setConfirmCount] = React.useState(0);
  const targetTs = React.useMemo(() => Date.now() + 185 * 1000, []);

  return (
    <div className="space-y-6">
      {/* Row 1: Buttons, Badges, CodeHash, HoldToConfirm */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Actions &amp; Safety Controls</CardTitle>
              <Badge tone="violet">{themeLabel}</Badge>
            </div>
            <CardDescription>Button hierarchy, HoldToConfirm, Dialog, and Toasts.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="primary">Primary Action</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="outline">Outline</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="danger">Danger</Button>
              <Button variant="secondary" loading>
                Signing
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--pg-border)]">
              <HoldToConfirmButton
                label="Hold to Trigger Release"
                holdDurationMs={900}
                onConfirm={() => {
                  setConfirmCount((c) => c + 1);
                  pushToast({
                    title: 'Release threshold confirmed',
                    description: 'Hold-to-confirm gesture completed.',
                    tone: 'success',
                  });
                }}
              />
              <Button variant="outline" size="sm" onClick={() => setDialogOpen(true)}>
                Open Dialog
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  pushToast({
                    title: 'Telemetry Toast',
                    description: 'Anchored proof hash verified locally.',
                    tone: 'info',
                  })
                }
              >
                Trigger Toast
              </Button>
              {confirmCount > 0 && <Badge tone="emerald">Confirmed x{confirmCount}</Badge>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Status Badges, Chain Telemetry &amp; Hash Chips</CardTitle>
            <CardDescription>
              Real RPC ChainBadge alongside cryptographic hash chips and seeded specimen tags.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="emerald" dot>
                Locked &amp; Verified
              </Badge>
              <Badge tone="amber" dot>
                Window Closing
              </Badge>
              <Badge tone="red" dot>
                Slashed
              </Badge>
              <Badge tone="violet">BN254 / EC</Badge>
              <Badge tone="neutral">Draft</Badge>
              <SeededBadge />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--pg-border)]">
              <ChainBadge />
              <CodeHash
                label="root"
                value="0xa4e91f0c8b72d65e3104f9a82b6c7d1e2f3a4b5c6d7e8f90a1b2c3d4e5f60718"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[var(--pg-border)]">
              <Countdown
                targetTimestampMs={targetTs}
                label="Release Window"
                warnBelowSeconds={300}
              />
              <ProgressRing value={3} max={5} label="Custodians (3/5)" tone="emerald" />
              <ProgressRing value={80} max={100} label="Abort (4/5)" tone="amber" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Row 2: Stepper & StatTiles */}
      <Card>
        <CardHeader>
          <CardTitle>Exam Lifecycle Stepper &amp; KPI Tiles</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Stepper
            steps={[
              { id: 'draft', label: 'Draft' },
              { id: 'locked', label: 'Locked' },
              { id: 'window_open', label: 'Window open' },
              { id: 'released', label: 'Released' },
              { id: 'running', label: 'Running' },
              { id: 'closed', label: 'Closed' },
              { id: 'audited', label: 'Audited' },
            ]}
            currentStepId="window_open"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <StatTile
              label="Threshold"
              value="3 / 5"
              hint="Feldman BN254 shares"
              badge={{ text: 'READY', tone: 'emerald' }}
              icon={<Shield className="h-4 w-4" aria-hidden="true" />}
            />
            <StatTile
              label="Tardos Length"
              value="160 bits"
              hint="4 slots/question x 40 questions"
              badge={{ text: 'N=100', tone: 'violet' }}
              icon={<Terminal className="h-4 w-4" aria-hidden="true" />}
            />
            <StatTile
              label="Abort Quorum"
              value="4 / 5"
              hint="Higher threshold emergency halt"
              badge={{ text: 'GUARDED', tone: 'amber' }}
            />
          </div>
        </CardContent>
      </Card>

      {/* Row 3: DataTable + Tabs + Skeleton + EmptyState */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>DataTable Specimen</CardTitle>
              <SeededBadge />
            </div>
            <CardDescription>
              Sortable columns with tabular numerals and hash chips.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DataTable
              columns={[
                {
                  key: 'centre',
                  header: 'Centre',
                  sortValue: (r) => r.centre,
                  render: (r) => <span className="font-medium">{r.centre}</span>,
                },
                {
                  key: 'shares',
                  header: 'Shares',
                  align: 'right',
                  sortValue: (r) => r.shares,
                  render: (r) => <span className="pg-mono tabular-nums">{r.shares}/5</span>,
                },
                {
                  key: 'merkleLeaf',
                  header: 'Leaf',
                  render: (r) => <CodeHash value={r.merkleLeaf} />,
                },
              ]}
              data={SPECIMEN_ROWS}
              getRowKey={(r) => `${r.centre}-${r.section}`}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tabs, Loading Skeleton &amp; EmptyState</CardTitle>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="empty">
              <TabsList>
                <TabsTrigger value="empty">Empty State</TabsTrigger>
                <TabsTrigger value="loading">Skeleton</TabsTrigger>
              </TabsList>
              <TabsContent value="empty">
                <EmptyState
                  title="No leaked artefacts submitted"
                  description="Upload a recovered PDF or text dump after exam close to run Tardos attribution."
                />
              </TabsContent>
              <TabsContent value="loading">
                <div className="space-y-2.5 py-2">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>

      {/* Row 4: Heatmap, Timeline, LiveFeed */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Custody Heatmap</CardTitle>
              <SeededBadge />
            </div>
          </CardHeader>
          <CardContent>
            <Heatmap
              rows={['Cust-1', 'Cust-2', 'Cust-3', 'Cust-4', 'Cust-5']}
              cols={['C-01', 'C-02', 'C-03']}
              cells={[
                { row: 'Cust-1', col: 'C-01', state: 'verified', label: 'OK' },
                { row: 'Cust-1', col: 'C-02', state: 'verified', label: 'OK' },
                { row: 'Cust-1', col: 'C-03', state: 'pending', label: 'WAIT' },
                { row: 'Cust-2', col: 'C-01', state: 'verified', label: 'OK' },
                { row: 'Cust-2', col: 'C-02', state: 'warning', label: 'LATE' },
                { row: 'Cust-3', col: 'C-01', state: 'verified', label: 'OK' },
                { row: 'Cust-4', col: 'C-03', state: 'error', label: 'SLASH' },
              ]}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Audit Timeline</CardTitle>
              <SeededBadge />
            </div>
          </CardHeader>
          <CardContent>
            <Timeline
              events={[
                {
                  id: '1',
                  title: 'Commitment Merkle root anchored',
                  timestamp: '08:00:12Z',
                  tone: 'emerald',
                  txHash: '0x4b7e12a98c03d441f8e765a3210b98c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1',
                },
                {
                  id: '2',
                  title: 'Release window opened',
                  timestamp: '08:30:00Z',
                  tone: 'amber',
                },
                {
                  id: '3',
                  title: 'Share #4 missed deadline',
                  timestamp: '08:45:00Z',
                  tone: 'red',
                },
              ]}
            />
          </CardContent>
        </Card>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--pg-muted)]">Telemetry Stream</span>
            <SeededBadge />
          </div>
          <LiveFeed
            title="LiveFeed Specimen"
            entries={[
              {
                id: 'f1',
                source: 'RELAY',
                timestamp: '08:31:04Z',
                message: 'Encrypted share delivered for C-01 / Sec A',
                tone: 'emerald',
              },
              {
                id: 'f2',
                source: 'CENTRE',
                timestamp: '08:31:09Z',
                message: 'Feldman commitment verified (3/3)',
                tone: 'violet',
              },
            ]}
          />
        </div>
      </div>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title="Custodian Share Verification"
        description="Modal specimen rendered with accessible focus and Escape dismissal."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => setDialogOpen(false)}>
              Acknowledge
            </Button>
          </>
        }
      >
        <p className="text-xs text-[var(--pg-muted)] leading-relaxed">
          All shares remain X25519 ECIES-encrypted in transit through the relay and are verified
          against BN254 Feldman commitments inside the centre node before reconstructing K(c,s) in
          memory.
        </p>
      </Dialog>
    </div>
  );
}

export function StyleguidePage({
  theme,
  onToggleTheme,
}: {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}) {
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--pg-text)]">
            PaperGuard Design System
          </h1>
          <p className="text-xs text-[var(--pg-muted)] mt-1">
            All 21 <code className="pg-mono text-[var(--pg-text)]">packages/ui</code> components
            shown in both skins: Control Room (#04070A) and Holographic HQ (#EEF0F3).
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onToggleTheme}>
          Toggle Shell Theme ({theme})
        </Button>
      </div>

      <section
        aria-label="Dark theme showcase"
        data-theme="dark"
        className="pg-theme-root rounded-xl border border-[var(--pg-border)] p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--pg-text)]">
            Control Room Surface (#04070A / #081017)
          </h2>
          <Badge tone="emerald">Primary Operations Mode</Badge>
        </div>
        <StyleguideShowcase themeLabel="Dark" />
      </section>

      <section
        aria-label="Light theme showcase"
        data-theme="light"
        className="pg-theme-root rounded-xl border border-[var(--pg-border)] p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--pg-text)]">
            Holographic HQ Surface (#EEF0F3)
          </h2>
          <Badge tone="amber">Editorial / Print Mode</Badge>
        </div>
        <StyleguideShowcase themeLabel="Light" />
      </section>
    </div>
  );
}
