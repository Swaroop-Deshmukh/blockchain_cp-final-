import { Database } from 'lucide-react';
import { Badge } from './Badge.js';

export interface SeededBadgeProps {
  label?: string;
  className?: string;
}

export function SeededBadge({ label = 'Seeded sample data', className }: SeededBadgeProps) {
  return (
    <Badge tone="amber" className={className} data-testid="seeded-badge">
      <Database className="h-3 w-3" aria-hidden="true" />
      <span>{label}</span>
    </Badge>
  );
}
