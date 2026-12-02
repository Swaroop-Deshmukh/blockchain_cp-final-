import { JsonRpcProvider, NonceManager, Wallet } from 'ethers';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { z } from 'zod';
import {
  connectProtocol,
  decodeContractError,
  type ProtocolAddresses,
} from '@paperguard/contracts-sdk';
import {
  StandardMerkleTree,
  hashStandardLeaf,
  hexToBytes,
  sha256,
  to0xHex,
  utf8ToBytes,
  zeroise,
  type Hex32,
} from '@paperguard/crypto';
import {
  traceLeak,
  withDecryptedTracingReference,
  type EncryptedTracingReference,
  type SeatCodewordEntry,
} from '@paperguard/watermark';
import {
  ForensicsStorage,
  type ForensicMerkleProofCheck,
  type ForensicTraceReport,
} from './storage.js';
import { createForensicsV2 } from './v2.js';

export * from './storage.js';

const TraceRequestSchema = z.object({
  examId: z.string().regex(/^\d+$/),
  leakedText: z.string().optional(),
  leakedPdfBase64: z.string().optional(),
  accusedSeatId: z.string().optional(),
  mimeType: z.string().optional(),
});

export function buildCodewordMerkleTreeFromTable(
  examId: string,
  table: readonly SeatCodewordEntry[],
): { tree: StandardMerkleTree; leaves: Array<{ entry: SeatCodewordEntry; leafHash: Hex32 }> } {
  const encoded = table.map((entry) =>
    utf8ToBytes(
      JSON.stringify({
        examId,
        centreId: entry.centreId,
        seatId: entry.seatId,
        codewordDigest: entry.codewordDigest,
      }),
    ),
  );
  const tree = StandardMerkleTree.fromEncodedLeaves(encoded);
  const leaves = table.map((entry, idx) => ({
    entry,
    leafHash: tree.getLeafHash(idx),
  }));
  return { tree, leaves };
}

export function verifyCodewordClaimLocally(options: {
  examId: string;
  centreId: string;
  seatId: string;
  codewordDigest: string;
  proof: readonly Hex32[];
  expectedRoot: Hex32;
}): { leafHash: Hex32; verified: boolean } {
  const leafHash = hashStandardLeaf(
    utf8ToBytes(
      JSON.stringify({
        examId: options.examId,
        centreId: options.centreId,
        seatId: options.seatId,
        codewordDigest: options.codewordDigest,
      }),
    ),
  );
  return {
    leafHash,
    verified: StandardMerkleTree.verify(options.expectedRoot, leafHash, options.proof),
  };
}

export async function extractTextFromPdfBytes(pdfBytes: Uint8Array): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const doc = await loadingTask.promise;
  const pageTexts: string[] = [];

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    let currentY: number | null = null;
    let currentLine = '';
    const lines: string[] = [];

    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = Math.round(item.transform[5] ?? 0);
      if (currentY !== null && Math.abs(y - currentY) > 2) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = item.str;
      } else {
        currentLine += (currentLine && item.str ? ' ' : '') + item.str;
      }
      currentY = y;
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    pageTexts.push(lines.join('\n'));
  }

  return pageTexts.join('\n');
}

