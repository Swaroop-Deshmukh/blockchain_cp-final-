import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { sha256, to0xHex } from '@paperguard/crypto';

export interface PrintableSection {
  sectionIndex: number;
  section: {
    id: string;
    title: string;
    questions: Array<{
      id: string;
      stem: string;
      options: Array<{ id: string; text: string }>;
      marks: number;
    }>;
  };
}

function stripUnsupportedPdfChars(input: string): string {
  return input.replace(/\u200B|\u200C|\u200D|\uFEFF/g, '').replace(/[^\x20-\x7E\n]/g, ' ');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return to0xHex(sha256(bytes));
}

export async function generateSeatExamPdf(options: {
  examId: string;
  centreIndex: number;
  seatId: string;
  candidateName: string;
  seatCodewordHex: string;
  copyNumber: number;
  sections: PrintableSection[];
}): Promise<{ pdfBytes: Uint8Array; pdfHashHex: string; layoutMarkSummary: string }> {
  const pdf = await PDFDocument.create();
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);

  const cw = options.seatCodewordHex || '01010101';
  const bit = (idx: number) => (cw[idx % cw.length] === '1' ? 1 : 0);

  // Per-seat layout & micro-spacing marks derived deterministically from seat codeword bits
  const leftMargin = 46 + (bit(0) * 2 + bit(1)) * 1.3;
  const stemSpacingBase = 16 + bit(2) * 1.1;
  const optSpacingBase = 13 + bit(3) * 0.9;
  const layoutMarkSummary = `margin=${leftMargin.toFixed(1)}pt, stemGap=${stemSpacingBase.toFixed(1)}pt, optGap=${optSpacingBase.toFixed(1)}pt`;

  pdf.setTitle(`PaperGuard Exam #${options.examId} - Seat ${options.seatId}`);
  pdf.setSubject(
    `Centre ${options.centreIndex + 1} Seat ${options.seatId} Copy #${options.copyNumber}`,
  );
  pdf.setKeywords([
    `exam:${options.examId}`,
    `centre:${options.centreIndex}`,
    `seat:${options.seatId}`,
    `mark:${cw.slice(0, 16)}`,
  ]);

  let page = pdf.addPage([595, 842]);
  let y = 790;

  const drawFaintSeatWatermark = (targetPage: typeof page) => {
    targetPage.drawText(
      `${options.seatId}  C${options.centreIndex + 1}  COPY#${options.copyNumber}`,
      {
        x: 110,
        y: 360,
        size: 28,
        font: fontBold,
        color: rgb(0.75, 0.75, 0.75),
        opacity: 0.14,
        rotate: degrees(-28),
      },
    );
    targetPage.drawText(
      `Exam #${options.examId} | Centre ${options.centreIndex + 1} | Seat ${options.seatId} | Copy #${options.copyNumber} | CW:${cw.slice(0, 12)}`,
      {
        x: leftMargin,
        y: 26,
        size: 8,
        font: fontRegular,
        color: rgb(0.45, 0.45, 0.45),
      },
    );
  };

  drawFaintSeatWatermark(page);

  page.drawText(`PAPERGUARD EXAM BOOKLET — EXAM #${options.examId}`, {
    x: leftMargin,
    y,
    size: 14,
    font: fontBold,
    color: rgb(0.08, 0.28, 0.2),
  });
  y -= 18;
  page.drawText(
    stripUnsupportedPdfChars(
      `Centre ${options.centreIndex + 1} | Seat: ${options.seatId} | Candidate: ${options.candidateName} | Copy #${options.copyNumber}`,
    ),
    { x: leftMargin, y, size: 10, font: fontBold },
  );
  y -= 24;

  let qGlobal = 1;
  for (const pkg of options.sections) {
    if (y < 120) {
      page = pdf.addPage([595, 842]);
      drawFaintSeatWatermark(page);
      y = 790;
    }
    page.drawText(stripUnsupportedPdfChars(pkg.section.title), {
      x: leftMargin,
      y,
      size: 12,
      font: fontBold,
    });
    y -= 18;

    for (let qi = 0; qi < pkg.section.questions.length; qi++) {
      const q = pkg.section.questions[qi]!;
      if (y < 110) {
        page = pdf.addPage([595, 842]);
        drawFaintSeatWatermark(page);
        y = 790;
      }
      const stemText = stripUnsupportedPdfChars(`Q${qGlobal}. ${q.stem} (${q.marks}m)`);
      page.drawText(stemText.slice(0, 92), {
        x: leftMargin,
        y,
        size: 10,
        font: fontBold,
      });
      y -= stemSpacingBase + bit(10 + qGlobal) * 0.7;

      const optLabels = ['A', 'B', 'C', 'D', 'E', 'F'];
      for (let oi = 0; oi < q.options.length; oi++) {
        const opt = q.options[oi]!;
        const label = optLabels[oi] ?? String(oi + 1);
        page.drawText(stripUnsupportedPdfChars(`  (${label}) ${opt.text}`).slice(0, 88), {
          x: leftMargin + 10 + bit(20 + qi + oi) * 1.2,
          y,
          size: 9.5,
          font: fontRegular,
        });
        y -= optSpacingBase + bit(30 + oi) * 0.5;
      }
      y -= 8;
      qGlobal++;
    }
  }

  const pdfBytes = await pdf.save();
  const pdfHashHex = await sha256Hex(pdfBytes);
  return { pdfBytes, pdfHashHex, layoutMarkSummary };
}
