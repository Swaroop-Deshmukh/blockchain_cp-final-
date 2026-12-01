import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eraser,
  Flag,
  KeyRound,
  Lock,
  Send,
  Shield,
  ShieldCheck,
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
  Countdown,
  Dialog,
  ToastProvider,
  type ChainStatus,
  useToast,
} from '@paperguard/ui';

interface CbtQuestion {
  id: string;
  stem: string;
  options: Array<{ id: string; text: string }>;
  marks: number;
}

interface CbtSection {
  id: string;
  title: string;
  questions: CbtQuestion[];
}

interface CbtPaperResponse {
  status: 'waiting_start' | 'running' | 'closed';
  examId: string;
  centreIndex: number;
  seatId: string;
  candidateName: string;
  seatCodewordDigest: string | null;
  examState: number;
  startTime: number;
  endTime: number;
  chainNowSec: number;
  sections: CbtSection[];
  savedState: {
    answers: Record<string, string>;
    flaggedIds: string[];
    visitedIds: string[];
    currentSectionIndex: number;
    submitted: boolean;
    scoreEarned?: number;
    scoreTotal?: number;
    batchTxHash?: string;
  };
}

interface SubmitReceipt {
  submitted: boolean;
  scoreEarned: number;
  scoreTotal: number;
  answeredCount: number;
  batchTxHash?: string;
  batchMerkleRoot?: string;
  itemCount?: number;
}

const DEFAULT_CENTRE_URLS = [
  'http://127.0.0.1:4021',
  'http://127.0.0.1:4022',
  'http://127.0.0.1:4023',
];

function detectDefaultCentreUrl(): string {
  if (typeof window !== 'undefined') {
    const port = window.location.port;
    if (port === '4021' || port === '4022' || port === '4023') {
      return window.location.origin;
    }
    const qs = new URLSearchParams(window.location.search).get('centreUrl');
    if (qs) return qs;
  }
  const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_CENTRE_URL;
  return envUrl ?? DEFAULT_CENTRE_URLS[0]!;
}

const SESSION_KEY = 'pg-cbt-session';

