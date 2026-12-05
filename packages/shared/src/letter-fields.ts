import { z } from 'zod';

/**
 * How each [Placeholder] in an HR letter is filled in on the issue form: its input type and a short note on what it is
 * for, with an example. Dates are entered with a date picker (stored as YYYY-MM-DD) and printed as "1 December 2026".
 * Placeholders a company adds in its own templates get sensible defaults from their name.
 */
export type LetterFieldKind = 'date' | 'month' | 'number' | 'choice' | 'text' | 'longtext';
export interface LetterFieldInfo {
  kind: LetterFieldKind;
  /** What the field is for (shown under the input). */
  hint: string;
  /** Example value (shown inside the empty input). */
  example?: string;
  options?: string[];
}

type Info = Omit<LetterFieldInfo, 'kind'> & { kind?: LetterFieldKind };
const D = (hint: string): Info => ({ kind: 'date', hint });
const T = (hint: string, example?: string): Info => ({ kind: 'text', hint, example });
const LT = (hint: string, example?: string): Info => ({ kind: 'longtext', hint, example });
const C = (hint: string, options: string[]): Info => ({ kind: 'choice', hint, options });

const FIELDS: Record<string, Info> = {
  // Filled in automatically (still editable)
  'Issue Date': D('Date printed on the letter (today by default).'),
  'Company Name': T('Your company name from Company settings.'),
  'Employee Full Name': T("The employee's full name."),
  'Employee / Candidate Full Name': T("The employee's full name."),
  'First Name': T('First name used in the greeting ("Dear …").'),
  'Employee / Candidate First Name': T('First name used in the greeting ("Dear …").'),
  'Employee ID': T("The employee's ID, e.g. EMP-0007."),
  'Recipient Email': T("The employee's registered email."),
  Designation: T("The employee's job title.", 'Associate Developer'),
  'Current Designation': T('Job title before the change.', 'Associate Developer'),
  Department: T("The employee's department.", 'IT & Operations'),
  'Document Name': T('Name of this letter, used in the email.', 'Promotion Letter'),
  'Sender Name': T('Who signs the letter.', 'Moon Arif'),
  'Sender Title': T("Signer's job title.", 'HR & Operations Manager'),
  'HR Contact': T('Who the employee should contact with questions (name and email).', 'Moon Arif (hr@company.com)'),
  'HR Email': T('HR email address for verification requests.', 'hr@company.com'),
  'Manager Name': T('Reporting manager.', 'Qasim Omer'),
  'Joining Date': D('Date the employee joined.'),
  'Last Working Date': D('Final day of work.'),

  // Dates
  'Acceptance Deadline': D('Last date to accept or return the signed letter.'),
  'Clearance Deadline': D('Date by which exit formalities must be finished.'),
  Deadline: D('Date by which the employee should respond or acknowledge.'),
  'Effective Date': D('Date the change takes effect.'),
  'End Date': D('Last day of the period.'),
  'Final Review Date': D('Date of the final probation review.'),
  'Goals Date': D('Date by which new responsibilities and goals will be shared.'),
  'Meeting Date': D('Date the issue was discussed with the employee.'),
  'New End Date': D('End date of the renewed contract.'),
  'New Start Date': D('Start date of the renewed contract.'),
  'Notice Reference Date': D('Date of the resignation or the company notice.'),
  'Notice Start Date': D('First day of the notice period.'),
  'Original End Date': D('Probation end date before the extension.'),
  'Probation End Date': D('Date probation ends (or ended).'),
  'Request Date': D('Date the employee submitted the request.'),
  'Resignation Date': D('Date on the resignation letter.'),
  'Response Deadline': D('Last date for a written response to HR.'),
  'Return Date': D('Date the employee is expected back at work.'),
  'Review Date': D('Date of the progress or probation review.'),
  'Revised End Date': D('New probation end date after the extension.'),
  'Start Date': D('First day of the period.'),
  'Termination Date': D('Date employment ends.'),
  'Transition Plan Date': D('Date by which the transition plan must be agreed.'),
  'Payroll Month': { kind: 'month', hint: 'Payroll month in which the amount is paid.' },

  // Numbers
  'Notice Days': { kind: 'number', hint: 'Length of the notice period in days.', example: '30' },
  'Number of Days': { kind: 'number', hint: 'Number of leave days approved.', example: '3' },

  // Either / or
  'First or Final': C('Which warning this is.', ['first', 'final']),
  'Gross or Base': C('Which salary is revised.', ['gross', 'base']),
  'Calendar or Working': C('How the notice days are counted.', ['calendar', 'working']),
  'Contractual or Statutory': C('Where the notice period comes from.', ['contractual', 'statutory']),
  'Paid, Unpaid or Partly Paid': C('How the leave is paid.', ['paid', 'unpaid', 'partly paid']),
  'Month or Year': C('Whether the amount is per month or per year.', ['month', 'year']),
  'Month or Program': C('Whether the stipend is per month or for the whole program.', ['month', 'program']),
  'Currently Employed or Was Employed': C('Whether the person still works here.', ['currently employed', 'was employed']),
  'Your Resignation or the Company Notice': C('What started the notice period.', ['your resignation', 'the company notice']),
  'Unchanged or As Specified': C('Whether other contract terms change.', ['unchanged', 'as specified in this letter']),
  'Unchanged or Revised Terms': C('Whether the terms change on renewal.', ['unchanged', 'revised as set out in the attached schedule']),
  'Remain Unchanged or Be Amended As Listed': C('Whether pay and benefits change with the transfer.', ['remain unchanged', 'be amended as listed below']),
  'Remain Unchanged or Change As Specified': C('Whether other pay items change.', ['remain unchanged', 'change as specified in the appendix']),
  'Employment Type': C('Type of employment.', ['full-time', 'part-time', 'contract', 'probationary']),

  // Amounts
  'Amount and Currency': T('Amount with currency.', 'PKR 150,000'),
  'Previous Amount and Currency': T('Salary before the revision, with currency.', 'PKR 120,000'),
  'Revised Amount and Currency': T('Salary after the revision, with currency.', 'PKR 145,000'),
  'Stipend Amount and Currency': T('Training stipend with currency (or "unpaid").', 'PKR 25,000'),
  'Monthly Salary': T('Monthly salary with currency.', 'PKR 130,000'),
  'Net Settlement Amount and Currency': T('Net final settlement after deductions.', 'PKR 210,500'),
  'Earned Salary': T('Salary earned up to the last working day.', 'PKR 85,000'),
  'Leave Encashment': T('Payment for unused leave.', 'PKR 12,000'),
  'Approved Expenses': T('Expenses still to be reimbursed.', 'PKR 4,500'),
  'Other Entitlements': T('Any other amounts owed to the employee.', 'PKR 0'),
  Deductions: T('Amounts deducted (loans, notice shortfall…).', 'PKR 10,000'),
  'Remaining Balance': T('Leave balance left after this leave.', '6 days'),

  // Short descriptions
  Issue: T('Short subject of the concern, used in the subject line.', 'repeated late arrivals'),
  'Specific Matter': T('What the letter is about, used in the email.', 'attendance policy breach'),
  'New Designation': T('Job title after the promotion.', 'Senior Developer'),
  'New Grade': T('Grade or band after the promotion.', 'L4'),
  'New Team or Location': T('Where the employee moves to.', 'Lahore office'),
  'New Manager Name': T('Reporting manager after the transfer.'),
  'Current Department or Location': T('Where the employee works now.', 'Karachi office'),
  'Other Benefits or No Other Changes': T('Benefit changes, or "no other changes".', 'no other changes'),
  Duration: T('Length of the period.', '3 months'),
  'Review Period': T('Period the recognition covers.', 'Q3 2026'),
  'Leave Type': T('Kind of leave.', 'annual'),
  'Requested Dates': T('Dates of the leave request.', '10–12 December 2026'),
  'Incident Date(s)': T('Date or dates of the incident.', '3 and 5 November 2026'),
  'Discussion Dates': T('Dates of the performance discussions.', '1 and 8 November 2026'),
  'Review Dates': T('Dates of the review meetings.', 'every Friday in December'),
  'Checkpoint Dates': T('Dates of the check-ins.', '15 December and 15 January'),
  'Payment Date or Timeline': T('When the settlement will be paid.', 'within 30 days'),
  Location: T('Where the person worked.', 'Lahore office'),
  'Location or Remote': T('Where the training takes place.', 'Lahore office'),
  'Work Location': T('Where the employee will work.', 'On-site, Lahore'),
  'Work Arrangement': T('How the employee will work after the transfer.', 'on-site, Monday to Friday'),
  'Working Hours': T('Daily working hours.', '9:00 AM – 6:00 PM'),
  'Working Days': T('Working days of the week.', 'Monday to Friday'),
  'Days and Hours': T('Schedule.', 'Monday to Friday, 9:00 AM – 6:00 PM'),
  'Handover Owner': T('Who takes over the work.', 'Ali Raza'),
  'Supervisor Name': T('Internship supervisor.'),
  'Supervisor or Trainer': T('Who runs the training.'),
  Reviewer: T('Who joins the review meetings.', 'Team Lead and HR'),
  'Appeal Contact': T('Who to contact to appeal or correct facts.'),
  'Recipient or Authority': T('Who the letter will be given to.', 'British High Commission'),
  Purpose: T('What the NOC is for.', 'a visa application'),
  Period: T('When the NOC applies.', 'January–March 2027'),
  'Training Program Name': T('Name of the training program.', 'Graduate Trainee Program'),
  'Required Documents': T('Documents the trainee must bring.', 'CNIC copy and degree'),
  'Responsibility 1': T('Main responsibility.', 'client account management'),
  'Responsibility 2': T('Another responsibility.'),
  'Responsibility 3': T('Another responsibility.'),
  'Project or Learning Area 1': T('Main project or learning area.'),
  'Project or Learning Area 2': T('Another project or learning area.'),
  'Project or Learning Area 3': T('Another project or learning area.'),
  'Goal 1': T('Measurable goal.', 'close 10 tickets a week'),
  'Goal 2': T('Measurable goal.'),
  'Goal 3': T('Measurable goal.'),
  'Objective 1 and Target': T('Objective and its target.', 'response time under 4 hours'),
  'Objective 2 and Target': T('Objective and its target.'),
  'Objective 3 and Target': T('Objective and its target.'),
  'Coaching or Resources': T('Support given during the extension.', 'weekly coaching'),
  'Coaching or Training, if applicable': T('Support offered, or "none".', 'a refresher training'),
  'Training, Tools, Coaching or Workload Clarification': T('Support offered during the plan.', 'weekly coaching'),
  'Corrective Action': T('What the employee must do.', 'arrive by 9:00 AM daily'),
  'Specific Standard': T('Standard expected.', 'on-time attendance'),
  'Specific Conduct or Performance Issue': T('The conduct or performance concern.', 'repeated late arrivals'),
  'Specific Achievement or Contribution': T('What the recognition is for.', 'closing the ABC account'),
  'Specific Operational Reason': T('Why the leave cannot be approved.', 'year-end close'),
  'Alternative Offered': T('Alternative offered.', 'approve leave from 20–22 December'),
  'Business Reason or Approved Request': T('Reason for the transfer.', 'your approved request'),
  'Approved Terms or Attached Schedule': T('Pay and benefits, or "as in the attached schedule".', 'as in the attached schedule'),
  'Relocation Support': T('Relocation or travel support, or "not applicable".', 'not applicable'),
  'Notice Arrangement': T('Serve notice, or salary in lieu of notice.', 'You will serve notice until 31 December 2026'),
  'Notice Adjustment or Not Applicable': T('Any change to the notice period.', 'not applicable'),
  'Outstanding Clearance Items, if any': T('Open clearance items, or "in full" when nothing is outstanding.', 'in full'),
  'Outstanding Items, if any': T('Open items, or "none".', 'none'),
  'Assets Returned': T('Status of company property.', 'laptop and ID card returned'),
  'Access Closed': T('Status of system access.', 'all accounts closed'),
  'Handover Completed': T('Status of the handover.', 'handover completed'),
  'Employment End, if applicable': T('End of employment, e.g. "to 30 November 2026". Not needed? Delete it from the letter text.', 'to 30 November 2026'),
  'Deliverables or Assessments': T('What the intern delivered.', 'final project presentation'),
  'Performance, Attendance or Competency Areas': T('Areas being assessed.', 'attendance and code quality'),
  'Documents, Policy Acknowledgments or System Access': T('What is still needed for onboarding.', 'signed policy forms'),
  'Core Topics and Learning Outcomes': LT('What the training covers.'),
  'Variable Pay, Allowances and Benefits': T('Which other pay items this covers.', 'allowances'),
  'One-time Bonus or Recognition Award': T('Kind of award.', 'one-time bonus'),
  'Salary Statement, only with the employee\'s written consent': LT('Salary sentence, only with the employee’s written consent. Otherwise delete it from the letter text.', 'The current gross monthly salary is PKR 150,000.'),
  'Approved Reason, Stated Neutrally and Specifically': LT('Approved reason for termination, stated neutrally.'),
  'Process, Meetings and Dates': LT('Process followed, meetings and their dates.'),
  'Objective Facts, Applicable Policy, Dates and Impact': LT('Facts, the policy breached, dates and impact.'),
  'Precise Allegation, Date, Location and Objective Evidence': LT('What is alleged, when, where, and the evidence.'),
};

