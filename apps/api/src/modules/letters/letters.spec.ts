import { DEFAULT_LETTER_DESIGN, DEFAULT_LETTER_TEMPLATES, DEFAULT_ROLE_PERMISSIONS, formatLetterDate, letterDesign, letterFieldInfo, prepareLetterValues, MODULES, PERMISSIONS as P, autoLetterValues, fillPlaceholders, issueLetterSchema, letterPlaceholders, letterTemplateSchema, permissionAllowed } from '@hrms/shared';
import { renderLetterPdf } from './letter.pdf';

describe('HR letter library', () => {
  it('has all 25 letters, each with a matching email', () => {
    expect(DEFAULT_LETTER_TEMPLATES).toHaveLength(25);
    expect(new Set(DEFAULT_LETTER_TEMPLATES.map((t) => t.key)).size).toBe(25);
    for (const t of DEFAULT_LETTER_TEMPLATES) {
      expect(letterTemplateSchema.safeParse({ ...t, isActive: true }).success).toBe(true);
      expect(t.emailBody).toContain('[Sender Name]');
      expect(t.emailSubject).toContain('[Company Name]');
    }
  });

  it('contains no company-specific details from the source packs and no nested placeholders', () => {
    for (const t of DEFAULT_LETTER_TEMPLATES) {
      const all = `${t.subject}\n${t.body}\n${t.emailSubject}\n${t.emailBody}`;
      expect(all).not.toMatch(/echonet|moon arif|umair|130,000|10-11-2026/i);
      expect(all).not.toMatch(/\[[^\]]*\[/);
    }
  });
});

describe('placeholders', () => {
  it('lists each placeholder once, in order', () => {
    expect(letterPlaceholders('Dear [First Name], on [Issue Date]', 'From [Company Name] to [first name]? [First Name]')).toEqual(['First Name', 'Issue Date', 'Company Name', 'first name']);
  });

  it('fills values case-insensitively and leaves unknown or empty ones visible', () => {
    expect(fillPlaceholders('Dear [first name], [Deadline] [Issue]', { 'First Name': 'Ayesha', Deadline: '', Issue: '  ' })).toBe('Dear Ayesha, [Deadline] [Issue]');
  });

  it('fills employee, company and sender details automatically', () => {
    const v = autoLetterValues({
      company: { name: 'Ecomalign' },
      employee: { fullName: 'Muhammad Tayyab Khan', employeeCode: 'EMP-0007', email: 'mt@ecomalign.com', designation: 'Developer', departmentName: 'IT', joiningDate: '2 March 2025', exitDate: null, managerName: 'Qasim Omer' },
      sender: { name: 'Hina HR', title: 'HR Manager', email: 'hina@ecomalign.com' },
      templateName: 'Experience Letter',
      issueDate: '1 December 2026',
    });
    const t = DEFAULT_LETTER_TEMPLATES.find((x) => x.key === 'EXPERIENCE')!;
    const body = fillPlaceholders(t.body, v);
    expect(body).toContain('This is to certify that Muhammad Tayyab Khan, Employee ID EMP-0007, was employed with Ecomalign from 2 March 2025');
    expect(body.startsWith('Dear Muhammad,')).toBe(true);
    // Not known automatically: still to be completed by HR.
    expect(letterPlaceholders(body)).toEqual(expect.arrayContaining(['Last Working Date', 'Location', 'Responsibility 1']));
    expect(fillPlaceholders(t.emailBody, v)).toContain('Hina HR\nHR Manager\nEcomalign');
  });

  it('issue requests need an idempotency key', () => {
    const base = { templateId: '11111111-1111-4111-8111-111111111111', employeeId: '22222222-2222-4222-8222-222222222222', subject: 'S', body: 'B', emailSubject: 'E', emailBody: 'EB' };
    expect(issueLetterSchema.safeParse(base).success).toBe(false);
    expect(issueLetterSchema.safeParse({ ...base, requestKey: 'abc' }).success).toBe(false);
    expect(issueLetterSchema.safeParse({ ...base, requestKey: 'a1b2c3d4e5f6' }).success).toBe(true);
  });
});

describe('plan & role access', () => {
  it('is a plan module; its permissions only work when the plan includes it', () => {
    expect(MODULES).toContain('HR_LETTERS');
    expect(permissionAllowed(P.LETTERS_ISSUE, ['COMPLIANCE'])).toBe(false);
    expect(permissionAllowed(P.LETTERS_ISSUE, ['HR_LETTERS'])).toBe(true);
  });

  it('HR and Operations issue letters by default; Team Leads and employees do not', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.HR).toEqual(expect.arrayContaining([P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE]));
    expect(DEFAULT_ROLE_PERMISSIONS.OPERATIONS).toEqual(expect.arrayContaining([P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE]));
    expect(DEFAULT_ROLE_PERMISSIONS.TEAM_LEAD).not.toContain(P.LETTERS_ISSUE);
    expect(DEFAULT_ROLE_PERMISSIONS.EMPLOYEE).not.toContain(P.LETTERS_ISSUE);
    expect(DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN).toContain(P.LETTERS_ISSUE);
  });
});

