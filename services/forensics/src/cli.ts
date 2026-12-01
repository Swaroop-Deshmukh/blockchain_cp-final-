#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

const examId = readArg('--exam');
const inputPath = readArg('--input');
const outJson = readArg('--out-json');
const outPdf = readArg('--out-pdf');
const seat = readArg('--seat');
const forensicsUrl =
  readArg('--forensics-url') ?? process.env.FORENSICS_URL ?? 'http://127.0.0.1:4003';

if (!examId || !inputPath) {
  console.error(
    'Usage: trace-report --exam <examId> --input <leak.txt|leak.pdf> [--seat SEAT-001] [--out-json out.json] [--out-pdf out.pdf]',
  );
  process.exit(1);
}

const absInput = path.resolve(inputPath);
const ext = path.extname(absInput).toLowerCase();
if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
  console.error('Image OCR is not supported; supply a .txt leak transcript or a text-based .pdf');
  process.exit(2);
}

const payload: Record<string, unknown> = { examId, accusedSeatId: seat };
if (ext === '.pdf') {
  payload.leakedPdfBase64 = fs.readFileSync(absInput).toString('base64');
} else {
  payload.leakedText = fs.readFileSync(absInput, 'utf8');
}

const traceRes = await fetch(`${forensicsUrl}/forensics/trace`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
if (!traceRes.ok) {
  console.error(`trace-report failed (${traceRes.status}): ${await traceRes.text()}`);
  process.exit(1);
}
const report = await traceRes.json();

if (outJson) {
  const dest = path.resolve(outJson);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(report, null, 2), 'utf8');
  console.log(`[trace-report] Wrote JSON report -> ${dest}`);
}

if (outPdf) {
  const pdfRes = await fetch(`${forensicsUrl}/forensics/report-pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ report }),
  });
  if (!pdfRes.ok) {
    console.error(`trace-report PDF failed (${pdfRes.status}): ${await pdfRes.text()}`);
    process.exit(1);
  }
  const dest = path.resolve(outPdf);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await pdfRes.arrayBuffer()));
  console.log(`[trace-report] Wrote PDF report -> ${dest}`);
}

const top = report.trace?.rankedSuspects?.[0];
console.log(
  JSON.stringify({
    examId: report.examId,
    reportId: report.reportId,
    topSuspect: top?.centreId ?? null,
    score: top?.score ?? null,
    onChainMerkleVerified: report.merkleVerification?.onChainMerkleVerified ?? false,
  }),
);
