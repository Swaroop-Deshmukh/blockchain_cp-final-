import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

/**
 * v2 operator flow, 100% through the portal UI against real services started by `pnpm start`:
 * Board seals with the double lock → 3 custodians declare release → Centre syncs → time key →
 * Board Observer + 2 staff open the paper → leak reported anonymously → 2 auditors attest in-browser
 * → finalize → reporter claims the reward with the receipt.
 *
 * NOTE: dev-all resets the local dev Postgres with `prisma db push --force-reset`. When run by an AI
 * agent, Prisma requires PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION in the environment.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const screenshotsDir = path.join(repoRoot, 'test-output', 'screenshots');
const dataRoot = path.join(repoRoot, '.paperguard-dev-data');
const isWindows = process.platform === 'win32';

const PASS = {
  board: 'board-v2-ui-e2e-passphrase',
  custodians: [1, 2, 3, 4, 5].map((i) => `cust${i}-v2-ui-e2e-passphrase`),
  centres: [0, 1, 2].map((i) => `centre${i}-v2-ui-e2e-passphrase`),
  officials: 'Official#2026!',
};
// matches scripts/v2-setup.mjs DEV_COMMITTEE for centre 0
const COMMITTEE_0 = {
  1: { file: 'member-1-centre_superintendent.json', pin: 'sup0-2026' },
  2: { file: 'member-2-deputy_superintendent.json', pin: 'dep0-2026' },
  3: { file: 'member-3-board_observer.json', pin: 'obs0-2026' },
  5: { file: 'member-5-senior_invigilator.json', pin: 'invb0-2026' },
} as const;

let devAll: ChildProcess | null = null;

async function httpUp(url: string) {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}
async function waitUntil(fn: () => Promise<boolean>, ms: number, label: string) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function holdConfirm(page: Page, name: RegExp) {
  const btn = page.getByRole('button', { name });
  await btn.scrollIntoViewIfNeeded();
  await expect(btn).toBeEnabled();
  const box = (await btn.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1300);
  await page.mouse.up();
}

async function skipChainTime(page: Page, seconds: number) {
  const input = page.locator('#dev-custom-seconds');
  if (!(await input.isVisible())) await page.getByTestId('dev-controls-toggle').click();
  await input.fill(String(seconds));
  await page.getByRole('button', { name: /^Skip$/ }).click();
  await page.waitForTimeout(800);
}

test.describe('v2 Double Lock + Opening Committee + Leak Bounty — full UI flow', () => {
  test.setTimeout(420_000);

  test.beforeAll(async () => {
    test.setTimeout(420_000); // dev-all bootstrap: Docker DBs, deploy v1+v2, keystores, DB seed, v2 setup
    fs.mkdirSync(screenshotsDir, { recursive: true });
    devAll = spawn(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'dev-all.mjs'), '--no-portal', '--allow-existing-db'],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          BOARD_PASSPHRASE: PASS.board,
          ...Object.fromEntries(
            PASS.custodians.map((p, i) => [`CUSTODIAN_${i + 1}_PASSPHRASE`, p]),
          ),
          ...Object.fromEntries(PASS.centres.map((p, i) => [`CENTRE_${i}_PASSPHRASE`, p])),
          OFFICIALS_KEYFILE_PASSWORD: PASS.officials,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      },
    );
    // keep the launcher's own output for diagnosis (OS temp dir: pg-e2e-v2-dev-all.log)
    const launcherLog = fs.createWriteStream(path.join(os.tmpdir(), 'pg-e2e-v2-dev-all.log'));
    devAll.stdout?.pipe(launcherLog);
    devAll.stderr?.pipe(launcherLog);
    for (const [label, url] of [
      ['api', 'http://127.0.0.1:4000/health'],
      ['board', 'http://127.0.0.1:4002/health'],
      ['forensics', 'http://127.0.0.1:4003/health'],
      ['beacon', 'http://127.0.0.1:4005/health'],
      ['custodian-3', 'http://127.0.0.1:4013/health'],
      ['centre-0', 'http://127.0.0.1:4021/health'],
    ] as const) {
      await waitUntil(() => httpUp(url), 300_000, label);
    }
    // v2 setup (key ceremony + committees) finishes after health checks: wait for the key files
    await waitUntil(
      async () =>
        fs.existsSync(
          path.join(dataRoot, 'committee-keyfiles', 'centre-2', 'member-5-senior_invigilator.json'),
        ),
      180_000,
      'v2 setup (committee key files)',
    );
  });

  test.afterAll(async () => {
    if (devAll?.pid) {
      if (isWindows)
        spawnSync('taskkill.exe', ['/pid', String(devAll.pid), '/T', '/F'], { stdio: 'ignore' });
      else devAll.kill('SIGTERM');
    }
    spawnSync('docker', ['compose', 'stop', 'postgres', 'redis'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
  });

  test('board seals → custodians release → committee opens at the centre → leak traced, attested, paid', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await ctx.newPage();
    const examId = '202601';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-v2-e2e-'));

    // 1. Board wizard with Release mode = Double lock
    await page.goto('/exams/setup');
    await expect(page.locator('#wizard-exam-id')).toHaveValue(examId);
    await page.getByTestId('wizard-next-btn').click();
    const dl = page.waitForEvent('download');
    await page.getByTestId('download-sample-btn').click();
    const samplePath = path.join(tmp, 'sample.json');
    await (await dl).saveAs(samplePath);
    await page.locator('#wizard-paper-json').fill(fs.readFileSync(samplePath, 'utf8'));
    await expect(page.getByTestId('paper-validation-status')).toContainText(
      'Valid ExamPaper schema',
    );
    await page.getByTestId('wizard-next-btn').click();
    await page.locator('#release-mode').selectOption('double_lock');
    await expect(page.getByText(/Paper opens \(time key\)/)).toBeVisible();
    for (let i = 0; i < 3; i++) await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-launch-btn').click();
    await expect(page.getByTestId('board-receipt-card')).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: path.join(screenshotsDir, 'v2-board-double-lock-receipt.png') });

    // 2. Board declares release: open window, custodians 1–3 approve and deliver unlock pieces
    await page.getByTestId('dev-jump-window').click();
    await page.getByTestId('goto-lifecycle-tab-btn').click();
    await page.getByTestId(`open-window-${examId}`).click();
    await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · WindowOpen`, {
      timeout: 20_000,
    });
    await page.goto('/custody/approvals');
    for (const n of [1, 2, 3]) {
      await page.getByTestId(`select-custodian-${n}`).click();
      await page.locator('#custodian-passphrase').fill(PASS.custodians[n - 1]!);
      await page.getByRole('button', { name: /Unlock & Sign In/i }).click();
      await expect(page.getByText(new RegExp(`Custodian ${n} authenticated`, 'i'))).toBeVisible({
        timeout: 15_000,
      });
      await holdConfirm(page, /Approve & send my key piece/i);
      await page.waitForTimeout(800);
    }
    await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Released`, {
      timeout: 30_000,
    });
    for (const n of [1, 2]) {
      await page.getByTestId(`select-custodian-${n}`).click();
      await page.getByTestId('custodian-deliver-btn').click();
      await page.waitForTimeout(1500);
    }

    // 3. Centre 1 (idx 0): unlock console, sync — Lock 1 satisfied, Lock 2 still closed
    await page.goto('/centre/opening');
    await page.locator('#v2-exam').fill(examId);
    await page.locator('#v2-pass').fill(PASS.centres[0]!);
    await page.getByRole('button', { name: 'Unlock console' }).click();
    await expect(page.getByRole('button', { name: 'Console unlocked' })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Sync' }).click();
    await expect(page.getByText(/3 of 3 custodian unlock pieces received/)).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Fetch time key from beacon' }).click();
    await expect(page.getByRole('alert')).toContainText(/TooEarly|round/i, { timeout: 15_000 });

    // 4. 09:00 — skip chain time past the release time; the time key now exists
    await skipChainTime(page, 1200);
    await page.getByRole('button', { name: 'Fetch time key from beacon' }).click();
    await expect(page.getByText(/Time key verified/)).toBeVisible({ timeout: 20_000 });

    // 5. Opening Committee: staff alone cannot open; Board Observer + 2 staff can
    const keyDir = path.join(dataRoot, 'committee-keyfiles', 'centre-0');
    const present = async (m: 1 | 2 | 3 | 5) => {
      await page
        .getByLabel(`Key file for member ${m}`)
        .setInputFiles(path.join(keyDir, COMMITTEE_0[m].file));
      await page.getByLabel(`PIN for member ${m}`).fill(COMMITTEE_0[m].pin);
    };
    await present(1);
    await present(2);
    await expect(page.getByText(/Board Observer required/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Open paper/ })).toBeDisabled();
    await present(3);
    await page.getByRole('button', { name: /Open paper/ }).click();
    await expect(page.getByText(/Paper open — 2 section\(s\) in RAM/)).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('PaperOpened tx')).toBeVisible({ timeout: 20_000 });
    await page.screenshot({
      path: path.join(screenshotsDir, 'v2-centre-opened.png'),
      fullPage: true,
    });

    // 6. A leak appears before the exam starts (Dev Controls → Simulate a leak from Centre 1 RAM)
    await page.getByTestId('dev-simulate-leak-toggle').click();
    await page.locator('#dev-leak-exam').fill(examId);
    await page.locator('#dev-leak-seat').fill('SEAT-002');
    await page.locator('#dev-leak-pass').fill(PASS.centres[0]!);
    await page.getByTestId('dev-generate-leak-btn').click();
    const leakText = await page.getByTestId('dev-leak-preview').inputValue({ timeout: 20_000 });
    expect(leakText.length).toBeGreaterThan(100);

    // 7. Anonymous report — receipt downloaded
    await page.goto('/leaks/report');
    await page.locator('#leak-exam').fill(examId);
    await page.getByLabel('Leaked text').fill(leakText);
    await page.getByRole('button', { name: 'Submit report' }).click();
    await expect(page.getByText(/Report receipt #/)).toBeVisible({ timeout: 45_000 });
    const rdl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download receipt' }).click();
    const receiptPath = path.join(tmp, 'receipt.json');
    await (await rdl).saveAs(receiptPath);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as {
      reportId: string;
      reportKey: string;
    };

    // 8. Auditors trace and sign in their own browsers (encrypted key files)
    await page.goto('/leaks/board');
    await page
      .getByRole('button', { name: new RegExp(`#${receipt.reportId} · exam ${examId}`) })
      .click();
    await page.getByRole('button', { name: 'Run forensic trace' }).click();
    await expect(page.getByText(/Top suspect: .*\(Centre 1\)/)).toBeVisible({ timeout: 60_000 });
    for (const n of [1, 2]) {
      await page
        .getByLabel(`Auditor ${n} — attest key file`)
        .setInputFiles(path.join(dataRoot, 'officials', `auditor-${n}.keystore.json`));
      await page.getByLabel(`Auditor ${n} — attest password`).fill(PASS.officials);
      await page
        .getByText(`Auditor ${n} — attest`, { exact: true })
        .locator('..')
        .getByRole('button', { name: 'Sign' })
        .click();
      await expect(
        page.getByRole('button', { name: new RegExp(`Submit attestation \\(${n}/2\\)`) }),
      ).toBeVisible({ timeout: 30_000 });
    }
    await page.getByRole('button', { name: /Submit attestation \(2\/2\)/ }).click();
    await expect(page.getByText(/ABORT RECOMMENDED · exam 202601: leak from Centre 1/)).toBeVisible(
      { timeout: 30_000 },
    );
    await page.screenshot({
      path: path.join(screenshotsDir, 'v2-leak-board-attested.png'),
      fullPage: true,
    });

    // 9. Challenge window passes → anyone finalizes → reporter claims with the receipt
    await skipChainTime(page, 72 * 3600 + 60);
    await page.getByRole('button', { name: /Finalize/ }).click();
    await expect(page.getByText('Finalized').first()).toBeVisible({ timeout: 30_000 });
    await page.goto('/leaks/report');
    await page.getByLabel('Report number').fill(receipt.reportId);
    await page.getByLabel('Report Key').fill(receipt.reportKey);
    await page.getByLabel('Pay to address').fill('0x000000000000000000000000000000000000dEaD');
    await page.getByRole('button', { name: 'Claim', exact: true }).click();
    await expect(page.getByText('Reward paid')).toBeVisible({ timeout: 30_000 });
    await ctx.close();
  });
});
