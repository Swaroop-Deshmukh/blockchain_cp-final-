import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Download,
  FileJson,
  Loader2,
  Lock,
  Play,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { ExamPaperSchema, type ExamPaper } from '@paperguard/watermark/schema';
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type ChainStatus,
  useToast,
} from '@paperguard/ui';
import {
  checkServiceHealth,
  fetchBoardJob,
  fetchCentres,
  fetchCustodians,
  startBoardPrepare,
  subscribeBoardJobStream,
  triggerBoardExamAction,
  type ApiExamRecord,
  type BoardJobSnapshot,
} from '../lib/api.js';
import { formatTimestampIso, formatWeiEth, SERVICE_URLS } from '../lib/config.js';

export interface ExamSetupPageProps {
  chainStatus: ChainStatus;
  exams: ApiExamRecord[];
  onSelectExam: (examId: string) => void;
}

function createSampleSchemaTemplate(examId: string): ExamPaper {
  const topics = [
    'Thermodynamics',
    'Electrostatics',
    'Kinematics',
    'Diffraction',
    'Oscillation',
    'Capacitance',
    'Momentum',
    'Refraction',
    'Equilibrium',
    'Magnetism',
    'Conductance',
    'Viscosity',
    'Gravitation',
    'Enthalpy',
    'Resonance',
    'Polarization',
  ];
  const namesA = ['Aarav', 'Bhavna', 'Chirag', 'Diya'];
  const namesB = ['Gaurav', 'Hema', 'Ishaan', 'Jaya'];
  const matsA = ['copper', 'quartz', 'cobalt', 'graphite'];
  const matsB = ['silicon', 'bismuth', 'bronze', 'titanium'];

  const buildQuestions = (startIdx: number, count: number) =>
    Array.from({ length: count }, (_, offset) => {
      const i = startIdx + offset;
      const topic = topics[i % topics.length]!;
      const val = 12 + i;
      const person0 = namesA[i % namesA.length]!;
      const person1 = namesB[i % namesB.length]!;
      const mat0 = matsA[i % matsA.length]!;
      const mat1 = matsB[i % matsB.length]!;
      return {
        id: `Q${i + 1}`,
        stem: `In ${topic} trial ${101 + i}, {{person}} uses a {{material}} sensor to {{syn:compute}} the invariant value for parameter ${val}. Please {{syn:verify}} the result.`,
        options: [
          { id: 'A', text: `${val * 2} units (${topic} canonical)` },
          { id: 'B', text: `${val * 3} units (${topic} scaled)` },
          { id: 'C', text: `${val + 7} units (${topic} offset)` },
          { id: 'D', text: `${val + 11} units (${topic} baseline)` },
        ],
        correctOptionId: 'A',
        contentCases: [
          {
            id: 'case-00',
            substitutions: { person: person0, material: mat0 },
            correctOptionId: 'A',
          },
          {
            id: 'case-01',
            substitutions: { person: person1, material: mat0 },
            correctOptionId: 'A',
          },
          {
            id: 'case-10',
            substitutions: { person: person0, material: mat1 },
            correctOptionId: 'A',
          },
          {
            id: 'case-11',
            substitutions: { person: person1, material: mat1 },
            correctOptionId: 'A',
          },
        ],
        marks: 2,
      };
    });

  return {
    examId,
    title: 'Sample Assessment Schema Template',
    version: '1.0.0',
    synonymAllowlist: {
      compute: ['calculate', 'compute'],
      verify: ['determine', 'find'],
    },
    sections: [
      {
        id: 'sec-1',
        title: 'Section A: Applied Physics',
        questions: buildQuestions(0, 8),
      },
      {
        id: 'sec-2',
        title: 'Section B: Analytical Systems',
        questions: buildQuestions(8, 8),
      },
    ],
  };
}

const WIZARD_STEPS = [
  '1. Details',
  '2. Paper Upload',
  '3. Sections & Timing',
  '4. Centres',
  '5. Custodians & Quorum',
  '6. Review & Secure',
] as const;

