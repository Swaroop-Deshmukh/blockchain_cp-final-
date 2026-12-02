import * as React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@paperguard/ui';
import type { ApiExamRecord as ApiExamSummary } from '../lib/api';

/** Fixed protocol release threshold (3 of 5 custodians). */
const RELEASE_THRESHOLD = 3;

interface NextStepGuidePanelProps {
  exam: ApiExamSummary | null;
  chainTimestampSec: number | null;
  healthyCentresCount: number;
}

interface NextStepAction {
  title: string;
  detail: string;
  to: string;
  cta: string;
  tone: 'neutral' | 'amber' | 'emerald' | 'violet' | 'red';
}

function computeNextStep(
  exam: ApiExamSummary | null,
  chainTimestampSec: number | null,
  healthyCentresCount: number,
): NextStepAction {
  if (!exam) {
    return {
      title: 'Create & Lock an Exam',
      detail: 'No active exam found on-chain. Open the Exam Setup Wizard to seal a paper.',
      to: '/exams/setup',
      cta: 'Open Exam Setup',
      tone: 'violet',
    };
  }

  const now = chainTimestampSec ?? Math.floor(Date.now() / 1000);
  const windowOpen = now >= exam.releaseWindowStart && now <= exam.releaseWindowEnd;
  const windowClosed = now > exam.releaseWindowEnd;

  switch (exam.state) {
    case 'Draft':
      return {
        title: 'Seal & Lock Exam',
        detail: 'Upload paper, run Feldman split (n=5, t=3), and lock commitments on-chain.',
        to: '/exams/setup',
        cta: 'Open Exam Setup',
        tone: 'violet',
      };
    case 'Locked':
      return {
        title: 'Open Release Window',
        detail: windowOpen
          ? 'Chain time is inside the release window. Open the release window in Lifecycle Controls.'
          : 'Advance chain time into the release window (Dev Controls: Jump to Window) and open it.',
        to: '/',
        cta: 'Use Lifecycle Controls Below',
        tone: 'amber',
      };
    case 'WindowOpen':
      if (windowClosed && exam.approvalCount < RELEASE_THRESHOLD) {
        return {
          title: 'Release Window Expired',
          detail: `Only ${exam.approvalCount}/${RELEASE_THRESHOLD} approvals recorded before window end. Non-delivering custodians can be slashed; use Dev Controls Reset or create a new exam.`,
          to: '/custody/approvals',
          cta: 'Open Custodian Console',
          tone: 'red',
        };
      }
      return {
        title: `Collect Custodian Approvals (${exam.approvalCount}/${RELEASE_THRESHOLD})`,
        detail:
          'Unlock Custodian 1–3 keystores and click "Approve & send my key piece" inside the window.',
        to: '/custody/approvals',
        cta: 'Open Custodian Console',
        tone: 'amber',
      };
    case 'Released':
      return {
        title: 'Rebuild Keys in Centre Vaults & Start Exam',
        detail: `Threshold reached (${exam.approvalCount}/${RELEASE_THRESHOLD}). Verify shares in Centre Console (${healthyCentresCount} centres online), then start the exam.`,
        to: '/centre/vault',
        cta: 'Open Centre Console',
        tone: 'emerald',
      };
    case 'Running':
      return {
        title: 'Deliver Exam & Anchor Logs',
        detail:
          'Candidates can log into CBT Exam Client, Print Station can generate booklets, or Dev Controls can simulate a leak.',
        to: '/candidate/cbt',
        cta: 'Open CBT Client',
        tone: 'emerald',
      };
    case 'Closed':
      return {
        title: 'Trace Leaks & Verify Audit Log',
        detail:
          'Run Forensics Lab tracing on any leaked text and verify the on-chain AuditLog accumulator.',
        to: '/forensics',
        cta: 'Open Forensics Lab',
        tone: 'violet',
      };
    case 'Audited':
      return {
        title: 'View Public Verification',
        detail: 'Exam lifecycle is complete and audited. Inspect public hashes and verification.',
        to: '/public',
        cta: 'Open Public Portal',
        tone: 'emerald',
      };
    case 'Aborted':
      return {
        title: 'Exam Aborted',
        detail: 'Emergency abort threshold (4 of 5) reached. Stake unlocked.',
        to: '/explorer',
        cta: 'Inspect Chain Explorer',
        tone: 'red',
      };
    default:
      return {
        title: 'Inspect System Status',
        detail: 'Check all 18 services and logs.',
        to: '/system',
        cta: 'Open System Status',
        tone: 'neutral',
      };
  }
}

export function NextStepGuidePanel({
  exam,
  chainTimestampSec,
  healthyCentresCount,
}: NextStepGuidePanelProps) {
  const next = computeNextStep(exam, chainTimestampSec, healthyCentresCount);

  return (
    <Card data-testid="next-step-guide-panel">
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle className="text-base">Next Step</CardTitle>
        <div className="flex items-center gap-2">
          {exam ? (
            <>
              <Badge tone={next.tone}>State: {exam.state}</Badge>
              <Badge tone="neutral">
                Approvals: {exam.approvalCount}/{RELEASE_THRESHOLD}
              </Badge>
            </>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-[var(--pg-text)]">{next.title}</p>
          <p className="text-xs text-[var(--pg-muted)] mt-0.5">{next.detail}</p>
        </div>
        <Link to={next.to}>
          <Button
            size="sm"
            variant="primary"
            data-testid="next-step-cta"
            className="shrink-0 whitespace-nowrap"
          >
            <span>{next.cta}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </Link>
      </CardContent>
    </Card>
  );
}
