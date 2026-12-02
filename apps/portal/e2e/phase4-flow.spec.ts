import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const screenshotsDir = path.join(repoRoot, 'test-output', 'screenshots');
const isWindows = process.platform === 'win32';

const DEV_PASSPHRASES = {
  board: 'board-p4-e2e-passphrase',
  custodians: [
    'cust1-p4-e2e-passphrase',
    'cust2-p4-e2e-passphrase',
    'cust3-p4-e2e-passphrase',
    'cust4-p4-e2e-passphrase',
    'cust5-p4-e2e-passphrase',
  ],
  centres: ['centre0-p4-e2e-passphrase', 'centre1-p4-e2e-passphrase', 'centre2-p4-e2e-passphrase'],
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
  await page.waitForTimeout(900);
  await page.mouse.up();
}

test.describe('Phase 4 full multi-context portal workflow against real services', () => {
  test.setTimeout(180_000);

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
        },
        stdio: 'ignore',
      },
    );

    await waitUntil(() => isHttpUp('http://127.0.0.1:4000/health'), 90_000, 'API health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4002/health'), 90_000, 'board-node health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4011/health'), 90_000, 'custodian-1 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4012/health'), 90_000, 'custodian-2 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4013/health'), 90_000, 'custodian-3 health');
    await waitUntil(() => isHttpUp('http://127.0.0.1:4021/health'), 90_000, 'centre-0 health');
  });

  test.afterAll(async () => {
    await stopDevAll();
  });

  test('runs Board + 3 Custodians + Centre flow in separate browser contexts, verifies CLI sync, chain stop errors & screenshots', async ({
    browser,
  }) => {
    const boardCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cust1Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cust2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cust3Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const centreCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    const boardPage = await boardCtx.newPage();
    const cust1Page = await cust1Ctx.newPage();
    const cust2Page = await cust2Ctx.newPage();
    const cust3Page = await cust3Ctx.newPage();
    const centrePage = await centreCtx.newPage();

    const examId = '4041';

    try {
      // 1. BOARD CONTEXT: Exam Wizard (Details -> Paper Upload + Sample Download + Live Validation -> Timing -> Centres -> Custodians -> Secure Checklist -> Receipt)
      await boardPage.goto('/exams/setup');
      await expect(boardPage.getByTestId('chain-badge')).toHaveAttribute('data-connected', 'true');
      await expect(boardPage.getByTestId('dev-controls-bar')).toBeVisible();

      await boardPage.locator('#wizard-exam-id').fill(examId);
      await boardPage.getByTestId('wizard-next-btn').click();

      // Test Sample Download button & valid JSON upload with live Zod validation
      const downloadPromise = boardPage.waitForEvent('download');
      await boardPage.getByTestId('download-sample-btn').click();
      const download = await downloadPromise;
      const dlPath = await download.path();
      expect(dlPath).toBeTruthy();

      const customPaper = {
        examId,
        title: 'Phase 4 Live Ceremony Exam',
        version: '1.0.0',
        synonymAllowlist: { compute: ['calculate', 'compute'] },
        sections: [
          {
            id: 'sec-1',
            title: 'Systems Cryptography',
            questions: [
              {
                id: 'Q1',
                stem: 'Please {{syn:compute}} SHA-256 of block {{blockTag}}.',
                options: [
                  { id: 'A', text: 'Digest {{ans}}' },
                  { id: 'B', text: 'Digest {{alt1}}' },
                ],
                correctOptionId: 'A',
                contentCases: [
                  {
                    id: 'c0',
                    substitutions: { blockTag: 'Alpha', ans: 'Canonical', alt1: 'Decoy' },
                    correctOptionId: 'A',
                  },
                  {
                    id: 'c1',
                    substitutions: { blockTag: 'Beta', ans: 'Verified', alt1: 'Baseline' },
                    correctOptionId: 'A',
                  },
                ],
                marks: 2,
              },
            ],
          },
        ],
      };

      await boardPage.locator('#wizard-paper-json').fill(JSON.stringify(customPaper, null, 2));
      await expect(boardPage.getByTestId('paper-validation-status')).toContainText(
        'Valid ExamPaper schema',
      );

      // Step through Timing, Centres, Custodians -> Review
      await boardPage.getByTestId('wizard-next-btn').click();
      await boardPage.getByTestId('wizard-next-btn').click();
      await boardPage.getByTestId('wizard-next-btn').click();
      await boardPage.getByTestId('wizard-next-btn').click();

      // Launch prepare-and-lock -> assert real SSE progress checklist & final receipt
      await boardPage.getByTestId('wizard-launch-btn').click();
      await expect(boardPage.getByTestId('securing-paper-checklist')).toBeVisible();
      await expect(boardPage.getByTestId('wizard-step-chain_lock')).toHaveAttribute(
        'data-status',
        'done',
        { timeout: 45_000 },
      );
      await expect(boardPage.getByTestId('board-receipt-card')).toBeVisible({ timeout: 45_000 });

      await boardPage.screenshot({
        path: path.join(screenshotsDir, 'board-wizard-receipt-1440.png'),
        fullPage: true,
      });

      // 2. CUSTODIAN 1 CONTEXT: Keystore unlock + real TooEarly revert before window opens
      await cust1Page.goto('/custody/approvals?custodian=1');
      await expect(cust1Page.locator('#exam-selector')).toContainText(`Exam #${examId}`, {
        timeout: 20_000,
      });

      // Wrong passphrase rejected cleanly
      await cust1Page.getByTestId('custodian-passphrase-input').fill('wrong-passphrase-test');
      await cust1Page.getByTestId('custodian-unlock-btn').click();
      await expect(
        cust1Page.getByRole('alert').filter({ hasText: /Invalid keystore passphrase/i }),
      ).toBeVisible();

      // Real passphrase unlocks scrypt keystore + authenticates via SIWE
      await cust1Page
        .getByTestId('custodian-passphrase-input')
        .fill(DEV_PASSPHRASES.custodians[0]!);
      await cust1Page.getByTestId('custodian-unlock-btn').click();
      await expect(
        cust1Page.getByText(/Custodian 1 authenticated via scrypt \+ SIWE/i),
      ).toBeVisible();

      // HoldToConfirm while still Locked -> MUST surface real TooEarly contract revert
      await holdConfirmButton(cust1Page, /Approve & send my key piece/i);
      await expect(cust1Page.getByTestId('custodian-revert-alert')).toContainText(/TooEarly/i, {
        timeout: 15_000,
      });

      // 3. CENTRE 0 CONTEXT BEFORE RELEASE: Locked state, 0 of 3 received
      await centrePage.goto('/centre/vault?centre=0');
      await expect(centrePage.locator('#exam-selector')).toContainText(`Exam #${examId}`, {
        timeout: 20_000,
      });
      await expect(centrePage.getByTestId('shares-received-counter')).toContainText(
        '0 of 3 received',
      );
      await expect(centrePage.getByTestId('centre-unlock-state')).toHaveAttribute(
        'data-unlocked',
        'false',
      );

      // 4. BOARD DEV CONTROLS (chainId 31337): Jump chain time into release window & Open Window
      await boardPage.getByTestId('dev-jump-window').click();
      await boardPage.getByRole('tab', { name: /Exam Directory/i }).click();
      await boardPage.getByTestId(`open-window-${examId}`).click();
      await expect(boardPage.locator('#exam-selector')).toContainText(
        `Exam #${examId} · WindowOpen`,
        { timeout: 20_000 },
      );

      // 5. CUSTODIANS 1, 2, 3 INDEPENDENT CONTEXTS: Unlock own keystores, approve & send key pieces
      await holdConfirmButton(cust1Page, /Approve & send my key piece/i);
      await expect(cust1Page.getByText('APPROVED').first()).toBeVisible({ timeout: 15_000 });

      await cust2Page.goto('/custody/approvals?custodian=2');
      await expect(cust2Page.locator('#exam-selector')).toContainText(`Exam #${examId}`);
      await cust2Page
        .getByTestId('custodian-passphrase-input')
        .fill(DEV_PASSPHRASES.custodians[1]!);
      await cust2Page.getByTestId('custodian-unlock-btn').click();
      await expect(
        cust2Page.getByText(/Custodian 2 authenticated via scrypt \+ SIWE/i),
      ).toBeVisible();
      await holdConfirmButton(cust2Page, /Approve & send my key piece/i);
      await expect(cust2Page.getByText('APPROVED').first()).toBeVisible({ timeout: 15_000 });

      await cust3Page.goto('/custody/approvals?custodian=3');
      await expect(cust3Page.locator('#exam-selector')).toContainText(`Exam #${examId}`);
      await cust3Page
        .getByTestId('custodian-passphrase-input')
        .fill(DEV_PASSPHRASES.custodians[2]!);
      await cust3Page.getByTestId('custodian-unlock-btn').click();
      await expect(
        cust3Page.getByText(/Custodian 3 authenticated via scrypt \+ SIWE/i),
      ).toBeVisible();
      // 3rd approval transitions ExamRegistry -> Released and auto-delivers Custodian 3 shares
      await holdConfirmButton(cust3Page, /Approve & send my key piece/i);
      await expect(cust3Page.getByTestId('custodian-delivery-centre-0')).toContainText(
        'Delivered',
        {
          timeout: 20_000,
        },
      );

      // Custodians 1 & 2 deliver their encrypted shares now that contract is Released
      await cust1Page.bringToFront();
      await cust1Page.getByTestId('custodian-deliver-btn').click();
      await expect(cust1Page.getByTestId('custodian-delivery-centre-0')).toContainText(
        'Delivered',
        {
          timeout: 20_000,
        },
      );
      await cust2Page.bringToFront();
      await cust2Page.getByTestId('custodian-deliver-btn').click();
      await expect(cust2Page.getByTestId('custodian-delivery-centre-0')).toContainText(
        'Delivered',
        {
          timeout: 20_000,
        },
      );

      await cust1Page.screenshot({
        path: path.join(screenshotsDir, 'custodian-console-1440.png'),
        fullPage: false,
      });
      await cust1Page.setViewportSize({ width: 390, height: 844 });
      await cust1Page.screenshot({
        path: path.join(screenshotsDir, 'custodian-console-mobile.png'),
        fullPage: false,
      });

      // 6. CENTRE 0 CONTEXT: Inject 1 tampered envelope on Custodian 4 mailbox to prove red Rejected slot alongside 3 Verified slots + Unlock animation + Merkle badges
      const ctr0Health = (await (await fetch('http://127.0.0.1:4021/health')).json()) as {
        x25519PublicKeyHex: string;
      };
      const cust4Health = (await (await fetch('http://127.0.0.1:4014/health')).json()) as {
        x25519PublicKeyHex: string;
      };
      await fetch(`http://127.0.0.1:4001/mailboxes/${ctr0Health.x25519PublicKeyHex}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          senderPubKeyHex: cust4Health.x25519PublicKeyHex,
          examId,
          centreIndex: 0,
          sectionIndex: 0,
          kind: 'custodian_to_centre',
          envelope: {
            ephemeralPublicKey: '00'.repeat(32),
            nonce: '00'.repeat(12),
            ciphertext: Buffer.from('forged-share-piece').toString('hex'),
            tag: '00'.repeat(16),
          },
          deliveryHash: '0x' + 'de'.repeat(32),
        }),
      });

      await centrePage.getByTestId('centre-assemble-btn').click();
      await expect(centrePage.getByTestId('shares-received-counter')).toContainText(
        '3 of 3 received',
        {
          timeout: 20_000,
        },
      );
      await expect(centrePage.getByTestId('centre-unlock-state')).toHaveAttribute(
        'data-unlocked',
        'true',
      );
      await expect(centrePage.getByTestId('centre-slot-1')).toHaveAttribute(
        'data-slot-status',
        'verified',
      );
      await expect(centrePage.getByTestId('centre-slot-4')).toHaveAttribute(
        'data-slot-status',
        'rejected',
      );
      await expect(centrePage.getByTestId('merkle-verification-badges')).toContainText(
        'Variant Merkle: VERIFIED',
      );

      // Axe accessibility check on Centre Vault (after Unlock animation settles)
      await centrePage.waitForTimeout(500);
      const axeCentre = await new AxeBuilder({ page: centrePage })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      expect(axeCentre.violations).toEqual([]);

      await centrePage.screenshot({
        path: path.join(screenshotsDir, 'centre-vault-1440.png'),
        fullPage: false,
      });
      await centrePage.setViewportSize({ width: 390, height: 844 });
      await centrePage.screenshot({
        path: path.join(screenshotsDir, 'centre-vault-mobile.png'),
        fullPage: false,
      });

      // 7. MISSION CONTROL & CLI ACTION REFRESH PROOF
      await boardPage.goto('/');
      await expect(boardPage.locator('#exam-selector')).toContainText(
        `Exam #${examId} · Released`,
        { timeout: 15_000 },
      );
      await expect(boardPage.locator('main')).toContainText(`Exam #${examId} · Released`);
      await expect(boardPage.getByTestId('centre-health-0')).toContainText('ONLINE');

      await boardPage.screenshot({
        path: path.join(screenshotsDir, 'mission-control-1440.png'),
        fullPage: false,
      });
      await boardPage.setViewportSize({ width: 390, height: 844 });
      await boardPage.screenshot({
        path: path.join(screenshotsDir, 'mission-control-mobile.png'),
        fullPage: false,
      });
      await boardPage.setViewportSize({ width: 1440, height: 900 });

      // Simulate external CLI action (advance chain time past startTime & invoke board startExam outside UI, then reload UI)
      await fetch('http://127.0.0.1:8545', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 9001,
          method: 'evm_increaseTime',
          params: [900],
        }),
      });
      await fetch('http://127.0.0.1:8545', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9002, method: 'evm_mine', params: [] }),
      });
      const cliStartRes = await fetch(`http://127.0.0.1:4002/exams/${examId}/start`, {
        method: 'POST',
      });
      expect(cliStartRes.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 900));
      await boardPage.reload();
      await expect(boardPage.locator('#exam-selector')).toContainText(`Exam #${examId} · Running`, {
        timeout: 15_000,
      });
      await expect(boardPage.locator('main')).toContainText(`Exam #${examId} · Running`);

      // 8. SAVE ALL REAL TX HASHES FROM INDEXED CHAIN EVENTS TO docs/phase4-tx-hashes.json
      const evRes = await fetch('http://127.0.0.1:4000/events?limit=200');
      const evData = (await evRes.json()) as { events: Array<{ txHash: string }> };
      const uniqueTxHashes = Array.from(new Set(evData.events.map((e) => e.txHash)));
      expect(uniqueTxHashes.length).toBeGreaterThanOrEqual(10);
      fs.writeFileSync(
        path.join(repoRoot, 'test-output', 'phase4-tx-hashes.json'),
        JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            examId,
            count: uniqueTxHashes.length,
            txHashes: uniqueTxHashes,
          },
          null,
          2,
        ),
        'utf8',
      );

      // 9. STOP CHAIN -> EXPECT REAL UI ERRORS (Disconnected ChainBadge + RPC error alert)
      await stopDevAll();
      await expect(boardPage.getByTestId('chain-badge')).toHaveAttribute(
        'data-connected',
        'false',
        { timeout: 15_000 },
      );
      await expect(boardPage.getByTestId('rpc-error-banner')).toBeVisible({ timeout: 15_000 });
    } finally {
      await Promise.allSettled([
        boardCtx.close(),
        cust1Ctx.close(),
        cust2Ctx.close(),
        cust3Ctx.close(),
        centreCtx.close(),
      ]);
    }
  });
});