export async function buildForensicReportPdf(report: ForensicTraceReport): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);

  const page = pdf.addPage([595, 842]);
  let y = 795;

  page.drawText(`PAPERGUARD FORENSIC TRACE REPORT — EXAM #${report.examId}`, {
    x: 44,
    y,
    size: 14,
    font: fontBold,
    color: rgb(0.08, 0.28, 0.2),
  });
  y -= 20;
  page.drawText(`Report ID: ${report.reportId} | Generated: ${report.createdAt}`, {
    x: 44,
    y,
    size: 9.5,
    font: fontRegular,
  });
  y -= 16;
  page.drawText(
    `Input: ${report.inputKind.toUpperCase()} (${report.inputChars} chars) | Matched Questions: ${report.trace.matchedQuestionsCount} | Tardos Bits Observed: ${report.trace.observedTardosBitsCount}`,
    { x: 44, y, size: 9.5, font: fontRegular },
  );
  y -= 16;
  page.drawText(`Tracing Reference Hash: ${report.tracingReferenceHash}`, {
    x: 44,
    y,
    size: 8.5,
    font: fontRegular,
  });
  y -= 24;

  page.drawText('RANKED SUSPECTS (UNCALIBRATED MULTI-LAYER SCORE — NOT PROBABILITY)', {
    x: 44,
    y,
    size: 10.5,
    font: fontBold,
  });
  y -= 18;

  for (let i = 0; i < Math.min(8, report.trace.rankedSuspects.length); i++) {
    const s = report.trace.rankedSuspects[i]!;
    page.drawText(
      `#${i + 1} ${s.centreId} (idx ${s.centreIndex}) | SCORE: ${s.score.toFixed(3)} | Flagged: ${s.flagged ? 'YES' : 'NO'} | ZW=${s.layers.zeroWidthMatchedBits}/${s.layers.zeroWidthTotalBits} | Opt=${s.layers.optionOrderMatches}/${s.layers.optionOrderTotal} | TardosZ=${s.layers.tardosNormalizedScore.toFixed(2)}`,
      { x: 44, y, size: 8.5, font: i === 0 ? fontBold : fontRegular },
    );
    y -= 15;
  }

  y -= 14;
  page.drawText('ON-CHAIN CODEWORD MERKLE PROOF VERIFICATION', {
    x: 44,
    y,
    size: 10.5,
    font: fontBold,
  });
  y -= 16;

  if (report.merkleVerification) {
    const mv = report.merkleVerification;
    page.drawText(
      `Accused: ${mv.accusedCentreId} / ${mv.accusedSeatId} | Local Root Match: ${mv.localTreeMatchesOnChainRoot} | On-Chain MerkleVerifier: ${mv.onChainMerkleVerified ? 'VERIFIED' : 'FAILED'}`,
      { x: 44, y, size: 9, font: fontBold },
    );
    y -= 14;
    page.drawText(`Codeword Leaf Hash: ${mv.leafHash}`, { x: 44, y, size: 8, font: fontRegular });
    y -= 13;
    page.drawText(`On-Chain Root: ${mv.onChainCodewordRoot}`, {
      x: 44,
      y,
      size: 8,
      font: fontRegular,
    });
  } else {
    page.drawText('No Merkle seat table available for accused verification.', {
      x: 44,
      y,
      size: 9,
      font: fontRegular,
    });
  }

  return pdf.save();
}

export interface ForensicsServiceConfig {
  dataDir: string;
  rpcUrl: string;
  boardUrl: string;
  addresses: ProtocolAddresses;
  auditorPrivateKeyHex?: `0x${string}`;
  /** v2 leak-bounty tracing: enabled when both are set and v2 contracts are deployed. */
  relayUrl?: string;
  evidencePassphrase?: string;
}

