import PDFDocument from 'pdfkit';
import { DEFAULT_PAYSLIP_TEMPLATE, type PayslipTemplate } from '@hrms/shared';
import type { PayslipLine } from '../../db/schema';
import type { AllowanceDetail } from './payroll.logic';

export interface PayslipPdfData {
  company: string;
  currency: string;
  period: string; // YYYY-MM
  status: string;
  employee: { fullName: string; employeeCode: string; designation: string; departmentName: string; level: string; joiningDate?: string };
  scheduledMinutes: number;
  payableMinutes: number;
  lines: PayslipLine[];
  gross: number;
  totalDeductions: number;
  net: number;
  /** Design from Settings → Salary slip (defaults to the professional default). */
  template?: PayslipTemplate;
  /** Company logo from Company Settings (PNG or JPEG; other formats fall back to the company initials). */
  logo?: { buffer: Buffer; mimeType: string } | null;
  /** "Sample" watermark for the settings preview. */
  sample?: boolean;
  /** When the PDF was generated, in the company's time zone (printed in the footer). */
  generatedOn?: string;
  /** Official company website from Company Settings: a clickable link in the footer. */
  website?: string | null;
  /** Food / travel allowance details (eligible employees only). */
  allowances?: AllowanceDetail[];
}

const fmt = (n: number, cur: string) => `${cur} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const bold = (font: PayslipTemplate['font']) => (font === 'Times-Roman' ? 'Times-Bold' : `${font}-Bold`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Is a colour dark enough for white text on top? */
function isDark(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b < 150;
}

/** Renders the monthly salary slip (D1) with the company's branding and design. Returns a Buffer. */
export function renderPayslipPdf(d: PayslipPdfData): Promise<Buffer> {
  const t = d.template ?? DEFAULT_PAYSLIP_TEMPLATE;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${t.title} ${d.period} – ${d.employee.fullName}`, Author: d.company } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const ink = t.textColor;
    const muted = '#64748b';
    const brand = t.primaryColor;
    const W = doc.page.width - 96;
    const regular = t.font;
    const strong = bold(t.font);
    const fs = t.baseFontSize;
    const logoOk = t.logoPosition !== 'NONE' && d.logo && ['image/png', 'image/jpeg'].includes(d.logo.mimeType);

    // ---------- Header ----------
    const headerH = t.headerStyle === 'BAND' ? 96 : 84;
    const onBand = t.headerStyle === 'BAND';
    if (onBand) doc.rect(0, 0, doc.page.width, headerH).fill(brand);
    const headInk = onBand ? (isDark(brand) ? '#ffffff' : ink) : ink;
    const subInk = onBand ? headInk : muted;
    const logoSize = 44;
    const logoY = (headerH - logoSize) / 2;
    let textX = 48;
    let textW = W;
    let align: 'left' | 'center' | 'right' = 'left';
    if (t.logoPosition !== 'NONE') {
      const lx = t.logoPosition === 'LEFT' ? 48 : t.logoPosition === 'RIGHT' ? 48 + W - logoSize : 48 + (W - logoSize) / 2;
      if (logoOk) {
        try {
          doc.image(d.logo!.buffer, lx, logoY, { fit: [logoSize, logoSize], align: 'center', valign: 'center' });
        } catch {
          /* unreadable image: fall through to initials below */
        }
      } else {
        // No usable logo: a neat initials badge instead of an empty space.
        doc.roundedRect(lx, logoY, logoSize, logoSize, 8).fill(onBand ? '#ffffff' : brand);
        doc.fillColor(onBand ? brand : '#ffffff').font(strong).fontSize(16).text(initials(d.company), lx, logoY + 14, { width: logoSize, align: 'center' });
      }
      if (t.logoPosition === 'LEFT') {
        textX = 48 + logoSize + 14;
        textW = W - logoSize - 14;
      } else if (t.logoPosition === 'RIGHT') {
        textW = W - logoSize - 14;
      } else {
        align = 'center';
      }
    }
    const nameY = t.logoPosition === 'CENTER' ? logoY + logoSize + 4 : logoY + 2;
    doc.fillColor(headInk).font(strong).fontSize(t.logoPosition === 'CENTER' ? 14 : 18).text(d.company, textX, nameY, { width: textW, align, lineBreak: false, ellipsis: true });
    doc.font(regular).fontSize(10).fillColor(subInk).text(`${t.title} · ${monthName(d.period)}`, textX, doc.y + 2, { width: textW, align });
    if (t.headerText) doc.fontSize(8).text(t.headerText, textX, doc.y + 1, { width: textW, align, lineBreak: false, ellipsis: true });
    let y = Math.max(headerH, doc.y) + 8;
    if (t.headerStyle === 'LINE') {
      doc.rect(48, y, W, 3).fill(brand);
      y += 14;
    } else if (t.headerStyle === 'MINIMAL') {
      doc.moveTo(48, y).lineTo(48 + W, y).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
      y += 12;
    } else {
      y += 12;
    }

    // ---------- Employee block ----------
    doc.fillColor(ink).font(strong).fontSize(12).text(d.employee.fullName, 48, y);
    doc.font(regular).fontSize(fs - 0.5);
    const info: [string, string][] = [
      ['Employee ID', d.employee.employeeCode],
      ['Payroll month', monthName(d.period)],
      ['Designation', d.employee.designation],
      ['Department', d.employee.departmentName],
    ];
    if (t.showLevel && d.employee.level) info.push(['Level', d.employee.level]);
    if (t.showJoiningDate && d.employee.joiningDate) info.push(['Joining date', d.employee.joiningDate]);
    if (t.showAttendance) {
      info.push(['Scheduled hours', `${(d.scheduledMinutes / 60).toFixed(1)} h`]);
      info.push(['Paid hours', `${(Math.min(d.payableMinutes, d.scheduledMinutes) / 60).toFixed(1)} h`]);
    }
    y += 20;
    info.forEach(([k, v], i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 48 + col * (W / 2);
      doc.fillColor(muted).text(k, x, y + row * 16, { width: 90 });
      doc.fillColor(ink).text(v, x + 95, y + row * 16, { width: W / 2 - 100, lineBreak: false, ellipsis: true });
    });
    y += Math.ceil(info.length / 2) * 16 + 18;

    // ---------- Earnings / deductions tables ----------
    const table = (title: string, rows: PayslipLine[], total: number, totalLabel: string, x: number, width: number) => {
      let ty = y;
      doc.rect(x, ty, width, 22).fill(t.accentColor);
      doc.fillColor(isDark(t.accentColor) ? '#ffffff' : brand).font(strong).fontSize(fs + 0.5).text(title, x + 8, ty + 7);
      ty += 26;
      doc.font(regular).fontSize(fs).fillColor(ink);
      const list = rows.length ? rows : [null];
      list.forEach((r, i) => {
        if (t.tableStyle === 'STRIPED' && i % 2 === 1) doc.rect(x, ty - 3, width, 16).fill('#f8fafc');
        if (t.tableStyle === 'BORDERED') doc.rect(x, ty - 3, width, 16).strokeColor('#e2e8f0').lineWidth(0.6).stroke();
        if (!r) doc.fillColor(muted).text('—', x + 8, ty);
        else {
          doc.fillColor(ink).text(r.label, x + 8, ty, { width: width - 116, lineBreak: false, ellipsis: true });
          doc.text(fmt(r.amount, d.currency), x + width - 108, ty, { width: 100, align: 'right' });
        }
        ty += 16;
      });
      doc.moveTo(x, ty + 2).lineTo(x + width, ty + 2).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
      doc.font(strong).fillColor(ink).text(totalLabel, x + 8, ty + 8);
      doc.text(fmt(total, d.currency), x + width - 108, ty + 8, { width: 100, align: 'right' });
      return ty + 26;
    };

    const earnings = d.lines.filter((l) => l.kind !== 'DEDUCTION');
    const deductions = d.lines.filter((l) => l.kind === 'DEDUCTION');
    const half = (W - 16) / 2;
    const y1 = table('Earnings & allowances', earnings, d.gross, 'Gross salary', 48, half);
    const y2 = table('Deductions', deductions, d.totalDeductions, 'Total deductions', 48 + half + 16, half);
    y = Math.max(y1, y2) + 10;

    // Food & travel allowances: how each was worked out (only for allowances the employee is eligible for).
    if (d.allowances?.length) {
      const cols = [{ h: 'Allowance', w: 0.3 }, { h: 'Rate per office day', w: 0.19 }, { h: 'Office days', w: 0.15 }, { h: 'Qualifying days', w: 0.17 }, { h: 'Amount', w: 0.19 }];
      // Same look as the earnings / deductions tables (template accent colour, brand title).
      doc.rect(48, y, W, 22).fill(t.accentColor);
      doc.fillColor(isDark(t.accentColor) ? '#ffffff' : brand).font(strong).fontSize(fs + 0.5).text('Food & travel allowances', 56, y + 7);
      y += 30;
      let cx = 48;
      doc.fillColor(muted).font(strong).fontSize(fs - 0.5);
      cols.forEach((c, k) => { doc.text(c.h, cx + 8, y, { width: W * c.w - 16, align: k === 0 ? 'left' : 'right', lineBreak: false }); cx += W * c.w; });
      y += 16;
      doc.font(regular).fontSize(fs).fillColor(ink);
      for (const a of d.allowances) {
        const cells = [a.label, fmt(a.dailyRate, d.currency), String(a.officeDays), String(a.payableDays), fmt(a.amount, d.currency)];
        cx = 48;
        cells.forEach((v, k) => { doc.text(v, cx + 8, y, { width: W * cols[k]!.w - 16, align: k === 0 ? 'left' : 'right', lineBreak: false }); cx += W * cols[k]!.w; });
        y += 16;
      }
      const rules = d.allowances.map((a) => `${a.label}: office days with at least ${Math.round((a.minWorkedMinutes / 60) * 10) / 10} h worked${a.excludeEarlyLeave ? ', not leaving early' : ''}`).join(' · ');
      doc.fillColor(muted).fontSize(7.5).text(`${rules}. Work-from-home days do not qualify. Included in earnings above.`, 48, y + 2, { width: W });
      y += 24;
    }

    doc.rect(48, y, W, 44).fill(brand);
    const netInk = isDark(brand) ? '#ffffff' : ink;
    doc.fillColor(netInk).font(strong).fontSize(12).text('Net payable salary', 64, y + 15);
    doc.fontSize(14).text(fmt(d.net, d.currency), 48, y + 14, { width: W - 16, align: 'right' });
    y += 64;

    doc.font(regular).fontSize(8).fillColor(muted);
    if (d.sample) doc.text('SAMPLE – preview of the salary slip design with example figures. Not a payroll record.', 48, y);
    else if (d.status !== 'APPROVED' && d.status !== 'PAID') doc.text(`DRAFT – status: ${d.status}. Not valid as a payment record.`, 48, y);

    if (t.signatureLabel) {
      const sy = doc.page.height - 150;
      doc.moveTo(48 + W - 180, sy).lineTo(48 + W, sy).strokeColor('#94a3b8').lineWidth(0.8).stroke();
      doc.fillColor(muted).fontSize(8.5).text(t.signatureLabel, 48 + W - 180, sy + 5, { width: 180, align: 'center' });
    }
    const footer = [t.footerText, d.generatedOn ? `Generated on ${d.generatedOn}` : ''].filter(Boolean).join('  ·  ');
    if (footer) doc.fillColor(muted).font(regular).fontSize(8).text(footer, 48, doc.page.height - 70, { width: W, align: 'center' });
    // Company website: the full address is printed (readable on paper) and is a clickable link in the PDF.
    if (d.website && /^https?:\/\//i.test(d.website)) {
      doc.fillColor(brand).font(regular).fontSize(8.5).text(d.website.replace(/\/$/, ''), 48, doc.page.height - 58, { width: W, align: 'center', link: d.website, underline: true, lineBreak: false });
    }
    if (d.sample) {
      doc.save();
      doc.rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] });
      doc.fillColor('#94a3b8').opacity(0.18).font(strong).fontSize(90).text('SAMPLE', 0, doc.page.height / 2 - 50, { width: doc.page.width, align: 'center' });
      doc.restore();
    }
    doc.end();
  });
}
