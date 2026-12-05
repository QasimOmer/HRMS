import { DEFAULT_PAYSLIP_TEMPLATE, educationSchema, payslipAutomation, payslipDuePeriod, payslipEmail, payslipTemplate } from '@hrms/shared';
import { renderPayslipPdf, type PayslipPdfData } from './payslip.pdf';

const auto = (o: Partial<ReturnType<typeof payslipAutomation>> = {}) => ({ ...payslipAutomation(null), enabled: true, ...o });

describe('salary slip schedule', () => {
  it('is off by default', () => {
    expect(payslipAutomation(undefined).enabled).toBe(false);
  });

  it('is not due before the configured day and time', () => {
    expect(payslipDuePeriod(auto({ dayOfMonth: 5, sendTime: '09:00' }), '2026-12-04', 23 * 60)).toBeNull();
    expect(payslipDuePeriod(auto({ dayOfMonth: 5, sendTime: '09:00' }), '2026-12-05', 8 * 60 + 59)).toBeNull();
  });

  it('is due from that day and time for the previous month', () => {
    expect(payslipDuePeriod(auto({ dayOfMonth: 5, sendTime: '09:00' }), '2026-12-05', 9 * 60)).toEqual({ period: '2026-11', dueDate: '2026-12-05' });
    expect(payslipDuePeriod(auto({ dayOfMonth: 5 }), '2026-12-20', 0)?.period).toBe('2026-11');
  });

  it('handles January (previous month is December of last year) and the current-month option', () => {
    expect(payslipDuePeriod(auto({ dayOfMonth: 1, sendTime: '00:00' }), '2027-01-01', 0)?.period).toBe('2026-12');
    expect(payslipDuePeriod(auto({ dayOfMonth: 1, sendTime: '00:00', periodOffset: 'CURRENT' }), '2027-01-01', 0)?.period).toBe('2027-01');
  });

  it('uses the last day of shorter months for days 29–31', () => {
    expect(payslipDuePeriod(auto({ dayOfMonth: 31, sendTime: '00:00' }), '2027-02-27', 0)).toBeNull();
    expect(payslipDuePeriod(auto({ dayOfMonth: 31, sendTime: '00:00' }), '2027-02-28', 0)).toEqual({ period: '2027-01', dueDate: '2027-02-28' });
  });
});

describe('salary slip email', () => {
  it('uses the agreed subject and wording', () => {
    const m = payslipEmail('Ayesha Khan', '2026-11');
    expect(m.subject).toBe('Your Salary Slip – November, 2026');
    expect(m.text).toContain('Dear Ayesha Khan,');
    expect(m.text).toContain('Your salary for November, 2026 has been processed.');
    expect(m.text).toContain('Please find your salary slip attached as a PDF containing your earnings, allowances, deductions, and net payable salary.');
    expect(m.text).toContain('For any questions, please contact the HR & Payroll Department.');
    expect(m.text.trim().endsWith('Best regards,\nHR & Payroll Department')).toBe(true);
  });
});

describe('salary slip design', () => {
  it('falls back to the default design for missing or invalid settings', () => {
    expect(payslipTemplate(null)).toEqual(DEFAULT_PAYSLIP_TEMPLATE);
    expect(payslipTemplate({ primaryColor: 'red' })).toEqual(DEFAULT_PAYSLIP_TEMPLATE);
    expect(payslipTemplate({ primaryColor: '#0f766e' }).primaryColor).toBe('#0f766e');
  });

  const base: PayslipPdfData = {
    company: 'Ecomalign',
    currency: 'PKR',
    period: '2026-11',
    status: 'APPROVED',
    employee: { fullName: 'Ayesha Khan', employeeCode: 'EMP-0001', designation: 'Developer', departmentName: 'IT', level: 'L2 – Developer', joiningDate: '2024-01-01' },
    scheduledMinutes: 9600,
    payableMinutes: 9600,
    lines: [
      { kind: 'EARNING', code: 'BASIC', label: 'Basic salary', amount: 100000 },
      { kind: 'ALLOWANCE', code: 'HRA', label: 'House rent', amount: 20000 },
      { kind: 'DEDUCTION', code: 'TAX', label: 'Income tax', amount: 5000 },
    ],
    gross: 120000,
    totalDeductions: 5000,
    net: 115000,
  };

  it.each([
    ['default design, no logo', {}],
    ['minimal header, centred logo, serif font, signature', { template: { ...DEFAULT_PAYSLIP_TEMPLATE, headerStyle: 'MINIMAL' as const, logoPosition: 'CENTER' as const, font: 'Times-Roman' as const, signatureLabel: 'Head of HR', tableStyle: 'BORDERED' as const } }],
    ['line header, right logo, light brand colour, sample', { sample: true, template: { ...DEFAULT_PAYSLIP_TEMPLATE, headerStyle: 'LINE' as const, logoPosition: 'RIGHT' as const, primaryColor: '#fde68a', font: 'Courier' as const } }],
    ['unsupported logo format falls back to initials', { logo: { buffer: Buffer.from('RIFF0000WEBP'), mimeType: 'image/webp' } }],
  ])('renders a valid PDF: %s', async (_name, extra) => {
    const pdf = await renderPayslipPdf({ ...base, ...extra });
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1500);
  });
});

describe('education entry validation', () => {
  const ok = { qualificationLevel: 'BACHELORS', degreeTitle: 'BS Computer Science', institution: 'FAST', startDate: '2016-09-01', completionDate: '2020-06-30', currentlyStudying: false };
  it('accepts a complete entry', () => {
    expect(educationSchema.safeParse(ok).success).toBe(true);
  });
  it('requires a completion date unless the status is in progress', () => {
    expect(educationSchema.safeParse({ ...ok, completionDate: undefined }).success).toBe(false);
    expect(educationSchema.safeParse({ ...ok, completionDate: undefined, currentlyStudying: true }).success).toBe(true);
  });
  it('requires the degree and institution', () => {
    expect(educationSchema.safeParse({ ...ok, degreeTitle: '' }).success).toBe(false);
    expect(educationSchema.safeParse({ ...ok, institution: ' ' }).success).toBe(false);
  });
});