export async function createForensicsService(config: ForensicsServiceConfig): Promise<{
  app: FastifyInstance;
  storage: ForensicsStorage;
  runTrace: (raw: z.infer<typeof TraceRequestSchema>) => Promise<ForensicTraceReport>;
  v2: Awaited<ReturnType<typeof createForensicsV2>> | null;
}> {
  const storage = new ForensicsStorage(config.dataDir);
  const provider = new JsonRpcProvider(config.rpcUrl, undefined, { cacheTimeout: -1 });

  const runTrace = async (
    raw: z.infer<typeof TraceRequestSchema>,
  ): Promise<ForensicTraceReport> => {
    const input = TraceRequestSchema.parse(raw);

    if (input.mimeType?.startsWith('image/')) {
      throw new Error(
        'Image OCR is not supported in this environment; upload leaked plain text (.txt) or a selectable-text PDF (.pdf).',
      );
    }

    let extractedText = input.leakedText ?? '';
    let inputKind: 'text' | 'pdf' = 'text';
    if (input.leakedPdfBase64) {
      inputKind = 'pdf';
      const pdfBytes = new Uint8Array(Buffer.from(input.leakedPdfBase64, 'base64'));
      extractedText = await extractTextFromPdfBytes(pdfBytes);
    }

    if (!extractedText.trim()) {
      throw new Error('No extractable text found in leaked payload.');
    }

    const protocol = connectProtocol(provider, config.addresses);
    const examIdBig = BigInt(input.examId);
    const exam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
      state: bigint;
      endTime: bigint;
      codewordMerkleRoot: Hex32;
      tracingReferenceHash: Hex32;
    };

    const stateNum = Number(exam.state);
    if (stateNum !== 5 && stateNum !== 7) {
      throw new Error(
        `Exam #${input.examId} is not Closed/Audited (state=${stateNum}); post-exam tracing reference cannot be released during active exam.`,
      );
    }

    const releaseRes = await fetch(
      `${config.boardUrl}/exams/${encodeURIComponent(input.examId)}/release-tracing`,
      { method: 'POST' },
    );
    const releaseJson = (await releaseRes.json()) as {
      encryptedReference?: EncryptedTracingReference;
      tracingKeyHex?: string;
      tracingReferenceHash?: Hex32;
      publishTxHash?: string;
      error?: string;
    };
    if (!releaseRes.ok || !releaseJson.encryptedReference || !releaseJson.tracingKeyHex) {
      throw new Error(releaseJson.error ?? `Failed to release tracing reference from board-node`);
    }

    const computedEncHash = to0xHex(
      sha256(utf8ToBytes(JSON.stringify(releaseJson.encryptedReference))),
    );
    const refreshedExam = (await protocol.examRegistry.getFunction('getExam')(examIdBig)) as {
      tracingReferenceHash: Hex32;
      codewordMerkleRoot: Hex32;
    };
    if (
      refreshedExam.tracingReferenceHash !== '0x' + '00'.repeat(32) &&
      refreshedExam.tracingReferenceHash.toLowerCase() !== computedEncHash.toLowerCase()
    ) {
      throw new Error('Encrypted tracing reference SHA-256 does not match on-chain commitment');
    }

    const keyBytes = hexToBytes(releaseJson.tracingKeyHex);
    try {
      const { trace, merkleVerification } = await withDecryptedTracingReference(
        releaseJson.encryptedReference,
        keyBytes,
        async (ref) => {
          const traceRes = traceLeak(extractedText, ref);
          const topSuspect = traceRes.rankedSuspects[0];
          let merkleCheck: ForensicMerkleProofCheck | null = null;

          if (topSuspect && ref.seatCodewordTable && ref.seatCodewordTable.length > 0) {
            const { tree, leaves } = buildCodewordMerkleTreeFromTable(
              input.examId,
              ref.seatCodewordTable,
            );
            const targetIdx = leaves.findIndex(
              (l) =>
                l.entry.centreId === topSuspect.centreId &&
                (!input.accusedSeatId || l.entry.seatId === input.accusedSeatId),
            );
            const resolvedIdx = targetIdx >= 0 ? targetIdx : 0;
            const target = leaves[resolvedIdx]!;
            const proof = tree.getProof(resolvedIdx);
            const localOk =
              tree.root.toLowerCase() === refreshedExam.codewordMerkleRoot.toLowerCase();
            const onChainOk = (await protocol.merkleVerifier.getFunction('verifyLeaf')(
              proof,
              refreshedExam.codewordMerkleRoot,
              target.leafHash,
            )) as boolean;

            merkleCheck = {
              accusedCentreId: target.entry.centreId,
              accusedSeatId: target.entry.seatId,
              codewordDigest: target.entry.codewordDigest,
              leafHash: target.leafHash,
              proof,
              onChainCodewordRoot: refreshedExam.codewordMerkleRoot,
              localTreeMatchesOnChainRoot: localOk,
              onChainMerkleVerified: onChainOk,
            };
          }

          return { trace: traceRes, merkleVerification: merkleCheck };
        },
      );

      const report: ForensicTraceReport = {
        reportId: `trace-${input.examId}-${Date.now()}`,
        examId: input.examId,
        createdAt: new Date().toISOString(),
        inputKind,
        inputChars: extractedText.length,
        tracingReferenceHash: releaseJson.tracingReferenceHash ?? computedEncHash,
        publishTxHash: releaseJson.publishTxHash,
        trace,
        merkleVerification,
      };
      storage.saveReport(report);
      return report;
    } finally {
      zeroise(keyBytes);
    }
  };

  const app = Fastify({ logger: false, bodyLimit: 12 * 1024 * 1024 });
  await app.register(cors, { origin: true });

  app.get('/health', async () => ({
    ok: true,
    service: 'forensics',
    version: '0.1.0',
    ocrSupported: false,
  }));

  app.get('/forensics/reports', async () => ({
    reports: storage.listReports(),
  }));

  app.post('/forensics/trace', async (req, reply) => {
    try {
      return await runTrace(req.body as z.infer<typeof TraceRequestSchema>);
    } catch (err) {
      const msg = decodeContractError(err);
      const code = msg.includes('Closed/Audited') ? 403 : 400;
      return reply.code(code).send({ error: msg });
    }
  });

  app.post('/forensics/report-pdf', async (req, reply) => {
    const body = (req.body ?? {}) as { reportId?: string; report?: ForensicTraceReport };
    const report = body.report ?? (body.reportId ? storage.loadReport(body.reportId) : null);
    if (!report) {
      return reply.code(404).send({ error: 'Trace report not found' });
    }
    const pdfBytes = await buildForensicReportPdf(report);
    reply.header('Content-Type', 'application/pdf');
    reply.header(
      'Content-Disposition',
      `attachment; filename="forensic-report-${report.examId}.pdf"`,
    );
    return reply.send(Buffer.from(pdfBytes));
  });

  app.post('/forensics/verify-claim', async (req, reply) => {
    const schema = z.object({
      examId: z.string().regex(/^\d+$/),
      centreId: z.string().min(1),
      seatId: z.string().min(1),
      codewordDigest: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
      proof: z.array(z.string().regex(/^0x[0-9a-fA-F]{64}$/)),
    });
    try {
      const body = schema.parse(req.body);
      const protocol = connectProtocol(provider, config.addresses);
      const exam = (await protocol.examRegistry.getFunction('getExam')(BigInt(body.examId))) as {
        codewordMerkleRoot: Hex32;
      };
      const local = verifyCodewordClaimLocally({
        examId: body.examId,
        centreId: body.centreId,
        seatId: body.seatId,
        codewordDigest: body.codewordDigest,
        proof: body.proof as Hex32[],
        expectedRoot: exam.codewordMerkleRoot,
      });
      const onChainVerified = (await protocol.merkleVerifier.getFunction('verifyLeaf')(
        body.proof,
        exam.codewordMerkleRoot,
        local.leafHash,
      )) as boolean;
      return {
        ...local,
        onChainCodewordRoot: exam.codewordMerkleRoot,
        onChainVerified,
      };
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  app.post('/forensics/exams/:examId/mark-audited', async (req, reply) => {
    const { examId } = req.params as { examId: string };
    if (!config.auditorPrivateKeyHex) {
      return reply.code(400).send({ error: 'Auditor key not configured on forensics node' });
    }
    try {
      const wallet = new NonceManager(new Wallet(config.auditorPrivateKeyHex, provider));
      const protocol = connectProtocol(wallet, config.addresses);
      const tx = await protocol.examRegistry.getFunction('markAudited')(BigInt(examId));
      await tx.wait();
      return { examId, txHash: tx.hash, state: 'Audited' };
    } catch (err) {
      return reply.code(400).send({ error: decodeContractError(err) });
    }
  });

  let v2: Awaited<ReturnType<typeof createForensicsV2>> | null = null;
  if (config.relayUrl && config.evidencePassphrase && config.addresses.leakBounty) {
    v2 = await createForensicsV2({
      dataDir: config.dataDir,
      relayUrl: config.relayUrl,
      boardUrl: config.boardUrl,
      evidencePassphrase: config.evidencePassphrase,
      addresses: config.addresses,
      provider,
      submitterPrivateKeyHex: config.auditorPrivateKeyHex,
      extractPdfText: extractTextFromPdfBytes,
    });
    v2.registerRoutes(app);
  }

  return { app, storage, runTrace, v2 };
}
