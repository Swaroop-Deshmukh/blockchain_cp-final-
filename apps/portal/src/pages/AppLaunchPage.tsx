import * as React from 'react';
import { ExternalLink, MonitorCheck, Printer, ShieldAlert } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@paperguard/ui';
import { SERVICE_URLS } from '../lib/config.js';

export interface AppLaunchPageProps {
  mode: 'cbt' | 'print';
}

export function AppLaunchPage({ mode }: AppLaunchPageProps) {
  if (mode === 'cbt') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Candidate Exam Client (CBT)
          </h1>
          <p className="mt-1 text-sm text-[var(--pg-muted)]">
            Served directly from each local Centre Node (port 4021-4023) after threshold paper
            reconstruction, or via standalone client on port 5174.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MonitorCheck className="h-4 w-4 text-[var(--pg-accent)]" />
              Launch Isolated Candidate Terminal
            </CardTitle>
            <CardDescription>
              Paper is decrypted only in memory; per-seat zero-width marks + repeating seat overlay
              are injected dynamically per login.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-3">
              {SERVICE_URLS.centres.map((centreUrl, idx) => (
                <a
                  key={centreUrl}
                  href={`${centreUrl}/exam-client/`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Button variant={idx === 0 ? 'primary' : 'outline'}>
                    Open Centre #{idx} CBT ({centreUrl}/exam-client/)
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                </a>
              ))}
              <a href={SERVICE_URLS.examClient} target="_blank" rel="noreferrer">
                <Button variant="secondary">
                  Open Vite Exam Client ({SERVICE_URLS.examClient})
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </a>
            </div>
            <div className="flex items-start gap-2 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3 text-xs text-[var(--pg-muted)]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pg-amber-text)]" />
              <span>
                <strong>Deterrence Notice:</strong> Context-menu, copy, and print shortcuts are
                disabled in the CBT client as browser deterrence only — leaked screen captures
                remain leak-traceable back to the centre/seat watermark.
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Print Station (Offline Paper Generation)
          </h1>
          <p className="mt-1 text-sm text-[var(--pg-muted)]">
            Dedicated operator workstation for generating watermarked per-seat PDF booklets and
            anchoring print job logs on-chain.
          </p>
        </div>
        <Badge tone="emerald">Offline Air-Gap Capable</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Printer className="h-4 w-4 text-[var(--pg-accent)]" />
            Launch Print Station Application
          </CardTitle>
          <CardDescription>
            Generates one PDF per seat in memory using pdf-lib with layout/spacing + order/option
            marks and reconciles printed vs present counts.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <a href={SERVICE_URLS.printStation} target="_blank" rel="noreferrer">
            <Button>
              Open Print Station ({SERVICE_URLS.printStation})
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
          <div className="flex items-start gap-2 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3 text-xs text-[var(--pg-muted)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pg-amber-text)]" />
            <span>
              <strong>Honest Security Disclosure:</strong> A legitimate holder of a physical
              printout can always photograph it; PaperGuard embeds per-seat layout and textual
              watermarks to make such leaks leak-traceable post-exam.
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
