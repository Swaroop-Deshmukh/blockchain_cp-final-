import * as React from 'react';
import { AbiCoder, Wallet, hexlify, keccak256, randomBytes } from 'ethers';
import { FileWarning, Gift, Receipt } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeHash,
} from '@paperguard/ui';
import {
  eciesEncrypt,
  hexToBytes,
  serializeEciesForRelay,
  sha256,
  to0xHex,
  utf8ToBytes,
} from '@paperguard/crypto';
import {
  bountyReport,
  bountySummary,
  claimReward,
  commitLeak,
  downloadJson,
  evidenceKey,
  revealLeak,
  uploadEvidence,
} from '../lib/v2.js';

/**
 * Public "Report a Leak" page. No wallet, no fees, no identity:
 *  - the browser creates a throw-away Report Key and a printable receipt;
 *  - the leaked file is encrypted in the browser to the auditors' evidence key;
 *  - only the commitment (a hash) is put on-chain, which timestamps WHEN the leak existed.
 * The reporter reveals their identity only when claiming a reward.
 */

const inputCls =
  'w-full rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 py-2 text-xs text-[var(--pg-text)]';

interface ReceiptData {
  reportId: string;
  examId: string;
  reportKey: string;
  reporterAddress: string;
  commitTx: string;
  revealTx: string;
  committedAt: number;
}

