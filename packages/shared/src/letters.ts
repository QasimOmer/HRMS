import { z } from 'zod';

/**
 * HR letters & emails (plan module HR_LETTERS).
 *
 * The default library below comes from the "HR Professional Letter Templates" and "HR Email Drafts" packs. Every
 * company gets its own editable copy the first time it opens the feature; nothing is shared between companies.
 * Company-specific details from the source packs (names, salaries, sign-off, email address) were replaced with
 * placeholders that are filled from the company, the employee and the person issuing the letter.
 *
 * Template text format: paragraphs separated by a blank line; "## Heading" lines; "- Label: value" detail rows.
 * Placeholders are written [Like This]. The letter's date, recipient, employee ID, subject and sign-off are laid out
 * by the PDF itself, so templates hold the subject line and the body only.
 */

export const LETTER_CATEGORIES = ['HIRING', 'EMPLOYMENT', 'COMPENSATION', 'LEAVE', 'DISCIPLINARY', 'SEPARATION', 'CERTIFICATE'] as const;
export type LetterCategory = (typeof LETTER_CATEGORIES)[number];
export const LETTER_CATEGORY_LABELS: Record<LetterCategory, string> = {
  HIRING: 'Hiring & onboarding',
  EMPLOYMENT: 'Employment changes',
  COMPENSATION: 'Compensation & recognition',
  LEAVE: 'Leave',
  DISCIPLINARY: 'Performance & conduct',
  SEPARATION: 'Separation & exit',
  CERTIFICATE: 'Certificates & verification',
};

/** Where an issued letter is filed in the employee's documents. */
export type LetterDocumentCategory = 'OFFER_LETTER' | 'APPOINTMENT_LETTER' | 'RESIGNATION_LETTER' | 'TERMINATION_LETTER' | 'OTHER_EMPLOYMENT';

export interface DefaultLetterTemplate {
  key: string;
  name: string;
  category: LetterCategory;
  documentCategory: LetterDocumentCategory;
  subject: string;
  body: string;
  emailSubject: string;
  emailBody: string;
}

/* ---------- Email bodies from the email drafts pack (shared wording groups) ---------- */

const SIGN_OFF = 'Best Regards,\n[Sender Name]\n[Sender Title]\n[Company Name]';
const email = (lines: string) => `Dear [First Name],\n\n${lines}\n\n${SIGN_OFF}`;
const E_FORMAL = email(
  'Please find attached the formal communication regarding [Specific Matter] dated [Issue Date]. The document sets out the relevant details, requested action, and response or review timeline.\n\nPlease read the letter carefully and confirm receipt by [Deadline]. You may send any questions, explanation, or supporting documentation directly to [HR Contact].',
);
const E_ISSUED = email('Please find attached your [Document Name] issued on [Issue Date], containing the verified information relevant to your request.\n\nKindly check the details and contact [HR Contact] if any correction is required.');
const E_OFFER = email(
  'We are pleased to share the attached [Document Name], setting out the proposed terms and relevant next steps.\n\nPlease review the document and return your acceptance and requested documentation by [Acceptance Deadline]. If clarification is needed, contact [HR Contact] before signing.',
);
const E_TRANSITION = email(
  'Attached is your [Document Name] dated [Issue Date], confirming the relevant employment transition arrangements and next steps.\n\nPlease review the stated dates, handover or clearance items, and HR contact details. For any discrepancy, respond directly to this email so we can review it promptly.',
);
const E_POSITIVE = email(
  'We are pleased to share the attached [Document Name], effective [Effective Date]. Thank you for your contribution to [Company Name].\n\nPlease review the details and contact [HR Contact] if you have any questions. Where requested, kindly acknowledge receipt by [Deadline].',
);
const E_LEAVE = email('Please find attached the decision regarding your [Leave Type] request for [Requested Dates].\n\nReview the approved arrangement or available alternatives, and coordinate any handover or follow-up with [HR Contact].');

const T = (
  key: string,
  name: string,
  category: LetterCategory,
  documentCategory: LetterDocumentCategory,
  subject: string,
  body: string,
  emailSubject: string,
  emailBody: string,
): DefaultLetterTemplate => ({ key, name, category, documentCategory, subject, body: body.trim(), emailSubject, emailBody });

