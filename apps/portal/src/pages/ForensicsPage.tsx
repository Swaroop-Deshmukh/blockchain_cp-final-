import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSearch,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Terminal,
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
  EmptyState,
  Heatmap,
  type HeatmapCell,
  HoldToConfirmButton,
  Skeleton,
  StatTile,
  useToast,
} from '@paperguard/ui';
import {
  downloadForensicReportPdfBlob,
  fetchForensicsHealth,
  fetchForensicsReports,
  markExamAuditedOnChain,
  runForensicsTrace,
  verifyForensicClaim,
  type ApiExamRecord,
  type ForensicTraceReportDto,
  type SuspectRankingDto,
} from '../lib/api.js';

export interface ForensicsPageProps {
  activeExam: ApiExamRecord | null;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function buildHeatmapCells(suspects: SuspectRankingDto[]): HeatmapCell[] {
  const cells: HeatmapCell[] = [];
  for (const s of suspects) {
    const row = s.centreId;
    cells.push({
      row,
      col: 'Zero-Width',
      state:
        s.layers.zeroWidthTotalBits > 0 &&
        s.layers.zeroWidthMatchedBits === s.layers.zeroWidthTotalBits
          ? 'verified'
          : s.layers.zeroWidthMatchedBits > 0
            ? 'warning'
            : 'empty',
      label: `${s.layers.zeroWidthMatchedBits}/${s.layers.zeroWidthTotalBits}`,
    });
    cells.push({
      row,
      col: 'Q-Order',
      state:
        s.layers.questionOrderCorrelation >= 0.7
          ? 'verified'
          : s.layers.questionOrderCorrelation > 0.25
            ? 'warning'
            : 'empty',
      label: `${s.layers.questionOrderCorrelation.toFixed(2)}`,
    });
    cells.push({
      row,
      col: 'Opt-Order',
      state:
        s.layers.optionOrderTotal > 0 &&
        s.layers.optionOrderMatches / s.layers.optionOrderTotal >= 0.65
          ? 'verified'
          : s.layers.optionOrderMatches > 0
            ? 'warning'
            : 'empty',
      label: `${s.layers.optionOrderMatches}/${s.layers.optionOrderTotal}`,
    });
    cells.push({
      row,
      col: 'Tardos',
      state: s.flagged ? 'verified' : s.layers.tardosNormalizedScore > 0 ? 'warning' : 'empty',
      label: `${s.layers.tardosNormalizedScore.toFixed(2)}`,
    });
  }
  return cells;
}

export function ForensicsPage({ activeExam }: ForensicsPageProps) {
  const qc = useQueryClient();
  const { pushToast } = useToast();

  const [leakedText, setLeakedText] = React.useState('');
  const [leakedPdfBase64, setLeakedPdfBase64] = React.useState('');
  const [uploadedFilename, setUploadedFilename] = React.useState('');
  const [uploadedMime, setUploadedMime] = React.useState('');
  const [accusedSeatId, setAccusedSeatId] = React.useState('');
  const [tracing, setTracing] = React.useState(false);
  const [traceError, setTraceError] = React.useState<string | null>(null);
  const [activeReport, setActiveReport] = React.useState<ForensicTraceReportDto | null>(null);

  // Framing / forgery verification test inputs
  const [claimCentreId, setClaimCentreId] = React.useState('CENTRE-01');
  const [claimSeatId, setClaimSeatId] = React.useState('C00-S01');
  const [claimDigest, setClaimDigest] = React.useState('');
  const [claimProofJson, setClaimProofJson] = React.useState('[]');
  const [claimOutcome, setClaimOutcome] = React.useState<{
    leafHash: string;
    verified: boolean;
    onChainVerified: boolean;
  } | null>(null);

  const healthQuery = useQuery({
    queryKey: ['forensics-health'],
    queryFn: fetchForensicsHealth,
    refetchInterval: 5000,
  });

  const reportsQuery = useQuery({
    queryKey: ['forensics-reports'],
    queryFn: fetchForensicsReports,
  });

  React.useEffect(() => {
    if (!activeReport?.merkleVerification) return;
    const mv = activeReport.merkleVerification;
    setClaimCentreId(mv.accusedCentreId);
    setClaimSeatId(mv.accusedSeatId);
    setClaimDigest(mv.codewordDigest);
    setClaimProofJson(JSON.stringify(mv.proof));
    setClaimOutcome(null);
  }, [activeReport]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setTraceError(null);
    setUploadedFilename(file.name);
    setUploadedMime(file.type || '');

    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
      setLeakedPdfBase64('');
      setLeakedText('');
      setUploadedMime('');
      const msg =
        'Image OCR is not supported in this build. Please upload plain leaked text (.txt) or a selectable-text PDF (.pdf).';
      setTraceError(msg);
      pushToast({ title: 'Image upload rejected (no OCR)', description: msg, tone: 'warning' });
      return;
    }

    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]!);
      setLeakedPdfBase64(btoa(bin));
      setLeakedText('');
      return;
    }

    const txt = await file.text();
    setLeakedText(txt);
    setLeakedPdfBase64('');
  }

  async function handleRunTrace() {
    if (!activeExam) return;
    setTracing(true);
    setTraceError(null);
    try {
      const report = await runForensicsTrace({
        examId: activeExam.examId,
        leakedText: leakedText.trim() || undefined,
        leakedPdfBase64: leakedPdfBase64 || undefined,
        accusedSeatId: accusedSeatId.trim() || undefined,
        mimeType: uploadedMime || undefined,
      });
      setActiveReport(report);
      void qc.invalidateQueries({ queryKey: ['forensics-reports'] });
      void qc.invalidateQueries({ queryKey: ['exams'] });
      pushToast({
        title: 'Forensic trace completed',
        description: `Report ${report.reportId.slice(0, 12)} computed in RAM.`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTraceError(msg);
      pushToast({ title: 'Trace rejected', description: msg, tone: 'error' });
    } finally {
      setTracing(false);
    }
  }

  async function handleVerifyClaim(e: React.FormEvent) {
    e.preventDefault();
    if (!activeExam) return;
    try {
      const proof = JSON.parse(claimProofJson) as string[];
      const res = await verifyForensicClaim({
        examId: activeExam.examId,
        centreId: claimCentreId.trim(),
        seatId: claimSeatId.trim(),
        codewordDigest: claimDigest.trim(),
        proof,
      });
      setClaimOutcome(res);
      pushToast({
        title: res.verified
          ? 'Merkle Claim Verified On-Chain'
          : 'Merkle Claim Rejected (Tamper/Forgery)',
        tone: res.verified ? 'success' : 'error',
      });
    } catch (err) {
      pushToast({
        title: 'Claim verification failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    }
  }

  async function handleMarkAudited() {
    if (!activeExam) return;
    try {
      const res = await markExamAuditedOnChain(activeExam.examId);
      void qc.invalidateQueries({ queryKey: ['exams'] });
      void qc.invalidateQueries({ queryKey: ['chain-events'] });
      pushToast({
        title: `Exam marked ${res.state}`,
        description: `Tx ${res.txHash.slice(0, 14)}...`,
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Failed to mark exam Audited',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    }
  }

  const suspects = activeReport?.trace.rankedSuspects ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Auditor Forensics Lab
          </h1>
          <p className="mt-1 text-sm text-[var(--pg-muted)]">
            Post-exam RAM-only tracing reference decryption, Tardos + multi-layer SCORE attribution,
            and on-chain codeword Merkle verification.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={healthQuery.data?.ok ? 'emerald' : 'red'}>
            Forensics Engine: {healthQuery.data?.ok ? 'Online' : 'Offline'}
          </Badge>
          {activeExam && (
            <Badge
              tone={
                activeExam.state === 'Closed' || activeExam.state === 'Audited'
                  ? 'emerald'
                  : 'amber'
              }
            >
              Exam State: {activeExam.state}
            </Badge>
          )}
        </div>
      </div>

      {/* Honest OCR Disclosure Banner */}
      <div className="flex items-start gap-3 rounded-lg border border-[var(--pg-amber-border)] bg-[var(--pg-amber-soft)] px-4 py-3 text-xs text-[var(--pg-amber-text)]">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <strong>Honest Capability Notice:</strong> Image OCR is <strong>not</strong> supported in
          this deployment. Provide leaked plain text or a selectable-text PDF; image files are
          explicitly rejected. Suspect rankings report uncalibrated empirical <strong>SCORE</strong>{' '}
          values only.
        </div>
      </div>

      {!activeExam ? (
        <EmptyState
          title="No active exam selected"
          description="Select a Closed or Audited exam from the top bar to trace leaks."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileSearch className="h-4 w-4 text-[var(--pg-accent)]" />
                Submit Leak Evidence ({activeExam.title})
              </CardTitle>
              <CardDescription>
                Before the exam ends, tracing reference release is enforced closed on-chain and by
                the board node.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--pg-text)]">
                  <span>Upload .txt or .pdf leak</span>
                  <input
                    type="file"
                    accept=".txt,.pdf,application/pdf,text/plain,image/*"
                    className="sr-only"
                    onChange={(e) => void handleFileSelect(e)}
                    data-testid="forensics-file-input"
                  />
                </label>
                {uploadedFilename && (
                  <Badge tone={leakedPdfBase64 || leakedText ? 'emerald' : 'red'}>
                    Selected: {uploadedFilename}
                  </Badge>
                )}
              </div>

              <div>
                <label
                  htmlFor="leaked-text-area"
                  className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                >
                  Or paste leaked plain text excerpt
                </label>
                <textarea
                  id="leaked-text-area"
                  rows={5}
                  value={leakedText}
                  onChange={(e) => {
                    setLeakedText(e.target.value);
                    setLeakedPdfBase64('');
                    setUploadedMime('text/plain');
                    setUploadedFilename('');
                    setTraceError(null);
                  }}
                  placeholder="Paste leaked question text (preserves zero-width characters & wording synonyms)..."
                  className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 text-xs text-[var(--pg-text)]"
                />
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-52">
                  <label
                    htmlFor="accused-seat-id"
                    className="mb-1 block text-xs font-medium text-[var(--pg-muted)]"
                  >
                    Accused Seat ID (for Merkle Codeword Proof)
                  </label>
                  <input
                    id="accused-seat-id"
                    value={accusedSeatId}
                    onChange={(e) => setAccusedSeatId(e.target.value)}
                    placeholder="e.g. C00-S01 (optional)"
                    className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 py-2 text-xs text-[var(--pg-text)]"
                  />
                </div>
                <Button
                  disabled={tracing || (!leakedText.trim() && !leakedPdfBase64)}
                  onClick={() => void handleRunTrace()}
                  data-testid="run-trace-btn"
                >
                  {tracing ? 'Tracing in RAM...' : 'Run Post-Exam Forensic Trace'}
                </Button>
                {activeExam.state === 'Closed' && (
                  <HoldToConfirmButton
                    holdDurationMs={1200}
                    variant="emerald"
                    label="Hold to Mark Exam Audited"
                    onConfirm={() => void handleMarkAudited()}
                  />
                )}
              </div>

              {traceError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-[var(--pg-red-border)] bg-[var(--pg-red-soft)] p-3 text-xs text-[var(--pg-red-text)]"
                >
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{traceError}</span>
                </div>
              )}
            </CardContent>
          </Card>

          {activeReport && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatTile
                  label="Top Suspect Score"
                  value={suspects[0] ? suspects[0].score.toFixed(4) : '0.0000'}
                />
                <StatTile
                  label="Matched Questions"
                  value={activeReport.trace.matchedQuestionsCount}
                />
                <StatTile
                  label="Zero-Width Blocks"
                  value={activeReport.trace.extractedZeroWidthBlocks}
                />
                <StatTile
                  label="Observed Tardos Bits"
                  value={activeReport.trace.observedTardosBitsCount}
                />
              </div>

              {/* Ranked Suspects + Exports */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle>Ranked Suspects (SCORE Attribution)</CardTitle>
                      <CardDescription>
                        Tracing Reference Hash:{' '}
                        <CodeHash value={activeReport.tracingReferenceHash} />
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          downloadBlob(
                            new Blob([JSON.stringify(activeReport, null, 2)], {
                              type: 'application/json',
                            }),
                            `${activeReport.examId}-trace-report.json`,
                          )
                        }
                      >
                        <Download className="h-3.5 w-3.5" />
                        JSON Report
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          const blob = await downloadForensicReportPdfBlob(activeReport);
                          downloadBlob(blob, `${activeReport.examId}-trace-report.pdf`);
                        }}
                      >
                        <Download className="h-3.5 w-3.5" />
                        PDF Report
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <DataTable<SuspectRankingDto>
                    data={suspects}
                    getRowKey={(s) => s.centreId}
                    emptyTitle="No suspects"
                    emptyDescription="Run a trace first."
                    columns={[
                      {
                        key: 'centreId',
                        header: 'Centre',
                        render: (s) => (
                          <span className="pg-mono text-xs font-semibold">{s.centreId}</span>
                        ),
                      },
                      {
                        key: 'score',
                        header: 'SCORE',
                        render: (s) => (
                          <span className="pg-mono text-xs font-bold">{s.score.toFixed(4)}</span>
                        ),
                      },
                      {
                        key: 'flagged',
                        header: 'Status',
                        render: (s) => (
                          <Badge tone={s.flagged ? 'red' : 'neutral'}>
                            {s.flagged ? 'FLAGGED SUSPECT' : 'Below Threshold'}
                          </Badge>
                        ),
                      },
                      {
                        key: 'zw',
                        header: 'Zero-Width',
                        render: (s) => (
                          <span className="pg-mono text-xs">
                            {s.layers.zeroWidthMatchedBits}/{s.layers.zeroWidthTotalBits} bits
                          </span>
                        ),
                      },
                      {
                        key: 'order',
                        header: 'Q / Opt Match',
                        render: (s) => (
                          <span className="pg-mono text-xs">
                            r={s.layers.questionOrderCorrelation.toFixed(2)} · opt{' '}
                            {s.layers.optionOrderMatches}/{s.layers.optionOrderTotal}
                          </span>
                        ),
                      },
                      {
                        key: 'tardos',
                        header: 'Tardos Score',
                        render: (s) => (
                          <span className="pg-mono text-xs">
                            {s.layers.tardosNormalizedScore.toFixed(3)}
                          </span>
                        ),
                      },
                    ]}
                  />

                  <div className="pt-2">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--pg-muted)]">
                      Mark-Match Heatmap Across Layers
                    </h3>
                    <Heatmap
                      rows={suspects.map((s) => s.centreId)}
                      cols={['Zero-Width', 'Q-Order', 'Opt-Order', 'Tardos']}
                      cells={buildHeatmapCells(suspects)}
                    />
                  </div>
                </CardContent>
              </Card>

              {/* On-chain Merkle Codeword Proof Badge */}
              {activeReport.merkleVerification && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      {activeReport.merkleVerification.onChainMerkleVerified ? (
                        <ShieldCheck className="h-4 w-4 text-[var(--pg-emerald-text)]" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-[var(--pg-red-text)]" />
                      )}
                      On-Chain Codeword Merkle Verification
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          activeReport.merkleVerification.onChainMerkleVerified ? 'emerald' : 'red'
                        }
                        data-testid="forensics-merkle-badge"
                      >
                        {activeReport.merkleVerification.onChainMerkleVerified
                          ? 'MERKLE PROOF VERIFIED ON-CHAIN'
                          : 'MERKLE PROOF FAILED'}
                      </Badge>
                      <span className="pg-mono">
                        {activeReport.merkleVerification.accusedCentreId} /{' '}
                        {activeReport.merkleVerification.accusedSeatId}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <div>
                        <span className="text-[var(--pg-muted)]">Codeword Leaf Hash: </span>
                        <CodeHash value={activeReport.merkleVerification.leafHash} />
                      </div>
                      <div>
                        <span className="text-[var(--pg-muted)]">On-Chain Root: </span>
                        <CodeHash value={activeReport.merkleVerification.onChainCodewordRoot} />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {/* Anti-Framing / Forgery Verifier + CLI Reference */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Anti-Framing Codeword Claim Verifier</CardTitle>
                <CardDescription>
                  Test any accused centre, seat, codeword digest, and proof against the immutable
                  pre-distribution on-chain root.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleVerifyClaim} className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label
                        htmlFor="claim-centre"
                        className="mb-1 block text-xs text-[var(--pg-muted)]"
                      >
                        Centre ID
                      </label>
                      <input
                        id="claim-centre"
                        value={claimCentreId}
                        onChange={(e) => setClaimCentreId(e.target.value)}
                        className="pg-mono w-full rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="claim-seat"
                        className="mb-1 block text-xs text-[var(--pg-muted)]"
                      >
                        Seat ID
                      </label>
                      <input
                        id="claim-seat"
                        value={claimSeatId}
                        onChange={(e) => setClaimSeatId(e.target.value)}
                        className="pg-mono w-full rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="claim-digest"
                      className="mb-1 block text-xs text-[var(--pg-muted)]"
                    >
                      Codeword Digest (0x...)
                    </label>
                    <input
                      id="claim-digest"
                      value={claimDigest}
                      onChange={(e) => setClaimDigest(e.target.value)}
                      placeholder="0x..."
                      className="pg-mono w-full rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="claim-proof"
                      className="mb-1 block text-xs text-[var(--pg-muted)]"
                    >
                      Merkle Proof JSON Array
                    </label>
                    <textarea
                      id="claim-proof"
                      rows={2}
                      value={claimProofJson}
                      onChange={(e) => setClaimProofJson(e.target.value)}
                      className="pg-mono w-full rounded border border-[var(--pg-border)] bg-[var(--pg-bg)] p-2 text-xs"
                    />
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    data-testid="verify-claim-btn"
                  >
                    Verify Codeword Against On-Chain Root
                  </Button>
                  {claimOutcome && (
                    <div
                      className="flex items-center gap-2 pt-1 text-xs"
                      data-testid="claim-outcome"
                    >
                      {claimOutcome.verified ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--pg-emerald-text)]" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-[var(--pg-red-text)]" />
                      )}
                      <span>
                        {claimOutcome.verified
                          ? 'VERIFIED — Codeword matches immutable on-chain Merkle root.'
                          : 'REJECTED — Forged codeword or altered Merkle table does not verify on-chain.'}
                      </span>
                    </div>
                  )}
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-[var(--pg-accent)]" />
                  trace-report CLI &amp; Saved Reports
                </CardTitle>
                <CardDescription>
                  Generate offline JSON + PDF evidence bundles directly from the Auditor CLI.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <pre className="pg-mono overflow-x-auto rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 text-[11px] text-[var(--pg-text)]">
                  {`pnpm --filter @paperguard/forensics trace-report \\\n  --exam ${activeExam.examId} --input leaked.pdf \\\n  --seat C00-S01 --out-json ./report.json --out-pdf ./report.pdf`}
                </pre>
                {reportsQuery.isLoading ? (
                  <Skeleton className="h-16 w-full" />
                ) : (reportsQuery.data?.length ?? 0) === 0 ? (
                  <p className="text-xs text-[var(--pg-muted)]">
                    No saved forensic reports in this session yet.
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {reportsQuery.data!.map((rep) => (
                      <li
                        key={rep.reportId}
                        className="flex items-center justify-between rounded border border-[var(--pg-border)] px-3 py-2"
                      >
                        <div>
                          <span className="pg-mono font-medium">{rep.examId}</span> · top{' '}
                          {rep.trace.rankedSuspects[0]?.centreId ?? 'N/A'} (
                          {rep.trace.rankedSuspects[0]?.score.toFixed(3) ?? '0'})
                        </div>
                        <Button size="sm" variant="outline" onClick={() => setActiveReport(rep)}>
                          Inspect
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
