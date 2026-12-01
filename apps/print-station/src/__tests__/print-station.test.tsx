import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../App.js';
import { generateSeatExamPdf } from '../lib/pdf.js';

vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));

describe('apps/print-station', () => {
  it('generates distinct per-seat PDFs with pdf-lib and distinct layout/SHA-256 hashes', async () => {
    const sections = [
      {
        sectionIndex: 0,
        section: {
          id: 'sec-1',
          title: 'Mathematics',
          questions: [
            {
              id: 'Q1',
              stem: 'Compute 2 + 2.',
              options: [
                { id: 'A', text: '4' },
                { id: 'B', text: '5' },
              ],
              marks: 1,
            },
          ],
        },
      },
    ];

    const pdf1 = await generateSeatExamPdf({
      examId: '202601',
      centreIndex: 0,
      seatId: 'SEAT-001',
      candidateName: 'Alice',
      seatCodewordHex: '1'.repeat(160),
      copyNumber: 1,
      sections,
    });
    const pdf2 = await generateSeatExamPdf({
      examId: '202601',
      centreIndex: 0,
      seatId: 'SEAT-002',
      candidateName: 'Bob',
      seatCodewordHex: '0'.repeat(160),
      copyNumber: 1,
      sections,
    });

    expect(pdf1.pdfBytes.byteLength).toBeGreaterThan(500);
    expect(pdf1.pdfHashHex).not.toBe(pdf2.pdfHashHex);
    expect(pdf1.layoutMarkSummary).not.toBe(pdf2.layoutMarkSummary);
  });

  it('renders offline print station UI and honest residual risk disclosure', () => {
    render(<App />);
    expect(screen.getByText('PaperGuard Offline Print Station')).toBeInTheDocument();
    expect(screen.getByText(/can still photograph a physical printout/i)).toBeInTheDocument();
  });
});
