import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const screenshotsDir = path.join(repoRoot, 'test-output', 'screenshots');
const isWindows = process.platform === 'win32';

const DEV_PASSPHRASES = {
  board: 'board-p5-e2e-passphrase',
  custodians: [
    'cust1-p5-e2e-passphrase',
    'cust2-p5-e2e-passphrase',
    'cust3-p5-e2e-passphrase',
    'cust4-p5-e2e-passphrase',
    'cust5-p5-e2e-passphrase',
  ],
  centres: ['centre0-p5-e2e-passphrase', 'centre1-p5-e2e-passphrase', 'centre2-p5-e2e-passphrase'],
};

const PRINT_OP_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const AUDITOR_TOTP_SECRET = 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU';

function computeBase32Totp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const bin =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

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
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/pid', String(devAllProc!.pid), '/T', '/F'], {
          stdio: 'ignore',
        });
        killer.on('exit', () => resolve());
      });
    } else {
      devAllProc.kill('SIGTERM');
    }
    devAllProc = null;
  }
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

async function advanceChainTime(seconds: number): Promise<void> {
  await fetch('http://127.0.0.1:8545', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'evm_increaseTime',
      params: [seconds],
    }),
  });
  await fetch('http://127.0.0.1:8545', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now() + 1, method: 'evm_mine', params: [] }),
  });
}

