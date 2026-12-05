import PDFDocument from 'pdfkit';
import { DEFAULT_LETTER_DESIGN, type LetterDesign } from '@hrms/shared';

export interface LetterPdfData {
  company: string;
  /** Company logo from Company Settings (PNG/JPEG; anything else shows the company initials). */
  logo?: { buffer: Buffer; mimeType: string } | null;
  /** Letterhead design (Settings → HR letters). */
  design?: LetterDesign;
  referenceNo: string;
  issueDate: string;
  recipientName: string;
  employeeCode: string;
  subject: string;
  /** Paragraphs separated by blank lines; "## Heading"; "- Label: value" rows. */
  body: string;
  senderName: string;
  senderTitle: string;
  /** Watermark for previews. */
  draft?: boolean;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Official letter on the company's letterhead. Long letters flow onto further pages. */
export function renderLetterPdf(d: LetterPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 72, left: 64, right: 64 }, bufferPages: true, info: { Title: `${d.subject} – ${d.recipientName}`, Author: d.company, Subject: d.referenceNo } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const ds = d.design ?? DEFAULT_LETTER_DESIGN;
    const brand = /^#[0-9a-f]{6}$/i.test(ds.brandColor) ? ds.brandColor : '#1e40af';
    const regular = ds.font;
    const strong = ds.font === 'Times-Roman' ? 'Times-Bold' : 'Helvetica-Bold';
    const ink = '#0f172a';
    const muted = '#64748b';
    const L = 64;
    const W = doc.page.width - 128;

    // ---- Letterhead: logo (left, right or hidden), company name, optional header line and reference.
    const size = 40;
    const logoOk = d.logo && ['image/png', 'image/jpeg'].includes(d.logo.mimeType);
    const showLogo = ds.logoPosition !== 'NONE';
    const logoX = ds.logoPosition === 'RIGHT' ? L + W - size : L;
    const textX = showLogo && ds.logoPosition === 'LEFT' ? L + size + 12 : L;
    const textW = showLogo ? W - size - 12 : W;
    if (showLogo) {
      let drewLogo = false;
      if (logoOk) {
        try {
          doc.image(d.logo!.buffer, logoX, 48, { fit: [size, size], align: 'center', valign: 'center' });
          drewLogo = true;
        } catch {
          /* unreadable image: initials below */
        }
      }
      if (!drewLogo) {
        doc.roundedRect(logoX, 48, size, size, 8).fill(brand);
        doc.fillColor('#ffffff').font(strong).fontSize(15).text(initials(d.company), logoX, 61, { width: size, align: 'center' });
      }
    }
    doc.fillColor(ink).font(strong).fontSize(17).text(d.company, textX, 50, { width: textW, lineBreak: false, ellipsis: true });
    const sub = [ds.headerText, ds.showReference ? `Ref: ${d.referenceNo}` : ''].filter(Boolean).join('  ·  ');
    if (sub) doc.fillColor(muted).font(regular).fontSize(9).text(sub, textX, 72, { width: textW, lineBreak: false, ellipsis: true });
    doc.rect(L, 100, W, 2.5).fill(brand);

    // ---- Date / recipient / subject block
    let y = 118;
    const row = (label: string, value: string) => {
      doc.fillColor(muted).font(regular).fontSize(9.5).text(label, L, y, { width: 80 });
      doc.fillColor(ink).font(regular).fontSize(10).text(value, L + 85, y, { width: W - 85 });
      y = Math.max(doc.y, y + 14) + 2;
    };
    row('Date', d.issueDate);
    row('To', d.recipientName);
    row('Employee ID', d.employeeCode || 'Not applicable');
    doc.fillColor(muted).font(regular).fontSize(9.5).text('Subject', L, y, { width: 80 });
    doc.fillColor(ink).font(strong).fontSize(10.5).text(d.subject, L + 85, y, { width: W - 85 });
    y = doc.y + 18;
    doc.x = L;
    doc.y = y;

    // ---- Body
    const blocks = d.body.replace(/\r\n/g, '\n').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    for (const b of blocks) {
      if (b.startsWith('## ')) {
        doc.moveDown(0.3);
        doc.fillColor(brand).font(strong).fontSize(11).text(b.slice(3).trim(), L, doc.y, { width: W });
        doc.moveDown(0.4);
        continue;
      }
      const lines = b.split('\n');
      if (lines.every((l) => l.trim().startsWith('- '))) {
        for (const l of lines) {
          const t = l.trim().slice(2);
          const i = t.indexOf(':');
          const rowY = doc.y;
          if (i > 0 && i < 40) {
            doc.fillColor(muted).font(regular).fontSize(10).text(t.slice(0, i), L + 8, rowY, { width: 140 });
            doc.fillColor(ink).font(regular).fontSize(10).text(t.slice(i + 1).trim(), L + 156, rowY, { width: W - 156 });
          } else {
            doc.fillColor(ink).font(regular).fontSize(10).text(`•  ${t}`, L + 8, rowY, { width: W - 8 });
          }
          doc.moveDown(0.25);
        }
        doc.moveDown(0.5);
        continue;
      }
      doc.fillColor(ink).font(regular).fontSize(10.5).text(lines.join(' '), L, doc.y, { width: W, align: 'justify', lineGap: 2 });
      doc.moveDown(0.8);
    }

    // ---- Sign-off (kept together on one page)
    if (doc.y > doc.page.height - 72 - 90) doc.addPage();
    doc.moveDown(0.6);
    doc.fillColor(ink).font(regular).fontSize(10.5).text('Best Regards,', L, doc.y, { width: W });
    doc.moveDown(ds.signatureLine ? 2.6 : 2.2);
    if (ds.signatureLine) {
      doc.moveTo(L, doc.y - 4).lineTo(L + 170, doc.y - 4).strokeColor('#94a3b8').lineWidth(0.8).stroke();
      doc.moveDown(0.2);
    }
    doc.font(strong).text(d.senderName || d.company, L, doc.y, { width: W });
    if (d.senderTitle) doc.font(regular).fillColor(muted).text(d.senderTitle, L, doc.y, { width: W });
    doc.font(strong).fillColor(ink).text(d.company.toUpperCase(), L, doc.y, { width: W });

    // ---- Footer and draft watermark on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // writing inside the bottom margin must not add a page
      if (ds.footerText) doc.fillColor(muted).font(regular).fontSize(8).text(ds.footerText, L, doc.page.height - 56, { width: W, align: 'center', lineBreak: false, ellipsis: true });
      doc.fillColor(muted).font(regular).fontSize(8).text(`${d.company} · ${d.referenceNo} · Page ${i - range.start + 1} of ${range.count}`, L, doc.page.height - 44, { width: W, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bottom;
      if (d.draft) {
        doc.save();
        doc.rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] });
        doc.fillColor('#94a3b8').opacity(0.16).font(strong).fontSize(96).text('PREVIEW', 0, doc.page.height / 2 - 50, { width: doc.page.width, align: 'center', lineBreak: false });
        doc.restore();
      }
    }
    doc.end();
  });
}
