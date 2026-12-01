import * as React from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  KeyRound,
  Printer,
  RefreshCw,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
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
  DataTable,
  EmptyState,
  ToastProvider,
  type ChainStatus,
  useToast,
} from '@paperguard/ui';
import { generateSeatExamPdf, type PrintableSection } from './lib/pdf.js';

interface SeatInfo {
  seatId: string;
  candidateName: string;
  centreIndex: number;
  attendanceStatus: string;
  printedAt: string | null;
}

interface PrintQueueItem {
  seatId: string;
  candidateName: string;
  status: 'queued' | 'generating' | 'printed' | 'cancelled_on_abort';
  copies: number;
  pdfHash?: string;
  layoutMarks?: string;
  blobUrl?: string;
}

interface PrintJobLogEntry {
  id: string;
  operator: string;
  seatId: string;
  timestamp: string;
  copies: number;
  pdfHash: string;
  status: 'printed' | 'reprint' | 'cancelled_on_abort';
  anchorTxHash?: string;
}

const DEFAULT_CENTRE_URLS = [
  'http://127.0.0.1:4021',
  'http://127.0.0.1:4022',
  'http://127.0.0.1:4023',
];

const API_URL =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL ??
  'http://127.0.0.1:4000';

function PrintStationInner() {
  const { pushToast } = useToast();
  const [_chainStatus, setChainStatus] = React.useState<ChainStatus>({
    connected: false,
    blockNumber: null,
    chainId: null,
    blockTimestampSec: null,
  });

  const [operatorName, setOperatorName] = React.useState('print.ops');
  const [centreIndex, setCentreIndex] = React.useState(0);
  const [examId, setExamId] = React.useState('202601');
  const [centreCredential, setCentreCredential] = React.useState('');
  const [consoleBearer, setConsoleBearer] = React.useState<string | null>(null);
  const [staffUsername, setStaffUsername] = React.useState('print.ops');
  const [staffPassword, setStaffPassword] = React.useState('');
  const [staffTotp, setStaffTotp] = React.useState('');
  const [apiToken, setApiToken] = React.useState<string | null>(null);

  // Strict RAM-only decrypted sections & per-seat codewords (never stored in localStorage/disk)
  const [ramSections, setRamSections] = React.useState<PrintableSection[] | null>(null);
  const [ramSeatMarks, setRamSeatMarks] = React.useState<
    Array<{ seatId: string; seatCodewordHex: string }>
  >([]);
  const [offlineMode, setOfflineMode] = React.useState(false);
  const [examState, setExamState] = React.useState<string>('Unknown');
  const [seats, setSeats] = React.useState<SeatInfo[]>([]);
  const [queue, setQueue] = React.useState<PrintQueueItem[]>([]);
  const [jobLog, setJobLog] = React.useState<PrintJobLogEntry[]>([]);
  const [queueRunning, setQueueRunning] = React.useState(false);
  const [anchorBusy, setAnchorBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const centreUrl = DEFAULT_CENTRE_URLS[centreIndex] ?? DEFAULT_CENTRE_URLS[0]!;
  const isAborted = examState === 'Aborted';

  const loadExamMetadata = React.useCallback(async () => {
    if (offlineMode) return;
    try {
      const exRes = await fetch(`${API_URL}/exams/${encodeURIComponent(examId)}`);
      if (exRes.ok) {
        const exData = (await exRes.json()) as { exam: { state: string } };
        setExamState(exData.exam.state);
      }
      if (apiToken) {
        const sRes = await fetch(
          `${API_URL}/exams/${encodeURIComponent(examId)}/seats?centreIndex=${centreIndex}&limit=200`,
          { headers: { Authorization: `Bearer ${apiToken}` } },
        );
        if (sRes.ok) {
          const sData = (await sRes.json()) as { seats: SeatInfo[] };
          setSeats(sData.seats);
        }
      }
    } catch {
      // handled cleanly by UI states
    }
  }, [apiToken, centreIndex, examId, offlineMode]);

  React.useEffect(() => {
    void loadExamMetadata();
  }, [loadExamMetadata]);

  const handleStaffLogin = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErrorMsg(null);
    try {
      const res = await fetch(`${API_URL}/auth/staff/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: staffUsername,
          password: staffPassword,
          totpCode: staffTotp,
        }),
      });
      const json = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !json.token) throw new Error(json.error ?? `HTTP ${res.status}`);
      setApiToken(json.token);
      setStaffPassword('');
      setStaffTotp('');
      pushToast({ title: 'Print Operator authenticated on API', tone: 'success' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Staff auth failed');
    }
  };

  const handleUnsealIntoMemory = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErrorMsg(null);
    try {
      // Check abort state before unsealing
      const exRes = await fetch(`${API_URL}/exams/${encodeURIComponent(examId)}`);
      if (exRes.ok) {
        const exData = (await exRes.json()) as { exam: { state: string } };
        setExamState(exData.exam.state);
        if (exData.exam.state === 'Aborted') {
          throw new Error(`Exam #${examId} is Aborted on-chain; print unseal blocked.`);
        }
      }

      // Unlock centre-node session via passphrase or consoleToken
      let bearer = '';
      const passRes = await fetch(`${centreUrl}/console/unlock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase: centreCredential }),
      });
      if (passRes.ok) {
        bearer = ((await passRes.json()) as { token: string }).token;
      } else {
        const tokRes = await fetch(`${centreUrl}/console/unlock`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ consoleToken: centreCredential }),
        });
        if (!tokRes.ok) {
          throw new Error('Invalid centre passphrase or console token');
        }
        bearer = ((await tokRes.json()) as { token: string }).token;
      }

      const paperRes = await fetch(`${centreUrl}/console/exams/${encodeURIComponent(examId)}`, {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      const paperJson = (await paperRes.json()) as {
        sections?: PrintableSection[];
        seatMarks?: Array<{ seatId: string; seatCodewordHex: string }>;
        error?: string;
      };
      if (!paperRes.ok || !paperJson.sections) {
        throw new Error(paperJson.error ?? 'Failed to fetch in-memory sections');
      }

      setConsoleBearer(bearer);
      setRamSections(paperJson.sections);
      setRamSeatMarks(paperJson.seatMarks ?? []);
      setCentreCredential('');

      // Seed print queue from assigned centre seats (or seatMarks if API token not used yet)
      const seatList: SeatInfo[] =
        seats.length > 0
          ? seats
          : (paperJson.seatMarks ?? []).map((m) => ({
              seatId: m.seatId,
              candidateName: m.seatId,
              centreIndex,
              attendanceStatus: 'registered',
              printedAt: null,
            }));

      setQueue(
        seatList.map((s) => ({
          seatId: s.seatId,
          candidateName: s.candidateName,
          status: 'queued',
          copies: 0,
        })),
      );
      pushToast({
        title: 'Decrypted sections loaded in Print Station RAM',
        description: 'Ready for offline air-gapped PDF generation.',
        tone: 'success',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unseal failed');
    }
  };

  const generateForSeat = async (seatId: string, candidateName: string, copyNumber: number) => {
    if (!ramSections) return;
    const mark = ramSeatMarks.find((m) => m.seatId === seatId);
    const result = await generateSeatExamPdf({
      examId,
      centreIndex,
      seatId,
      candidateName,
      seatCodewordHex: mark?.seatCodewordHex ?? seatId,
      copyNumber,
      sections: ramSections,
    });
    const copyBytes = new Uint8Array(result.pdfBytes.byteLength);
    copyBytes.set(result.pdfBytes);
    const blobUrl = URL.createObjectURL(new Blob([copyBytes.buffer], { type: 'application/pdf' }));
    return { ...result, blobUrl };
  };

  const handleRunQueue = async () => {
    if (!ramSections || isAborted) return;
    setQueueRunning(true);
    setErrorMsg(null);
    try {
      for (let i = 0; i < queue.length; i++) {
        // Re-check online abort state if not strictly air-gapped
        if (!offlineMode) {
          const exRes = await fetch(`${API_URL}/exams/${encodeURIComponent(examId)}`);
          if (exRes.ok) {
            const st = ((await exRes.json()) as { exam: { state: string } }).exam.state;
            setExamState(st);
            if (st === 'Aborted') {
              setQueue((prev) =>
                prev.map((q) =>
                  q.status === 'queued' ? { ...q, status: 'cancelled_on_abort' } : q,
                ),
              );
              setJobLog((prev) => [
                {
                  id: `cancel-${Date.now()}`,
                  operator: operatorName,
                  seatId: 'ALL_QUEUED',
                  timestamp: new Date().toISOString(),
                  copies: 0,
                  pdfHash: '0x' + '00'.repeat(32),
                  status: 'cancelled_on_abort',
                },
                ...prev,
              ]);
              setErrorMsg('Print queue halted: exam transitioned to Aborted on-chain.');
              break;
            }
          }
        }

        const item = queue[i]!;
        if (item.status === 'printed' || item.status === 'cancelled_on_abort') continue;

        setQueue((prev) =>
          prev.map((q) => (q.seatId === item.seatId ? { ...q, status: 'generating' } : q)),
        );
        const generated = await generateForSeat(item.seatId, item.candidateName, item.copies + 1);
        if (!generated) continue;

        setQueue((prev) =>
          prev.map((q) =>
            q.seatId === item.seatId
              ? {
                  ...q,
                  status: 'printed',
                  copies: q.copies + 1,
                  pdfHash: generated.pdfHashHex,
                  layoutMarks: generated.layoutMarkSummary,
                  blobUrl: generated.blobUrl,
                }
              : q,
          ),
        );

        setJobLog((prev) => [
          {
            id: `job-${item.seatId}-${Date.now()}`,
            operator: operatorName,
            seatId: item.seatId,
            timestamp: new Date().toISOString(),
            copies: item.copies + 1,
            pdfHash: generated.pdfHashHex,
            status: 'printed',
          },
          ...prev,
        ]);

        if (!offlineMode && apiToken) {
          await fetch(
            `${API_URL}/exams/${encodeURIComponent(examId)}/seats/${encodeURIComponent(item.seatId)}/printed`,
            { method: 'PATCH', headers: { Authorization: `Bearer ${apiToken}` } },
          ).catch(() => {});
        }
      }
      await loadExamMetadata();
    } finally {
      setQueueRunning(false);
    }
  };

  const handleReprint = async (item: PrintQueueItem) => {
    if (isAborted || !ramSections) return;
    const nextCopy = item.copies + 1;
    const generated = await generateForSeat(item.seatId, item.candidateName, nextCopy);
    if (!generated) return;
    setQueue((prev) =>
      prev.map((q) =>
        q.seatId === item.seatId
          ? {
              ...q,
              copies: nextCopy,
              pdfHash: generated.pdfHashHex,
              layoutMarks: generated.layoutMarkSummary,
              blobUrl: generated.blobUrl,
            }
          : q,
      ),
    );
    setJobLog((prev) => [
      {
        id: `reprint-${item.seatId}-${Date.now()}`,
        operator: operatorName,
        seatId: item.seatId,
        timestamp: new Date().toISOString(),
        copies: nextCopy,
        pdfHash: generated.pdfHashHex,
        status: 'reprint',
      },
      ...prev,
    ]);
  };

  const handleCancelOnAbort = async () => {
    setErrorMsg(null);
    const exRes = await fetch(`${API_URL}/exams/${encodeURIComponent(examId)}`);
    if (exRes.ok) {
      const st = ((await exRes.json()) as { exam: { state: string } }).exam.state;
      setExamState(st);
      if (st !== 'Aborted') {
        setErrorMsg(
          `Cannot invoke abort cancellation: on-chain state is ${st} (requires Aborted).`,
        );
        return;
      }
    }
    setQueue((prev) =>
      prev.map((q) => (q.status === 'queued' ? { ...q, status: 'cancelled_on_abort' } : q)),
    );
    setRamSections(null);
    setJobLog((prev) => [
      {
        id: `abort-cancel-${Date.now()}`,
        operator: operatorName,
        seatId: 'PRINT_STATION_PURGE',
        timestamp: new Date().toISOString(),
        copies: 0,
        pdfHash: '0x' + '00'.repeat(32),
        status: 'cancelled_on_abort',
      },
      ...prev,
    ]);
    pushToast({ title: 'Print run cancelled & RAM purged for Aborted exam', tone: 'warning' });
  };

  const handleAnchorJobBatch = async () => {
    if (!consoleBearer || jobLog.length === 0) return;
    if (offlineMode) {
      setErrorMsg('Disable Offline Air-Gap Mode before anchoring Print Job Log on-chain.');
      return;
    }
    setAnchorBusy(true);
    setErrorMsg(null);
    try {
      const unanchored = jobLog.filter((j) => !j.anchorTxHash);
      if (unanchored.length === 0) return;
      const res = await fetch(`${centreUrl}/print/anchor-batch`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${consoleBearer}`,
        },
        body: JSON.stringify({
          examId,
          jobRecords: unanchored.map((j) => ({
            seatId: j.seatId,
            pdfHash: j.pdfHash,
            operator: j.operator,
            copies: j.copies,
            status: j.status,
            timestamp: j.timestamp,
          })),
        }),
      });
      const json = (await res.json()) as { txHash?: string; error?: string };
      if (!res.ok || !json.txHash) throw new Error(json.error ?? `HTTP ${res.status}`);
      setJobLog((prev) =>
        prev.map((j) => (!j.anchorTxHash ? { ...j, anchorTxHash: json.txHash } : j)),
      );
      pushToast({
        title: 'Print job batch anchored on AuditLog',
        description: `tx ${json.txHash.slice(0, 12)}…`,
        tone: 'success',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Anchor failed');
    } finally {
      setAnchorBusy(false);
    }
  };

  const reconciliationRows = React.useMemo(() => {
    const queueBySeat = new Map(queue.map((q) => [q.seatId, q]));
    const allSeatIds = Array.from(
      new Set([...seats.map((s) => s.seatId), ...queue.map((q) => q.seatId)]),
    );
    return allSeatIds.map((seatId) => {
      const seat = seats.find((s) => s.seatId === seatId);
      const q = queueBySeat.get(seatId);
      const copies = q?.copies ?? (seat?.printedAt ? 1 : 0);
      const present = seat?.attendanceStatus === 'present';
      const mismatch = (copies > 0 && !present) || (copies === 0 && present) || copies > 1;
      const reason =
        copies > 1
          ? `Multiple copies printed (${copies})`
          : copies > 0 && !present
            ? 'Printed copy without Present attendance'
            : copies === 0 && present
              ? 'Present candidate lacks printed booklet'
              : copies === 1 && present
                ? 'Reconciled'
                : 'Awaiting print & attendance';
      return { seatId, copies, attendance: seat?.attendanceStatus ?? 'unknown', mismatch, reason };
    });
  }, [queue, seats]);

  const printedCount = queue.filter((q) => q.status === 'printed').length;

  return (
    <div className="pg-theme-root pg-grid-bg min-h-screen flex flex-col">
      <header className="sticky top-0 z-30 border-b border-[var(--pg-border)] bg-[var(--pg-surface)]/95 backdrop-blur-sm px-4 py-2.5 lg:px-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--pg-violet-border)] bg-[var(--pg-violet-bg)] text-[var(--pg-violet-text)]">
            <Printer className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--pg-text)]">
              PaperGuard Offline Print Station
            </div>
            <div className="pg-mono text-[10px] text-[var(--pg-muted)]">
              Per-Seat PDF Layout Marks · In-Memory Only
            </div>
          </div>
          {!offlineMode ? (
            <ChainBadge onStatusChange={setChainStatus} />
          ) : (
            <Badge tone="amber" data-testid="print-offline-badge">
              <WifiOff className="h-3 w-3 mr-1" aria-hidden="true" />
              OFFLINE AIR-GAP MODE
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isAborted ? 'red' : 'emerald'}>On-chain State: {examState}</Badge>
          <Button
            variant={offlineMode ? 'secondary' : 'outline'}
            size="sm"
            data-testid="toggle-offline-btn"
            onClick={() => setOfflineMode((v) => !v)}
          >
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            <span title="Toggles simulated air-gap mode in the Print Station UI (does not alter OS network interfaces)">
              {offlineMode ? 'Air-Gap Lock Active (Reconnect)' : 'Simulate Air-Gap (Offline Print)'}
            </span>
          </Button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6 lg:px-8 space-y-6">
        {/* Honest Residual Risk Banner */}
        <div className="rounded-lg border border-[var(--pg-amber-border)] bg-[var(--pg-amber-bg)] p-3.5 text-xs text-[var(--pg-amber-text)]">
          <strong>Residual Security Risk Notice:</strong> Print Station decrypts into memory at
          release time and embeds per-seat layout/spacing + order/option marks for traceability,{' '}
          <strong>not</strong> copy prevention — a legitimate holder can still photograph a physical
          printout.
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="print-error-banner"
            className="flex items-start gap-2 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Release Unseal & Operator Auth */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle>1. Unseal Centre Paper into Print RAM</CardTitle>
              <CardDescription>
                Fetch decrypted sections from Centre Node at release time (never written to server
                disk).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleUnsealIntoMemory(e)} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label
                      htmlFor="print-exam-id"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      Exam ID
                    </label>
                    <input
                      id="print-exam-id"
                      type="text"
                      value={examId}
                      onChange={(e) => setExamId(e.target.value)}
                      data-testid="print-exam-input"
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="print-centre-idx"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      Centre Node
                    </label>
                    <select
                      id="print-centre-idx"
                      value={centreIndex}
                      onChange={(e) => setCentreIndex(Number(e.target.value))}
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)]"
                    >
                      {[0, 1, 2].map((i) => (
                        <option key={i} value={i}>
                          Centre {i + 1}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="print-operator"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      Operator Label
                    </label>
                    <input
                      id="print-operator"
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="print-centre-cred"
                    className="block text-[11px] text-[var(--pg-muted)] mb-1"
                  >
                    Centre Passphrase or Console Token
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="print-centre-cred"
                      type="password"
                      required
                      value={centreCredential}
                      onChange={(e) => setCentreCredential(e.target.value)}
                      data-testid="print-credential-input"
                      className="h-9 flex-1 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)]"
                    />
                    <Button type="submit" variant="primary" data-testid="print-unseal-btn">
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Unseal to RAM</span>
                    </Button>
                  </div>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>2. Staff API Auth (For Attendance Reconciliation)</CardTitle>
              <CardDescription>
                Authenticate `print.ops` (Password + TOTP) to sync attendance for printed-vs-present
                checks.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {apiToken ? (
                <div className="flex items-center justify-between rounded-md border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] p-3 text-xs text-[var(--pg-emerald-text)]">
                  <span>API Staff Session Active ({seats.length} centre seats loaded)</span>
                  <Button variant="outline" size="sm" onClick={() => void loadExamMetadata()}>
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Refresh Attendance</span>
                  </Button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleStaffLogin(e)}
                  className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end"
                >
                  <div>
                    <label
                      htmlFor="print-staff-user"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      Username
                    </label>
                    <input
                      id="print-staff-user"
                      type="text"
                      value={staffUsername}
                      onChange={(e) => setStaffUsername(e.target.value)}
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="print-staff-pass"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      Password
                    </label>
                    <input
                      id="print-staff-pass"
                      type="password"
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                      data-testid="print-staff-pass-input"
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="print-staff-totp"
                      className="block text-[11px] text-[var(--pg-muted)] mb-1"
                    >
                      6-digit TOTP
                    </label>
                    <input
                      id="print-staff-totp"
                      type="text"
                      value={staffTotp}
                      onChange={(e) => setStaffTotp(e.target.value)}
                      data-testid="print-staff-totp-input"
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                    />
                  </div>
                  <Button type="submit" variant="secondary" data-testid="print-staff-login-btn">
                    Sign In
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Print Queue */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>
                  Per-Seat Print Queue ({printedCount}/{queue.length} PDFs built)
                </CardTitle>
                <CardDescription>
                  Each booklet receives distinct `pdf-lib` micro-spacing/layout marks plus centre
                  order/option/synonym marks.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  loading={queueRunning}
                  disabled={!ramSections || isAborted || queue.length === 0}
                  data-testid="print-start-queue-btn"
                  onClick={() => void handleRunQueue()}
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Generate Per-Seat PDFs</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={anchorBusy}
                  disabled={offlineMode || jobLog.length === 0}
                  data-testid="print-anchor-batch-btn"
                  onClick={() => void handleAnchorJobBatch()}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Anchor Job Log Batch On-Chain</span>
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  data-testid="print-cancel-abort-btn"
                  onClick={() => void handleCancelOnAbort()}
                >
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cancel on On-Chain Abort</span>
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {queue.length > 0 && (
              <div className="w-full h-2.5 rounded-full bg-[var(--pg-surface-elevated)] overflow-hidden">
                <div
                  className="h-full bg-[var(--pg-emerald)] transition-all"
                  style={{ width: `${Math.round((printedCount / queue.length) * 100)}%` }}
                />
              </div>
            )}

            {queue.length === 0 ? (
              <EmptyState
                title="No print queue loaded"
                description="Unseal a Released/Running exam above to queue per-seat PDF booklets."
              />
            ) : (
              <DataTable
                data={queue}
                getRowKey={(r) => r.seatId}
                columns={[
                  {
                    key: 'seat',
                    header: 'Seat ID',
                    render: (r) => <span className="pg-mono font-semibold">{r.seatId}</span>,
                  },
                  {
                    key: 'status',
                    header: 'Queue Status',
                    render: (r) => (
                      <Badge
                        tone={
                          r.status === 'printed'
                            ? 'emerald'
                            : r.status === 'cancelled_on_abort'
                              ? 'red'
                              : 'amber'
                        }
                      >
                        {r.status} (copies: {r.copies})
                      </Badge>
                    ),
                  },
                  {
                    key: 'marks',
                    header: 'Layout Marks',
                    render: (r) => (
                      <span className="pg-mono text-[11px] text-[var(--pg-muted)]">
                        {r.layoutMarks ?? '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'hash',
                    header: 'PDF SHA-256',
                    render: (r) => (r.pdfHash ? <CodeHash value={r.pdfHash} /> : '—'),
                  },
                  {
                    key: 'actions',
                    header: 'Actions',
                    render: (r) => (
                      <div className="flex gap-2">
                        {r.blobUrl && (
                          <a
                            href={r.blobUrl}
                            download={`paper-${examId}-${r.seatId}-copy${r.copies}.pdf`}
                            className="inline-flex items-center gap-1 rounded border border-[var(--pg-border)] px-2 py-1 text-[11px] text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)]"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            PDF
                          </a>
                        )}
                        {r.status === 'printed' && !isAborted && (
                          <Button
                            variant="outline"
                            size="sm"
                            data-testid={`reprint-${r.seatId}`}
                            onClick={() => void handleReprint(r)}
                          >
                            Reprint
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            )}
          </CardContent>
        </Card>

        {/* Job Log + Printed-vs-Present Reconciliation */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Print Job Audit Log</CardTitle>
              <CardDescription>
                Records operator, timestamp, copies, PDF hash, reprints, cancellations, and anchor
                TX.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {jobLog.length === 0 ? (
                <EmptyState
                  title="No print jobs executed yet"
                  description="Run the print queue to populate tamper-evident job log entries."
                />
              ) : (
                <DataTable
                  data={jobLog}
                  getRowKey={(r) => r.id}
                  columns={[
                    {
                      key: 'who',
                      header: 'Operator / Seat',
                      render: (r) => (
                        <div className="text-xs">
                          <span className="font-semibold">{r.seatId}</span>
                          <div className="text-[11px] text-[var(--pg-muted)]">{r.operator}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'status',
                      header: 'Event / Copies',
                      render: (r) => (
                        <Badge tone={r.status === 'cancelled_on_abort' ? 'red' : 'violet'}>
                          {r.status} ×{r.copies}
                        </Badge>
                      ),
                    },
                    {
                      key: 'pdf',
                      header: 'PDF / Anchor TX',
                      render: (r) => (
                        <div className="flex flex-col gap-1">
                          <CodeHash value={r.pdfHash} label="PDF" />
                          {r.anchorTxHash && <CodeHash value={r.anchorTxHash} label="TX" />}
                        </div>
                      ),
                    },
                  ]}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Printed vs Present Reconciliation</CardTitle>
              <CardDescription>
                Flags mismatch whenever printed copies diverge from marked Present candidates.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {reconciliationRows.length === 0 ? (
                <EmptyState
                  title="No reconciliation data yet"
                  description="Load centre seats via Staff Auth or unseal exam to compare printed copies."
                />
              ) : (
                <DataTable
                  data={reconciliationRows}
                  getRowKey={(r) => r.seatId}
                  columns={[
                    {
                      key: 'seat',
                      header: 'Seat',
                      render: (r) => <span className="pg-mono text-xs">{r.seatId}</span>,
                    },
                    {
                      key: 'counts',
                      header: 'Copies / Att',
                      render: (r) => (
                        <span className="pg-mono text-xs">
                          {r.copies} / {r.attendance}
                        </span>
                      ),
                    },
                    {
                      key: 'flag',
                      header: 'Status',
                      render: (r) =>
                        r.mismatch ? (
                          <Badge tone="red" data-testid={`mismatch-${r.seatId}`}>
                            <ShieldAlert className="h-3 w-3 mr-1" aria-hidden="true" />
                            MISMATCH: {r.reason}
                          </Badge>
                        ) : (
                          <Badge tone="emerald">{r.reason}</Badge>
                        ),
                    },
                  ]}
                />
              )}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <PrintStationInner />
    </ToastProvider>
  );
}