describe('letter PDF', () => {
  const base = { company: 'Ecomalign', referenceNo: 'LTR-2026-0001', issueDate: '1 December 2026', recipientName: 'Ayesha Khan', employeeCode: 'EMP-0001', subject: 'Offer of employment — Developer', senderName: 'Hina HR', senderTitle: 'HR Manager' };
  it('renders the offer letter with headings and detail rows', async () => {
    const t = DEFAULT_LETTER_TEMPLATES.find((x) => x.key === 'EMPLOYMENT_OFFER')!;
    const pdf = await renderLetterPdf({ ...base, body: t.body });
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
  it('flows long letters onto more pages', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}. ${'Lorem ipsum dolor sit amet. '.repeat(8)}`).join('\n\n');
    const pdf = await renderLetterPdf({ ...base, body: long, draft: true });
    const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThan(2);
  });
});

describe('issue form fields', () => {
  const all = [...new Set(DEFAULT_LETTER_TEMPLATES.flatMap((t) => letterPlaceholders(t.subject, t.body, t.emailSubject, t.emailBody)))];
  it('every placeholder in the 25 letters has its own explanation', () => {
    expect(all.length).toBeGreaterThan(100);
    for (const p of all) expect(letterFieldInfo(p).hint).not.toMatch(/^Text for/);
  });
  it('dates and deadlines use a date picker; plural "dates" and free text stay text', () => {
    for (const p of ['Effective Date', 'Deadline', 'Acceptance Deadline', 'Joining Date', 'Issue Date', 'Termination Date']) expect(letterFieldInfo(p).kind).toBe('date');
    for (const p of ['Requested Dates', 'Incident Date(s)', 'Payment Date or Timeline', 'Review Dates']) expect(letterFieldInfo(p).kind).toBe('text');
    expect(letterFieldInfo('Payroll Month').kind).toBe('month');
    expect(letterFieldInfo('Notice Days').kind).toBe('number');
    expect(letterFieldInfo('First or Final')).toMatchObject({ kind: 'choice', options: ['first', 'final'] });
    expect(letterFieldInfo('My Custom Start Date').kind).toBe('date');
  });
  it('dates must be real dates and are printed in full', () => {
    const r = prepareLetterValues({ 'Effective Date': '2026-12-02', Deadline: 'Dec 2', 'Review Date': '2026-02-30', 'Payroll Month': '2026-11', 'Notice Days': '30', 'Number of Days': 'three', Issue: 'late arrivals' });
    expect(r.values).toMatchObject({ 'Effective Date': '2 December 2026', 'Payroll Month': 'November 2026', 'Notice Days': '30', Issue: 'late arrivals' });
    expect(r.invalid.map((i) => i.field).sort()).toEqual(['Deadline', 'Number of Days', 'Review Date']);
    expect(formatLetterDate('2025-03-02')).toBe('2 March 2025');
  });
});

describe('letter design', () => {
  it('defaults, and falls back for invalid settings', () => {
    expect(letterDesign(null)).toEqual(DEFAULT_LETTER_DESIGN);
    expect(letterDesign(null, '#0f766e').brandColor).toBe('#0f766e');
    expect(letterDesign({ brandColor: 'red' })).toEqual(DEFAULT_LETTER_DESIGN);
  });
  it.each([
    ['default', DEFAULT_LETTER_DESIGN],
    ['serif, logo right, header and footer, signature line, no reference', { ...DEFAULT_LETTER_DESIGN, font: 'Times-Roman' as const, logoPosition: 'RIGHT' as const, headerText: 'Gulberg III, Lahore', footerText: 'www.ecomalign.com', signatureLine: true, showReference: false }],
    ['no logo', { ...DEFAULT_LETTER_DESIGN, logoPosition: 'NONE' as const }],
  ])('renders the letterhead: %s', async (_n, design) => {
    const pdf = await renderLetterPdf({ company: 'Ecomalign', referenceNo: 'LTR-2026-0001', issueDate: '2 December 2026', recipientName: 'Ayesha Khan', employeeCode: 'EMP-1', subject: 'Test', body: 'Dear Ayesha,\n\nHello.', senderName: 'Moon Arif', senderTitle: 'HR', design });
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});