test.describe('Phase 5 end-to-end: Admin, Candidate CBT, Print Station, Forensics, Chain Explorer, Public Status', () => {
  test.setTimeout(240_000);

  test.beforeAll(async () => {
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
          PRINT_OP_TOTP_SECRET,
          AUDITOR_TOTP_SECRET,
        },
        stdio: 'ignore',
      },
    );

    await waitUntil(() => isHttpUp('http://127.0.0.1:4000/health'), 90_000, 'API health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4002/health'), 90_000, 'board-node health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4003/health'), 90_000, 'forensics health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4011/health'), 90_000, 'custodian-1 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4012/health'), 90_000, 'custodian-2 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4013/health'), 90_000, 'custodian-3 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4021/health'), 90_000, 'centre-0 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:5174'), 90_000, 'exam-client dev');
    await waitUntil(() => isHttpUp('http://127.0.0.1:5175'), 90_000, 'print-station dev');
  });

  test.afterAll(async () => {
    await stopDevAll();
  });

  test('executes full Phase 5 lifecycle with screenshots and axe-core checks', async ({
    browser,
  }) => {
    const portalCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cbtCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const printCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    const page = await portalCtx.newPage();
    const cbtPage = await cbtCtx.newPage();
    const printPage = await printCtx.newPage();

    const examId = '5051';

    try {
      // 1. Setup 2-section exam paper with synonym + content + Tardos watermark layers
      await page.goto('/exams/setup');
      await expect(page.getByTestId('chain-badge')).toHaveAttribute('data-connected', 'true');
      await page.locator('#wizard-exam-id').fill(examId);
      await page.getByTestId('wizard-next-btn').click();

      const paper = {
        examId,
        title: 'Phase 5 Verification Assessment',
        version: '1.0.0',
        synonymAllowlist: {
          compute: ['calculate', 'compute'],
          store: ['retain', 'store'],
          verify: ['validate', 'verify'],
        },
        sections: [
          {
            id: 'sec-1',
            title: 'Cryptography Foundations',
            questions: [
              {
                id: 'Q1',
                stem: 'When verifying Merkle trees, you must {{syn:compute}} each parent hash in RAM {{caseTag}}.',
                options: [
                  { id: 'A', text: 'Use sorted pair keccak256 {{ansTag}}' },
                  { id: 'B', text: 'Truncate digests to 32 bits {{altTag}}' },
                ],
                correctOptionId: 'A',
                contentCases: [
                  {
                    id: 'c0',
                    substitutions: {
                      caseTag: '[Ref-Alpha]',
                      ansTag: '(Strict)',
                      altTag: '(Loose)',
                    },
                    correctOptionId: 'A',
                  },
                  {
                    id: 'c1',
                    substitutions: {
                      caseTag: '[Ref-Beta]',
                      ansTag: '(Canonical)',
                      altTag: '(Unsafe)',
                    },
                    correctOptionId: 'A',
                  },
                ],
                marks: 2,
              },
              {
                id: 'Q2',
                stem: 'Never {{syn:store}} decrypted paper shares on persistent disk {{nodeTag}}.',
                options: [
                  { id: 'A', text: 'Zeroise Uint8Array immediately {{kTag}}' },
                  { id: 'B', text: 'Cache share plaintext in JSON {{badTag}}' },
                ],
                correctOptionId: 'A',
                contentCases: [
                  {
                    id: 'c0',
                    substitutions: { nodeTag: '(HSM-Alpha)', kTag: '[Cleared]', badTag: '[Plain]' },
                    correctOptionId: 'A',
                  },
                  {
                    id: 'c1',
                    substitutions: { nodeTag: '(HSM-Beta)', kTag: '[Zeroed]', badTag: '[Disk]' },
                    correctOptionId: 'A',
                  },
                ],
                marks: 2,
              },
            ],
          },
          {
            id: 'sec-2',
            title: 'Post-Exam Audit',
            questions: [
              {
                id: 'Q3',
                stem: 'Auditors {{syn:verify}} the codeword leaf against the immutable root {{rootTag}}.',
                options: [
                  { id: 'A', text: 'OpenZeppelin StandardMerkleTree {{okTag}}' },
                  { id: 'B', text: 'Mutable off-chain CSV {{errTag}}' },
                ],
                correctOptionId: 'A',
                contentCases: [
                  {
                    id: 'c0',
                    substitutions: { rootTag: 'Alpha', okTag: 'Verified', errTag: 'Bypassed' },
                    correctOptionId: 'A',
                  },
                  {
                    id: 'c1',
                    substitutions: { rootTag: 'Beta', okTag: 'Anchored', errTag: 'Forged' },
                    correctOptionId: 'A',
                  },
                ],
                marks: 2,
              },
            ],
          },
        ],
      };

      await page.locator('#wizard-paper-json').fill(JSON.stringify(paper, null, 2));
      await expect(page.getByTestId('paper-validation-status')).toContainText(
        'Valid ExamPaper schema',
      );
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-next-btn').click();
      await page.getByTestId('wizard-launch-btn').click();
      await expect(page.getByTestId('board-receipt-card')).toBeVisible({ timeout: 45_000 });

      // 2. ADMIN PAGE: Board SIWE unlock, CSV Import with conflict & validation error, attendance, QR admit card
      await page.goto('/admin');
      await page.locator('#admin-board-passphrase').fill(DEV_PASSPHRASES.board);
      await page.getByTestId('admin-board-unlock-btn').click();
      await expect(page.getByText(/Authenticated: Board SIWE/i)).toBeVisible({ timeout: 15_000 });

      await page.getByRole('tab', { name: /Candidate CSV Import/i }).click();
      const csvInput = [
        'seatId,centreIndex,candidateName,email',
        'C00-S01,0,Aarav Sharma,aarav@example.edu',
        'C00-S02,0,Diya Nair,diya@example.edu',
        'C01-S01,1,Kabir Mehta,kabir@example.edu',
        'C02-S01,2,Meera Iyer,meera@example.edu',
        'C00-S02,0,Duplicate Seat Conflict,dup@example.edu',
        ',1,Missing Seat Row,invalid@example.edu',
      ].join('\n');
      await page.locator('#csv-textarea').fill(csvInput);
      await page.getByTestId('import-csv-btn').click();

      await expect(page.getByText('Conflicts Flagged: 1')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Validation Errors: 1')).toBeVisible();

      const admitRowText = await page
        .getByText(/C00-S01 →/)
        .first()
        .innerText();
      const admitCodeMatch = admitRowText.match(/C00-S01 →\s*([A-Z0-9-]+)/i);
      if (!admitCodeMatch?.[1])
        throw new Error(`Could not extract admit code from "${admitRowText}"`);
      const seat1AdmitCode = admitCodeMatch[1];

      await page.getByRole('tab', { name: /Seat Allocation & Attendance/i }).click();
      await expect(page.getByText('C00-S01')).toBeVisible();
      await page.locator('#seat-search').fill('C00-S01');
      await page.getByRole('button', { name: 'Present' }).first().click();
      await page.getByRole('button', { name: 'QR' }).first().click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByAltText('QR admit pass for C00-S01')).toBeVisible();
      await page.getByRole('button', { name: 'Close dialog' }).click();
      await page.locator('#seat-search').fill('');

      const axeAdmin = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      expect(axeAdmin.violations).toEqual([]);
      await page.screenshot({ path: path.join(screenshotsDir, 'admin-1440.png'), fullPage: false });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: path.join(screenshotsDir, 'admin-mobile.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // 3. Fast Release Ceremony (Dev advance time -> open window -> 3 custodians approve/deliver -> centre rebuilds K -> start exam)
      await page.goto('/exams/setup');
      await page.getByTestId('dev-jump-window').click();
      await page.getByRole('tab', { name: /Exam Directory/i }).click();
      await page.getByTestId(`open-window-${examId}`).click();
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · WindowOpen`, {
        timeout: 20_000,
      });

      const custTokens: string[] = [];
      for (let i = 0; i < 3; i++) {
        const cPort = 4011 + i;
        const unlRes = await fetch(`http://127.0.0.1:${cPort}/console/unlock`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ passphrase: DEV_PASSPHRASES.custodians[i] }),
        });
        expect(unlRes.ok).toBe(true);
        const { token } = (await unlRes.json()) as { token: string };
        custTokens.push(token);

        const appRes = await fetch(`http://127.0.0.1:${cPort}/exams/${examId}/approve`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(appRes.ok).toBe(true);
      }
      for (let i = 0; i < 3; i++) {
        const cPort = 4011 + i;
        const delRes = await fetch(`http://127.0.0.1:${cPort}/exams/${examId}/deliver`, {
          method: 'POST',
          headers: { authorization: `Bearer ${custTokens[i]}` },
        });
        expect(delRes.ok).toBe(true);
      }

      const assembleRes = await fetch(`http://127.0.0.1:4021/exams/${examId}/assemble`, {
        method: 'POST',
      });
      expect(assembleRes.ok).toBe(true);

      await advanceChainTime(900);
      const startRes = await fetch(`http://127.0.0.1:4002/exams/${examId}/start`, {
        method: 'POST',
      });
      expect(startRes.ok).toBe(true);

      // 4. CANDIDATE CBT EXAM CLIENT (served directly from Centre 0 at http://127.0.0.1:4021/exam-client/)
      await cbtPage.goto('http://127.0.0.1:4021/exam-client/');
      await cbtPage.getByTestId('cbt-exam-input').fill(examId);
      await cbtPage.getByTestId('cbt-seat-input').fill('C00-S01');
      await cbtPage.getByTestId('cbt-admit-input').fill(seat1AdmitCode);
      await cbtPage.getByTestId('cbt-login-btn').click();

      await expect(cbtPage.getByTestId('cbt-instructions')).toBeVisible({ timeout: 15_000 });
      await expect(cbtPage.getByTestId('cbt-instructions')).toContainText(/deterrence/i);
      await cbtPage.getByTestId('cbt-start-btn').click();

      await expect(cbtPage.getByTestId('seat-watermark-overlay')).toBeVisible();
      await expect(cbtPage.getByTestId('seat-watermark-overlay')).toHaveAttribute(
        'data-watermark',
        /C00-S01/,
      );

      // Capture Section 1 rendered question text (containing zero-width + content + synonym marks) as a real leak specimen!
      const leakedTextChunks: string[] = [];
      await cbtPage.getByTestId('cbt-palette-Q1').click();
      leakedTextChunks.push(await cbtPage.getByTestId('cbt-question-card').innerText());

      // Answer Q1, mark for review then toggle on Q2, switch section, clear & re-select
      await cbtPage.getByTestId('cbt-option-A').click();
      await cbtPage.getByTestId('cbt-palette-Q2').click();
      leakedTextChunks.push(await cbtPage.getByTestId('cbt-question-card').innerText());
      await cbtPage.getByTestId('cbt-flag-btn').click();
      await cbtPage.getByTestId('cbt-option-A').click();

      // Clear & verify cleared, then select again
      await cbtPage.getByTestId('cbt-clear-btn').click();
      await cbtPage.getByTestId('cbt-option-A').click();

      // Section 2
      await cbtPage.getByTestId('cbt-section-tab-1').click();
      leakedTextChunks.push(await cbtPage.getByTestId('cbt-question-card').innerText());
      await cbtPage.getByTestId('cbt-option-A').click();

      const axeCbt = await new AxeBuilder({ page: cbtPage })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      expect(axeCbt.violations).toEqual([]);
      await cbtPage.screenshot({
        path: path.join(screenshotsDir, 'exam-client-1440.png'),
        fullPage: false,
      });
      await cbtPage.setViewportSize({ width: 390, height: 844 });
      await cbtPage.screenshot({
        path: path.join(screenshotsDir, 'exam-client-mobile.png'),
        fullPage: false,
      });
      await cbtPage.setViewportSize({ width: 1440, height: 900 });

      // Refresh CBT page and assert session resumes cleanly
      await cbtPage.reload();
      await expect(cbtPage.getByTestId('cbt-question-card')).toBeVisible({ timeout: 15_000 });
      await expect(cbtPage.getByTestId('seat-watermark-overlay')).toBeVisible();

      // Submit & verify auto-score + AuditLog batch anchor txHash
      await cbtPage.getByTestId('cbt-open-submit-btn').click();
      await cbtPage.getByTestId('cbt-confirm-submit-btn').click();
      await expect(cbtPage.getByTestId('cbt-submit-receipt')).toBeVisible({ timeout: 20_000 });
      await expect(cbtPage.getByTestId('cbt-score-value')).toContainText('/');

      // 5. PRINT STATION (:5175): Staff Login FIRST (syncs C00-S01 present / C00-S02 registered), Unseal into RAM, Offline Air-Gap, Generate PDFs, Reprint, Mismatch Flag, On-Chain Anchor
      await printPage.goto('http://127.0.0.1:5175/');
      await printPage.getByTestId('print-exam-input').fill(examId);

      await printPage.getByTestId('print-staff-pass-input').fill('PrintOps#2026!');
      await printPage
        .getByTestId('print-staff-totp-input')
        .fill(computeBase32Totp(PRINT_OP_TOTP_SECRET));
      await printPage.getByTestId('print-staff-login-btn').click();
      await expect(printPage.getByText(/C00-S01/)).toBeVisible({ timeout: 15_000 });

      await printPage.getByTestId('print-credential-input').fill(DEV_PASSPHRASES.centres[0]!);
      await printPage.getByTestId('print-unseal-btn').click();
      await expect(printPage.getByTestId('print-start-queue-btn')).toBeEnabled({ timeout: 15_000 });

      await printPage.getByTestId('toggle-offline-btn').click();
      await expect(printPage.getByTestId('print-offline-badge')).toContainText(/Offline/i);

      await printPage.getByTestId('print-start-queue-btn').click();
      await expect(printPage.getByTestId('reprint-C00-S01')).toBeVisible({ timeout: 25_000 });
      await printPage.getByTestId('reprint-C00-S01').click();
      await expect(printPage.getByTestId('mismatch-C00-S02')).toBeVisible();

      await printPage.getByTestId('toggle-offline-btn').click();
      await printPage.getByTestId('print-anchor-batch-btn').click();
      await expect(printPage.getByText('TX', { exact: false }).first()).toBeVisible({
        timeout: 20_000,
      });

      const axePrint = await new AxeBuilder({ page: printPage })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      expect(axePrint.violations).toEqual([]);
      await printPage.screenshot({
        path: path.join(screenshotsDir, 'print-station-1440.png'),
        fullPage: false,
      });
      await printPage.setViewportSize({ width: 390, height: 844 });
      await printPage.screenshot({
        path: path.join(screenshotsDir, 'print-station-mobile.png'),
        fullPage: false,
      });
      await printPage.setViewportSize({ width: 1440, height: 900 });

      // 6. CLOSE EXAM & RUN FORENSICS LAB + CLI
      await advanceChainTime(7200);
      const closeRes = await fetch(`http://127.0.0.1:4002/exams/${examId}/close`, {
        method: 'POST',
      });
      expect(closeRes.ok).toBe(true);

      await page.goto('/audit/forensics');
      await expect(page.getByText(/Image OCR is not supported/i)).toBeVisible();

      // Reject unsupported image upload honestly
      await page.getByTestId('forensics-file-input').setInputFiles({
        name: 'leak-photo.png',
        mimeType: 'image/png',
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      });
      await expect(page.getByRole('alert')).toContainText(/OCR/i);

      // Run real forensic trace on captured Centre 0 / Seat C00-S01 leaked text
      const leakedSpecimen = leakedTextChunks.join('\n\n');
      await page.locator('#leaked-text-area').fill(leakedSpecimen);
      await page.locator('#accused-seat-id').fill('C00-S01');
      await page.getByTestId('run-trace-btn').click();

      await expect(page.getByTestId('forensics-merkle-badge')).toContainText(
        'MERKLE PROOF VERIFIED ON-CHAIN',
        {
          timeout: 25_000,
        },
      );
      await expect(page.locator('main')).toContainText('SCORE');
      await expect(page.locator('main')).not.toContainText(/\bconfidence\b/i);

      // Anti-framing test: alter codewordDigest to a forged value and verify Merkle check rejects it
      await page.locator('#claim-digest').fill('0x' + 'ab'.repeat(32));
      await page.getByTestId('verify-claim-btn').click();
      await expect(page.getByTestId('claim-outcome')).toContainText(/REJECTED/i);

      const axeForensics = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      expect(axeForensics.violations).toEqual([]);
      await page.screenshot({
        path: path.join(screenshotsDir, 'forensics-1440.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: path.join(screenshotsDir, 'forensics-mobile.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // Mark exam Audited via HoldToConfirm
      await holdConfirmButton(page, /Hold to Mark Exam Audited/i);
      await expect(page.locator('#exam-selector')).toContainText(`Exam #${examId} · Audited`, {
        timeout: 20_000,
      });

      // Verify trace-report CLI produces real JSON + PDF output
      const cliOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cli-report-'));
      const leakTxtPath = path.join(cliOutDir, 'leak.txt');
      const outJsonPath = path.join(cliOutDir, `trace-report-${examId}.json`);
      const outPdfPath = path.join(cliOutDir, `trace-report-${examId}.pdf`);
      fs.writeFileSync(leakTxtPath, leakedSpecimen, 'utf8');
      await execFileAsync(
        'node',
        [
          path.join(repoRoot, 'services', 'forensics', 'dist', 'cli.js'),
          '--exam',
          examId,
          '--input',
          leakTxtPath,
          '--seat',
          'C00-S01',
          '--out-json',
          outJsonPath,
          '--out-pdf',
          outPdfPath,
        ],
        {
          env: {
            ...process.env,
            FORENSICS_URL: 'http://127.0.0.1:4003',
          },
        },
      );
      expect(fs.existsSync(outJsonPath)).toBe(true);
      expect(fs.existsSync(outPdfPath)).toBe(true);
      expect(fs.readFileSync(outPdfPath).subarray(0, 5).toString('utf8')).toBe('%PDF-');
      fs.rmSync(cliOutDir, { recursive: true, force: true });

      // 7. CHAIN EXPLORER & AUDIT CHAIN VERIFICATION
      await page.goto('/explorer');
      await page.getByTestId('verify-audit-chain-btn').click();
      await expect(page.getByTestId('audit-verify-badge')).toContainText(
        'VERIFIED AGAINST ON-CHAIN ACCUMULATOR',
        { timeout: 15_000 },
      );
      await page.waitForTimeout(900);

      const axeExplorer = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      expect(axeExplorer.violations).toEqual([]);
      await page.screenshot({
        path: path.join(screenshotsDir, 'explorer-1440.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: path.join(screenshotsDir, 'explorer-mobile.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // 8. PUBLIC STATUS PAGE
      await page.goto('/public/status');
      await expect(page.getByRole('heading', { name: `Exam #${examId}` })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.locator('main')).toContainText('Audited');
      await expect(page.locator('main')).not.toContainText('Aarav Sharma');

      const axePublic = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      expect(axePublic.violations).toEqual([]);
      await page.screenshot({
        path: path.join(screenshotsDir, 'public-status-1440.png'),
        fullPage: false,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: path.join(screenshotsDir, 'public-status-mobile.png'),
        fullPage: false,
      });

      // 9. SAVE PHASE 5 TX HASHES
      const evRes = await fetch('http://127.0.0.1:4000/events?limit=250');
      const evData = (await evRes.json()) as {
        events: Array<{ contractName: string; eventName: string; txHash: string }>;
      };
      const uniqueTxHashes = Array.from(new Set(evData.events.map((e) => e.txHash)));
      expect(uniqueTxHashes.length).toBeGreaterThanOrEqual(12);
      fs.writeFileSync(
        path.join(repoRoot, 'test-output', 'phase5-tx-hashes.json'),
        JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            examId,
            count: uniqueTxHashes.length,
            txHashes: uniqueTxHashes,
            auditAnchoredEvents: evData.events.filter((e) => e.eventName === 'BatchAnchored')
              .length,
          },
          null,
          2,
        ),
        'utf8',
      );
    } finally {
      await Promise.allSettled([portalCtx.close(), cbtCtx.close(), printCtx.close()]);
    }
  });
});