/** Field definition for a placeholder (unknown names get a type from their wording). */
export function letterFieldInfo(name: string): LetterFieldInfo {
  const known = FIELDS[name] ?? Object.entries(FIELDS).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  if (known) return { kind: known.kind ?? 'text', hint: known.hint, example: known.example, options: known.options };
  if (/(^|\s)(date|deadline)$/i.test(name.trim())) return { kind: 'date', hint: `The ${name.toLowerCase()} for this letter.` };
  if (/\bmonth$/i.test(name.trim())) return { kind: 'month', hint: `The ${name.toLowerCase()}.` };
  return { kind: 'text', hint: `Text for “${name}” in this letter.` };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "2026-12-01" → "1 December 2026"; "2026-11" → "November 2026". */
export function formatLetterDate(v: string): string {
  if (ISO.test(v)) return new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (MONTH.test(v)) return new Date(`${v}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return v;
}

/**
 * Checks and formats the entered values before they go into the letter: date fields must be real dates (YYYY-MM-DD),
 * month fields YYYY-MM, number fields numbers. Returns the formatted values and any problems.
 */
export function prepareLetterValues(values: Record<string, string>): { values: Record<string, string>; invalid: { field: string; message: string }[] } {
  const out: Record<string, string> = {};
  const invalid: { field: string; message: string }[] = [];
  for (const [k, raw] of Object.entries(values)) {
    const v = raw.trim();
    if (!v) continue;
    const kind = letterFieldInfo(k).kind;
    if (kind === 'date') {
      if (!ISO.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) invalid.push({ field: k, message: 'Choose a date' });
      else out[k] = formatLetterDate(v);
    } else if (kind === 'month') {
      if (!MONTH.test(v)) invalid.push({ field: k, message: 'Choose a month' });
      else out[k] = formatLetterDate(v);
    } else if (kind === 'number') {
      if (!/^\d+(\.\d+)?$/.test(v)) invalid.push({ field: k, message: 'Enter a number' });
      else out[k] = v;
    } else out[k] = v;
  }
  return { values: out, invalid };
}

/* ---------- HR letter PDF design (Settings → HR letters) ---------- */

export const LETTER_FONTS = ['Helvetica', 'Times-Roman'] as const;
export const LETTER_FONT_LABELS: Record<(typeof LETTER_FONTS)[number], string> = { Helvetica: 'Sans serif (Helvetica)', 'Times-Roman': 'Serif (Times)' };
export const LETTER_LOGO_POSITIONS = ['LEFT', 'RIGHT', 'NONE'] as const;
export const LETTER_LOGO_LABELS: Record<(typeof LETTER_LOGO_POSITIONS)[number], string> = { LEFT: 'Left of the company name', RIGHT: 'Right side', NONE: 'Hide logo' };

/** Letterhead design. The company name and logo always come from Company settings. */
export const letterDesignSchema = z.object({
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1e40af'),
  font: z.enum(LETTER_FONTS),
  logoPosition: z.enum(LETTER_LOGO_POSITIONS),
  /** Optional line under the company name: address, phone, registration number. */
  headerText: z.string().trim().max(200),
  /** Optional footer text (page numbers and the reference are always added). */
  footerText: z.string().trim().max(300),
  /** Line above the signer's name for a handwritten signature. */
  signatureLine: z.boolean(),
  /** Print the reference number (LTR-2026-0001) in the header. */
  showReference: z.boolean(),
});
export type LetterDesign = z.infer<typeof letterDesignSchema>;

export const DEFAULT_LETTER_DESIGN: LetterDesign = {
  brandColor: '#1e40af',
  font: 'Helvetica',
  logoPosition: 'LEFT',
  headerText: '',
  footerText: '',
  signatureLine: false,
  showReference: true,
};

export function letterDesign(saved?: Partial<LetterDesign> | Record<string, unknown> | null, fallbackColor?: string): LetterDesign {
  const base = { ...DEFAULT_LETTER_DESIGN, ...(fallbackColor && /^#[0-9a-fA-F]{6}$/.test(fallbackColor) ? { brandColor: fallbackColor } : {}) };
  const r = letterDesignSchema.safeParse({ ...base, ...(saved ?? {}) });
  return r.success ? r.data : base;
}

export const letterDesignPreviewSchema = z.object({ design: letterDesignSchema });