export const DEFAULT_LETTER_TEMPLATES: DefaultLetterTemplate[] = [
  T('WARNING', 'Warning Letter', 'DISCIPLINARY', 'OTHER_EMPLOYMENT', 'Formal warning regarding [Issue]', `
Dear [First Name],

This letter serves as a formal [First or Final] written warning concerning [Specific Conduct or Performance Issue] identified on [Incident Date(s)]. The concern was discussed with you on [Meeting Date], and your explanation, where provided, has been considered.

The documented concern is as follows: [Objective Facts, Applicable Policy, Dates and Impact]. The expected standard is [Specific Standard]. You are required to [Corrective Action] by [Deadline] and maintain the required standard thereafter.

Your manager will review progress on [Review Date] and provide reasonable support, including [Coaching or Training, if applicable]. Further action, up to and including termination of employment, may be considered in accordance with company policy and applicable law if the concern remains unresolved or recurs.

You may submit a written response to HR by [Response Deadline]. Please acknowledge receipt; acknowledgment confirms delivery, not necessarily agreement.`, 'Formal warning regarding [Issue] | [Company Name]', E_FORMAL),

  T('EXPERIENCE', 'Experience Letter', 'CERTIFICATE', 'OTHER_EMPLOYMENT', 'Employment experience certificate', `
Dear [First Name],

This is to certify that [Employee Full Name], Employee ID [Employee ID], was employed with [Company Name] from [Joining Date] to [Last Working Date] as [Designation] in the [Department] department at [Location].

During this period, the employee's primary responsibilities included [Responsibility 1], [Responsibility 2], and [Responsibility 3]. The employment status at separation was [Employment Type], as reflected in company records.

This certificate is issued upon the employee's request for official use. It confirms factual employment details and does not constitute a reference or guarantee of future performance.`, 'Employment experience certificate | [Company Name]', E_ISSUED),

  T('TRAINING_OFFER', 'Training Offer Letter', 'HIRING', 'OFFER_LETTER', 'Offer of training placement', `
Dear [First Name],

We are pleased to offer you a place in the [Training Program Name] with [Company Name], subject to completion of the onboarding requirements stated below.

The program is scheduled from [Start Date] to [End Date], at [Location or Remote], under [Supervisor or Trainer]. The expected schedule is [Days and Hours]. The training focus will be [Core Topics and Learning Outcomes]. The stipend, if any, will be [Stipend Amount and Currency] per [Month or Program]; otherwise, the program is unpaid, where lawful.

This is a training placement and does not automatically create an employment relationship or guarantee a job offer. Any confidentiality, conduct, safety, attendance, assessment, and data-protection requirements will be shared before commencement.

Please confirm acceptance by [Acceptance Deadline] and provide [Required Documents]. We look forward to supporting your professional development.`, 'Offer of training placement | [Company Name]', E_OFFER),

  T('TERMINATION', 'Termination Letter', 'SEPARATION', 'TERMINATION_LETTER', 'Notice of employment termination', `
Dear [First Name],

This letter confirms that your employment with [Company Name] will end effective [Termination Date]. The reason is [Approved Reason, Stated Neutrally and Specifically], following [Process, Meetings and Dates].

Your [Contractual or Statutory] notice period is [Notice Days] days. [Notice Arrangement]. Your last working day will be [Last Working Date].

Final settlement will include applicable earned salary, approved reimbursements, accrued leave amounts where payable, and any other amounts or lawful deductions, subject to verification. HR will share a written breakdown and payment timeline in accordance with applicable requirements.

Please return company property, complete access and knowledge-transfer handover, and coordinate with [HR Contact]. Confidentiality and other surviving contractual obligations continue as applicable. You may contact [Appeal Contact] regarding the decision or any factual correction.`, 'Notice of employment termination | [Company Name]', E_TRANSITION),

  T('INTERNSHIP_COMPLETION', 'Internship Completion Letter', 'CERTIFICATE', 'OTHER_EMPLOYMENT', 'Certificate of internship completion', `
Dear [First Name],

This is to certify that [Employee Full Name] successfully completed an internship with [Company Name] in [Department] from [Start Date] to [End Date], under the supervision of [Supervisor Name].

The internship covered [Project or Learning Area 1], [Project or Learning Area 2], and [Project or Learning Area 3]. The intern participated in assigned learning and project activities and completed [Deliverables or Assessments].

We appreciate the contribution made during the internship and wish [Employee Full Name] success in future endeavors. This certificate confirms completion of the internship only and does not imply an offer of employment.`, 'Certificate of internship completion | [Company Name]', E_ISSUED),

  T('NOTICE_PERIOD', 'Notice Period Letter', 'SEPARATION', 'OTHER_EMPLOYMENT', 'Confirmation of notice period arrangements', `
Dear [First Name],

With reference to [Your Resignation or the Company Notice] dated [Notice Reference Date], this letter confirms the applicable notice period of [Notice Days] [Calendar or Working] days, commencing on [Notice Start Date] and ending on [Last Working Date], subject to any agreed written variation.

During this period, you are expected to complete normal duties, document open tasks, transfer responsibilities to [Handover Owner], return assigned assets, and support a smooth transition. Any leave or early-release request requires prior written approval.

HR will advise you of the final settlement, relieving documentation, benefits cessation, and exit-clearance process in line with policy and applicable law. Please direct questions to [HR Contact].`, 'Confirmation of notice period arrangements | [Company Name]', E_TRANSITION),

  T('PROMOTION', 'Promotion Letter', 'EMPLOYMENT', 'OTHER_EMPLOYMENT', 'Promotion to [New Designation]', `
Dear [First Name],

We are pleased to confirm your promotion from [Current Designation] to [New Designation], effective [Effective Date], in recognition of your contributions and readiness for expanded responsibilities.

Your new reporting manager will be [Manager Name], and your grade/band will be [New Grade]. Your revised gross/base compensation will be [Amount and Currency] per [Month or Year], with [Other Benefits or No Other Changes], subject to applicable deductions and approved payroll documentation.

Your updated responsibilities and performance goals will be shared by [Goals Date]. All other terms of employment remain unchanged unless separately confirmed in writing. Congratulations on this next step in your career.`, 'Promotion to [New Designation] | [Company Name]', E_POSITIVE),

  T('PROBATION_EXTENSION', 'Probation Extension Letter', 'EMPLOYMENT', 'OTHER_EMPLOYMENT', 'Extension of probationary period', `
Dear [First Name],

Following the probation review held on [Review Date], we are extending your probationary period for [Duration], from [Original End Date] to [Revised End Date], in accordance with your employment terms and applicable law.

The extension is intended to allow additional assessment of [Performance, Attendance or Competency Areas]. The measurable expectations are [Goal 1], [Goal 2], and [Goal 3], with support consisting of [Coaching or Resources] and checkpoints on [Checkpoint Dates].

A final review will take place by [Final Review Date]. Possible outcomes, in line with company policy and applicable law, include confirmation of employment or another appropriate employment decision. Your other contractual terms remain [Unchanged or As Specified].`, 'Extension of probationary period | [Company Name]', E_ISSUED),

  T('PROBATION_COMPLETION', 'Probation Completion Letter', 'EMPLOYMENT', 'OTHER_EMPLOYMENT', 'Confirmation of successful probation', `
Dear [First Name],

We are pleased to inform you that you have successfully completed your probationary period as of [Probation End Date], following a review of your performance and conduct.

Your appointment as [Designation] in [Department] is confirmed with effect from [Effective Date]. Your reporting line, compensation, benefits, and other employment conditions remain as specified in your current contract and any subsequent written amendments.

We appreciate your work to date and look forward to your continued contribution to [Company Name].`, 'Confirmation of successful probation | [Company Name]', E_POSITIVE),

  T('SALARY_REVISION', 'Salary Revision Letter', 'COMPENSATION', 'OTHER_EMPLOYMENT', 'Confirmation of salary revision', `
Dear [First Name],

Following the approved compensation review, we are pleased to confirm that your [Gross or Base] salary will be revised from [Previous Amount and Currency] to [Revised Amount and Currency] per [Month or Year], effective [Effective Date].

The revised amount will appear in payroll for [Payroll Month], subject to applicable taxes, deductions, and payroll cut-off dates. [Variable Pay, Allowances and Benefits] will [Remain Unchanged or Change As Specified].

This change does not alter your designation or other employment terms unless expressly stated. Compensation information should be handled in accordance with applicable company confidentiality rules, without restricting rights protected by law.`, 'Confirmation of salary revision | [Company Name]', E_POSITIVE),

  T('EMPLOYMENT_OFFER', 'Employment Offer Letter', 'HIRING', 'OFFER_LETTER', 'Offer of employment — [Designation]', `
Dear [First Name],

We are pleased to formally offer you the position of [Designation] at [Company Name] on a [Employment Type] basis.

Following our evaluation of your profile, we believe your skills, experience and professional capabilities will be a valuable addition to our organization. We are confident that you will contribute positively to our team and organizational objectives.

## 1. Employment Details

- Position: [Designation]
- Employment Type: [Employment Type]
- Joining Date: [Joining Date]
- Monthly Salary: [Monthly Salary]
- Working Hours: [Working Hours]
- Working Days: [Working Days]
- Work Location: [Work Location]
- Reporting To: [Manager Name]

## 2. Employment Terms & Conditions

Your employment with [Company Name] will be subject to compliance with all applicable laws, regulations and company policies.

You will be expected to maintain professional conduct, respect workplace standards, protect confidential company and client information, and fulfil the responsibilities assigned to your position. You will also be required to review and comply with the company's Code of Conduct and Confidentiality Agreement.

## 3. Offer Acceptance

Please review the details outlined in this offer letter. If you wish to accept this offer, kindly sign and return a copy of this letter as confirmation of your acceptance. Should you have any questions or require clarification regarding any aspect of this offer, please feel free to contact us.

We are delighted at the prospect of having you join [Company Name] and look forward to a mutually successful professional relationship. Congratulations, and welcome to [Company Name]!`, 'Offer of employment — [Designation] | [Company Name]', E_OFFER),

  T('APPOINTMENT', 'Appointment Letter', 'HIRING', 'APPOINTMENT_LETTER', 'Formal appointment as [Designation]', `
Dear [First Name],

Further to your acceptance of the employment offer, [Company Name] confirms your appointment as [Designation] in [Department] effective [Joining Date], reporting to [Manager Name].

Your work location and arrangement will be [Work Location], your standard hours [Working Hours], and your compensation and benefits [Approved Terms or Attached Schedule]. Your probation, notice, confidentiality, data protection, leave, and disciplinary arrangements are governed by your employment agreement, policies provided to you, and applicable law.

Please complete all onboarding formalities and acknowledge receipt of the relevant policies. We welcome you to the organization.`, 'Formal appointment as [Designation] | [Company Name]', E_OFFER),

  T('JOINING_CONFIRMATION', 'Joining Confirmation Letter', 'HIRING', 'OTHER_EMPLOYMENT', 'Confirmation of joining', `
Dear [First Name],

This letter confirms that you have joined [Company Name] as [Designation] in the [Department] department, effective [Joining Date], reporting to [Manager Name].

Your work location is [Work Location] and your standard schedule is [Days and Hours]. Your Employee ID is [Employee ID], and your probation period of [Duration] runs from [Joining Date] to [Probation End Date], subject to your employment terms and applicable law.

Please complete any outstanding onboarding requirements, including [Documents, Policy Acknowledgments or System Access], by [Deadline]. Contact [HR Contact] if any of the details above require correction. We are glad to welcome you to the team.`, 'Confirmation of joining | [Company Name]', E_ISSUED),

  T('RESIGNATION_ACCEPTANCE', 'Resignation Acceptance Letter', 'SEPARATION', 'RESIGNATION_LETTER', 'Acceptance of resignation', `
Dear [First Name],

We acknowledge receipt of your resignation dated [Resignation Date] and confirm its acceptance, subject to the agreed notice and transition arrangements.

Your last working day will be [Last Working Date]. Please finalize your handover with [Handover Owner], return company property, and complete exit formalities by [Clearance Deadline]. Any notice adjustment is [Notice Adjustment or Not Applicable].

Your final settlement and service documentation will be processed under company policy and applicable law. Thank you for your contributions, and we wish you success in your future endeavors.`, 'Acceptance of resignation | [Company Name]', E_TRANSITION),

  T('RELIEVING', 'Relieving Letter', 'SEPARATION', 'OTHER_EMPLOYMENT', 'Relieving confirmation', `
Dear [First Name],

This is to certify that [Employee Full Name], Employee ID [Employee ID], who served as [Designation] in [Department], has been relieved from duties at [Company Name] at the close of business on [Last Working Date].

The employee completed the prescribed separation and handover process [Outstanding Clearance Items, if any]. This letter does not waive any continuing lawful contractual obligations or outstanding claims.

We thank the employee for their service and wish them well.`, 'Relieving confirmation | [Company Name]', E_TRANSITION),

  T('SHOW_CAUSE', 'Show-Cause / Explanation Letter', 'DISCIPLINARY', 'OTHER_EMPLOYMENT', 'Request for written explanation regarding [Issue]', `
Dear [First Name],

We are writing to seek your explanation concerning the following reported matter: [Precise Allegation, Date, Location and Objective Evidence]. No final determination has been made at this stage.

Please provide a written response, together with any relevant information or documents, by [Deadline], to [HR Contact]. You may request reasonable access to the evidence or an opportunity to be heard as provided by policy and applicable law.

The company will review your response fairly before determining whether any further action is warranted. You are expected to preserve relevant records and maintain appropriate confidentiality during the review.`, 'Request for written explanation regarding [Issue] | [Company Name]', E_FORMAL),

  T('PIP', 'Performance Improvement Plan Letter', 'DISCIPLINARY', 'OTHER_EMPLOYMENT', 'Performance improvement plan — [Duration]', `
Dear [First Name],

Following performance discussions on [Discussion Dates], this letter documents a [Duration] performance improvement plan effective [Start Date] through [End Date]. Its purpose is to set clear expectations and provide reasonable support.

Improvement objectives: [Objective 1 and Target], [Objective 2 and Target], and [Objective 3 and Target]. Support: [Training, Tools, Coaching or Workload Clarification]. Reviews will occur on [Review Dates] with [Reviewer].

At the end of the review period, the company will assess documented progress and determine next steps under applicable policies and law. Please share any obstacles or accommodation requests promptly, and acknowledge receipt of this plan.`, 'Performance improvement plan — [Duration] | [Company Name]', E_FORMAL),

  T('TRANSFER', 'Transfer / Relocation Letter', 'EMPLOYMENT', 'OTHER_EMPLOYMENT', 'Confirmation of transfer to [New Team or Location]', `
Dear [First Name],

We confirm your transfer from [Current Department or Location] to [New Team or Location], effective [Effective Date], for [Business Reason or Approved Request]. Your new title and reporting manager will be [New Designation] and [New Manager Name].

Your compensation and benefits will [Remain Unchanged or Be Amended As Listed]. The expected work arrangement is [Work Arrangement], and approved relocation or travel support, if applicable, is [Relocation Support].

Please agree a transition plan with both managers by [Transition Plan Date]. Any material changes to contractual terms are subject to required consultation and written agreement under applicable law.`, 'Confirmation of transfer to [New Team or Location] | [Company Name]', E_ISSUED),

  T('RECOGNITION', 'Bonus / Recognition Letter', 'COMPENSATION', 'OTHER_EMPLOYMENT', 'Recognition award confirmation', `
Dear [First Name],

In recognition of [Specific Achievement or Contribution] during [Review Period], [Company Name] is pleased to award you a [One-time Bonus or Recognition Award] of [Amount and Currency].

The award will be processed through [Payroll Month] and is subject to applicable taxes, deductions, and the approved bonus policy. Unless explicitly stated in a written policy or contract, this award does not create an entitlement to future awards.

Thank you for your professionalism and contribution to the team.`, 'Recognition award confirmation | [Company Name]', E_POSITIVE),

  T('LEAVE_APPROVAL', 'Leave Approval Letter', 'LEAVE', 'OTHER_EMPLOYMENT', 'Approval of [Leave Type] leave', `
Dear [First Name],

With reference to your [Leave Type] leave request submitted on [Request Date], we are pleased to confirm approval for [Number of Days] day(s), from [Start Date] to [End Date]. You are expected to resume duties on [Return Date].

The approved leave will be recorded as [Paid, Unpaid or Partly Paid] and adjusted against your [Leave Type] balance in accordance with company policy and applicable law. Your remaining balance after this leave will be [Remaining Balance].

Please complete the agreed handover with [Handover Owner] before your leave begins and keep [HR Contact] informed of any change to your return date. Any extension requires prior written approval.`, 'Approval of [Leave Type] leave | [Company Name]', E_LEAVE),

  T('LEAVE_REJECTION', 'Leave Rejection / Deferral Letter', 'LEAVE', 'OTHER_EMPLOYMENT', 'Update on [Leave Type] leave request', `
Dear [First Name],

We have reviewed your [Leave Type] leave request for [Requested Dates], submitted on [Request Date]. Regrettably, the request cannot be approved for the requested dates because [Specific Operational Reason].

As an alternative, we can [Alternative Offered]. This decision does not reduce your accrued leave balance or any leave entitlement protected by applicable law.

If your request relates to a medical, family, or other emergency, please inform [HR Contact] so it can be reconsidered on its facts. You may discuss this decision with HR or submit a revised request through the HRMS leave system.`, 'Update on [Leave Type] leave request | [Company Name]', E_LEAVE),

  T('EMPLOYMENT_VERIFICATION', 'Employment Verification Letter', 'CERTIFICATE', 'OTHER_EMPLOYMENT', 'Employment verification — [Employee Full Name]', `
To Whom It May Concern,

This is to confirm that [Employee Full Name], Employee ID [Employee ID], is [Currently Employed or Was Employed] with [Company Name] as [Designation] in the [Department] department since [Joining Date] [Employment End, if applicable].

The employment status is [Employment Type]. [Salary Statement, only with the employee's written consent]

This letter is issued at the employee's request for submission to [Recipient or Authority] and confirms factual employment details only. For verification, please contact [HR Contact] at [HR Email].`, 'Employment verification — [Employee Full Name] | [Company Name]', E_ISSUED),

  T('NOC', 'No Objection Certificate (NOC)', 'CERTIFICATE', 'OTHER_EMPLOYMENT', 'No objection certificate for [Purpose]', `
Dear [First Name],

This is to certify that [Employee Full Name], Employee ID [Employee ID], is employed with [Company Name] as [Designation] since [Joining Date].

Subject to the limits stated here, the company has no objection to [Purpose] during [Period]. This certificate does not alter employment obligations, approve conflicting work, or guarantee approval by any external authority.

Issued upon request for submission to [Recipient or Authority].`, 'No objection certificate for [Purpose] | [Company Name]', E_ISSUED),

  T('CONTRACT_RENEWAL', 'Contract Renewal Letter', 'EMPLOYMENT', 'OTHER_EMPLOYMENT', 'Renewal of fixed-term employment agreement', `
Dear [First Name],

We are pleased to confirm our proposal to renew your fixed-term employment agreement for the period [New Start Date] through [New End Date], subject to your written acceptance and any required approvals.

Your designation, reporting manager, compensation, benefits, and work arrangement will be [Unchanged or Revised Terms]. The remaining conditions of your employment agreement will continue except where amended in the attached renewal schedule.

Please countersign and return this letter by [Acceptance Deadline]. This renewal does not waive any rights under applicable employment law.`, 'Renewal of fixed-term employment agreement | [Company Name]', E_OFFER),

  T('EXIT_CLEARANCE', 'Exit Clearance / Full and Final Settlement Letter', 'SEPARATION', 'OTHER_EMPLOYMENT', 'Exit clearance and settlement statement', `
Dear [First Name],

Following your separation effective [Last Working Date], this letter summarizes your exit-clearance status as of [Issue Date]: [Assets Returned], [Access Closed], [Handover Completed], and [Outstanding Items, if any].

Your proposed final settlement comprises earned salary [Earned Salary], accrued leave payable [Leave Encashment], approved expenses [Approved Expenses], other entitlements [Other Entitlements], and lawful deductions [Deductions], resulting in a net amount of [Net Settlement Amount and Currency], subject to reconciliation.

Payment is scheduled for [Payment Date or Timeline] in accordance with applicable law. A detailed itemized statement will be provided, and you may raise any discrepancy with [HR Contact] without forfeiting statutory rights.`, 'Exit clearance and settlement statement | [Company Name]', E_TRANSITION),
];

