import { z } from 'zod';

/**
 * Salary slip PDF design (Settings → Salary slip). The company name and logo are never stored here: they always come
 * from the company's own settings, so Company Settings stays the single source of truth for branding.
 */
export const PAYSLIP_FONTS = ['Helvetica', 'Times-Roman', 'Courier'] as const;
export const PAYSLIP_FONT_LABELS: Record<(typeof PAYSLIP_FONTS)[number], string> = { Helvetica: 'Sans serif (Helvetica)', 'Times-Roman': 'Serif (Times)', Courier: 'Monospace (Courier)' };
export const PAYSLIP_HEADER_STYLES = ['BAND', 'LINE', 'MINIMAL'] as const;
export const PAYSLIP_HEADER_LABELS: Record<(typeof PAYSLIP_HEADER_STYLES)[number], string> = { BAND: 'Coloured band', LINE: 'White with coloured rule', MINIMAL: 'Minimal' };
export const PAYSLIP_LOGO_POSITIONS = ['LEFT', 'CENTER', 'RIGHT', 'NONE'] as const;
export const PAYSLIP_LOGO_LABELS: Record<(typeof PAYSLIP_LOGO_POSITIONS)[number], string> = { LEFT: 'Left', CENTER: 'Centre', RIGHT: 'Right', NONE: 'Hide logo' };
export const PAYSLIP_TABLE_STYLES = ['STRIPED', 'BORDERED', 'PLAIN'] as const;
export const PAYSLIP_TABLE_LABELS: Record<(typeof PAYSLIP_TABLE_STYLES)[number], string> = { STRIPED: 'Striped rows', BORDERED: 'Bordered', PLAIN: 'Plain' };

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1e40af');

export const payslipTemplateSchema = z.object({
  primaryColor: hex,
  accentColor: hex,
  textColor: hex,
  font: z.enum(PAYSLIP_FONTS),
  baseFontSize: z.coerce.number().min(8).max(12),
  headerStyle: z.enum(PAYSLIP_HEADER_STYLES),
  logoPosition: z.enum(PAYSLIP_LOGO_POSITIONS),
  /** Heading next to the company name, e.g. "Salary slip" or "Payslip". */
  title: z.string().trim().min(1).max(60),
  /** Optional line under the company name (address, registration no.). */
  headerText: z.string().trim().max(200),
  footerText: z.string().trim().max(300),
  tableStyle: z.enum(PAYSLIP_TABLE_STYLES),
  showAttendance: z.boolean(),
  showLevel: z.boolean(),
  showJoiningDate: z.boolean(),
  /** Optional signature line, e.g. "Head of HR". Empty = no signature block. */
  signatureLabel: z.string().trim().max(80),
});
export type PayslipTemplate = z.infer<typeof payslipTemplateSchema>;

/** The professional default used when a company hasn't designed its own slip. */
export const DEFAULT_PAYSLIP_TEMPLATE: PayslipTemplate = {
  primaryColor: '#1e40af',
  accentColor: '#eef2ff',
  textColor: '#0f172a',
  font: 'Helvetica',
  baseFontSize: 9.5,
  headerStyle: 'BAND',
  logoPosition: 'LEFT',
  title: 'Salary slip',
  headerText: '',
  footerText: 'This is a computer-generated document and does not require a signature.',
  tableStyle: 'STRIPED',
  showAttendance: true,
  showLevel: true,
  showJoiningDate: false,
  signatureLabel: '',
};

/** Saved design merged over the default (older or partial settings still work; invalid values fall back). */
export function payslipTemplate(saved?: Partial<PayslipTemplate> | Record<string, unknown> | null): PayslipTemplate {
  const merged = { ...DEFAULT_PAYSLIP_TEMPLATE, ...(saved ?? {}) };
  const r = payslipTemplateSchema.safeParse(merged);
  return r.success ? r.data : DEFAULT_PAYSLIP_TEMPLATE;
}

/** Monthly salary slip processing and emails (Settings → Salary slip). */
export const payslipAutomationSchema = z.object({
  /** Off by default, so nobody is emailed until HR has checked the setup. */
  enabled: z.boolean(),
  /** Day of the month slips go out (company time zone). 29–31 fall back to the last day in shorter months. */
  dayOfMonth: z.coerce.number().int().min(1).max(31),
  /** Local time of day, HH:MM. */
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 09:00'),
  /** Which month's payroll is sent on that date: the month that just ended (usual) or the current month. */
  periodOffset: z.enum(['PREVIOUS', 'CURRENT']),
});
export type PayslipAutomation = z.infer<typeof payslipAutomationSchema>;

export const DEFAULT_PAYSLIP_AUTOMATION: PayslipAutomation = { enabled: false, dayOfMonth: 1, sendTime: '09:00', periodOffset: 'PREVIOUS' };

export function payslipAutomation(saved?: Partial<PayslipAutomation> | Record<string, unknown> | null): PayslipAutomation {
  const r = payslipAutomationSchema.safeParse({ ...DEFAULT_PAYSLIP_AUTOMATION, ...(saved ?? {}) });
  return r.success ? r.data : DEFAULT_PAYSLIP_AUTOMATION;
}

export const payslipSettingsSchema = z.object({
  template: payslipTemplateSchema.optional(),
  automation: payslipAutomationSchema.optional(),
});
export type PayslipSettingsInput = z.infer<typeof payslipSettingsSchema>;

export const payslipPreviewSchema = z.object({ template: payslipTemplateSchema });

export const payslipGenerateSchema = z.object({
  /** Email each employee their slip (false = only generate the PDFs). */
  send: z.boolean().default(true),
});

/**
 * When the slips for a month go out: the configured day (clamped to the month's last day) at the configured time.
 * `today` / `nowMinutes` are the company's local date and minutes since midnight. Returns the period that is due
 * today or later this month, or null when the date hasn't arrived yet.
 */
export function payslipDuePeriod(a: PayslipAutomation, today: string, nowMinutes: number): { period: string; dueDate: string } | null {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(a.dayOfMonth, last);
  const dueDate = `${today.slice(0, 7)}-${String(day).padStart(2, '0')}`;
  const [hh, mm] = a.sendTime.split(':').map(Number) as [number, number];
  if (today < dueDate || (today === dueDate && nowMinutes < hh * 60 + mm)) return null;
  const prev = new Date(Date.UTC(y, m - 2, 1));
  const period = a.periodOffset === 'CURRENT' ? today.slice(0, 7) : `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
  return { period, dueDate };
}

/** "Your Salary Slip – March, 2026" email (fixed wording requested by HR & Payroll). */
export function payslipEmail(employeeName: string, period: string): { subject: string; text: string } {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const month = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const label = `${month}, ${y}`;
  return {
    subject: `Your Salary Slip – ${label}`,
    text: [
      `Dear ${employeeName},`,
      '',
      `Your salary for ${label} has been processed.`,
      '',
      'Please find your salary slip attached as a PDF containing your earnings, allowances, deductions, and net payable salary.',
      '',
      'For any questions, please contact the HR & Payroll Department.',
      '',
      'Best regards,',
      'HR & Payroll Department',
    ].join('\n'),
  };
}
