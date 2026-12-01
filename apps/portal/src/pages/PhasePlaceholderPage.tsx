import { Link } from 'react-router-dom';
import { Layers } from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState } from '@paperguard/ui';

export interface PhasePlaceholderPageProps {
  title: string;
  phase: number;
  summary: string;
}

export function PhasePlaceholderPage({ title, phase, summary }: PhasePlaceholderPageProps) {
  return (
    <Card>
      <CardContent className="py-12">
        <div className="mx-auto max-w-md text-center space-y-3">
          <Badge tone="amber">Coming in Phase {phase}</Badge>
          <EmptyState
            icon={<Layers className="h-4 w-4" aria-hidden="true" />}
            title={`${title} — Coming in Phase ${phase}`}
            description={summary}
            action={
              <Link to="/">
                <Button variant="secondary" size="sm">
                  Return to Mission Control
                </Button>
              </Link>
            }
          />
        </div>
      </CardContent>
    </Card>
  );
}
