import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const screenshotsDir = path.join(repoRoot, 'test-output', 'screenshots');
const isWindows = process.platform === 'win32';

const DEV_PASSPHRASES = {
  board: 'board-full-ui-e2e-passphrase',
  custodians: [
    'cust1-full-ui-e2e-passphrase',
    'cust2-full-ui-e2e-passphrase',
    'cust3-full-ui-e2e-passphrase',
    'cust4-full-ui-e2e-passphrase',
    'cust5-full-ui-e2e-passphrase',
  ],
  centres: [
    'centre0-full-ui-e2e-passphrase',
    'centre1-full-ui-e2e-passphrase',
    'centre2-full-ui-e2e-passphrase',
  ],
};

let devAllProc: ChildProcess | null = null;

async function isHttpUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function isRpcUp(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:8545', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
    });
    const json = (await res.json()) as { result?: string };
    return typeof json.result === 'string';
  } catch {
    return false;
  }
}

async function waitUntil(
  fn: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function stopDevAll(): Promise<void> {
  if (devAllProc?.pid) {
    if (isWindows) {
      spawnSync('taskkill.exe', ['/pid', String(devAllProc.pid), '/T', '/F'], {
        stdio: 'ignore',
        shell: false,
      });
    } else {
      devAllProc.kill('SIGTERM');
    }
    devAllProc = null;
  }
  spawnSync('docker', ['compose', 'stop', 'postgres', 'redis'], {
    cwd: repoRoot,
    env: { ...process.env, POSTGRES_HOST_PORT: '5433', REDIS_HOST_PORT: '6380' },
    stdio: 'ignore',
    shell: false,
  });
  await waitUntil(async () => !(await isRpcUp()), 15_000, 'Hardhat shutdown');
}

async function holdConfirmButton(page: Page, nameRegex: RegExp): Promise<void> {
  const btn = page.getByRole('button', { name: nameRegex });
  await btn.scrollIntoViewIfNeeded();
  await expect(btn).toBeEnabled();
  const box = await btn.boundingBox();
  if (!box) throw new Error(`Button ${nameRegex} has no bounding box`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1300);
  await page.mouse.up();
}

test.describe('Full 100%-UI Operator E2E Flow Against Real Services', () => {
  test.setTimeout(300_000);

  test.beforeAll(async () => {
    test.setTimeout(240_000); // dev-all bootstrap: deploy v1+v2, keystores, DB seed
    fs.mkdirSync(screenshotsDir, { recursive: true });
    devAllProc = spawn(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'dev-all.mjs'), '--no-portal', '--allow-existing-db'],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          BOARD_PASSPHRASE: DEV_PASSPHRASES.board,
          CUSTODIAN_1_PASSPHRASE: DEV_PASSPHRASES.custodians[0],
          CUSTODIAN_2_PASSPHRASE: DEV_PASSPHRASES.custodians[1],
          CUSTODIAN_3_PASSPHRASE: DEV_PASSPHRASES.custodians[2],
          CUSTODIAN_4_PASSPHRASE: DEV_PASSPHRASES.custodians[3],
          CUSTODIAN_5_PASSPHRASE: DEV_PASSPHRASES.custodians[4],
          CENTRE_0_PASSPHRASE: DEV_PASSPHRASES.centres[0],
          CENTRE_1_PASSPHRASE: DEV_PASSPHRASES.centres[1],
          CENTRE_2_PASSPHRASE: DEV_PASSPHRASES.centres[2],
        },
        stdio: 'ignore',
        shell: false,
      },
    );

    await waitUntil(() => isHttpUp('http://127.0.0.1:4000/health'), 120_000, 'API health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4002/health'), 120_000, 'board-node health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4003/health'), 120_000, 'forensics health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4004/health'), 120_000, 'indexer health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4011/health'), 120_000, 'custodian-1 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4012/health'), 120_000, 'custodian-2 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4013/health'), 120_000, 'custodian-3 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4021/health'), 120_000, 'centre-0 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:5174'), 120_000, 'exam-client');
    await waitUntil(() => isHttpUp('http://127.0.0.1:5175'), 120_000, 'print-station');
  });

  test.afterAll(async () => {
    await stopDevAll();
  });

  test('executes System Status -> Board Wizard -> 3 Custodians -> Centre -> CBT -> Print -> Simulate Leak -> Forensics -> Explorer entirely via UI', async ({
    browser,
  }) => {
    const portalCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const cbtCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const printCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    const page = await portalCtx.newPage();
    const cbtPage = await cbtCtx.newPage();
    const printPage = await printCtx.newPage();
    const examId = '202601';

    try {
      // 1. System Status Page (/system): verifies all ports, health, version, and log tails
      await page.goto('/system');
      await expect(page.getByRole('heading', { name: /System Status/i })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId('service-health-api')).toContainText('Healthy');
      await expect(page.getByTestId('service-health-indexer')).toContainText('Healthy');
      await page.getByTestId('view-logs-board').click();
      await expect(page.getByTestId('system-log-tail')).toContainText('board-node');
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-system-status.png'),
        fullPage: false,
      });

      // 2. Board Exam Wizard: create & lock Exam #202601 using downloadable Sample Schema JSON
      await page.goto('/exams/setup');
      await expect(page.locator('#wizard-exam-id')).toHaveValue(examId);
      await page.getByTestId('wizard-next-btn').click();

      const sampleDownloadPromise = page.waitForEvent('download');
      await page.getByTestId('download-sample-btn').click();
      const sampleDownload = await sampleDownloadPromise;
      const tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-e2e-dl-'));
      const sampleFilePath = path.join(tmpDownloadDir, 'sample-paper.json');
      await sampleDownload.saveAs(sampleFilePath);

      const sampleJson = fs.readFileSync(sampleFilePath, 'utf8');
      await page.locator('#wizard-paper-json').fill(sampleJson);
      await expect(page.getByTestId('paper-validation-status')).toContainText(
        'Valid ExamPaper schema',
      );

      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-launch-btn').click();

      await expect(page.getByTestId('board-receipt-card')).toBeVisible({ timeout: 45_000 });
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-board-wizard-receipt.png'),
        fullPage: false,
      });

      // Open Release Window via UI (Dev Controls Jump to Window + Open Window button)
      await page.getByTestId('dev-jump-window').click();
      await page.getByTestId('goto-lifecycle-tab-btn').click();
      await page.getByTestId(`open-window-${examId}`).click();
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · WindowOpen`, {
        timeout: 20_000,
      });

      // 3. 3 Custodians approve & deliver purely from Custodian Console UI
      await page.goto('/custody/approvals');
      for (const cNum of [1, 2, 3]) {
        await page.getByTestId(`select-custodian-${cNum}`).click();
        await page.locator('#custodian-passphrase').fill(DEV_PASSPHRASES.custodians[cNum - 1]!);
        await page.getByRole('button', { name: /Unlock & Sign In/i }).click();
        await expect(
          page.getByText(new RegExp(`Custodian ${cNum} authenticated`, 'i')),
        ).toBeVisible({ timeout: 15_000 });
        await holdConfirmButton(page, /Approve & send my key piece/i);
        await page.waitForTimeout(600);
      }
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Released`, {
        timeout: 25_000,
      });

      // Custodians 1 and 2 approved before #3 hit Released, so click Deliver Key Pieces to Centres in UI
      for (const cNum of [1, 2]) {
        await page.getByTestId(`select-custodian-${cNum}`).click();
        await page.getByTestId('custodian-deliver-btn').click();
        await page.waitForTimeout(800);
      }
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-custodians-released.png'),
        fullPage: false,
      });

      // 4. Centre Console UI: inspect slots (3 of 3 received) & click Verify & Rebuild
      await page.goto('/centre/vault');
      await expect(page.getByTestId('shares-received-counter')).toContainText('3 of 3 received', {
        timeout: 20_000,
      });
      await page.getByTestId('centre-assemble-btn').click();
      await expect(page.getByTestId('centre-unlock-state')).toHaveAttribute(
        'data-unlocked',
        'true',
        { timeout: 20_000 },
      );
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-centre-unlocked.png'),
        fullPage: false,
      });

      // 5. Board Start Exam purely via UI + Dev Controls custom time skip
      await page.goto('/exams/setup');
      await page.getByRole('tab', { name: /Exam Directory/i }).click();
      await page.getByTestId('dev-controls-toggle').click();
      await page.locator('#dev-custom-seconds').fill('1200');
      await page.getByTestId('dev-controls-toggle').locator('..').locator('..'); // ensure open
      await page.getByRole('button', { name: /^Skip$/ }).click();
      await page
        .getByRole('button', { name: /^Start$/ })
        .first()
        .click();
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Running`, {
        timeout: 20_000,
      });

      // 6. Candidate Exam Client (served by Centre 0 at :4021/exam-client/) with seeded SEAT-001
      await cbtPage.goto('http://127.0.0.1:4021/exam-client/');
      await cbtPage.getByTestId('cbt-exam-input').fill(examId);
      await cbtPage.getByTestId('cbt-seat-input').fill('SEAT-001');
      await cbtPage.getByTestId('cbt-admit-input').fill('ADM-202601-1001');
      await cbtPage.getByTestId('cbt-login-btn').click();

      await expect(cbtPage.getByTestId('cbt-instructions')).toBeVisible({ timeout: 15_000 });
      await cbtPage.getByTestId('cbt-start-btn').click();
      await expect(cbtPage.getByTestId('seat-watermark-overlay')).toBeVisible();

      await cbtPage.getByTestId('cbt-option-A').click();
      await cbtPage.getByTestId('cbt-section-tab-1').click();
      await cbtPage.getByTestId('cbt-option-A').click();
      await cbtPage.getByTestId('cbt-open-submit-btn').click();
      await cbtPage.getByTestId('cbt-confirm-submit-btn').click();
      await expect(cbtPage.getByTestId('cbt-submit-receipt')).toBeVisible({ timeout: 20_000 });
      await cbtPage.screenshot({
        path: path.join(screenshotsDir, 'e2e-cbt-submitted.png'),
        fullPage: false,
      });

      // 7. Print Station (:5175): Unseal with Centre 0 Passphrase -> Generate PDFs -> Anchor Print Batch
      await printPage.goto('http://127.0.0.1:5175/');
      await printPage.getByTestId('print-exam-input').fill(examId);
      await printPage.getByTestId('print-credential-input').fill(DEV_PASSPHRASES.centres[0]!);
      await printPage.getByTestId('print-unseal-btn').click();
      await expect(printPage.getByTestId('print-start-queue-btn')).toBeEnabled({ timeout: 15_000 });
      await printPage.getByTestId('print-start-queue-btn').click();
      await expect(printPage.getByTestId('reprint-SEAT-001')).toBeVisible({ timeout: 25_000 });
      await printPage.getByTestId('print-anchor-batch-btn').click();
      await expect(printPage.getByText('TX', { exact: false }).first()).toBeVisible({
        timeout: 20_000,
      });
      await printPage.screenshot({
        path: path.join(screenshotsDir, 'e2e-print-station-anchored.png'),
        fullPage: false,
      });

      // 8. Close Exam via UI + Dev Controls "Simulate a leak" download (.txt)
      await page.locator('#dev-custom-seconds').fill('3600');
      await page.getByRole('button', { name: /^Skip$/ }).click();
      await page
        .getByRole('button', { name: /^Close$/ })
        .first()
        .click();
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Closed`, {
        timeout: 20_000,
      });

      await page.getByTestId('dev-simulate-leak-toggle').click();
      await expect(page.getByTestId('dev-simulate-leak-panel')).toBeVisible();
      await page.locator('#dev-leak-seat').fill('SEAT-001');
      await page.locator('#dev-leak-pass').fill(DEV_PASSPHRASES.centres[0]!);
      await page.getByTestId('dev-leak-strip-zw').check();
      await page.getByTestId('dev-leak-partial').check();
      await page.getByTestId('dev-leak-partial-k').fill('8');
      await page.getByTestId('dev-generate-leak-btn').click();
      await expect(page.getByTestId('dev-download-leak-btn')).toBeVisible({ timeout: 15_000 });

      const leakDownloadPromise = page.waitForEvent('download');
      await page.getByTestId('dev-download-leak-btn').click();
      const leakDownload = await leakDownloadPromise;
      const leakedTxtPath = path.join(tmpDownloadDir, 'simulated-leak.txt');
      await leakDownload.saveAs(leakedTxtPath);
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-dev-simulate-leak.png'),
        fullPage: false,
      });

      // 9. Auditor Forensics Lab (/audit/forensics): Upload real leaked .txt, trace, Merkle prove & Mark Audited
      await page.goto('/audit/forensics');
      await page.getByTestId('forensics-file-input').setInputFiles(leakedTxtPath);
      await page.locator('#accused-seat-id').fill('SEAT-001');
      await page.getByTestId('run-trace-btn').click();

      await expect(page.getByTestId('forensics-merkle-badge')).toContainText(
        'MERKLE PROOF VERIFIED ON-CHAIN',
        { timeout: 25_000 },
      );
      await expect(page.locator('main')).toContainText('CTR-NORTH-01');
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-forensics-verified.png'),
        fullPage: false,
      });

      await holdConfirmButton(page, /Hold to Mark Exam Audited/i);
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Audited`, {
        timeout: 20_000,
      });

      // 10. Chain Explorer (/explorer): Verify Audit Chain & save TX hashes
      await page.goto('/explorer');
      await page.getByTestId('verify-audit-chain-btn').click();
      await expect(page.getByTestId('audit-verify-badge')).toContainText(
        'VERIFIED AGAINST ON-CHAIN ACCUMULATOR',
        { timeout: 15_000 },
      );
      await page.screenshot({
        path: path.join(screenshotsDir, 'e2e-chain-explorer-verified.png'),
        fullPage: false,
      });

      const evRes = await fetch('http://127.0.0.1:4000/events?limit=250');
      const evData = (await evRes.json()) as {
        events: Array<{ contractName: string; eventName: string; txHash: string }>;
      };
      const uniqueTxHashes = Array.from(new Set(evData.events.map((e) => e.txHash)));
      expect(uniqueTxHashes.length).toBeGreaterThanOrEqual(20);
      fs.writeFileSync(
        path.join(repoRoot, 'test-output', 'e2e-operator-tx-hashes.json'),
        JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            repoPath: repoRoot,
            examId,
            txCount: uniqueTxHashes.length,
            txHashes: uniqueTxHashes,
            auditBatchesAnchored: evData.events.filter((e) => e.eventName === 'BatchAnchored')
              .length,
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.rmSync(tmpDownloadDir, { recursive: true, force: true });
    } finally {
      await Promise.allSettled([portalCtx.close(), cbtCtx.close(), printCtx.close()]);
    }
  });
});
