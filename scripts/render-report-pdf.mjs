import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const docsDir = path.join(repoRoot, 'docs');
const requireRoot = createRequire(import.meta.url);
const { chromium } = requireRoot('@playwright/test');

function mdToHtml(md) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = md.split(/\r?\n/);
  const out = [];
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (
      line.trim().startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|/.test(lines[i + 1].trim())
    ) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      const headers = line
        .trim()
        .slice(1, -1)
        .split('|')
        .map((c) => esc(c.trim()));
      out.push(
        '<table><thead><tr>' +
          headers.map((h) => `<th>${h}</th>`).join('') +
          '</tr></thead><tbody>',
      );
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cols = lines[i]
          .trim()
          .slice(1, -1)
          .split('|')
          .map((c) => {
            let s = esc(c.trim());
            return s
              .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
              .replace(/`([^`]+)`/g, '<code>$1</code>');
          });
        out.push('<tr>' + cols.map((c) => `<td>${c}</td>`).join('') + '</tr>');
        i++;
      }
      out.push('</tbody></table>');
      i--;
      continue;
    }
    if (!line.trim()) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      continue;
    }
    const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
    if (imgMatch) {
      const imgPath = path.resolve(docsDir, imgMatch[2]);
      if (fs.existsSync(imgPath)) {
        const b64 = fs.readFileSync(imgPath).toString('base64');
        out.push(
          `<figure><img src="data:image/png;base64,${b64}" alt="${esc(imgMatch[1])}"/><figcaption>${esc(imgMatch[1])}</figcaption></figure>`,
        );
      }
      continue;
    }
    if (line.startsWith('# ')) {
      out.push(`<h1>${esc(line.slice(2))}</h1>`);
      continue;
    }
    if (line.startsWith('## ')) {
      out.push(`<h2>${esc(line.slice(3))}</h2>`);
      continue;
    }
    if (line === '---') {
      out.push('<hr/>');
      continue;
    }
    if (/^[-*\d]+\.?\s/.test(line.trim())) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      let body = esc(line.trim().replace(/^([-*]|\d+\.)\s+/, ''));
      body = body
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');
      out.push(`<li>${body}</li>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    let body = esc(line)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    out.push(`<p>${body}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

const reportMd = fs.readFileSync(path.join(docsDir, 'report.md'), 'utf8');
const attackMd = fs.readFileSync(path.join(docsDir, 'attack-results.md'), 'utf8');
const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; margin: 28px 36px; line-height: 1.5; font-size: 11px; }
  h1 { font-size: 20px; border-bottom: 2px solid #059669; padding-bottom: 6px; margin-bottom: 12px; }
  h2 { font-size: 14px; color: #065f46; margin-top: 18px; border-bottom: 1px solid #d1d5db; padding-bottom: 3px; }
  code { font-family: ui-monospace, monospace; background: #f3f4f6; padding: 1px 4px; border-radius: 3px; font-size: 10px; }
  ul { padding-left: 18px; margin: 6px 0; }
  li { margin: 3px 0; }
  hr { border: none; border-top: 1px solid #e5e7eb; margin: 14px 0; }
  figure { margin: 12px 0; text-align: center; page-break-inside: avoid; }
  figure img { max-width: 100%; border-radius: 6px; border: 1px solid #d1d5db; }
  figcaption { font-size: 9.5px; color: #4b5563; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 9.5px; }
  th, td { border: 1px solid #d1d5db; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #ecfdf5; color: #065f46; font-weight: 600; }
</style>
</head>
<body>
${mdToHtml(reportMd)}
<h2>Appendix A: Real-Stack Attack Simulation Summary</h2>
${mdToHtml(attackMd)}
</body>
</html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.pdf({
    path: path.join(docsDir, 'report.pdf'),
    format: 'A4',
    printBackground: true,
    margin: { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' },
  });
} finally {
  await browser.close();
}
console.log('[report-pdf] Generated docs/report.pdf cleanly.');
