import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  TerminalSquare,
  Unlock,
  Users,
} from 'lucide-react';
import { Badge, Button, CodeHash, cn } from '@paperguard/ui';
import { formatTimestampIso } from '../lib/config.js';
import {
  ROLE_LABEL,
  committeeStatus,
  downloadJson,
  formCommittee,
  openPaper,
  submitOpening,
  submitTimeKey,
  syncExam,
  unlockCentreConsole,
  vaultStatus,
  type CommitteeKeyFile,
  type CommitteeRole,
} from '../lib/v2.js';

/**
 * Centre Command (v2 double lock). A paper opens at the centre only when:
 *   1. the Board has declared release (3 of 5 custodians' unlock pieces received),
 *   2. the release time has come (time key for the beacon round), and
 *   3. the Opening Committee is present: Board Observer + 2 staff with their own key files and PINs.
 */

const VaultScene = React.lazy(() => import('../components/VaultScene.js'));

const inputCls =
  'h-9 w-full rounded-lg border border-[var(--pg-border)] bg-[var(--pg-bg)] px-3 text-xs text-[var(--pg-text)] focus:outline-2 focus:outline-[var(--pg-cyan)]';

const DEFAULT_MEMBERS: Array<{ role: CommitteeRole; name: string; pin: string }> = [
  { role: 'centre_superintendent', name: '', pin: '' },
  { role: 'deputy_superintendent', name: '', pin: '' },
  { role: 'board_observer', name: '', pin: '' },
  { role: 'senior_invigilator', name: '', pin: '' },
  { role: 'senior_invigilator', name: '', pin: '' },
];

function HudPanel(props: {
  code: string;
  title: string;
  icon: React.ReactNode;
  ok?: boolean;
  status?: string;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'pg-card pg-scan rounded-2xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4',
        props.className,
      )}
    >
      <header className="mb-3 flex items-start justify-between gap-2">
        <div>
          <div className="pg-mono text-[10px] tracking-[0.2em] text-[var(--pg-cyan)]">
            {props.code}
          </div>
          <h2 className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-[var(--pg-text)]">
            {props.icon}
            {props.title}
          </h2>
        </div>
        {props.ok !== undefined && (
          <Badge tone={props.ok ? 'emerald' : 'amber'} dot>
            {props.ok ? 'Satisfied' : 'Locked'}
          </Badge>
        )}
      </header>
      {props.status && <p className="mb-3 text-xs text-[var(--pg-muted)]">{props.status}</p>}
      {props.children && <div className="space-y-3">{props.children}</div>}
    </section>
  );
}

