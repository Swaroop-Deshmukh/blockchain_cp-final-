import * as React from 'react';
import { cn } from '../lib/utils.js';

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn('pg-skeleton rounded-md', className)} {...props} />;
}
