import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Check, Clock, Globe, KeyRound, Megaphone, ShieldCheck, Users } from 'lucide-react';
import { Badge, CodeHash, EmptyState, Skeleton, cn } from '@paperguard/ui';
import { fetchPublicStatus, type PublicExamStatus } from '../lib/api.js';
import { formatTimestampIso } from '../lib/config.js';

/**
 * Public verification for students, parents and anyone else: plain language, no secrets.
 * Only lifecycle state, quorum counts, schedule and public fingerprints are shown.
 */

const JOURNEY = [
  {
    id: 'sealed',
    label: 'Paper sealed',
    states: ['Locked', 'WindowOpen', 'Released', 'Running', 'Closed', 'Audited'],
  },
  {
    id: 'declared',
    label: 'Release declared',
    states: ['Released', 'Running', 'Closed', 'Audited'],
  },
  { id: 'held', label: 'Exam held', states: ['Running', 'Closed', 'Audited'] },
  { id: 'closed', label: 'Exam closed', states: ['Closed', 'Audited'] },
  { id: 'audited', label: 'Independently audited', states: ['Audited'] },
] as const;

function Journey({ ex }: { ex: PublicExamStatus }) {
  const aborted = ex.state === 'Aborted';
  return (
    <ol className="grid grid-cols-5 gap-1.5" aria-label="Exam integrity journey">
      {JOURNEY.map((step) => {
        const done = (step.states as readonly string[]).includes(ex.state);
        return (
          <li key={step.id} className="space-y-1.5">
            <div
              className={cn(
                'h-1.5 rounded-full',
                aborted
                  ? 'bg-[var(--pg-red-border)]'
                  : done
                    ? 'pg-holo'
                    : 'bg-[var(--pg-surface-elevated)]',
              )}
            />
            <div className="flex items-start gap-1 text-[11px] leading-tight">
              {done && !aborted && (
                <Check
                  className="mt-px h-3 w-3 shrink-0 text-[var(--pg-emerald-text)]"
                  aria-hidden="true"
                />
              )}
              <span
                className={done && !aborted ? 'text-[var(--pg-text)]' : 'text-[var(--pg-muted)]'}
              >
                {step.label}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const LOCKS = [
  {
    icon: KeyRound,
    title: '5 independent custodians',
    body: 'The paper key is shared between five officials. Any three must agree before it can be released.',
  },
  {
    icon: Clock,
    title: 'A public time lock',
    body: 'Even those officials cannot open it early: it unlocks only when a public time signal reaches the scheduled hour.',
  },
  {
    icon: Users,
    title: 'A committee at your centre',
    body: 'At the hall, a Board Observer and two staff must be present together. Every opening is recorded on the blockchain.',
  },
];

export function PublicStatusPage() {
  const statusQuery = useQuery({
    queryKey: ['public-status'],
    queryFn: fetchPublicStatus,
    refetchInterval: 4000,
  });

  return (
    <div className="space-y-6">
      {/* hero */}
      <section className="pg-holo relative overflow-hidden rounded-3xl p-6 text-[#0d1117] sm:p-8">
        <div
          aria-hidden="true"
          className="absolute -right-16 -top-16 h-56 w-56 rounded-full bg-white/40 blur-3xl"
        />
        <div className="relative grid gap-6 lg:grid-cols-5 lg:items-end">
          <div className="space-y-3 lg:col-span-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/70 px-3 py-1 text-xs font-semibold">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" /> Public Read-Only
            </span>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
              Public Exam Verification Status
            </h1>
            <p className="max-w-xl text-sm font-medium leading-relaxed">
              Is my exam paper safe? Every paper below is protected by three locks, and every step
              is written to a public blockchain that nobody — not even the exam board — can rewrite.
              No keys, questions or candidate details are ever shown here.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 lg:col-span-2 lg:justify-end">
            <Link
              to="/leaks/report"
              className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0d1117] px-5 text-sm font-semibold text-white"
            >
              <Megaphone className="h-4 w-4" aria-hidden="true" /> Report a leaked paper
            </Link>
          </div>
        </div>
      </section>

      {/* three locks explained */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {LOCKS.map((l, i) => (
          <div
            key={l.title}
            className="pg-card rounded-2xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-4"
          >
            <div className="flex items-center gap-2">
              <span className="pg-mono flex h-7 w-7 items-center justify-center rounded-full bg-[var(--pg-surface-elevated)] text-xs font-semibold text-[var(--pg-text)]">
                {i + 1}
              </span>
              <l.icon className="h-4 w-4 text-[var(--pg-cyan)]" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[var(--pg-text)]">{l.title}</h2>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--pg-muted)]">{l.body}</p>
          </div>
        ))}
      </section>

      {statusQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
        </div>
      ) : statusQuery.error ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--pg-red-border)] bg-[var(--pg-red-bg)] p-4 text-sm text-[var(--pg-red-text)]"
        >
          Public status feed unavailable: {String(statusQuery.error)}
        </div>
      ) : (statusQuery.data?.length ?? 0) === 0 ? (
        <EmptyState
          title="No public exams published"
          description="Once the board commits an exam on-chain, its public status and fingerprints appear here."
        />
      ) : (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {statusQuery.data!.map((ex) => (
            <article
              key={ex.examId}
              className="pg-card space-y-4 rounded-3xl border border-[var(--pg-border)] bg-[var(--pg-surface)] p-5"
            >
              <header className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-[var(--pg-text)]">{ex.title}</h3>
                  <p className="pg-mono text-xs text-[var(--pg-muted)]">
                    #{ex.examId} · {ex.centreCount} centres · {ex.sectionCount} section
                    {ex.sectionCount === 1 ? '' : 's'}
                  </p>
                </div>
                <Badge
                  tone={
                    ex.state === 'Aborted'
                      ? 'red'
                      : ex.state === 'Released' || ex.state === 'Running' || ex.state === 'Audited'
                        ? 'emerald'
                        : 'amber'
                  }
                  dot
                >
                  {ex.state}
                </Badge>
              </header>

              <Journey ex={ex} />

              <dl className="grid grid-cols-2 gap-2 text-xs">
                {[
                  ['Custodian approvals', `${ex.approvalCount} / 5 (3 needed)`],
                  ['Emergency abort votes', `${ex.abortVoteCount} / 4`],
                  ['Release window opens', formatTimestampIso(ex.releaseWindowStart)],
                  ['Exam starts', formatTimestampIso(ex.startTime)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-[var(--pg-surface-elevated)] p-2.5">
                    <dt className="text-[var(--pg-muted)]">{k}</dt>
                    <dd className="mt-0.5 font-semibold text-[var(--pg-text)]">{v}</dd>
                  </div>
                ))}
              </dl>

              <div className="space-y-2 border-t border-[var(--pg-border)] pt-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[var(--pg-muted)]">
                    Paper fingerprint (sealed before the exam)
                  </span>
                  <CodeHash value={ex.paperHash} />
                </div>
                {ex.codewordMerkleRoot && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-[var(--pg-muted)]">
                      <ShieldCheck
                        className="h-3.5 w-3.5 text-[var(--pg-emerald-text)]"
                        aria-hidden="true"
                      />
                      Seat watermark list (fixed before distribution)
                    </span>
                    <CodeHash value={ex.codewordMerkleRoot} />
                  </div>
                )}
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
