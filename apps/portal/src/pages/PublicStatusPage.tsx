import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe, ShieldCheck } from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
  EmptyState,
  Skeleton,
} from '@paperguard/ui';
import { fetchPublicStatus } from '../lib/api.js';
import { formatTimestampIso } from '../lib/config.js';

export function PublicStatusPage() {
  const statusQuery = useQuery({
    queryKey: ['public-status'],
    queryFn: fetchPublicStatus,
    refetchInterval: 4000,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Public Exam Verification Status
          </h1>
          <p className="mt-1 text-sm text-[var(--pg-muted)]">
            Unauthenticated transparency feed exposing lifecycle state, quorum counts, and public
            cryptographic roots — zero keys, plaintext, candidate PII, or custodian identities.
          </p>
        </div>
        <Badge tone="emerald">Public Read-Only</Badge>
      </div>

      {statusQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-44 w-full" />
        </div>
      ) : statusQuery.error ? (
        <Card>
          <CardContent className="pt-5 text-sm text-[var(--pg-red-text)]">
            Public status feed unavailable: {String(statusQuery.error)}
          </CardContent>
        </Card>
      ) : (statusQuery.data?.length ?? 0) === 0 ? (
        <EmptyState
          title="No public exams published"
          description="Once the board commits an exam on-chain, its public metadata and Merkle commitments will appear here."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {statusQuery.data!.map((ex) => (
            <Card key={ex.examId}>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Globe className="h-4 w-4 text-[var(--pg-accent)]" />
                      {ex.title}
                    </CardTitle>
                    <CardDescription className="pg-mono text-xs">{ex.examId}</CardDescription>
                  </div>
                  <Badge
                    tone={
                      ex.state === 'Aborted'
                        ? 'red'
                        : ex.state === 'Released' ||
                            ex.state === 'Running' ||
                            ex.state === 'Audited'
                          ? 'emerald'
                          : 'amber'
                    }
                  >
                    {ex.state}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[var(--pg-muted)]">Custodian Approvals: </span>
                    <span className="font-semibold">{ex.approvalCount} / 5</span>
                  </div>
                  <div>
                    <span className="text-[var(--pg-muted)]">Abort Votes: </span>
                    <span className="font-semibold">{ex.abortVoteCount} / 4</span>
                  </div>
                  <div>
                    <span className="text-[var(--pg-muted)]">Release Window: </span>
                    <span>{formatTimestampIso(ex.releaseWindowStart)}</span>
                  </div>
                  <div>
                    <span className="text-[var(--pg-muted)]">Exam Start: </span>
                    <span>{formatTimestampIso(ex.startTime)}</span>
                  </div>
                </div>

                <div className="space-y-1 border-t border-[var(--pg-border)] pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--pg-muted)]">Paper SHA-256 Commitment</span>
                    <CodeHash value={ex.paperHash} />
                  </div>
                  {ex.codewordMerkleRoot && (
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--pg-muted)] flex items-center gap-1">
                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--pg-emerald-text)]" />
                        Pre-Distribution Codeword Root
                      </span>
                      <CodeHash value={ex.codewordMerkleRoot} />
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
