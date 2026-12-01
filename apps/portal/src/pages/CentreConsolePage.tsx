import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  LockOpen,
  RefreshCw,
  ShieldCheck,
  XCircle,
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
  EmptyState,
  ProgressRing,
  type ChainStatus,
  useToast,
} from '@paperguard/ui';
import {
  fetchCentreDecryptedMeta,
  fetchCentres,
  fetchCentreSlots,
  triggerCentreAssemble,
  unlockCentreConsole,
  type ApiExamRecord,
} from '../lib/api.js';

export interface CentreConsolePageProps {
  chainStatus: ChainStatus;
  activeExam: ApiExamRecord | null;
  activeCentre: number;
  onActiveCentreChange: (centreIndex: number) => void;
}

export function CentreConsolePage({
  chainStatus,
  activeExam,
  activeCentre,
  onActiveCentreChange,
}: CentreConsolePageProps) {
  const { pushToast } = useToast();
  const queryClient = useQueryClient();
  const reducedMotion = useReducedMotion();

  const [assembleBusy, setAssembleBusy] = React.useState(false);
  const [assembleError, setAssembleError] = React.useState<string | null>(null);
  const [credential, setCredential] = React.useState('');
  const [consoleToken, setConsoleToken] = React.useState<string | null>(null);
  const [unlockError, setUnlockError] = React.useState<string | null>(null);

  const centresQuery = useQuery({
    queryKey: ['centres'],
    queryFn: fetchCentres,
  });

  const slotsQuery = useQuery({
    queryKey: ['centre-slots', activeCentre, activeExam?.examId],
    queryFn: () => fetchCentreSlots(activeCentre, activeExam!.examId),
    enabled: Boolean(activeExam),
    refetchInterval: 2500,
  });

  const decryptedQuery = useQuery({
    queryKey: ['centre-decrypted', activeCentre, activeExam?.examId, consoleToken],
    queryFn: () => fetchCentreDecryptedMeta(activeCentre, activeExam!.examId, consoleToken!),
    enabled: Boolean(activeExam && consoleToken && slotsQuery.data && !slotsQuery.data.locked),
  });

  const handleAssemble = async () => {
    if (!activeExam) return;
    setAssembleBusy(true);
    setAssembleError(null);
    try {
      const res = await triggerCentreAssemble(activeCentre, activeExam.examId);
      await queryClient.invalidateQueries({ queryKey: ['centre-slots', activeCentre] });
      pushToast({
        title: `Centre ${activeCentre + 1} Key Rebuilt in Memory`,
        description: `Verified & decrypted ${res.assembledSections} section(s) cleanly in RAM.`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssembleError(msg);
      pushToast({ title: 'Vault assembly incomplete', description: msg, tone: 'warning' });
    } finally {
      setAssembleBusy(false);
    }
  };

  const handleConsoleAuth = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setUnlockError(null);
    try {
      const res = await unlockCentreConsole(activeCentre, { passphrase: credential });
      setConsoleToken(res.token);
      setCredential('');
      pushToast({
        title: `Centre ${activeCentre + 1} console authenticated`,
        description: 'Authorized to inspect in-memory section headers.',
        tone: 'success',
      });
    } catch {
      try {
        const res = await unlockCentreConsole(activeCentre, { consoleToken: credential });
        setConsoleToken(res.token);
        setCredential('');
        pushToast({
          title: `Centre ${activeCentre + 1} console authenticated`,
          tone: 'success',
        });
      } catch (err2) {
        const msg = err2 instanceof Error ? err2.message : 'Invalid passphrase or token';
        setUnlockError(msg);
      }
    }
  };

  const snap = slotsQuery.data;
  const activeCentreMeta = (centresQuery.data ?? []).find((c) => c.centreIndex === activeCentre);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[var(--pg-text)]">
            Centre Console · In-Memory Key Reconstruction Vault
          </h1>
          <p className="text-xs text-[var(--pg-muted)]">
            Verifies custodian shares against BN254 commitments &amp; on-chain Merkle roots before
            rebuilding K(c,s) in RAM only.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Centre selector">
          {[0, 1, 2].map((idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={activeCentre === idx}
              data-testid={`select-centre-${idx}`}
              onClick={() => {
                setConsoleToken(null);
                setAssembleError(null);
                onActiveCentreChange(idx);
              }}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                activeCentre === idx
                  ? 'border-[var(--pg-emerald)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]'
                  : 'border-[var(--pg-border)] bg-[var(--pg-surface)] text-[var(--pg-muted)] hover:text-[var(--pg-text)]'
              }`}
            >
              Centre {idx + 1}
            </button>
          ))}
        </div>
      </div>

      {(!chainStatus.connected || slotsQuery.error) && (
        <div
          role="alert"
          data-testid="centre-error-banner"
          className="flex items-start gap-3 rounded-lg border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-xs text-[var(--pg-red-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Centre Node / RPC Unreachable</p>
            <p className="mt-0.5">
              {slotsQuery.error instanceof Error
                ? slotsQuery.error.message
                : 'Cannot reach blockchain RPC.'}
            </p>
          </div>
        </div>
      )}

      {!activeExam ? (
        <Card>
          <CardContent className="py-12">
            <EmptyState
              title="No active exam selected"
              description="Prepare and lock an exam in the Board Exam Wizard to monitor centre key slots."
            />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Vault State & Unlock Animation Banner + Verification Badges */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card className="lg:col-span-2">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle>
                      {activeCentreMeta
                        ? `${activeCentreMeta.code} · ${activeCentreMeta.name}`
                        : `Centre ${activeCentre + 1}`}
                    </CardTitle>
                    <CardDescription>
                      Exam #{activeExam.examId} · Required quorum: 3 valid custodian key pieces
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      data-testid="shares-received-counter"
                      tone={(snap?.receivedValidCount ?? 0) >= 3 ? 'emerald' : 'amber'}
                    >
                      {snap?.receivedValidCount ?? 0} of {snap?.threshold ?? 3} received
                    </Badge>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={assembleBusy}
                      data-testid="centre-assemble-btn"
                      onClick={() => void handleAssemble()}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Verify &amp; Rebuild</span>
                    </Button>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {/* Locked vs Animated Unlocked Vault State */}
                {snap && !snap.locked ? (
                  <motion.div
                    key={`unlocked-${activeCentre}-${activeExam.examId}`}
                    data-testid="centre-unlock-state"
                    data-unlocked="true"
                    initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={{ duration: reducedMotion ? 0 : 0.45, ease: 'easeOut' }}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] p-4"
                  >
                    <div className="flex items-center gap-3">
                      <motion.div
                        initial={reducedMotion ? false : { rotate: -18, scale: 0.85 }}
                        animate={{ rotate: 0, scale: 1 }}
                        transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                        className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--pg-emerald-border)] bg-[var(--pg-surface)] text-[var(--pg-emerald-text)]"
                      >
                        <LockOpen className="h-5 w-5" aria-hidden="true" />
                      </motion.div>
                      <div>
                        <div className="text-sm font-semibold text-[var(--pg-emerald-text)]">
                          Vault Unlocked · K(c,s) Rebuilt in RAM
                        </div>
                        <div className="text-xs text-[var(--pg-text)]">
                          {snap.assembledSections} / {snap.sectionCount} section(s) AES-256-GCM
                          decrypted in memory · Zero disk plaintext
                        </div>
                      </div>
                    </div>
                    <Badge tone="emerald">REBUILT</Badge>
                  </motion.div>
                ) : (
                  <div
                    data-testid="centre-unlock-state"
                    data-unlocked="false"
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--pg-border-strong)] bg-[var(--pg-surface-elevated)] p-4"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--pg-border)] bg-[var(--pg-surface)] text-[var(--pg-muted)]">
                        <Lock className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-[var(--pg-text)]">
                          Locked State · Awaiting Quorum &amp; Release
                        </div>
                        <div className="text-xs text-[var(--pg-muted)]">
                          {snap?.receivedValidCount ?? 0} of 3 verified custodian shares received
                        </div>
                      </div>
                    </div>
                    <Badge tone="amber">LOCKED</Badge>
                  </div>
                )}

                {assembleError && (
                  <div
                    role="alert"
                    className="rounded-md border border-[var(--pg-amber-border)] bg-[var(--pg-amber-bg)] p-3 text-xs text-[var(--pg-amber-text)]"
                  >
                    {assembleError}
                  </div>
                )}

                {/* Hash & Merkle Verification Badges */}
                {snap && (
                  <div
                    data-testid="merkle-verification-badges"
                    className="space-y-2 border-t border-[var(--pg-border)] pt-3"
                  >
                    <div className="flex flex-wrap gap-2">
                      <Badge tone={snap.commitmentMerkleVerified ? 'emerald' : 'neutral'}>
                        <ShieldCheck className="h-3 w-3 mr-1" aria-hidden="true" />
                        Commitment Merkle: {snap.commitmentMerkleVerified ? 'VERIFIED' : 'PENDING'}
                      </Badge>
                      <Badge tone={snap.variantMerkleVerified ? 'emerald' : 'neutral'}>
                        <ShieldCheck className="h-3 w-3 mr-1" aria-hidden="true" />
                        Variant Merkle: {snap.variantMerkleVerified ? 'VERIFIED' : 'PENDING'}
                      </Badge>
                      <Badge tone={snap.paperHashVerified ? 'emerald' : 'neutral'}>
                        Paper SHA-256: {snap.paperHashVerified ? 'MATCHED' : 'LOCKED'}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <CodeHash value={snap.paperHash} label="Paper" />
                      <CodeHash value={snap.commitmentMerkleRoot} label="Commitments" />
                      <CodeHash value={snap.variantMerkleRoot} label="Variants" />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="flex flex-col justify-between">
              <CardHeader>
                <CardTitle>Quorum Assembly Meter</CardTitle>
                <CardDescription>Verified shares vs 3-of-5 threshold</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col items-center gap-4">
                <ProgressRing
                  value={snap?.receivedValidCount ?? 0}
                  max={3}
                  size={96}
                  strokeWidth={8}
                  tone={!snap?.locked ? 'emerald' : 'violet'}
                  label={`${snap?.receivedValidCount ?? 0} of 3 received`}
                />
                {snap && snap.rejectedSharesCount > 0 && (
                  <Badge tone="red">
                    {snap.rejectedSharesCount} tampered/invalid envelope(s) rejected
                  </Badge>
                )}
              </CardContent>
            </Card>
          </div>

          {/* 5 Custodian Key Slots Panel */}
          <Card>
            <CardHeader>
              <CardTitle>Key Slots Panel (Custodians 1–5)</CardTitle>
              <CardDescription>
                Real-time cryptographic verification per custodian relay delivery (ECIES + BN254
                Feldman + Commitment Merkle).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
                {(snap?.slots ?? []).map((slot) => (
                  <div
                    key={slot.custodianIndex}
                    data-testid={`centre-slot-${slot.custodianIndex}`}
                    data-slot-status={slot.status}
                    className={`rounded-lg border p-3.5 space-y-2.5 ${
                      slot.status === 'verified'
                        ? 'border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)]/40'
                        : slot.status === 'rejected'
                          ? 'border-[var(--pg-red-border)] bg-[var(--pg-red-bg)]/40'
                          : 'border-[var(--pg-border)] bg-[var(--pg-surface-elevated)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--pg-text)]">
                        Custodian {slot.custodianIndex}
                      </span>
                      {slot.status === 'verified' ? (
                        <CheckCircle2
                          className="h-4 w-4 text-[var(--pg-emerald-text)] shrink-0"
                          aria-label="Verified"
                        />
                      ) : slot.status === 'rejected' ? (
                        <XCircle
                          className="h-4 w-4 text-[var(--pg-red-text)] shrink-0"
                          aria-label="Rejected"
                        />
                      ) : (
                        <Clock
                          className="h-4 w-4 text-[var(--pg-muted)] shrink-0"
                          aria-label="Waiting"
                        />
                      )}
                    </div>

                    <CodeHash value={slot.custodianAddress} />

                    <div className="text-[11px] text-[var(--pg-muted)]">
                      Arrival:{' '}
                      <span className="pg-mono text-[var(--pg-text)]">
                        {slot.arrivedAt
                          ? slot.arrivedAt.replace('T', ' ').slice(11, 19) + 'Z'
                          : 'Awaiting relay'}
                      </span>
                    </div>

                    <div>
                      {slot.status === 'verified' ? (
                        <Badge tone="emerald">
                          Verified ({slot.verifiedSections}/{slot.totalSections} sec)
                        </Badge>
                      ) : slot.status === 'rejected' ? (
                        <Badge tone="red">Rejected: {slot.reason ?? 'Invalid piece'}</Badge>
                      ) : (
                        <Badge tone="neutral">{slot.reason ?? 'Pending delivery'}</Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Optional Authenticated Centre Console Paper Summary */}
          {snap && !snap.locked && (
            <Card>
              <CardHeader>
                <CardTitle>Authenticated Centre Console Inspection</CardTitle>
                <CardDescription>
                  Supply this centre&apos;s keystore passphrase or console token to verify in-memory
                  decrypted sections.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {consoleToken && decryptedQuery.data ? (
                  <div className="space-y-2">
                    <Badge tone="emerald">Authenticated RAM View</Badge>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {decryptedQuery.data.sections.map((s, idx) => (
                        <div
                          key={s.section.id}
                          className="rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3 text-xs"
                        >
                          <div className="font-semibold text-[var(--pg-text)]">
                            Section {idx + 1}: {s.section.title}
                          </div>
                          <div className="text-[var(--pg-muted)]">
                            {s.section.questions.length} watermarked question(s) ready in RAM
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleConsoleAuth(e)}
                    className="flex flex-wrap items-end gap-2 max-w-lg"
                  >
                    <div className="flex-1">
                      <label
                        htmlFor="centre-console-passphrase"
                        className="block text-[11px] font-medium text-[var(--pg-muted)] mb-1"
                      >
                        Centre {activeCentre + 1} Keystore Passphrase or Console Token
                      </label>
                      <input
                        id="centre-console-passphrase"
                        type="password"
                        value={credential}
                        onChange={(e) => setCredential(e.target.value)}
                        placeholder="Enter passphrase or console token..."
                        className="h-9 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-3 text-xs text-[var(--pg-text)]"
                      />
                    </div>
                    <Button type="submit" variant="secondary" size="sm">
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Inspect RAM</span>
                    </Button>
                  </form>
                )}
                {unlockError && (
                  <p role="alert" className="text-xs text-[var(--pg-red-text)]">
                    {unlockError}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