function CbtPortalInner() {
  const { pushToast } = useToast();
  const [chainStatus, setChainStatus] = React.useState<ChainStatus>({
    connected: false,
    blockNumber: null,
    chainId: null,
    blockTimestampSec: null,
  });

  const [centreUrl, setCentreUrl] = React.useState<string>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.sessionStorage.getItem(SESSION_KEY);
      if (saved) {
        try {
          return (JSON.parse(saved) as { centreUrl: string }).centreUrl;
        } catch {
          // fallback
        }
      }
    }
    return detectDefaultCentreUrl();
  });

  const [cbtToken, setCbtToken] = React.useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.sessionStorage.getItem(SESSION_KEY);
      if (saved) {
        try {
          return (JSON.parse(saved) as { token: string }).token;
        } catch {
          return null;
        }
      }
    }
    return null;
  });

  // Login form state
  const [examIdInput, setExamIdInput] = React.useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('examId') ?? '202601';
    }
    return '202601';
  });
  const [seatIdInput, setSeatIdInput] = React.useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('seatId') ?? 'SEAT-001';
    }
    return 'SEAT-001';
  });
  const [admitCodeInput, setAdmitCodeInput] = React.useState('');
  const [loginBusy, setLoginBusy] = React.useState(false);
  const [loginError, setLoginError] = React.useState<string | null>(null);

  // Exam session state (from centre-node RAM only; NEVER saved to local disk/localStorage)
  const [paper, setPaper] = React.useState<CbtPaperResponse | null>(null);
  const [paperError, setPaperError] = React.useState<string | null>(null);
  const [instructionsAccepted, setInstructionsAccepted] = React.useState(() => {
    if (typeof window !== 'undefined') {
      return window.sessionStorage.getItem('pg-cbt-started') === '1';
    }
    return false;
  });
  const [sectionIdx, setSectionIdx] = React.useState(0);
  const [questionIdx, setQuestionIdx] = React.useState(0);
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [flaggedIds, setFlaggedIds] = React.useState<string[]>([]);
  const [visitedIds, setVisitedIds] = React.useState<string[]>([]);
  const [saveIndicator, setSaveIndicator] = React.useState<string>('Synced to centre RAM');
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [submitBusy, setSubmitBusy] = React.useState(false);
  const [receipt, setReceipt] = React.useState<SubmitReceipt | null>(null);

  // Deterrence handlers (client-side only; explicitly labelled deterrence only)
  const blockCopyPaste = React.useCallback((ev: React.SyntheticEvent) => {
    ev.preventDefault();
  }, []);

  React.useEffect(() => {
    if (!paper || paper.status !== 'running' || !instructionsAccepted) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ['c', 'x', 'p', 's', 'a'].includes(ev.key.toLowerCase())) {
        ev.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [instructionsAccepted, paper]);

  const loadPaperFromRam = React.useCallback(async () => {
    if (!cbtToken) return;
    setPaperError(null);
    try {
      const res = await fetch(`${centreUrl}/cbt/paper`, {
        headers: { Authorization: `Bearer ${cbtToken}` },
      });
      const json = (await res.json()) as CbtPaperResponse & { error?: string };
      if (!res.ok) {
        if (res.status === 401) {
          window.sessionStorage.removeItem(SESSION_KEY);
          window.sessionStorage.removeItem('pg-cbt-started');
          setCbtToken(null);
        }
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setPaper(json);
      setAnswers(json.savedState.answers ?? {});
      setFlaggedIds(json.savedState.flaggedIds ?? []);
      setVisitedIds(json.savedState.visitedIds ?? []);
      setSectionIdx(json.savedState.currentSectionIndex ?? 0);
      if (json.savedState.submitted) {
        setReceipt({
          submitted: true,
          scoreEarned: json.savedState.scoreEarned ?? 0,
          scoreTotal: json.savedState.scoreTotal ?? 0,
          answeredCount: Object.keys(json.savedState.answers ?? {}).length,
          batchTxHash: json.savedState.batchTxHash,
        });
      }
    } catch (err) {
      setPaperError(err instanceof Error ? err.message : 'Failed to load exam paper from centre');
    }
  }, [cbtToken, centreUrl]);

  React.useEffect(() => {
    if (!cbtToken) return;
    void loadPaperFromRam();
  }, [cbtToken, loadPaperFromRam]);

  const postCbtEvent = React.useCallback(
    async (payload: {
      type: 'section_view' | 'save_answer' | 'flag_toggle' | 'clear_response';
      sectionIndex?: number;
      questionId?: string;
      optionId?: string;
      flagged?: boolean;
    }) => {
      if (!cbtToken) return;
      setSaveIndicator('Auto-saving…');
      try {
        await fetch(`${centreUrl}/cbt/event`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Authorization: `Bearer ${cbtToken}`,
          },
          body: JSON.stringify(payload),
        });
        setSaveIndicator(`Auto-saved ${new Date().toISOString().slice(11, 19)}Z`);
      } catch {
        setSaveIndicator('Auto-save retry pending');
      }
    },
    [cbtToken, centreUrl],
  );

  const handleLogin = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch(`${centreUrl}/cbt/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          examId: examIdInput.trim(),
          seatId: seatIdInput.trim(),
          admitCode: admitCodeInput.trim(),
        }),
      });
      const json = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !json.token) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: json.token, centreUrl }));
      setCbtToken(json.token);
      pushToast({ title: 'Candidate session authenticated', tone: 'success' });
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSelectOption = async (qId: string, optionId: string) => {
    setAnswers((prev) => ({ ...prev, [qId]: optionId }));
    if (!visitedIds.includes(qId)) setVisitedIds((prev) => [...prev, qId]);
    await postCbtEvent({
      type: 'save_answer',
      sectionIndex: sectionIdx,
      questionId: qId,
      optionId,
    });
  };

  const handleClearResponse = async (qId: string) => {
    setAnswers((prev) => {
      const next = { ...prev };
      delete next[qId];
      return next;
    });
    await postCbtEvent({ type: 'clear_response', sectionIndex: sectionIdx, questionId: qId });
  };

  const handleToggleFlag = async (qId: string) => {
    const nextFlagged = !flaggedIds.includes(qId);
    setFlaggedIds((prev) => (nextFlagged ? [...prev, qId] : prev.filter((id) => id !== qId)));
    await postCbtEvent({
      type: 'flag_toggle',
      sectionIndex: sectionIdx,
      questionId: qId,
      flagged: nextFlagged,
    });
  };

  const handleSwitchSection = async (nextSecIdx: number) => {
    setSectionIdx(nextSecIdx);
    setQuestionIdx(0);
    await postCbtEvent({ type: 'section_view', sectionIndex: nextSecIdx });
  };

  const handleSubmitExam = async () => {
    if (!cbtToken) return;
    setSubmitBusy(true);
    try {
      const res = await fetch(`${centreUrl}/cbt/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cbtToken}` },
      });
      const json = (await res.json()) as SubmitReceipt & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setReceipt(json);
      setSubmitOpen(false);
      pushToast({
        title: 'Exam Submitted & Anchored',
        description: `Score ${json.scoreEarned}/${json.scoreTotal}`,
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Submit failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setSubmitBusy(false);
    }
  };

  const handleLogout = () => {
    window.sessionStorage.removeItem(SESSION_KEY);
    window.sessionStorage.removeItem('pg-cbt-started');
    setCbtToken(null);
    setPaper(null);
    setReceipt(null);
    setInstructionsAccepted(false);
  };

  const currentSection = paper?.sections[sectionIdx];
  const currentQuestion = currentSection?.questions[questionIdx];
  const nowMsFromChain =
    chainStatus.blockTimestampSec !== null
      ? chainStatus.blockTimestampSec * 1000
      : paper
        ? paper.chainNowSec * 1000
        : undefined;

  return (
    <div
      className="pg-theme-root pg-grid-bg min-h-screen flex flex-col relative"
      onContextMenu={instructionsAccepted && paper ? blockCopyPaste : undefined}
      onCopy={instructionsAccepted && paper ? blockCopyPaste : undefined}
      onCut={instructionsAccepted && paper ? blockCopyPaste : undefined}
    >
      {/* Faint Repeating Per-Seat Watermark Overlay (SVG background prevents false WCAG contrast flags while remaining photograph-visible) */}
      {paper && (
        <div
          aria-hidden="true"
          data-testid="seat-watermark-overlay"
          data-watermark={`${paper.seatId} · C${paper.centreIndex + 1} · ${
            paper.seatCodewordDigest ?? `EXAM-${paper.examId}`
          }`}
          className="pointer-events-none fixed inset-0 z-40 select-none"
          style={{
            backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(
              `<svg xmlns='http://www.w3.org/2000/svg' width='360' height='160'><text x='18' y='92' transform='rotate(-16 18 92)' fill='rgba(148,163,184,0.08)' font-family='monospace' font-size='12' font-weight='600'>${paper.seatId} · C${paper.centreIndex + 1} · ${(paper.seatCodewordDigest ?? `EXAM-${paper.examId}`).slice(0, 22)}</text></svg>`,
            )}")`,
            backgroundRepeat: 'repeat',
          }}
        />
      )}

      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--pg-border)] bg-[var(--pg-surface)]/95 backdrop-blur-sm px-4 py-2.5 lg:px-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]">
            <Shield className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--pg-text)]">
              PaperGuard Candidate CBT
            </div>
            <div className="pg-mono text-[10px] text-[var(--pg-muted)]">
              Centre RAM Delivery · Zero Disk Paper
            </div>
          </div>
          <ChainBadge onStatusChange={setChainStatus} />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {paper && (
            <>
              <Badge tone="violet">
                {paper.seatId} · {paper.candidateName}
              </Badge>
              <Countdown
                label="Exam Ends In"
                targetTimestampMs={paper.endTime * 1000}
                nowMs={nowMsFromChain}
              />
            </>
          )}
          {cbtToken && (
            <Button variant="outline" size="sm" onClick={handleLogout}>
              Sign Out
            </Button>
          )}
        </div>
      </header>

      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 py-6 lg:px-8">
        {/* 1. Candidate Login View */}
        {!cbtToken && (
          <Card className="max-w-lg mx-auto mt-6">
            <CardHeader>
              <CardTitle>Candidate Sign In</CardTitle>
              <CardDescription>
                Authenticate directly with your assigned Centre Node using your Seat ID &amp; Admit
                Code.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="cbt-centre-url"
                    className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                  >
                    Serving Centre Node
                  </label>
                  <select
                    id="cbt-centre-url"
                    value={centreUrl}
                    onChange={(e) => setCentreUrl(e.target.value)}
                    className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)]"
                  >
                    {DEFAULT_CENTRE_URLS.map((u, i) => (
                      <option key={u} value={u}>
                        Centre {i + 1} ({u})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="cbt-exam-id"
                    className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                  >
                    Exam ID
                  </label>
                  <input
                    id="cbt-exam-id"
                    type="text"
                    required
                    value={examIdInput}
                    onChange={(e) => setExamIdInput(e.target.value)}
                    data-testid="cbt-exam-input"
                    className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)] pg-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cbt-seat-id"
                    className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                  >
                    Seat ID
                  </label>
                  <input
                    id="cbt-seat-id"
                    type="text"
                    required
                    value={seatIdInput}
                    onChange={(e) => setSeatIdInput(e.target.value)}
                    data-testid="cbt-seat-input"
                    className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)] pg-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cbt-admit-code"
                    className="block text-xs font-medium text-[var(--pg-text)] mb-1"
                  >
                    Admit Code
                  </label>
                  <input
                    id="cbt-admit-code"
                    type="password"
                    required
                    value={admitCodeInput}
                    onChange={(e) => setAdmitCodeInput(e.target.value)}
                    placeholder="ADM-..."
                    data-testid="cbt-admit-input"
                    className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)] pg-mono"
                  />
                </div>
                {loginError && (
                  <div
                    role="alert"
                    data-testid="cbt-login-error"
                    className="rounded-md border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-3 text-xs text-[var(--pg-red-text)]"
                  >
                    {loginError}
                  </div>
                )}
                <Button
                  type="submit"
                  variant="primary"
                  loading={loginBusy}
                  data-testid="cbt-login-btn"
                  className="w-full"
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Unlock Seat Session</span>
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        {paperError && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{paperError}</span>
          </div>
        )}

        {/* 2. Submitted Receipt View */}
        {receipt && (
          <Card className="max-w-xl mx-auto mt-6" data-testid="cbt-submit-receipt">
            <CardHeader>
              <div className="flex items-center gap-2 text-[var(--pg-emerald-text)]">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                <CardTitle>Exam Submitted &amp; Scored</CardTitle>
              </div>
              <CardDescription>
                Auto-scored against Centre {paper ? paper.centreIndex + 1 : ''} watermarked variant
                answer key; hashed session batch anchored on-chain.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-4">
                <div>
                  <div className="text-[11px] text-[var(--pg-muted)]">Auto-Score</div>
                  <div
                    data-testid="cbt-score-value"
                    className="pg-mono text-2xl font-semibold text-[var(--pg-emerald-text)]"
                  >
                    {receipt.scoreEarned} / {receipt.scoreTotal}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--pg-muted)]">Answered Questions</div>
                  <div className="pg-mono text-2xl font-semibold text-[var(--pg-text)]">
                    {receipt.answeredCount}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {receipt.batchTxHash && <CodeHash value={receipt.batchTxHash} label="Audit TX" />}
                {receipt.batchMerkleRoot && (
                  <CodeHash value={receipt.batchMerkleRoot} label="Batch Root" />
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* 3. Instructions Screen */}
        {cbtToken && paper && !receipt && !instructionsAccepted && (
          <Card className="max-w-2xl mx-auto mt-4" data-testid="cbt-instructions">
            <CardHeader>
              <CardTitle>Candidate Instructions · Exam #{paper.examId}</CardTitle>
              <CardDescription>
                Welcome {paper.candidateName} ({paper.seatId}) at Centre {paper.centreIndex + 1}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-xs leading-relaxed text-[var(--pg-text)]">
              <ul className="list-disc pl-5 space-y-1.5">
                <li>
                  Your question paper is decrypted solely in this Centre Node&apos;s RAM and stamped
                  with your unique per-seat watermark.
                </li>
                <li>
                  Every response auto-saves immediately to the Centre Node so your session resumes
                  cleanly after a browser refresh.
                </li>
                <li>
                  Navigation, section switches, and final submission events are hashed (without any
                  question or answer content) and anchored on-chain via AuditLog batches.
                </li>
              </ul>

              <div className="rounded-md border border-[var(--pg-amber-border)] bg-[var(--pg-amber-bg)] p-3 text-[var(--pg-amber-text)]">
                <strong>Honest Security Disclosure (Deterrence Only):</strong> Context menus, text
                selection, copy/paste, download, and printing are disabled in this browser as casual
                deterrence only. Screen capture or external photography remains possible; leaked
                copies are forensically attributed back via Tardos &amp; seat marks.
              </div>

              {paper.status !== 'running' ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] p-3">
                  <span className="inline-flex items-center gap-2 text-[var(--pg-amber-text)]">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    Exam has not transitioned to Running yet. Refresh once exam starts.
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void loadPaperFromRam()}>
                    Check Status
                  </Button>
                </div>
              ) : (
                <Button
                  variant="primary"
                  data-testid="cbt-start-btn"
                  onClick={() => {
                    window.sessionStorage.setItem('pg-cbt-started', '1');
                    setInstructionsAccepted(true);
                    void postCbtEvent({ type: 'section_view', sectionIndex: 0 });
                  }}
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>I Understand — Begin Exam</span>
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {/* 4. Main CBT Workspace */}
        {cbtToken && paper && paper.status === 'running' && !receipt && instructionsAccepted && (
          <div className="cbt-no-select grid grid-cols-1 lg:grid-cols-4 gap-6">
            <div className="lg:col-span-3 space-y-4">
              {/* Section Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2" role="tablist" aria-label="Exam sections">
                  {paper.sections.map((sec, idx) => (
                    <button
                      key={sec.id}
                      type="button"
                      role="tab"
                      aria-selected={sectionIdx === idx}
                      data-testid={`cbt-section-tab-${idx}`}
                      onClick={() => void handleSwitchSection(idx)}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                        sectionIdx === idx
                          ? 'border-[var(--pg-emerald)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                          : 'border-[var(--pg-border)] bg-[var(--pg-surface)] text-[var(--pg-muted)] hover:text-[var(--pg-text)]'
                      }`}
                    >
                      {sec.title}
                    </button>
                  ))}
                </div>
                <Badge tone="neutral">{saveIndicator}</Badge>
              </div>

              {/* Active Question Card */}
              {currentQuestion && (
                <Card data-testid="cbt-question-card">
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle>
                        Question {questionIdx + 1} of {currentSection?.questions.length ?? 0} (
                        {currentQuestion.id})
                      </CardTitle>
                      <Badge tone="violet">{currentQuestion.marks} marks</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p
                      data-testid="cbt-question-stem"
                      className="text-sm leading-relaxed text-[var(--pg-text)]"
                    >
                      {currentQuestion.stem}
                    </p>

                    <div className="space-y-2" role="radiogroup" aria-label="Answer options">
                      {currentQuestion.options.map((opt, oIdx) => {
                        const checked = answers[currentQuestion.id] === opt.id;
                        return (
                          <label
                            key={opt.id}
                            data-testid={`cbt-option-${opt.id}`}
                            className={`flex items-start gap-3 rounded-lg border p-3 text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'border-[var(--pg-emerald)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)] font-medium'
                                : 'border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] hover:border-[var(--pg-border-strong)]'
                            }`}
                          >
                            <input
                              type="radio"
                              name={`q-${currentQuestion.id}`}
                              checked={checked}
                              onChange={() => void handleSelectOption(currentQuestion.id, opt.id)}
                              className="mt-0.5"
                            />
                            <span>
                              ({String.fromCharCode(65 + oIdx)}) {opt.text}
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--pg-border)]">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="cbt-flag-btn"
                          onClick={() => void handleToggleFlag(currentQuestion.id)}
                        >
                          <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {flaggedIds.includes(currentQuestion.id)
                              ? 'Unflag Review'
                              : 'Mark for Review'}
                          </span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          data-testid="cbt-clear-btn"
                          onClick={() => void handleClearResponse(currentQuestion.id)}
                        >
                          <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Clear Response</span>
                        </Button>
                      </div>

                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={questionIdx === 0}
                          onClick={() => setQuestionIdx((q) => Math.max(0, q - 1))}
                        >
                          Previous
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={
                            !currentSection || questionIdx >= currentSection.questions.length - 1
                          }
                          onClick={() =>
                            setQuestionIdx((q) =>
                              Math.min((currentSection?.questions.length ?? 1) - 1, q + 1),
                            )
                          }
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>

            {/* Right Question Palette */}
            <Card className="h-fit">
              <CardHeader>
                <CardTitle>Question Palette</CardTitle>
                <CardDescription>
                  {Object.keys(answers).length} answered · {flaggedIds.length} flagged
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-4 gap-2">
                  {(currentSection?.questions ?? []).map((q, idx) => {
                    const isAns = answers[q.id] !== undefined;
                    const isFlag = flaggedIds.includes(q.id);
                    const isVisit = visitedIds.includes(q.id);
                    const statusClass = isFlag
                      ? 'border-[var(--pg-amber-border)] bg-[var(--pg-amber-bg)] text-[var(--pg-amber-text)]'
                      : isAns
                        ? 'border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                        : isVisit
                          ? 'border-[var(--pg-violet-border)] bg-[var(--pg-violet-bg)] text-[var(--pg-violet-text)]'
                          : 'border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] text-[var(--pg-muted)]';

                    return (
                      <button
                        key={q.id}
                        type="button"
                        data-testid={`cbt-palette-${q.id}`}
                        onClick={() => setQuestionIdx(idx)}
                        className={`h-9 rounded-md border pg-mono text-xs font-semibold cursor-pointer ${statusClass} ${
                          idx === questionIdx ? 'ring-2 ring-[var(--pg-emerald)]' : ''
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>

                <Button
                  variant="primary"
                  className="w-full"
                  data-testid="cbt-open-submit-btn"
                  onClick={() => setSubmitOpen(true)}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Submit Exam</span>
                </Button>
              </CardContent>
            </Card>
          </div>
        )}
      </main>

      <Dialog
        open={submitOpen}
        onOpenChange={setSubmitOpen}
        title="Confirm Final Exam Submission"
        description={`You have answered ${Object.keys(answers).length} question(s) and flagged ${flaggedIds.length} for review. Once submitted, responses are scored against the per-variant key and session hashes are anchored on-chain.`}
      >
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" size="sm" onClick={() => setSubmitOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitBusy}
            data-testid="cbt-confirm-submit-btn"
            onClick={() => void handleSubmitExam()}
          >
            Confirm Submit
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <CbtPortalInner />
    </ToastProvider>
  );
}
