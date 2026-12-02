import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const requireFromHere = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const contractsDir = path.join(repoRoot, 'contracts');
const screenshotsDir = path.join(repoRoot, 'test-output', 'screenshots');
fs.mkdirSync(screenshotsDir, { recursive: true });
const isWindows = process.platform === 'win32';

let hardhatProc: ChildProcess | null = null;

async function isRpcUp(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:8545', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { result?: unknown };
    return typeof json.result === 'string';
  } catch {
    return false;
  }
}

async function startHardhatNode(): Promise<void> {
  if (await isRpcUp()) return;
  const hardhatPkg = requireFromHere.resolve('hardhat/package.json', { paths: [contractsDir] });
  const hardhatBin = path.join(path.dirname(hardhatPkg), 'internal', 'cli', 'bootstrap.js');
  hardhatProc = spawn(
    process.execPath,
    [hardhatBin, 'node', '--hostname', '127.0.0.1', '--port', '8545'],
    {
      cwd: contractsDir,
      stdio: 'ignore',
      shell: false,
    },
  );

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await isRpcUp()) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Timed out waiting for Hardhat node on :8545');
}

async function stopHardhatNode(): Promise<void> {
  if (hardhatProc?.pid) {
    if (isWindows) {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/pid', String(hardhatProc!.pid), '/T', '/F'], {
          stdio: 'ignore',
        });
        killer.on('exit', () => resolve());
      });
    } else {
      hardhatProc.kill('SIGTERM');
    }
    hardhatProc = null;
  }

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!(await isRpcUp())) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.afterAll(async () => {
  await stopHardhatNode();
});

test('Portal shell smoke, Hardhat disconnect/recovery, axe-core WCAG AA, and screenshots', async ({
  page,
}) => {
  await startHardhatNode();

  // 1. Desktop 1440px shell + live ChainBadge
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  const badge = page.getByTestId('chain-badge');
  await expect(badge).toHaveAttribute('data-connected', 'true');
  await expect(badge).toContainText('#');

  await page.screenshot({
    path: path.join(screenshotsDir, 'portal-shell-1440.png'),
    fullPage: false,
  });

  // HQ opens in the Holographic (light) skin; axe in that skin first
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  const otherTheme = initialTheme === 'light' ? 'dark' : 'light';
  const axeHomeDark = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axeHomeDark.violations).toEqual([]);

  // Toggle to the other skin + axe + screenshot
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', otherTheme);
  await page.waitForTimeout(200);
  await page.screenshot({
    path: path.join(screenshotsDir, 'portal-shell-light-1440.png'),
    fullPage: false,
  });
  const axeHomeLight = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axeHomeLight.violations).toEqual([]);

  // Switch back to dark
  await page.getByTestId('theme-toggle').click();

  // 2. Ctrl+K CommandPalette navigates to real Auditor Forensics Lab (zero placeholders)
  await page.keyboard.press('Control+k');
  const search = page.getByLabel('Command search');
  await expect(search).toBeVisible();
  await search.fill('Forensics Lab');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Auditor Forensics Lab', { exact: true })).toBeVisible();
  await expect(page.getByText(/Coming in Phase/i)).toHaveCount(0);

  // 3. /styleguide page (dark + light sections) + axe + screenshot
  await page.goto('/styleguide');
  await expect(page.getByText('Control Room Surface (#04070A / #081017)')).toBeVisible();
  await expect(page.getByText('Holographic HQ Surface (#EEF0F3)')).toBeVisible();
  await page.waitForTimeout(400);
  const axeStyleguide = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axeStyleguide.violations).toEqual([]);
  await page.screenshot({
    path: path.join(screenshotsDir, 'styleguide-1440.png'),
    fullPage: true,
  });

  // 4. Mobile 390px responsive verification + screenshots
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const overflowHome = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflowHome).toBe(false);
  await page.screenshot({
    path: path.join(screenshotsDir, 'portal-shell-mobile.png'),
    fullPage: false,
  });

  await page.goto('/styleguide');
  const overflowStyle = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflowStyle).toBe(false);
  await page.screenshot({
    path: path.join(screenshotsDir, 'styleguide-mobile.png'),
    fullPage: false,
  });

  // 5. Stop Hardhat node -> expect Disconnected state -> restart -> expect recovery
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(badge).toHaveAttribute('data-connected', 'true');

  await stopHardhatNode();
  await expect(badge).toHaveAttribute('data-connected', 'false', { timeout: 15_000 });
  await expect(badge).toContainText('Disconnected');

  await startHardhatNode();
  const retryBtn = page.getByRole('button', { name: /Retry/i });
  if (await retryBtn.isVisible().catch(() => false)) {
    await retryBtn.click().catch(() => {});
  }
  await expect(badge).toHaveAttribute('data-connected', 'true', { timeout: 15_000 });
});
