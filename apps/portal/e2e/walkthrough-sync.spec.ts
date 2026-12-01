import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const walkthroughPath = path.join(repoRoot, 'docs/operator-walkthrough.md');

test('docs/operator-walkthrough.md matches live Portal routes and Next Step guide panel', async ({
  page,
}) => {
  const md = fs.readFileSync(walkthroughPath, 'utf8');

  const requiredSnippets = [
    '/system',
    '/custody/approvals',
    '/centre/vault',
    '/forensics',
    '/explorer',
    '/public',
    '127.0.0.1:5174',
    '127.0.0.1:5175',
    'Simulate Air-Gap (Offline Print)',
    'Next Step',
    'Jump to Window',
    'Approve & send my key piece',
    'Simulate a leak',
  ];

  for (const snippet of requiredSnippets) {
    expect(md, `Missing documented step/label: ${snippet}`).toContain(snippet);
  }

  // Verify Mission Control renders NextStepGuidePanel & CTA
  await page.goto('/');
  await expect(page.getByTestId('next-step-guide-panel')).toBeVisible();
  await expect(page.getByTestId('next-step-cta')).toBeVisible();

  // Verify every documented portal route loads cleanly without placeholders
  for (const route of [
    '/system',
    '/custody/approvals',
    '/centre/vault',
    '/forensics',
    '/explorer',
    '/public',
  ]) {
    await page.goto(route);
    await expect(page.getByText(/Coming in Phase/i)).toHaveCount(0);
  }
});