/* ---------- Placeholders ---------- */

const PLACEHOLDER = /\[([^[\]\n]{1,100})\]/g;

/** Every distinct [Placeholder] in the given texts, in order of appearance. */
export function letterPlaceholders(...texts: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const m of (t ?? '').matchAll(PLACEHOLDER)) if (!out.includes(m[1]!.trim())) out.push(m[1]!.trim());
  return out;
}

/** Replaces [Placeholders] that have a non-empty value (case-insensitive name match); others are left as they are. */
export function fillPlaceholders(text: string, values: Record<string, string | null | undefined>): string {
  const map = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), v]));
  return text.replace(PLACEHOLDER, (all, name: string) => {
    const v = map.get(name.trim().toLowerCase());
    return v !== undefined && v !== null && String(v).trim() !== '' ? String(v).trim() : all;
  });
}

/** Values the HRMS fills in automatically (any of them can still be changed before issuing). */
export interface LetterContext {
  company: { name: string };
  employee: { fullName: string; employeeCode: string; email: string; designation: string; departmentName: string; joiningDate: string | null; exitDate: string | null; managerName: string | null };
  sender: { name: string; title: string; email: string };
  templateName: string;
  issueDate: string; // formatted, e.g. "1 December 2026"
}

export function autoLetterValues(c: LetterContext): Record<string, string> {
  const first = c.employee.fullName.trim().split(/\s+/)[0] ?? c.employee.fullName;
  const v: Record<string, string> = {
    'Issue Date': c.issueDate,
    'Company Name': c.company.name,
    'Employee Full Name': c.employee.fullName,
    'Employee / Candidate Full Name': c.employee.fullName,
    'First Name': first,
    'Employee / Candidate First Name': first,
    'Employee ID': c.employee.employeeCode,
    'Recipient Email': c.employee.email,
    Designation: c.employee.designation,
    'Current Designation': c.employee.designation,
    Department: c.employee.departmentName,
    'Document Name': c.templateName,
    'Sender Name': c.sender.name,
    'Sender Title': c.sender.title,
    'HR Contact': c.sender.name && c.sender.email ? `${c.sender.name} (${c.sender.email})` : c.sender.email,
    'HR Email': c.sender.email,
  };
  if (c.employee.joiningDate) v['Joining Date'] = c.employee.joiningDate;
  if (c.employee.exitDate) v['Last Working Date'] = c.employee.exitDate;
  if (c.employee.managerName) v['Manager Name'] = c.employee.managerName;
  return v;
}

/* ---------- Schemas ---------- */

const text = (max: number) => z.string().trim().min(1).max(max);

export const letterTemplateSchema = z.object({
  name: text(120),
  category: z.enum(LETTER_CATEGORIES),
  subject: text(200),
  body: text(20000),
  emailSubject: text(250),
  emailBody: text(10000),
  isActive: z.boolean().default(true),
});
export type LetterTemplateInput = z.infer<typeof letterTemplateSchema>;

/** Issue (or preview) a letter: the final, edited texts and the values for every placeholder. */
export const issueLetterSchema = z.object({
  templateId: z.uuid(),
  employeeId: z.uuid(),
  subject: text(200),
  body: text(20000),
  emailSubject: text(250),
  emailBody: text(10000),
  values: z.record(z.string().max(100), z.string().max(2000)).default({}),
  /** Generated when the issue form opens: a repeated or double-clicked submission returns the first letter. */
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});
export type IssueLetterInput = z.infer<typeof issueLetterSchema>;

export const letterPreviewSchema = issueLetterSchema.omit({ requestKey: true });
