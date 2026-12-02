import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeySquare, ShieldCheck, Users } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
} from '@paperguard/ui';
import {
  approveCommittee,
  committeeStatus,
  dkgAction,
  dkgStatus,
  finalizeCeremony,
  openCeremony,
  unlockCustodian,
} from '../lib/v2.js';

/**
 * Custodian key ceremony (start of each custodian term) and Opening Committee approvals.
 * The five custodians create the shared release key together; the board never holds it.
 */
const inputCls =
  'h-8 w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2 text-xs text-[var(--pg-text)]';

export function KeyCeremonyPage() {
  const qc = useQueryClient();
  const [epoch, setEpoch] = React.useState('1');
  const [passphrases, setPassphrases] = React.useState<Record<number, string>>({});
  const [tokens, setTokens] = React.useState<Record<number, string>>({});
  const [groupKey, setGroupKey] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ['v2-dkg', epoch],
    queryFn: () => Promise.all([1, 2, 3, 4, 5].map((n) => dkgStatus(n, epoch).catch(() => null))),
    enabled: /^\d+$/.test(epoch),
    refetchInterval: 4000,
  });
  const committeesQuery = useQuery({
    queryKey: ['v2-committees'],
    queryFn: () => Promise.all([0, 1, 2].map((c) => committeeStatus(c).catch(() => null))),
    refetchInterval: 5000,
  });

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['v2-dkg'] });
      await qc.invalidateQueries({ queryKey: ['v2-committees'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const statuses = statusQuery.data ?? [];
  const finalized = statuses.some((s) => s?.finalized);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Key Ceremony & Committees
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-[var(--pg-muted)]">
            Once per custodian term, the five custodians jointly create the release key: each deals
            a secret polynomial, verifies the others&apos; shares against on-chain commitments, and
            seals its own share. Nobody — including the Board — ever holds the full key.
          </p>
        </div>
        <Badge tone={finalized ? 'emerald' : 'amber'}>
          {finalized ? `Ceremony #${epoch} complete` : 'Ceremony pending'}
        </Badge>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-[var(--pg-border)] p-3 text-xs text-[var(--pg-red-text)]"
        >
          {error}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <KeySquare className="h-4 w-4" /> Board
          </CardTitle>
          <CardDescription>
            Open a ceremony, then finalize once every custodian has verified.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="w-28">
            <label htmlFor="epoch" className="mb-1 block text-[11px] text-[var(--pg-muted)]">
              Ceremony #
            </label>
            <input
              id="epoch"
              className={`${inputCls} pg-mono`}
              value={epoch}
              onChange={(e) => setEpoch(e.target.value.trim())}
            />
          </div>
          <Button
            loading={busy === 'open'}
            onClick={() => run('open', async () => setEpoch((await openCeremony()).epoch))}
          >
            Open new ceremony
          </Button>
          <Button
            variant="primary"
            disabled={finalized}
            loading={busy === 'finalize'}
            onClick={() =>
              run('finalize', async () =>
                setGroupKey((await finalizeCeremony(epoch)).groupPublicKey),
              )
            }
          >
            Finalize ceremony
          </Button>
          {groupKey && <CodeHash label="Custodian group public key" value={groupKey} />}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        {[1, 2, 3, 4, 5].map((n) => {
          const s = statuses[n - 1];
          return (
            <Card key={n} elevated>
              <CardHeader>
                <CardTitle className="text-sm">Custodian {n}</CardTitle>
                <CardDescription>
                  {s
                    ? `Ceremony index #${s.index || '—'}`
                    : 'Node unreachable or ceremony not open'}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-[11px]">
                <div className="flex flex-wrap gap-1">
                  <Badge tone={s?.posted ? 'emerald' : 'neutral'}>dealt</Badge>
                  <Badge tone={s?.acknowledged ? 'emerald' : 'neutral'}>verified</Badge>
                  <Badge tone={s?.shareSealed ? 'emerald' : 'neutral'}>share sealed</Badge>
                </div>
                {!tokens[n] ? (
                  <>
                    <input
                      aria-label={`Custodian ${n} passphrase`}
                      type="password"
                      placeholder="Passphrase"
                      className={inputCls}
                      value={passphrases[n] ?? ''}
                      onChange={(e) => setPassphrases((p) => ({ ...p, [n]: e.target.value }))}
                    />
                    <Button
                      size="sm"
                      loading={busy === `unlock-${n}`}
                      onClick={() =>
                        run(`unlock-${n}`, async () => {
                          const { token } = await unlockCustodian(n, passphrases[n] ?? '');
                          setTokens((t) => ({ ...t, [n]: token }));
                        })
                      }
                    >
                      Unlock
                    </Button>
                  </>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {(['deal', 'verify', 'answer', 'complete'] as const).map((a) => (
                      <Button
                        key={a}
                        size="sm"
                        loading={busy === `${a}-${n}`}
                        onClick={() => run(`${a}-${n}`, () => dkgAction(n, epoch, a, tokens[n]!))}
                      >
                        {a}
                      </Button>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Users className="h-4 w-4" /> Centre Opening Committees
          </CardTitle>
          <CardDescription>
            Each centre proposes its 5-member committee; the Board approves it because the Board
            appoints the Observer. Replacing a committee after unlock pieces were sent requires
            re-delivery.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(committeesQuery.data ?? []).map((c, i) => (
            <div
              key={i}
              className="space-y-2 rounded-md border border-[var(--pg-border)] p-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--pg-text)]">Centre {i + 1}</span>
                <Badge
                  tone={c?.matchesChain ? 'emerald' : c?.pendingApproval ? 'amber' : 'neutral'}
                >
                  {c?.matchesChain
                    ? `Approved v${c.onChain?.version}`
                    : c?.pendingApproval
                      ? 'Awaiting approval'
                      : 'Not formed'}
                </Badge>
              </div>
              {(c?.local?.members ?? []).map((m) => (
                <div key={m.memberIndex} className="text-[11px] text-[var(--pg-muted)]">
                  #{m.memberIndex} {m.name}
                </div>
              ))}
              <Button
                size="sm"
                disabled={!c?.pendingApproval}
                loading={busy === `approve-${i}`}
                onClick={() => run(`approve-${i}`, () => approveCommittee(i))}
              >
                <ShieldCheck className="mr-1 h-3.5 w-3.5" /> Approve
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