export function LeakReportPage() {
  const [examId, setExamId] = React.useState('');
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [step, setStep] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [receipt, setReceipt] = React.useState<ReceiptData | null>(null);
  const [claimKey, setClaimKey] = React.useState('');
  const [claimId, setClaimId] = React.useState('');
  const [payTo, setPayTo] = React.useState('');
  const [claimResult, setClaimResult] = React.useState<string | null>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.type.startsWith('image/')) {
      setError(
        'Photos cannot be traced yet (no OCR). Please type out or paste the leaked text, or upload a text PDF.',
      );
      return;
    }
    setText(await file.text());
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const reporter = Wallet.createRandom();
      const leakDigest = to0xHex(sha256(utf8ToBytes(text)));
      const salt = hexlify(randomBytes(32));
      const commitment = keccak256(
        AbiCoder.defaultAbiCoder().encode(
          ['uint256', 'bytes32', 'bytes32', 'address'],
          [BigInt(examId), leakDigest, salt, reporter.address],
        ),
      );
      setStep('Timestamping your report on-chain…');
      const committed = await commitLeak(examId, commitment);

      setStep('Encrypting the leaked text for the auditors…');
      const { evidencePublicKey } = await evidenceKey();
      const env = serializeEciesForRelay(
        eciesEncrypt(
          hexToBytes(evidencePublicKey),
          utf8ToBytes(JSON.stringify({ text })),
          utf8ToBytes(`paperguard:v2:leak-evidence:${examId}`),
        ),
      );
      const { evidenceHash } = await uploadEvidence(examId, env);

      setStep('Revealing the report to the auditors…');
      const summary = await bountySummary();
      const domain = {
        name: 'PaperGuardLeakBounty',
        version: '1',
        chainId: summary.chainId,
        verifyingContract: summary.leakBounty,
      };
      const signature = await reporter.signTypedData(
        domain,
        {
          Reveal: [
            { name: 'reportId', type: 'uint256' },
            { name: 'leakDigest', type: 'bytes32' },
            { name: 'evidenceHash', type: 'bytes32' },
          ],
        },
        { reportId: BigInt(committed.reportId), leakDigest, evidenceHash },
      );
      const revealed = await revealLeak({
        reportId: committed.reportId,
        leakDigest,
        salt,
        reporter: reporter.address,
        evidenceHash,
        signature,
      });
      const r: ReceiptData = {
        reportId: committed.reportId,
        examId,
        reportKey: reporter.privateKey,
        reporterAddress: reporter.address,
        commitTx: committed.txHash,
        revealTx: revealed.txHash,
        committedAt: committed.committedAt,
      };
      setReceipt(r);
      setText('');
      setStep(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStep(null);
    } finally {
      setBusy(false);
    }
  };

  const claim = async () => {
    setError(null);
    setClaimResult(null);
    try {
      const wallet = new Wallet(claimKey.trim());
      const [summary, report] = await Promise.all([bountySummary(), bountyReport(claimId.trim())]);
      if (report.reporter.toLowerCase() !== wallet.address.toLowerCase())
        throw new Error('This Report Key does not belong to that report');
      const domain = {
        name: 'PaperGuardLeakBounty',
        version: '1',
        chainId: summary.chainId,
        verifyingContract: summary.leakBounty,
      };
      const signature = await wallet.signTypedData(
        domain,
        {
          Claim: [
            { name: 'reportId', type: 'uint256' },
            { name: 'payTo', type: 'address' },
          ],
        },
        { reportId: BigInt(claimId.trim()), payTo: payTo.trim() },
      );
      const res = await claimReward({ reportId: claimId.trim(), payTo: payTo.trim(), signature });
      setClaimResult(res.txHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--pg-text)]">
            Report a Leaked Paper
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-[var(--pg-muted)]">
            Free and anonymous. Your report is timestamped on the blockchain, which proves when the
            leak existed. If auditors trace it, the responsible centre loses its security deposit
            and you receive a reward. Keep your receipt — it is the only way to claim.
          </p>
        </div>
        <Badge tone="emerald">No wallet needed</Badge>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-[var(--pg-border)] p-3 text-xs text-[var(--pg-red-text)]"
        >
          {error}
        </div>
      )}

      {!receipt ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <FileWarning className="h-4 w-4" /> What did you find?
            </CardTitle>
            <CardDescription>
              Paste the leaked text exactly as you received it (forwarded message, document text),
              or upload a .txt / text PDF. The text is encrypted in your browser; only auditors can
              read it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-w-xs">
              <label htmlFor="leak-exam" className="mb-1 block text-[11px] text-[var(--pg-muted)]">
                Exam ID
              </label>
              <input
                id="leak-exam"
                className={`${inputCls} pg-mono`}
                value={examId}
                onChange={(e) => setExamId(e.target.value.trim())}
              />
            </div>
            <textarea
              aria-label="Leaked text"
              rows={10}
              className={`${inputCls} pg-mono`}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <input
              aria-label="Upload leaked file"
              type="file"
              accept=".txt,.pdf,text/plain,application/pdf"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="text-xs text-[var(--pg-muted)]"
            />
            <div className="flex items-center gap-3">
              <Button
                variant="primary"
                loading={busy}
                disabled={!/^\d+$/.test(examId) || text.trim().length < 20}
                onClick={() => void submit()}
              >
                Submit report
              </Button>
              {step && <span className="text-xs text-[var(--pg-muted)]">{step}</span>}
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card elevated>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Receipt className="h-4 w-4" /> Report receipt #{receipt.reportId}
            </CardTitle>
            <CardDescription>
              Save this now. Anyone holding the Report Key can claim the reward, and it cannot be
              recovered.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <CodeHash label="Report Key (secret)" value={receipt.reportKey} truncate={false} />
            <CodeHash label="Reporter address" value={receipt.reporterAddress} />
            <CodeHash label="Timestamp tx" value={receipt.commitTx} />
            <CodeHash label="Reveal tx" value={receipt.revealTx} />
            <div className="text-xs text-[var(--pg-muted)]">
              Committed at chain time {new Date(receipt.committedAt * 1000).toISOString()}
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() =>
                  downloadJson(`paperguard-report-${receipt.reportId}-receipt.json`, receipt)
                }
              >
                Download receipt
              </Button>
              <Button variant="outline" onClick={() => setReceipt(null)}>
                Report another
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Gift className="h-4 w-4" /> Claim a reward
          </CardTitle>
          <CardDescription>
            After your report is finalized, sign with your Report Key and choose where the reward is
            paid. (In a real deployment the Board pays in INR after an identity check at this step
            only.)
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-2 md:grid-cols-4">
          <input
            aria-label="Report number"
            placeholder="Report #"
            className={`${inputCls} pg-mono`}
            value={claimId}
            onChange={(e) => setClaimId(e.target.value)}
          />
          <input
            aria-label="Report Key"
            placeholder="Report Key"
            type="password"
            className={`${inputCls} pg-mono`}
            value={claimKey}
            onChange={(e) => setClaimKey(e.target.value)}
          />
          <input
            aria-label="Pay to address"
            placeholder="Pay to address"
            className={`${inputCls} pg-mono`}
            value={payTo}
            onChange={(e) => setPayTo(e.target.value)}
          />
          <Button
            variant="primary"
            disabled={!claimId || !claimKey || !payTo}
            onClick={() => void claim()}
          >
            Claim
          </Button>
          {claimResult && (
            <div className="md:col-span-4">
              <CodeHash label="Reward paid" value={claimResult} />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