/** Animated waveform: calm amber while waiting, steady emerald once the time key is in. */
function Waveform({ ok, progress }: { ok: boolean; progress: number }) {
  const amp = ok ? 4 : 10 + progress * 8;
  const pts = Array.from({ length: 61 }, (_, i) => {
    const x = (i / 60) * 300;
    const y = 30 + Math.sin(i / 3.2) * amp * Math.sin((i / 60) * Math.PI);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return (
    <svg viewBox="0 0 300 60" className="h-14 w-full" aria-hidden="true">
      <polyline
        points={pts}
        fill="none"
        stroke={ok ? 'var(--pg-emerald)' : 'var(--pg-amber)'}
        strokeWidth="1.5"
      >
        <animate
          attributeName="stroke-dashoffset"
          from="0"
          to="-40"
          dur="2s"
          repeatCount="indefinite"
        />
      </polyline>
      <line x1="0" y1="30" x2="300" y2="30" stroke="var(--pg-border)" strokeDasharray="2 4" />
    </svg>
  );
}

export function CentreOpeningPage({ defaultExamId }: { defaultExamId?: string | null }) {
  const qc = useQueryClient();
  const [centre, setCentre] = React.useState(0);
  const [examId, setExamId] = React.useState(defaultExamId ?? '');
  const [tokens, setTokens] = React.useState<Record<number, string>>({});
  const [passphrase, setPassphrase] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [manualKey, setManualKey] = React.useState('');
  const [presented, setPresented] = React.useState<
    Record<number, { keyFile: CommitteeKeyFile; pin: string }>
  >({});
  const [members, setMembers] = React.useState(DEFAULT_MEMBERS);
  const [log, setLog] = React.useState<
    Array<{ at: string; text: string; tone: 'ok' | 'warn' | 'info' }>
  >([]);
  const token = tokens[centre];

  React.useEffect(() => {
    if (defaultExamId && !examId) setExamId(defaultExamId);
  }, [defaultExamId, examId]);
  React.useEffect(() => setPresented({}), [centre, examId]);

  const committeeQuery = useQuery({
    queryKey: ['v2-committee', centre],
    queryFn: () => committeeStatus(centre),
    refetchInterval: 5000,
  });
  const vaultQuery = useQuery({
    queryKey: ['v2-vault', centre, examId],
    queryFn: () => vaultStatus(centre, examId),
    enabled: /^\d+$/.test(examId),
    refetchInterval: 3000,
  });
  const vault = vaultQuery.data;

  const pushLog = (text: string, tone: 'ok' | 'warn' | 'info') =>
    setLog((l) => [{ at: new Date().toISOString().slice(11, 19), text, tone }, ...l].slice(0, 30));

  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
      pushLog(`${label.toUpperCase()} ✓ complete`, 'ok');
      await qc.invalidateQueries({ queryKey: ['v2-vault'] });
      await qc.invalidateQueries({ queryKey: ['v2-committee'] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushLog(`${label.toUpperCase()} ✗ failed (see alert)`, 'warn');
    } finally {
      setBusy(null);
    }
  };

  const onKeyFile = async (memberIndex: number, file: File | undefined) => {
    if (!file) return;
    try {
      const keyFile = JSON.parse(await file.text()) as CommitteeKeyFile;
      if (keyFile.memberIndex !== memberIndex) {
        setError(
          `That key file belongs to member #${keyFile.memberIndex} (${keyFile.name}), not slot #${memberIndex}`,
        );
        return;
      }
      setPresented((p) => ({ ...p, [memberIndex]: { keyFile, pin: p[memberIndex]?.pin ?? '' } }));
      pushLog(`Key file presented: #${memberIndex} ${keyFile.name}`, 'info');
    } catch {
      setError('Not a PaperGuard committee key file');
    }
  };

  const officialsOk = (vault?.officials.received ?? 0) >= 3;
  const timeOk = Boolean(vault?.timeLock?.timeKeyAccepted);
  const committeeMembers = committeeQuery.data?.local?.members ?? [];
  const presentedList = Object.values(presented).filter((p) => p.pin.length > 0);
  const observerPresent = presentedList.some((p) => p.keyFile.role === 'board_observer');
  const committeeOk = observerPresent && presentedList.length >= 3;
  const chainNow = vault?.timeLock?.chainNow ?? null;
  const secondsToRelease =
    vault?.timeLock && chainNow !== null ? vault.timeLock.releaseTime - chainNow : null;
  const timeProgress =
    secondsToRelease === null ? 0 : Math.max(0, Math.min(1, 1 - secondsToRelease / 3600));
  const opened = Boolean(vault?.inRam) || Boolean(vault?.opening);
  const locksSatisfied = [officialsOk, timeOk, committeeOk || opened].filter(Boolean).length;
  const custodianSlots = [1, 2, 3, 4, 5].map((n) =>
    vault?.officials.custodians.find((c) => c.custodianIndex === n),
  );

  const fmtCountdown = (s: number) => {
    const v = Math.max(0, s);
    const h = Math.floor(v / 3600);
    const m = Math.floor((v % 3600) / 60);
    const sec = v % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="pg-mono text-[10px] tracking-[0.24em] text-[var(--pg-cyan)]">
            EXAMINATION HALL · CENTRE {centre + 1} {examId ? `· EXAM #${examId}` : ''}
          </div>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-[var(--pg-text)]">
            Centre Command
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-[var(--pg-muted)]">
            The paper opens only when the Board has declared release (3 of 5 custodians), the
            release time has arrived (time key), and the Opening Committee is present — Board
            Observer plus two staff, each with their own key file and PIN. Works with no internet
            once synced.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={locksSatisfied === 3 || opened ? 'emerald' : 'amber'}>
            {locksSatisfied}/3 locks
          </Badge>
          <Badge tone={vault?.opened ? 'emerald' : 'violet'}>
            {vault?.opened ? 'Paper open in RAM' : 'Sealed'}
          </Badge>
        </div>
      </div>

      {/* control strip */}
      <div className="pg-card grid grid-cols-1 gap-3 rounded-2xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4 md:grid-cols-12">
        <div className="md:col-span-2">
          <label htmlFor="v2-centre" className="mb-1 block text-[11px] text-[var(--pg-muted)]">
            Centre
          </label>
          <select
            id="v2-centre"
            className={inputCls}
            value={centre}
            onChange={(e) => setCentre(Number(e.target.value))}
          >
            {[0, 1, 2].map((c) => (
              <option key={c} value={c}>
                Centre {c + 1} (idx {c})
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-2">
          <label htmlFor="v2-exam" className="mb-1 block text-[11px] text-[var(--pg-muted)]">
            Exam ID
          </label>
          <input
            id="v2-exam"
            className={`${inputCls} pg-mono`}
            value={examId}
            onChange={(e) => setExamId(e.target.value.trim())}
          />
        </div>
        <div className="md:col-span-4">
          <label htmlFor="v2-pass" className="mb-1 block text-[11px] text-[var(--pg-muted)]">
            Centre console passphrase
          </label>
          <input
            id="v2-pass"
            type="password"
            className={inputCls}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </div>
        <div className="flex items-end gap-2 md:col-span-4">
          <Button
            variant={token ? 'outline' : 'primary'}
            loading={busy === 'unlock'}
            onClick={() =>
              run(
                'unlock',
                async () => {
                  const { token: t } = await unlockCentreConsole(centre, passphrase);
                  setTokens((p) => ({ ...p, [centre]: t }));
                },
                'Centre console unlocked',
              )
            }
          >
            {token ? 'Console unlocked' : 'Unlock console'}
          </Button>
          <Button
            disabled={!token || !/^\d+$/.test(examId)}
            loading={busy === 'sync'}
            onClick={() =>
              run(
                'sync',
                () => syncExam(centre, examId, token!),
                'Sealed paper and unlock pieces cached on this machine',
              )
            }
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Sync
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-3 text-xs text-[var(--pg-red-text)]"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-2xl border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] p-3 text-xs text-[var(--pg-emerald-text)]">
          {notice}
        </div>
      )}

      {/* HUD */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* LEFT */}
        <div className="space-y-4 xl:col-span-3">
          <HudPanel
            code="LOCK 01"
            title="Board declared release"
            icon={<ShieldCheck className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
            ok={officialsOk}
            status={
              vault
                ? `${vault.officials.received} of 3 custodian unlock pieces received (hash checked on-chain)`
                : 'Not synced yet'
            }
          >
            <div className="grid grid-cols-5 gap-1.5">
              {custodianSlots.map((c, i) => (
                <div
                  key={i}
                  className={cn(
                    'flex aspect-square flex-col items-center justify-center rounded-xl border text-[10px] font-semibold',
                    c?.verifiedOnChain
                      ? 'border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                      : c
                        ? 'border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] text-[var(--pg-red-text)]'
                        : 'border-[var(--pg-border)] text-[var(--pg-muted)]',
                  )}
                  title={c ? c.custodian : 'No piece yet'}
                >
                  C{i + 1}
                  <span className="pg-mono text-[8px] font-normal">
                    {c ? (c.verifiedOnChain ? 'OK' : 'BAD') : '—'}
                  </span>
                </div>
              ))}
            </div>
          </HudPanel>

          <HudPanel
            code="TELEMETRY"
            title="Vault state"
            icon={<TerminalSquare className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
          >
            <dl className="pg-mono space-y-1.5 text-[11px]">
              {[
                ['synced', vault?.syncedAt ? vault.syncedAt.slice(11, 19) : '—'],
                ['chain time', chainNow ? formatTimestampIso(chainNow).slice(11, 19) : '—'],
                ['beacon round', vault?.timeLock ? String(vault.timeLock.round) : '—'],
                [
                  'committee',
                  committeeQuery.data?.matchesChain
                    ? `approved v${committeeQuery.data.onChain?.version}`
                    : 'not approved',
                ],
                ['sections in RAM', String(vault?.inRam ?? 0)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-2">
                  <dt className="text-[var(--pg-muted)]">{k}</dt>
                  <dd className="text-[var(--pg-text)]">{v}</dd>
                </div>
              ))}
            </dl>
          </HudPanel>
        </div>

        {/* CENTRE: 3D vault */}
        <div className="xl:col-span-6">
          <section className="pg-card relative overflow-hidden rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)]">
            <div className="pointer-events-none absolute left-4 top-4 z-10">
              <div className="pg-mono text-[10px] tracking-[0.2em] text-[var(--pg-cyan)]">
                SEALED PAPER · DOUBLE LOCK
              </div>
              <div
                className={cn(
                  'mt-1 text-4xl font-semibold tracking-tight',
                  opened
                    ? 'text-[var(--pg-emerald-text)]'
                    : locksSatisfied === 3
                      ? 'text-[var(--pg-cyan)]'
                      : 'text-[var(--pg-text)]',
                )}
              >
                {opened ? 'OPEN' : locksSatisfied === 3 ? 'READY' : 'SEALED'}
              </div>
            </div>
            <div className="pointer-events-none absolute right-4 top-4 z-10 space-y-1 text-right">
              {[
                ['Board release', officialsOk],
                ['Time key', timeOk],
                ['Committee', committeeOk || opened],
              ].map(([label, ok]) => (
                <div
                  key={label as string}
                  className="pg-mono flex items-center justify-end gap-1.5 text-[10px]"
                >
                  <span className={ok ? 'text-[var(--pg-emerald-text)]' : 'text-[var(--pg-muted)]'}>
                    {label as string}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      ok ? 'bg-[var(--pg-emerald)]' : 'bg-[var(--pg-amber)]',
                    )}
                  />
                </div>
              ))}
            </div>
            <div className="h-[440px] w-full">
              <React.Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-xs text-[var(--pg-muted)]">
                    Loading vault…
                  </div>
                }
              >
                <VaultScene
                  officials={vault?.officials.received ?? 0}
                  timeOk={timeOk}
                  timeProgress={timeProgress}
                  committee={opened ? 3 : presentedList.length}
                  observer={opened || observerPresent}
                  opened={opened}
                />
              </React.Suspense>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--pg-border)] bg-[var(--pg-glass)] px-4 py-3">
              <div className="flex items-center gap-2 text-sm text-[var(--pg-text)]">
                {vault?.opened ? (
                  <Unlock className="h-4 w-4 text-[var(--pg-emerald-text)]" />
                ) : (
                  <Lock className="h-4 w-4" />
                )}
                {vault?.opened
                  ? `Paper open — ${vault.inRam} section(s) in RAM. Opened by members ${vault.opening?.openedBy.join(', ') ?? '—'}.`
                  : officialsOk && timeOk && committeeOk
                    ? 'All three locks satisfied — ready to open.'
                    : 'Paper stays sealed until all three locks are satisfied.'}
              </div>
              <Button
                variant="primary"
                disabled={
                  !token || !officialsOk || !timeOk || !committeeOk || Boolean(vault?.inRam)
                }
                loading={busy === 'open'}
                onClick={() =>
                  run(
                    'open',
                    async () => {
                      const res = await openPaper(centre, examId, token!, presentedList);
                      setPresented({});
                      if (res.rejectedPieces > 0) {
                        pushLog(
                          `${res.rejectedPieces} invalid unlock piece(s) rejected and submitted as fraud proofs`,
                          'warn',
                        );
                      }
                    },
                    'Paper opened; keys wiped; opening record signed by the members present',
                  )
                }
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" /> Open paper
              </Button>
            </div>
          </section>
        </div>

        {/* RIGHT */}
        <div className="space-y-4 xl:col-span-3">
          <HudPanel
            code="LOCK 02"
            title="Release time (time key)"
            icon={<Clock className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
            ok={timeOk}
            status={
              vault?.timeLock
                ? `Round ${vault.timeLock.round} · opens ${formatTimestampIso(vault.timeLock.releaseTime)}`
                : 'Sync the exam first'
            }
          >
            <div className="pg-mono text-3xl font-semibold tracking-tight text-[var(--pg-text)]">
              {timeOk
                ? 'KEY IN'
                : secondsToRelease !== null
                  ? `T-${fmtCountdown(secondsToRelease)}`
                  : '--:--:--'}
            </div>
            <Waveform ok={timeOk} progress={timeProgress} />
            <Button
              size="sm"
              disabled={!token || !vault?.synced || timeOk}
              loading={busy === 'timekey'}
              onClick={() =>
                run(
                  'timekey',
                  () => submitTimeKey(centre, examId, token!),
                  'Time key verified against the beacon public key',
                )
              }
            >
              Fetch time key from beacon
            </Button>
            <div className="flex gap-2">
              <input
                aria-label="Time key received by SMS or phone"
                placeholder="…or paste the key (SMS / phone)"
                className={`${inputCls} pg-mono`}
                value={manualKey}
                onChange={(e) => setManualKey(e.target.value)}
              />
              <Button
                size="sm"
                disabled={!token || !manualKey.trim()}
                loading={busy === 'manualkey'}
                onClick={() =>
                  run(
                    'manualkey',
                    () => submitTimeKey(centre, examId, token!, manualKey.trim()),
                    'Time key accepted',
                  )
                }
              >
                Enter
              </Button>
            </div>
            <p className="text-[11px] text-[var(--pg-muted)]">
              A forged or early key cannot pass verification, so any channel is safe.
            </p>
          </HudPanel>

          <HudPanel
            code="LOCK 03"
            title="Opening Committee present"
            icon={<Users className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
            ok={committeeOk || Boolean(vault?.opening)}
            status={
              vault?.opening
                ? `Opened by members ${vault.opening.openedBy.map((i) => `#${i}`).join(', ')} — key files wiped from memory`
                : `${presentedList.length} of 3 key files presented${observerPresent ? ' · Observer present' : ' · Board Observer required'}`
            }
          >
            {committeeMembers.map((m) => (
              <div
                key={m.memberIndex}
                className={cn(
                  'space-y-1.5 rounded-xl border p-2',
                  presented[m.memberIndex]?.pin
                    ? 'border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)]'
                    : 'border-[var(--pg-border)]',
                )}
              >
                <div className="text-[11px]">
                  <div className="truncate font-medium text-[var(--pg-text)]">
                    #{m.memberIndex} {m.name}
                  </div>
                  <Badge tone={m.role === 'board_observer' ? 'violet' : 'neutral'} className="mt-1">
                    {ROLE_LABEL[m.role]}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label
                    className={cn(
                      'flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border text-[11px] font-medium focus-within:outline-2 focus-within:outline-[var(--pg-cyan)]',
                      presented[m.memberIndex]
                        ? 'border-[var(--pg-emerald-border)] text-[var(--pg-emerald-text)]'
                        : 'border-dashed border-[var(--pg-border-strong)] text-[var(--pg-muted)] hover:text-[var(--pg-text)]',
                    )}
                  >
                    <input
                      aria-label={`Key file for member ${m.memberIndex}`}
                      type="file"
                      accept="application/json"
                      className="sr-only"
                      onChange={(e) => void onKeyFile(m.memberIndex, e.target.files?.[0])}
                    />
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    {presented[m.memberIndex] ? 'Key loaded ✓' : 'Load key file'}
                  </label>
                  <input
                    aria-label={`PIN for member ${m.memberIndex}`}
                    type="password"
                    placeholder="PIN"
                    disabled={!presented[m.memberIndex]}
                    className={inputCls}
                    value={presented[m.memberIndex]?.pin ?? ''}
                    onChange={(e) =>
                      setPresented((p) =>
                        p[m.memberIndex]
                          ? { ...p, [m.memberIndex]: { ...p[m.memberIndex]!, pin: e.target.value } }
                          : p,
                      )
                    }
                  />
                </div>
              </div>
            ))}
            {committeeQuery.data?.local && !committeeQuery.data.matchesChain && (
              <p className="text-[11px] text-[var(--pg-amber-text)]">
                Committee awaiting Board approval on-chain.
              </p>
            )}
          </HudPanel>
        </div>
      </div>

      {/* bottom: record + log + committee formation */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {vault?.opening && (
          <HudPanel
            className="xl:col-span-6"
            code="RECORD"
            title="Opening record"
            icon={
              <CheckCircle2 className="h-4 w-4 text-[var(--pg-emerald-text)]" aria-hidden="true" />
            }
            status="Signed by the officials who opened the paper and anchored on CentreOpening. If the centre was offline, submit it once connectivity returns."
          >
            <div className="text-xs text-[var(--pg-text)]">
              Opened at: {formatTimestampIso(vault.opening.openedAt)}
            </div>
            <div className="text-xs text-[var(--pg-text)]">
              Members: {vault.opening.openedBy.map((i) => `#${i}`).join(', ')}
            </div>
            {vault.opening.recordedTxHash ? (
              <CodeHash label="PaperOpened tx" value={vault.opening.recordedTxHash} />
            ) : (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-[var(--pg-amber-text)]">
                  Not yet anchored
                  {vault.opening.submitError ? `: ${vault.opening.submitError}` : ''}
                </span>
                <Button
                  size="sm"
                  disabled={!token}
                  loading={busy === 'submit'}
                  onClick={() => run('submit', () => submitOpening(centre, examId, token!))}
                >
                  Submit now
                </Button>
              </div>
            )}
            {vault.disputes.map((d) => (
              <div key={d.custodian} className="text-xs text-[var(--pg-red-text)]">
                Fraud proof against custodian {d.custodian}:{' '}
                {d.submittedTxHash ? 'slashed on-chain' : (d.error ?? 'pending')}
              </div>
            ))}
          </HudPanel>
        )}

        <HudPanel
          className={vault?.opening ? 'xl:col-span-6' : 'xl:col-span-12'}
          code="CONSOLE"
          title="Session log"
          icon={<TerminalSquare className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
        >
          <ol className="pg-mono max-h-48 space-y-1 overflow-y-auto text-[11px]">
            {log.length === 0 && (
              <li className="text-[var(--pg-muted)]">&gt; awaiting operator…</li>
            )}
            {log.map((l, i) => (
              <li
                key={i}
                className={
                  l.tone === 'ok'
                    ? 'text-[var(--pg-emerald-text)]'
                    : l.tone === 'warn'
                      ? 'text-[var(--pg-amber-text)]'
                      : 'text-[var(--pg-muted)]'
                }
              >
                <span className="text-[var(--pg-muted)]">[{l.at}]</span> {l.text}
              </li>
            ))}
          </ol>
        </HudPanel>
      </div>

      {!committeeQuery.data?.local && (
        <HudPanel
          code="SETUP"
          title="Form this centre's Opening Committee"
          icon={<Users className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />}
          status="Done once, with the Board Observer present. Each official sets a PIN (min 6) and takes away their own key file. The centre machine keeps only the public record."
        >
          {members.map((m, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-3">
              <div className="flex items-center text-xs text-[var(--pg-text)]">
                #{i + 1} {ROLE_LABEL[m.role]}
              </div>
              <input
                aria-label={`Member ${i + 1} name`}
                placeholder="Full name"
                className={inputCls}
                value={m.name}
                onChange={(e) =>
                  setMembers((ms) =>
                    ms.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)),
                  )
                }
              />
              <input
                aria-label={`Member ${i + 1} PIN`}
                type="password"
                placeholder="Personal PIN"
                className={inputCls}
                value={m.pin}
                onChange={(e) =>
                  setMembers((ms) =>
                    ms.map((x, k) => (k === i ? { ...x, pin: e.target.value } : x)),
                  )
                }
              />
            </div>
          ))}
          <Button
            variant="primary"
            disabled={!token || members.some((m) => !m.name.trim() || m.pin.length < 6)}
            loading={busy === 'form'}
            onClick={() =>
              run(
                'form',
                async () => {
                  const res = await formCommittee(centre, token!, members);
                  res.keyFiles.forEach((kf) =>
                    downloadJson(
                      `centre-${centre + 1}-member-${kf.memberIndex}-${kf.role}.json`,
                      kf,
                    ),
                  );
                },
                'Committee proposed on-chain; 5 key files downloaded. Ask the Board to approve it.',
              )
            }
          >
            Form committee & download key files
          </Button>
        </HudPanel>
      )}
    </div>
  );
}
