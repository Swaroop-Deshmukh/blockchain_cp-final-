import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { sha256, to0xHex, utf8ToBytes } from '@paperguard/crypto';
import { generateExamVariants, type ExamPaper } from '@paperguard/watermark';
import {
  buildCodewordMerkleTreeFromTable,
  buildForensicReportPdf,
  extractTextFromPdfBytes,
  verifyCodewordClaimLocally,
} from '../index.js';

const TEST_PAPER: ExamPaper = {
  examId: '5001',
  title: 'Forensics Framing & PDF Test',
  version: '1.0.0',
  synonymAllowlist: {
    compute: ['calculate', 'compute'],
  },
  sections: [
    {
      id: 's1',
      title: 'Section 1',
      questions: [
        {
          id: 'Q1',
          stem: 'Please {{syn:compute}} hash preimage of block {{tag}} (round 11).',
          options: [
            { id: 'A', text: 'Answer 99 {{ansTag}}' },
            { id: 'B', text: 'Distractor 77 {{altTag}}' },
          ],
          correctOptionId: 'A',
          contentCases: [
            {
              id: 'c0',
              substitutions: { tag: 'alpha', ansTag: 'canonical', altTag: 'decoy' },
              correctOptionId: 'A',
            },
            {
              id: 'c1',
              substitutions: { tag: 'beta', ansTag: 'verified', altTag: 'fallback' },
              correctOptionId: 'A',
            },
          ],
          marks: 2,
        },
      ],
    },
  ],
};

describe('services/forensics framing & PDF extraction', () => {
  it('verifies authentic codeword against Merkle root and REJECTS forged codeword or altered table (framing test)', async () => {
    const seed = new Uint8Array(32).fill(42);
    const { tracingReference } = generateExamVariants(TEST_PAPER, {
      masterSeed: seed,
      centreIds: ['CTR-NORTH-01', 'CTR-WEST-02', 'CTR-SOUTH-03'],
      seatsPerCentre: ['SEAT-001', 'SEAT-002'],
    });

    const table = tracingReference.seatCodewordTable!;
    expect(table.length).toBe(6);

    const { tree, leaves } = buildCodewordMerkleTreeFromTable('5001', table);
    const committedRoot = tree.root;
    const accused = leaves[0]!;
    const proof = tree.getProof(0);

    // 1. Authentic claim verifies cleanly
    const valid = verifyCodewordClaimLocally({
      examId: '5001',
      centreId: accused.entry.centreId,
      seatId: accused.entry.seatId,
      codewordDigest: accused.entry.codewordDigest,
      proof,
      expectedRoot: committedRoot,
    });
    expect(valid.verified).toBe(true);

    // 2. Framing attempt A: forged codeword digest fails verification
    const forgedCodeword = verifyCodewordClaimLocally({
      examId: '5001',
      centreId: accused.entry.centreId,
      seatId: accused.entry.seatId,
      codewordDigest: to0xHex(sha256(utf8ToBytes('forged-codeword-bits'))),
      proof,
      expectedRoot: committedRoot,
    });
    expect(forgedCodeword.verified).toBe(false);

    // 3. Framing attempt B: altered codeword table swaps SEAT-001 from CTR-NORTH-01 -> CTR-WEST-02
    const tamperedClaim = verifyCodewordClaimLocally({
      examId: '5001',
      centreId: 'CTR-WEST-02',
      seatId: accused.entry.seatId,
      codewordDigest: accused.entry.codewordDigest,
      proof,
      expectedRoot: committedRoot,
    });
    expect(tamperedClaim.verified).toBe(false);

    // 4. Changed table produces a different Merkle root than the pre-distribution committed root
    const alteredTable = table.map((e, i) =>
      i === 0 ? { ...e, codewordDigest: to0xHex(sha256(utf8ToBytes('tampered-table-row'))) } : e,
    );
    const alteredTree = buildCodewordMerkleTreeFromTable('5001', alteredTable);
    expect(alteredTree.tree.root).not.toBe(committedRoot);
  });

  it('extracts selectable text from PDF uploads and builds forensic report PDF bytes', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([595, 842]);
    page.drawText('Q1. Please calculate hash preimage of block 11.', {
      x: 50,
      y: 780,
      size: 12,
      font,
    });
    page.drawText('(A) Answer 99', { x: 50, y: 760, size: 11, font });
    const bytes = await pdf.save();

    const extracted = await extractTextFromPdfBytes(bytes);
    expect(extracted).toContain('Q1.');
    expect(extracted).toContain('Answer 99');

    const reportPdf = await buildForensicReportPdf({
      reportId: 'trace-5001-1',
      examId: '5001',
      createdAt: new Date().toISOString(),
      inputKind: 'pdf',
      inputChars: extracted.length,
      tracingReferenceHash: ('0x' + '11'.repeat(32)) as `0x${string}`,
      trace: {
        rankedSuspects: [],
        flaggedSuspects: [],
        matchedQuestionsCount: 1,
        extractedZeroWidthBlocks: 0,
        observedTardosBitsCount: 1,
        layersDetected: {
          zeroWidth: false,
          questionOrder: false,
          optionOrder: false,
          synonym: true,
          content: true,
        },
      },
      merkleVerification: null,
    });
    expect(reportPdf.byteLength).toBeGreaterThan(500);
  });
});
