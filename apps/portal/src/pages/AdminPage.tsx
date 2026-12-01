import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  KeyRound,
  QrCode,
  Search,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
  DataTable,
  Dialog,
  EmptyState,
  Skeleton,
  StatTile,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from '@paperguard/ui';
import {
  downloadAdmitCardPdfBlob,
  fetchAdmitCardPreview,
  fetchCentres,
  fetchExamSeats,
  importCandidatesCsv,
  loginStaffApi,
  markSeatAttendance,
  unlockBoardSiweToken,
  type AdmitCardPreview,
  type ApiCandidateSeat,
  type ApiExamRecord,
  type CsvImportResult,
} from '../lib/api.js';

export interface AdminPageProps {
  activeExam: ApiExamRecord | null;
}

const SAMPLE_CSV = [
  'seatId,centreIndex,candidateName,email',
  'C00-S01,0,Aarav Sharma,aarav.sharma@example.edu',
  'C00-S02,0,Diya Nair,diya.nair@example.edu',
  'C01-S01,1,Kabir Mehta,kabir.mehta@example.edu',
  'C02-S01,2,Meera Iyer,meera.iyer@example.edu',
  'C00-S02,0,Duplicate Seat Conflict,dup@example.edu',
  ',1,Missing Seat ID,bad@example.edu',
].join('\n');

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function AdminPage({ activeExam }: AdminPageProps) {
  const qc = useQueryClient();
  const { pushToast } = useToast();

  // Auth state (Board SIWE or Staff Password + TOTP)
  const [authMode, setAuthMode] = React.useState<'board' | 'staff'>('board');
  const [boardPassphrase, setBoardPassphrase] = React.useState('');
  const [staffUser, setStaffUser] = React.useState('board_admin');
  const [staffPassword, setStaffPassword] = React.useState('');
  const [staffTotp, setStaffTotp] = React.useState('');
  const [apiToken, setApiToken] = React.useState<string>('');
  const [authRoleLabel, setAuthRoleLabel] = React.useState<string>('');
  const [authBusy, setAuthBusy] = React.useState(false);

  // Seats filter/pagination state
  const [search, setSearch] = React.useState('');
  const [centreFilter, setCentreFilter] = React.useState('all');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [conflictOnly, setConflictOnly] = React.useState(false);
  const [sortBy, setSortBy] = React.useState<
    'seatId' | 'candidateName' | 'centreIndex' | 'attendanceStatus'
  >('seatId');
  const [sortDir, setSortDir] = React.useState<'asc' | 'desc'>('asc');
  const [page, setPage] = React.useState(1);

  // CSV Import state
  const [csvText, setCsvText] = React.useState(SAMPLE_CSV);
  const [importing, setImporting] = React.useState(false);
  const [importResult, setImportResult] = React.useState<CsvImportResult | null>(null);

  // Admit card QR preview modal state
  const [previewCard, setPreviewCard] = React.useState<AdmitCardPreview | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);

  const centresQuery = useQuery({
    queryKey: ['centres'],
    queryFn: fetchCentres,
  });

  const seatsQuery = useQuery({
    queryKey: [
      'admin-seats',
      activeExam?.examId,
      apiToken,
      search,
      centreFilter,
      statusFilter,
      conflictOnly,
      sortBy,
      sortDir,
      page,
    ],
    enabled: Boolean(activeExam?.examId && apiToken),
    queryFn: () =>
      fetchExamSeats(activeExam!.examId, apiToken, {
        search: search || undefined,
        centreIndex: centreFilter,
        status: statusFilter,
        conflictOnly,
        sortBy,
        sortDir,
        page,
        limit: 10,
      }),
  });

  async function handleUnlockBoard(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const res = await unlockBoardSiweToken(boardPassphrase);
      setApiToken(res.token);
      setAuthRoleLabel(`Board SIWE (${res.address.slice(0, 10)}...)`);
      pushToast({
        title: 'Admin session authenticated',
        description: 'Board SIWE token active.',
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Board SIWE unlock failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleStaffLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const res = await loginStaffApi(staffUser, staffPassword, staffTotp);
      setApiToken(res.token);
      setAuthRoleLabel(`${res.role} (${staffUser})`);
      pushToast({
        title: 'Staff authenticated',
        description: `Signed in as ${res.role}.`,
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Staff login failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCsvUploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  }

  async function handleImportCsv() {
    if (!activeExam || !apiToken) return;
    setImporting(true);
    try {
      const result = await importCandidatesCsv(activeExam.examId, csvText, apiToken);
      setImportResult(result);
      void qc.invalidateQueries({ queryKey: ['admin-seats'] });
      pushToast({
        title: 'Candidate CSV processed',
        description: `${result.importedCount} imported, ${result.conflictCount} conflicts, ${result.errorCount} validation errors.`,
        tone: result.errorCount > 0 || result.conflictCount > 0 ? 'warning' : 'success',
      });
    } catch (err) {
      pushToast({
        title: 'CSV import failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleAttendance(seatId: string, status: 'present' | 'absent') {
    if (!activeExam || !apiToken) return;
    try {
      await markSeatAttendance(activeExam.examId, seatId, status, apiToken);
      void qc.invalidateQueries({ queryKey: ['admin-seats'] });
      pushToast({ title: `Seat ${seatId} marked ${status}`, tone: 'success' });
    } catch (err) {
      pushToast({
        title: 'Attendance update failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    }
  }

  async function handleOpenPreview(seatId: string) {
    if (!activeExam || !apiToken) return;
    setPreviewLoading(true);
    try {
      const preview = await fetchAdmitCardPreview(activeExam.examId, seatId, apiToken);
      setPreviewCard(preview);
    } catch (err) {
      pushToast({
        title: 'Admit card preview failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleDownloadAdmitPdf(seatId: string) {
    if (!activeExam || !apiToken) return;
    try {
      const blob = await downloadAdmitCardPdfBlob(activeExam.examId, seatId, apiToken);
      downloadBlob(blob, `${activeExam.examId}-${seatId}-admit-card.pdf`);
    } catch (err) {
      pushToast({
        title: 'PDF download failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Board Admin — Centres, Candidates &amp; Seats
          </h1>
          <p className="mt-1 text-sm text-[var(--pg-muted)]">
            Manage registered centres, import candidates via CSV with conflict detection, mark
            attendance, and issue QR admit card PDFs.
          </p>
        </div>
        {apiToken ? (
          <Badge tone="emerald">Authenticated: {authRoleLabel}</Badge>
        ) : (
          <Badge tone="amber">Authentication Required for Seat Roster</Badge>
        )}
      </div>

      {/* Authentication Gate Card */}
      {!apiToken && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[var(--pg-accent)]" />
              Authenticate Admin Session
            </CardTitle>
            <CardDescription>
              Unlock via Board Node SIWE key or Staff Password + TOTP to view and modify candidate
              seats.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-2">
              <Button
                variant={authMode === 'board' ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setAuthMode('board')}
              >
                Board Keystore SIWE
              </Button>
              <Button
                variant={authMode === 'staff' ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setAuthMode('staff')}
              >
                Staff Password + TOTP
              </Button>
            </div>

            {authMode === 'board' ? (
              <form onSubmit={handleUnlockBoard} className="flex flex-wrap items-end gap-3">
                <div className="min-w-64 flex-1">
                  <label
                    htmlFor="admin-board-passphrase"
                    className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                  >
                    Board Node Keystore Passphrase
                  </label>
                  <input
                    id="admin-board-passphrase"
                    type="password"
                    required
                    value={boardPassphrase}
                    onChange={(e) => setBoardPassphrase(e.target.value)}
                    placeholder="Enter board passphrase"
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 py-2 text-sm text-[var(--pg-text)]"
                  />
                </div>
                <Button type="submit" disabled={authBusy} data-testid="admin-board-unlock-btn">
                  {authBusy ? 'Signing SIWE...' : 'Unlock Admin API'}
                </Button>
              </form>
            ) : (
              <form
                onSubmit={handleStaffLogin}
                className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end"
              >
                <div>
                  <label
                    htmlFor="admin-staff-user"
                    className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                  >
                    Username
                  </label>
                  <input
                    id="admin-staff-user"
                    value={staffUser}
                    onChange={(e) => setStaffUser(e.target.value)}
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 py-2 text-sm text-[var(--pg-text)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="admin-staff-pass"
                    className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                  >
                    Password
                  </label>
                  <input
                    id="admin-staff-pass"
                    type="password"
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 py-2 text-sm text-[var(--pg-text)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="admin-staff-totp"
                    className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                  >
                    6-digit TOTP
                  </label>
                  <input
                    id="admin-staff-totp"
                    value={staffTotp}
                    onChange={(e) => setStaffTotp(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 py-2 text-sm text-[var(--pg-text)]"
                  />
                </div>
                <Button type="submit" disabled={authBusy}>
                  {authBusy ? 'Verifying...' : 'Sign In'}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="seats">
        <TabsList>
          <TabsTrigger value="seats">Seat Allocation &amp; Attendance</TabsTrigger>
          <TabsTrigger value="import">Candidate CSV Import</TabsTrigger>
          <TabsTrigger value="centres">
            Centres Directory ({centresQuery.data?.length ?? 0})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="seats" className="space-y-4">
          {!activeExam ? (
            <EmptyState
              title="No active exam selected"
              description="Select or create an exam from Mission Control or Exam Setup first."
            />
          ) : !apiToken ? (
            <EmptyState
              title="Roster locked"
              description="Authenticate above using Board SIWE or Staff credentials to inspect seat allocations and generate admit cards."
            />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatTile label="Filtered Seats" value={seatsQuery.data?.total ?? '—'} />
                <StatTile label="Marked Present" value={seatsQuery.data?.presentCount ?? '—'} />
                <StatTile label="Admit Printed" value={seatsQuery.data?.printedCount ?? '—'} />
                <StatTile
                  label="Seat Conflicts"
                  value={seatsQuery.data?.conflictCount ?? '—'}
                  hint={
                    (seatsQuery.data?.conflictCount ?? 0) > 0
                      ? 'Resolve before exam start'
                      : 'No conflicts'
                  }
                  badge={{
                    text: (seatsQuery.data?.conflictCount ?? 0) > 0 ? 'CONFLICTS' : 'CLEAN',
                    tone: (seatsQuery.data?.conflictCount ?? 0) > 0 ? 'red' : 'emerald',
                  }}
                />
              </div>

              <Card>
                <CardContent className="pt-5 space-y-4">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-5 items-end">
                    <div className="md:col-span-2">
                      <label
                        htmlFor="seat-search"
                        className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                      >
                        Search Seat ID, Name, Email
                      </label>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--pg-muted)]" />
                        <input
                          id="seat-search"
                          value={search}
                          onChange={(e) => {
                            setSearch(e.target.value);
                            setPage(1);
                          }}
                          placeholder="C00-S01 or Aarav..."
                          className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] pl-8 pr-3 py-2 text-sm text-[var(--pg-text)]"
                        />
                      </div>
                    </div>
                    <div>
                      <label
                        htmlFor="seat-centre-filter"
                        className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                      >
                        Centre
                      </label>
                      <select
                        id="seat-centre-filter"
                        value={centreFilter}
                        onChange={(e) => {
                          setCentreFilter(e.target.value);
                          setPage(1);
                        }}
                        className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-2 text-sm text-[var(--pg-text)]"
                      >
                        <option value="all">All Centres</option>
                        <option value="0">Centre 0</option>
                        <option value="1">Centre 1</option>
                        <option value="2">Centre 2</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="seat-status-filter"
                        className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                      >
                        Attendance
                      </label>
                      <select
                        id="seat-status-filter"
                        value={statusFilter}
                        onChange={(e) => {
                          setStatusFilter(e.target.value);
                          setPage(1);
                        }}
                        className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-2 text-sm text-[var(--pg-text)]"
                      >
                        <option value="all">All Statuses</option>
                        <option value="registered">Registered</option>
                        <option value="present">Present</option>
                        <option value="absent">Absent</option>
                      </select>
                    </div>
                    <div className="flex items-center justify-between gap-2 pb-1">
                      <label className="flex items-center gap-2 text-xs text-[var(--pg-text)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={conflictOnly}
                          onChange={(e) => {
                            setConflictOnly(e.target.checked);
                            setPage(1);
                          }}
                        />
                        Conflicts only
                      </label>
                      <select
                        aria-label="Sort seats by"
                        value={`${sortBy}:${sortDir}`}
                        onChange={(e) => {
                          const [col, dir] = e.target.value.split(':') as [
                            typeof sortBy,
                            'asc' | 'desc',
                          ];
                          setSortBy(col);
                          setSortDir(dir);
                        }}
                        className="rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2 py-1.5 text-xs text-[var(--pg-text)]"
                      >
                        <option value="seatId:asc">Seat A→Z</option>
                        <option value="seatId:desc">Seat Z→A</option>
                        <option value="candidateName:asc">Name A→Z</option>
                        <option value="centreIndex:asc">Centre ↑</option>
                      </select>
                    </div>
                  </div>

                  {seatsQuery.isLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                    </div>
                  ) : (
                    <DataTable<ApiCandidateSeat>
                      data={seatsQuery.data?.seats ?? []}
                      getRowKey={(row) => row.id}
                      emptyTitle="No matching seats"
                      emptyDescription="Import candidates via CSV or relax your search filters."
                      columns={[
                        {
                          key: 'seatId',
                          header: 'Seat',
                          render: (row) => (
                            <div className="flex items-center gap-2">
                              <span className="pg-mono text-xs font-semibold">{row.seatId}</span>
                              {row.conflictReason && (
                                <Badge tone="red" title={row.conflictReason}>
                                  Conflict
                                </Badge>
                              )}
                            </div>
                          ),
                        },
                        {
                          key: 'candidateName',
                          header: 'Candidate',
                          render: (row) => (
                            <div>
                              <div className="text-xs font-medium text-[var(--pg-text)]">
                                {row.candidateName}
                              </div>
                              {row.email && (
                                <div className="text-[11px] text-[var(--pg-muted)]">
                                  {row.email}
                                </div>
                              )}
                              {row.conflictReason && (
                                <div className="text-[11px] text-[var(--pg-red-text)]">
                                  {row.conflictReason}
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          key: 'centreIndex',
                          header: 'Centre',
                          render: (row) => <Badge tone="neutral">Centre #{row.centreIndex}</Badge>,
                        },
                        {
                          key: 'attendanceStatus',
                          header: 'Attendance',
                          render: (row) => (
                            <Badge
                              tone={
                                row.attendanceStatus === 'present'
                                  ? 'emerald'
                                  : row.attendanceStatus === 'absent'
                                    ? 'red'
                                    : 'neutral'
                              }
                            >
                              {row.attendanceStatus}
                            </Badge>
                          ),
                        },
                        {
                          key: 'actions',
                          header: 'Actions',
                          render: (row) => (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => void handleAttendance(row.seatId, 'present')}
                                title="Mark Present"
                              >
                                <UserCheck className="h-3.5 w-3.5" />
                                Present
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handleAttendance(row.seatId, 'absent')}
                                title="Mark Absent"
                              >
                                <UserX className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={previewLoading}
                                onClick={() => void handleOpenPreview(row.seatId)}
                                title="View QR Admit Card"
                              >
                                <QrCode className="h-3.5 w-3.5" />
                                QR
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handleDownloadAdmitPdf(row.seatId)}
                                title="Download Admit Card PDF"
                              >
                                <Download className="h-3.5 w-3.5" />
                                PDF
                              </Button>
                            </div>
                          ),
                        },
                      ]}
                    />
                  )}

                  {/* Pagination */}
                  {(seatsQuery.data?.totalPages ?? 1) > 1 && (
                    <div className="flex items-center justify-between pt-2 text-xs text-[var(--pg-muted)]">
                      <span>
                        Page {seatsQuery.data?.page ?? 1} of {seatsQuery.data?.totalPages ?? 1}
                      </span>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={page <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                        >
                          Previous
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={page >= (seatsQuery.data?.totalPages ?? 1)}
                          onClick={() => setPage((p) => p + 1)}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="import" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-[var(--pg-accent)]" />
                Candidate CSV Import &amp; Conflict Validator
              </CardTitle>
              <CardDescription>
                Required columns: seatId, centreIndex, candidateName, email. Duplicate seats are
                flagged as conflicts; malformed rows appear in the error report.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--pg-text)]">
                  <span>Upload .csv file</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="sr-only"
                    onChange={(e) => void handleCsvUploadFile(e)}
                  />
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadBlob(
                      new Blob([SAMPLE_CSV], { type: 'text/csv' }),
                      'candidates-sample.csv',
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Sample CSV
                </Button>
              </div>

              <div>
                <label
                  htmlFor="csv-textarea"
                  className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                >
                  CSV Payload
                </label>
                <textarea
                  id="csv-textarea"
                  rows={8}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  className="pg-mono w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 text-xs text-[var(--pg-text)]"
                />
              </div>

              <Button
                disabled={!activeExam || !apiToken || importing}
                onClick={() => void handleImportCsv()}
                data-testid="import-csv-btn"
              >
                {importing ? 'Validating & Importing...' : 'Import & Validate Candidates'}
              </Button>

              {importResult && (
                <div className="space-y-3 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-4">
                  <div className="flex flex-wrap gap-3 text-xs">
                    <Badge tone="emerald">Imported: {importResult.importedCount}</Badge>
                    <Badge tone={importResult.conflictCount > 0 ? 'amber' : 'neutral'}>
                      Conflicts Flagged: {importResult.conflictCount}
                    </Badge>
                    <Badge tone={importResult.errorCount > 0 ? 'red' : 'neutral'}>
                      Validation Errors: {importResult.errorCount}
                    </Badge>
                  </div>

                  {importResult.errors.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--pg-red-text)]">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Validation Error Report
                      </div>
                      <ul className="space-y-1 text-xs text-[var(--pg-muted)]">
                        {importResult.errors.map((err, i) => (
                          <li key={i} className="pg-mono">
                            Row {err.rowNumber} ({err.seatId || 'blank'}) — {err.field}:{' '}
                            {err.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {importResult.generatedAdmitCodes.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--pg-emerald-text)]">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Generated Admit Codes (save once for candidate distribution)
                      </div>
                      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3 text-xs pg-mono">
                        {importResult.generatedAdmitCodes.map((c) => (
                          <div
                            key={c.seatId}
                            className="rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-1.5"
                          >
                            {c.seatId} →{' '}
                            <span className="font-semibold text-[var(--pg-text)]">
                              {c.admitCode}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="centres">
          <Card>
            <CardHeader>
              <CardTitle>Registered Exam Centres</CardTitle>
              <CardDescription>
                Centres registered on-chain with their X25519 key encryption endpoints.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {centresQuery.isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : (
                <DataTable
                  data={centresQuery.data ?? []}
                  getRowKey={(c) => String(c.centreIndex)}
                  emptyTitle="No centres indexed"
                  emptyDescription="Run local seed/bootstrap first."
                  columns={[
                    {
                      key: 'code',
                      header: 'Code',
                      render: (c) => <span className="pg-mono text-xs">{c.code}</span>,
                    },
                    { key: 'name', header: 'Centre Name', render: (c) => <span>{c.name}</span> },
                    { key: 'city', header: 'City', render: (c) => <span>{c.city}</span> },
                    {
                      key: 'accountAddress',
                      header: 'Wallet',
                      render: (c) =>
                        c.accountAddress ? (
                          <CodeHash value={c.accountAddress} />
                        ) : (
                          <Badge tone="neutral">Off-chain</Badge>
                        ),
                    },
                    {
                      key: 'x25519PublicKey',
                      header: 'X25519 Public Key',
                      render: (c) =>
                        c.x25519PublicKey ? (
                          <CodeHash value={c.x25519PublicKey} />
                        ) : (
                          <Badge tone="amber">Pending Registration</Badge>
                        ),
                    },
                  ]}
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* QR Admit Card Dialog */}
      <Dialog
        open={Boolean(previewCard)}
        onOpenChange={(open) => {
          if (!open) setPreviewCard(null);
        }}
        title={previewCard ? `Admit Card — ${previewCard.seatId}` : 'Admit Card'}
        description={
          previewCard ? `${previewCard.candidateName} · ${previewCard.centreName}` : undefined
        }
      >
        {previewCard && (
          <div className="flex flex-col items-center gap-4 text-center">
            <img
              src={previewCard.qrDataUrl}
              alt={`QR admit pass for ${previewCard.seatId}`}
              className="h-44 w-44 rounded-lg border border-[var(--pg-border)] bg-white p-2"
            />
            <div className="w-full space-y-1 text-left text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--pg-muted)]">Exam ID</span>
                <span className="pg-mono">{previewCard.examId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--pg-muted)]">Seat / Centre</span>
                <span className="pg-mono">
                  {previewCard.seatId} ({previewCard.centreCode})
                </span>
              </div>
              <div className="pt-1">
                <span className="text-[var(--pg-muted)] block mb-1">HMAC Signed Seat Token</span>
                <div className="pg-mono break-all rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] p-2 text-[11px]">
                  {previewCard.signedToken}
                </div>
              </div>
            </div>
            <Button
              onClick={() => void handleDownloadAdmitPdf(previewCard.seatId)}
              className="w-full"
            >
              <Download className="h-4 w-4" />
              Download Official PDF Admit Card
            </Button>
          </div>
        )}
      </Dialog>
    </div>
  );
}