export function ExamSetupPage({ chainStatus, exams, onSelectExam }: ExamSetupPageProps) {
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = React.useState('wizard');
  const [stepIdx, setStepIdx] = React.useState(0);
  const [examId, setExamId] = React.useState(() =>
    exams.some((e) => e.examId === '202601')
      ? String(202600 + (Math.floor(Date.now() / 1000) % 9000))
      : '202601',
  );
  const [seatsCount, setSeatsCount] = React.useState(4);
  const [paperText, setPaperText] = React.useState('');
  const [fileName, setFileName] = React.useState<string | null>(null);

  // Timing offsets relative to REAL chain timestamp
  const [windowDelaySec, setWindowDelaySec] = React.useState(60);
  const [windowDurationSec, setWindowDurationSec] = React.useState(600);
  const [examStartDelayAfterWindowSec, setExamStartDelayAfterWindowSec] = React.useState(60);
  const [examDurationSec, setExamDurationSec] = React.useState(1800);
  // v2: 'double_lock' seals to the custodian ceremony key + a time key; the centre's Opening
  // Committee opens it. 'legacy' keeps the v1 Feldman share flow.
  const [releaseMode, setReleaseMode] = React.useState<'legacy' | 'double_lock'>('legacy');
  const [releaseLeadSec, setReleaseLeadSec] = React.useState(3600);

  // Real board-node prepare job state (updated ONLY via SSE / GET /jobs/:id)
  const [jobSnapshot, setJobSnapshot] = React.useState<BoardJobSnapshot | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [lifecycleBusyId, setLifecycleBusyId] = React.useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = React.useState<string | null>(null);

  const centresQuery = useQuery({
    queryKey: ['centres'],
    queryFn: fetchCentres,
  });

  const custodiansQuery = useQuery({
    queryKey: ['custodians'],
    queryFn: fetchCustodians,
  });

  const boardHealthQuery = useQuery({
    queryKey: ['board-health'],
    queryFn: () => checkServiceHealth(SERVICE_URLS.board, 'board-node'),
    refetchInterval: 4000,
  });

  const custodianHealthQuery = useQuery({
    queryKey: ['custodian-health-list'],
    queryFn: () =>
      Promise.all(
        SERVICE_URLS.custodians.map((url, idx) =>
          checkServiceHealth(url, `custodian-node-${idx + 1}`),
        ),
      ),
    refetchInterval: 5000,
  });

  const centreHealthQuery = useQuery({
    queryKey: ['centre-health'],
    queryFn: () =>
      Promise.all(
        SERVICE_URLS.centres.map((url, idx) => checkServiceHealth(url, `centre-node-${idx}`)),
      ),
    refetchInterval: 5000,
  });

  // Live Zod validation via @paperguard/watermark/schema
  const paperValidation = React.useMemo(() => {
    if (!paperText.trim()) {
      return {
        ok: false as const,
        error: 'Upload a valid ExamPaper JSON file or paste JSON below.',
      };
    }
    try {
      const parsedJson = JSON.parse(paperText) as unknown;
      const result = ExamPaperSchema.safeParse(parsedJson);
      if (!result.success) {
        const first = result.error.issues[0];
        return {
          ok: false as const,
          error: `${first?.path.join('.') || 'schema'}: ${first?.message ?? 'Invalid schema'}`,
        };
      }
      return { ok: true as const, paper: result.data };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'Invalid JSON syntax',
      };
    }
  }, [paperText]);

  const handleDownloadSample = () => {
    const template = createSampleSchemaTemplate(examId);
    const json = JSON.stringify(template, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `paperguard-sample-paper-${examId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setPaperText(await file.text());
  };

  const baseChainTs = chainStatus.blockTimestampSec ?? 0;
  // Double lock: the paper opens releaseLeadSec before the start, which must fall after the
  // custodian window closes, so the gap to exam start is at least the lead + 2 minutes.
  const effectiveStartGap =
    releaseMode === 'double_lock'
      ? Math.max(examStartDelayAfterWindowSec, releaseLeadSec + 120)
      : examStartDelayAfterWindowSec;
  const computedSchedule = {
    releaseWindowStart: baseChainTs + windowDelaySec,
    releaseWindowEnd: baseChainTs + windowDelaySec + windowDurationSec,
    startTime: baseChainTs + windowDelaySec + windowDurationSec + effectiveStartGap,
    endTime: baseChainTs + windowDelaySec + windowDurationSec + effectiveStartGap + examDurationSec,
  };

  const handleSecureExam = async () => {
    if (!paperValidation.ok) return;
    if (!chainStatus.connected || chainStatus.blockTimestampSec === null) {
      setSubmitError('Hardhat RPC is disconnected; cannot anchor exam timing.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setJobSnapshot(null);

    try {
      const centres = centresQuery.data ?? [];
      if (centres.length === 0) {
        throw new Error('No registered centres loaded from API/CustodyRegistry');
      }
      const seatsPerCentre = Array.from(
        { length: Math.max(1, seatsCount) },
        (_, i) => `SEAT-${String(i + 1).padStart(3, '0')}`,
      );

      const { jobId } = await startBoardPrepare({
        examId: examId.trim(),
        paper: { ...paperValidation.paper, examId: examId.trim() },
        centreIds: centres.map((c) => c.code),
        seatsPerCentre,
        schedule: computedSchedule,
        ...(releaseMode === 'double_lock'
          ? { releaseMode: 'double_lock' as const, releaseLeadSeconds: releaseLeadSec }
          : {}),
      });

      const initial = await fetchBoardJob(jobId);
      setJobSnapshot(initial);

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const stopStream = subscribeBoardJobStream(
          jobId,
          (snapshot) => {
            setJobSnapshot(snapshot);
            if (snapshot.status === 'completed' && !settled) {
              settled = true;
              resolve();
            } else if (snapshot.status === 'failed' && !settled) {
              settled = true;
              reject(new Error(snapshot.error ?? 'Board preparation failed'));
            }
          },
          () => {
            // SSE disconnected; poll GET /jobs/:jobId until settled
            const pollTimer = window.setInterval(async () => {
              try {
                const snap = await fetchBoardJob(jobId);
                setJobSnapshot(snap);
                if (snap.status === 'completed' && !settled) {
                  settled = true;
                  window.clearInterval(pollTimer);
                  resolve();
                } else if (snap.status === 'failed' && !settled) {
                  settled = true;
                  window.clearInterval(pollTimer);
                  reject(new Error(snap.error ?? 'Board preparation failed'));
                }
              } catch (pollErr) {
                if (!settled) {
                  settled = true;
                  window.clearInterval(pollTimer);
                  reject(pollErr);
                }
              }
            }, 350);
          },
        );
        void stopStream;
      });

      onSelectExam(examId.trim());
      await queryClient.invalidateQueries();
      pushToast({
        title: `Exam #${examId} secured & locked`,
        description: 'Encrypted variants uploaded, BN254 shares distributed, roots anchored.',
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSubmitError(msg);
      pushToast({ title: 'Board preparation failed', description: msg, tone: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLifecycleAction = async (
    targetExamId: string,
    action: 'open-window' | 'start' | 'close',
  ) => {
    setLifecycleBusyId(targetExamId);
    setLifecycleError(null);
    try {
      const res = await triggerBoardExamAction(targetExamId, action);
      await queryClient.invalidateQueries();
      pushToast({
        title: `Board action: ${action}`,
        description: `Exam #${res.examId} confirmed in tx ${res.txHash.slice(0, 12)}…`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLifecycleError(msg);
      pushToast({ title: `Action ${action} reverted`, description: msg, tone: 'error' });
    } finally {
      setLifecycleBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[var(--pg-text)]">
            Board Operations · Exam Wizard &amp; Registry
          </h1>
          <p className="text-xs text-[var(--pg-muted)]">
            Board node{' '}
            {boardHealthQuery.data?.ok
              ? `ONLINE (${boardHealthQuery.data.address?.slice(0, 10)}…)`
              : 'OFFLINE'}{' '}
            · Zero secrets leave board-node RAM
          </p>
        </div>
        <Badge tone={boardHealthQuery.data?.ok ? 'emerald' : 'red'} dot>
          {boardHealthQuery.data?.ok ? 'board-node connected' : 'board-node unreachable'}
        </Badge>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="wizard">Exam Setup Wizard</TabsTrigger>
          <TabsTrigger value="registry">Exam Directory ({exams.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="wizard">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle>Securing Paper Ceremony Wizard</CardTitle>
                  <CardDescription>
                    Every step validates live schemas, registered keys, and real board-node SSE
                    telemetry.
                  </CardDescription>
                </div>
                <span className="pg-mono text-xs text-[var(--pg-muted)]">
                  Step {stepIdx + 1} / {WIZARD_STEPS.length}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5 pt-2">
                {WIZARD_STEPS.map((label, idx) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setStepIdx(idx)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                      idx === stepIdx
                        ? 'border-[var(--pg-emerald)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                        : idx < stepIdx
                          ? 'border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] text-[var(--pg-text)]'
                          : 'border-[var(--pg-border)] text-[var(--pg-muted)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* Step 1: Exam Details */}
              {stepIdx === 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="wizard-exam-id"
                      className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                    >
                      Numeric On-Chain Exam ID
                    </label>
                    <input
                      id="wizard-exam-id"
                      type="text"
                      value={examId}
                      onChange={(e) => setExamId(e.target.value.replace(/[^\d]/g, ''))}
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-sm text-[var(--pg-text)] pg-mono"
                    />
                    <p className="mt-1 text-[11px] text-[var(--pg-muted)]">
                      Anchored as uint256 on ExamRegistry. Must be unique.
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="wizard-seats-count"
                      className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                    >
                      Seats per Centre (Tardos Codewords)
                    </label>
                    <input
                      id="wizard-seats-count"
                      type="number"
                      min={1}
                      max={200}
                      value={seatsCount}
                      onChange={(e) => setSeatsCount(Math.max(1, Number(e.target.value) || 1))}
                      className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-sm text-[var(--pg-text)] pg-mono"
                    />
                  </div>
                </div>
              )}

              {/* Step 2: Paper Upload & Live Validation */}
              {stepIdx === 1 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 rounded-md border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--pg-text)] hover:border-[var(--pg-emerald)] cursor-pointer">
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload Exam Paper (.json)</span>
                        <input
                          type="file"
                          accept=".json,application/json"
                          data-testid="paper-file-input"
                          onChange={(e) => void handleFileUpload(e)}
                          className="sr-only"
                        />
                      </label>
                      {fileName && (
                        <Badge tone="neutral">
                          <FileJson className="h-3 w-3 mr-1" aria-hidden="true" />
                          {fileName}
                        </Badge>
                      )}
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="download-sample-btn"
                      onClick={handleDownloadSample}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Download Sample Paper (.json)</span>
                    </Button>
                  </div>

                  <div>
                    <label
                      htmlFor="wizard-paper-json"
                      className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                    >
                      Paper JSON Payload (Validated Live via @paperguard/watermark)
                    </label>
                    <textarea
                      id="wizard-paper-json"
                      rows={10}
                      value={paperText}
                      onChange={(e) => setPaperText(e.target.value)}
                      placeholder="Upload or paste ExamPaper JSON..."
                      className="w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 text-xs text-[var(--pg-text)] pg-mono"
                    />
                  </div>

                  <div
                    data-testid="paper-validation-status"
                    className={`flex items-center gap-2 rounded-md border p-3 text-xs ${
                      paperValidation.ok
                        ? 'border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                        : 'border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] text-[var(--pg-red-text)]'
                    }`}
                  >
                    {paperValidation.ok ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          Valid ExamPaper schema: {paperValidation.paper.title} ·{' '}
                          {paperValidation.paper.sections.length} section(s) ·{' '}
                          {paperValidation.paper.sections.reduce(
                            (acc, s) => acc + s.questions.length,
                            0,
                          )}{' '}
                          question(s)
                        </span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{paperValidation.error}</span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Step 3: Sections & Timing */}
              {stepIdx === 2 && (
                <div className="space-y-4">
                  {paperValidation.ok ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {paperValidation.paper.sections.map((sec, idx) => (
                        <div
                          key={sec.id}
                          className="rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3"
                        >
                          <div className="text-xs font-semibold text-[var(--pg-text)]">
                            Section {idx + 1}: {sec.title}
                          </div>
                          <div className="mt-1 text-[11px] text-[var(--pg-muted)]">
                            {sec.questions.length} question(s) · Total marks:{' '}
                            {sec.questions.reduce((acc, q) => acc + (q.marks ?? 1), 0)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--pg-amber-text)]">
                      Upload a valid paper JSON in Step 2 to inspect section metadata.
                    </p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <div>
                      <label
                        htmlFor="delay-win"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Window Delay from Chain Now (sec)
                      </label>
                      <input
                        id="delay-win"
                        type="number"
                        min={5}
                        value={windowDelaySec}
                        onChange={(e) => setWindowDelaySec(Number(e.target.value) || 30)}
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="dur-win"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Release Window Duration (sec)
                      </label>
                      <input
                        id="dur-win"
                        type="number"
                        min={60}
                        value={windowDurationSec}
                        onChange={(e) => setWindowDurationSec(Number(e.target.value) || 300)}
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="delay-start"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Gap to Exam Start (sec)
                      </label>
                      <input
                        id="delay-start"
                        type="number"
                        min={10}
                        value={examStartDelayAfterWindowSec}
                        onChange={(e) =>
                          setExamStartDelayAfterWindowSec(Number(e.target.value) || 60)
                        }
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="dur-exam"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Exam Running Duration (sec)
                      </label>
                      <input
                        id="dur-exam"
                        type="number"
                        min={60}
                        value={examDurationSec}
                        onChange={(e) => setExamDurationSec(Number(e.target.value) || 1200)}
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="release-mode"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Release mode
                      </label>
                      <select
                        id="release-mode"
                        value={releaseMode}
                        onChange={(e) => setReleaseMode(e.target.value as 'legacy' | 'double_lock')}
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)]"
                      >
                        <option value="legacy">Standard (v1 key shares)</option>
                        <option value="double_lock">
                          Double lock (custodians + time key + opening committee)
                        </option>
                      </select>
                    </div>
                    {releaseMode === 'double_lock' && (
                      <div>
                        <label
                          htmlFor="release-lead"
                          className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                        >
                          Paper opens before exam start (sec)
                        </label>
                        <input
                          id="release-lead"
                          type="number"
                          min={60}
                          value={releaseLeadSec}
                          onChange={(e) => setReleaseLeadSec(Number(e.target.value) || 3600)}
                          className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] pg-mono"
                        />
                      </div>
                    )}
                  </div>

                  <div className="rounded-md border border-[var(--pg-border)] bg-[var(--pg-bg)] p-3 pg-mono text-[11px] text-[var(--pg-muted)] space-y-1">
                    <div>
                      Anchor chain timestamp: {formatTimestampIso(chainStatus.blockTimestampSec)}
                    </div>
                    <div>
                      Release Window: {formatTimestampIso(computedSchedule.releaseWindowStart)} →{' '}
                      {formatTimestampIso(computedSchedule.releaseWindowEnd)}
                    </div>
                    {releaseMode === 'double_lock' && (
                      <div>
                        Paper opens (time key): ≈{' '}
                        {formatTimestampIso(computedSchedule.startTime - releaseLeadSec)} — at the
                        centre, Board Observer + 2 staff
                      </div>
                    )}
                    <div>
                      Exam Run: {formatTimestampIso(computedSchedule.startTime)} →{' '}
                      {formatTimestampIso(computedSchedule.endTime)}
                    </div>
                  </div>
                </div>
              )}

              {/* Step 4: Registered Centres */}
              {stepIdx === 3 && (
                <div className="space-y-3">
                  {(centresQuery.data ?? []).map((c) => {
                    const h = centreHealthQuery.data?.[c.centreIndex];
                    return (
                      <div
                        key={c.centreIndex}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3"
                      >
                        <div>
                          <div className="text-xs font-semibold text-[var(--pg-text)]">
                            {c.code} · {c.name} ({c.city})
                          </div>
                          <div className="mt-1 flex flex-wrap gap-2">
                            <CodeHash value={c.accountAddress} label="Account" />
                            <CodeHash value={c.x25519PublicKey} label="X25519" />
                          </div>
                        </div>
                        <Badge tone={h?.ok ? 'emerald' : 'red'} dot>
                          {h?.ok ? 'HEALTHY' : 'UNREACHABLE'}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Step 5: Custodians & Threshold */}
              {stepIdx === 4 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Badge tone="emerald">Release Threshold: 3 of 5 Custodians</Badge>
                    <Badge tone="amber">Emergency Abort Threshold: 4 of 5 Custodians</Badge>
                  </div>
                  {(custodiansQuery.data ?? []).map((cust, i) => {
                    const h = custodianHealthQuery.data?.[i];
                    return (
                      <div
                        key={cust.address}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3"
                      >
                        <div>
                          <div className="text-xs font-semibold text-[var(--pg-text)]">
                            Custodian {i + 1} ({cust.label})
                          </div>
                          <div className="mt-1 flex flex-wrap gap-2">
                            <CodeHash value={cust.address} label="EVM" />
                            <CodeHash value={cust.x25519PublicKey} label="X25519" />
                            <Badge tone="neutral">{formatWeiEth(cust.stakeWei)} staked</Badge>
                          </div>
                        </div>
                        <Badge tone={h?.ok ? 'emerald' : 'red'} dot>
                          {h?.ok ? 'NODE UP' : 'NODE DOWN'}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Step 6: Review, Real-Time Securing Checklist & Cryptographic Receipt */}
              {stepIdx === 5 && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <span className="text-[var(--pg-muted)]">Exam ID</span>
                      <div className="pg-mono font-semibold text-[var(--pg-text)]">#{examId}</div>
                    </div>
                    <div>
                      <span className="text-[var(--pg-muted)]">Centres &amp; Seats</span>
                      <div className="pg-mono font-semibold text-[var(--pg-text)]">
                        {centresQuery.data?.length ?? 0} centres × {seatsCount} seats
                      </div>
                    </div>
                    <div>
                      <span className="text-[var(--pg-muted)]">Quorum Policy</span>
                      <div className="pg-mono font-semibold text-[var(--pg-text)]">
                        BN254 VSS · 3 of 5
                      </div>
                    </div>
                  </div>

                  {submitError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-md border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-3 text-xs text-[var(--pg-red-text)]"
                    >
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{submitError}</span>
                    </div>
                  )}

                  <Button
                    variant="primary"
                    loading={submitting}
                    disabled={!paperValidation.ok || !chainStatus.connected || submitting}
                    data-testid="wizard-launch-btn"
                    onClick={() => void handleSecureExam()}
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Prepare, Encrypt &amp; Lock on Chain</span>
                  </Button>

                  {/* Real board-node SSE Progress Checklist */}
                  {jobSnapshot && (
                    <div
                      data-testid="securing-paper-checklist"
                      className="rounded-lg border border-[var(--pg-border-strong)] bg-[var(--pg-bg)] p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[var(--pg-text)]">
                          Securing Paper · Live Board-Node Telemetry
                        </span>
                        <Badge
                          tone={
                            jobSnapshot.status === 'completed'
                              ? 'emerald'
                              : jobSnapshot.status === 'failed'
                                ? 'red'
                                : 'amber'
                          }
                        >
                          {jobSnapshot.status.toUpperCase()}
                        </Badge>
                      </div>
                      <ul className="space-y-1.5">
                        {jobSnapshot.steps.map((st) => (
                          <li
                            key={st.stepId}
                            data-testid={`wizard-step-${st.stepId}`}
                            data-status={st.status}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <span className="inline-flex items-center gap-2 text-[var(--pg-text)]">
                              {st.status === 'done' ? (
                                <CheckCircle2
                                  className="h-3.5 w-3.5 text-[var(--pg-emerald-text)] shrink-0"
                                  aria-hidden="true"
                                />
                              ) : st.status === 'running' ? (
                                <Loader2
                                  className="h-3.5 w-3.5 animate-spin text-[var(--pg-amber-text)] shrink-0"
                                  aria-hidden="true"
                                />
                              ) : st.status === 'failed' ? (
                                <XCircle
                                  className="h-3.5 w-3.5 text-[var(--pg-red-text)] shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Circle
                                  className="h-3.5 w-3.5 text-[var(--pg-muted)] shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span>{st.label}</span>
                            </span>
                            <span className="flex items-center gap-2 text-[11px] text-[var(--pg-muted)]">
                              {st.detail && <span>{st.detail}</span>}
                              {st.txHash && <CodeHash value={st.txHash} label="tx" />}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Cryptographic Receipt */}
                  {jobSnapshot?.result && (
                    <div
                      data-testid="board-receipt-card"
                      className="rounded-lg border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)]/40 p-4 space-y-3"
                    >
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--pg-emerald-text)]">
                        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                        <span>Anchoring Receipt · Exam #{jobSnapshot.result.examId} Locked</span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        <CodeHash value={jobSnapshot.result.paperHash} label="Paper" />
                        <CodeHash value={jobSnapshot.result.codewordMerkleRoot} label="Codewords" />
                        <CodeHash
                          value={jobSnapshot.result.commitmentMerkleRoot}
                          label="Commitments"
                        />
                        <CodeHash value={jobSnapshot.result.variantMerkleRoot} label="Variants" />
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {jobSnapshot.result.txHashes.map((txh, i) => (
                          <CodeHash key={txh} value={txh} label={`TX#${i + 1}`} />
                        ))}
                      </div>
                      <div className="pt-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="goto-lifecycle-tab-btn"
                          onClick={() => setActiveTab('registry')}
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Open Lifecycle Controls (Window / Start / Close)</span>
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Step Footer Navigation */}
              <div className="flex items-center justify-between border-t border-[var(--pg-border)] pt-4">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={stepIdx === 0}
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                >
                  Previous
                </Button>
                {stepIdx < WIZARD_STEPS.length - 1 && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={stepIdx === 1 && !paperValidation.ok}
                    data-testid="wizard-next-btn"
                    onClick={() => setStepIdx((i) => Math.min(WIZARD_STEPS.length - 1, i + 1))}
                  >
                    Next Step
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="registry">
          <Card>
            <CardHeader>
              <CardTitle>On-Chain Exam Lifecycle Actions</CardTitle>
              <CardDescription>
                Real ExamRegistry transactions executed by board-node (`openReleaseWindow`,
                `startExam`, `closeExam`).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {lifecycleError && (
                <div
                  role="alert"
                  className="rounded-md border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-3 text-xs text-[var(--pg-red-text)]"
                >
                  Board contract revert: {lifecycleError}
                </div>
              )}
              {exams.length === 0 ? (
                <EmptyState
                  title="No exams deployed yet"
                  description="Switch to the Exam Setup Wizard tab to prepare and lock your first exam."
                />
              ) : (
                <DataTable
                  data={exams}
                  getRowKey={(r) => r.examId}
                  columns={[
                    {
                      key: 'examId',
                      header: 'Exam ID',
                      render: (r) => <span className="pg-mono font-semibold">#{r.examId}</span>,
                    },
                    {
                      key: 'state',
                      header: 'Lifecycle',
                      render: (r) => <Badge tone="violet">{r.state}</Badge>,
                    },
                    {
                      key: 'roots',
                      header: 'Committed Roots',
                      render: (r) => (
                        <div className="flex flex-wrap gap-1.5">
                          <CodeHash value={r.paperHash} label="Paper" />
                          {r.codewordMerkleRoot && (
                            <CodeHash value={r.codewordMerkleRoot} label="CW" />
                          )}
                        </div>
                      ),
                    },
                    {
                      key: 'actions',
                      header: 'Board Actions',
                      render: (r) => (
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            size="sm"
                            variant="primary"
                            loading={lifecycleBusyId === r.examId}
                            data-testid={`open-window-${r.examId}`}
                            onClick={() => void handleLifecycleAction(r.examId, 'open-window')}
                          >
                            <Play className="h-3 w-3" aria-hidden="true" />
                            <span>Open Window</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            loading={lifecycleBusyId === r.examId}
                            onClick={() => void handleLifecycleAction(r.examId, 'start')}
                          >
                            Start
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            loading={lifecycleBusyId === r.examId}
                            onClick={() => void handleLifecycleAction(r.examId, 'close')}
                          >
                            Close
                          </Button>
                        </div>
                      ),
                    },
                  ]}
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
