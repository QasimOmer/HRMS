import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  DEFAULT_LETTER_TEMPLATES,
  PERMISSIONS as P,
  ROLE_LABELS,
  autoLetterValues,
  formatLetterDate,
  letterDesign,
  prepareLetterValues,
  fillPlaceholders,
  letterPlaceholders,
  payslipTemplate,
  type IssueLetterInput,
  type LetterDesign,
  type LetterTemplateInput,
} from '@hrms/shared';
import { and, asc, desc, eq, ilike, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { currentUser } from '../../common/context';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { like, one } from '../../common/util';
import { todayIn } from '../../common/tz';
import { JobsService } from '../../core/jobs.service';
import { MailService } from '../../core/mail.service';
import { NotificationsService } from '../../core/notifications.service';
import { StorageService } from '../../core/storage.service';
import { DbService } from '../../db/db.service';
import { departments, employeeDocuments, employees, issuedLetters, letterTemplates, tenants, users } from '../../db/schema';
import { renderLetterPdf, type LetterPdfData } from './letter.pdf';

const manager = alias(employees, 'manager');
const issuer = alias(employees, 'issuer');
/** Failed letter emails are retried automatically this many times, then wait for HR to retry. */
const AUTO_EMAIL_ATTEMPTS = 3;
const emailOk = (e: string) => z.email().safeParse(e).success;

/**
 * HR letters & emails. Every query runs in the signed-in company's transaction (row-level security), so templates,
 * letters and files of one company are never visible to another. Templates are copied from the default library into
 * each company the first time it uses the feature and are then the company's own.
 */
@Injectable()
export class LettersService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Letters');

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly notify: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    this.jobs.register('letter-email', (p) => this.sendEmail(p.tenantId as string, p.letterId as string));
  }

  /* ---------------- Templates ---------------- */

  /** Copies any default template the company doesn't have yet (first use, or library templates added later). */
  async ensureTemplates() {
    const tx = this.db.tx;
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(letterTemplates).where(isNotNull(letterTemplates.key))) as [{ n: number }];
    if (n >= DEFAULT_LETTER_TEMPLATES.length) return;
    const tenantId = currentUser().tenantId;
    await tx
      .insert(letterTemplates)
      .values(DEFAULT_LETTER_TEMPLATES.map((t, i) => ({ tenantId, key: t.key, name: t.name, category: t.category, documentCategory: t.documentCategory, subject: t.subject, body: t.body, emailSubject: t.emailSubject, emailBody: t.emailBody, sortOrder: i + 1 })))
      .onConflictDoNothing();
  }

  async templates() {
    await this.ensureTemplates();
    const rows = await this.db.tx.select().from(letterTemplates).orderBy(asc(letterTemplates.sortOrder), asc(letterTemplates.name));
    return rows.map((r) => ({ ...r, isDefault: !!r.key, modified: this.modified(r) }));
  }

  private modified(r: typeof letterTemplates.$inferSelect) {
    const d = r.key ? DEFAULT_LETTER_TEMPLATES.find((x) => x.key === r.key) : null;
    return !d || d.name !== r.name || d.subject !== r.subject || d.body !== r.body || d.emailSubject !== r.emailSubject || d.emailBody !== r.emailBody || d.category !== r.category;
  }

  async template(id: string) {
    await this.ensureTemplates();
    return one(await this.db.tx.select().from(letterTemplates).where(eq(letterTemplates.id, id)), 'Letter template');
  }

  async createTemplate(input: LetterTemplateInput) {
    const tx = this.db.tx;
    const [{ max }] = (await tx.select({ max: sql<number>`coalesce(max(${letterTemplates.sortOrder}), 0)::int` }).from(letterTemplates)) as [{ max: number }];
    return one(await tx.insert(letterTemplates).values({ ...input, tenantId: currentUser().tenantId, key: null, sortOrder: max + 1, updatedByUserId: currentUser().userId }).returning());
  }

  async updateTemplate(id: string, input: LetterTemplateInput) {
    await this.template(id);
    return one(await this.db.tx.update(letterTemplates).set({ ...input, updatedByUserId: currentUser().userId }).where(eq(letterTemplates.id, id)).returning());
  }

  /** Back to the library wording (library templates only). */
  async resetTemplate(id: string) {
    const t = await this.template(id);
    const d = DEFAULT_LETTER_TEMPLATES.find((x) => x.key === t.key);
    if (!d) throw badRequest('Only templates from the default library can be reset', 'NOT_DEFAULT');
    return one(
      await this.db.tx
        .update(letterTemplates)
        .set({ name: d.name, category: d.category, documentCategory: d.documentCategory, subject: d.subject, body: d.body, emailSubject: d.emailSubject, emailBody: d.emailBody, isActive: true, updatedByUserId: currentUser().userId })
        .where(eq(letterTemplates.id, id))
        .returning(),
    );
  }

  /** Templates the company made itself can be deleted; library templates are switched off instead. */
  async deleteTemplate(id: string) {
    const t = await this.template(id);
    if (t.key) throw badRequest('Library templates cannot be deleted. Switch it off instead.', 'IS_DEFAULT');
    await this.db.tx.delete(letterTemplates).where(eq(letterTemplates.id, id));
    return { id, deleted: true };
  }

  /* ---------------- Drafting ---------------- */

  /** Company, employee and sender details the letter fills in automatically. */
  private async context(employeeId: string, templateName: string) {
    const tx = this.db.tx;
    const u = currentUser();
    const [t] = await tx.select({ name: tenants.name, timezone: tenants.timezone, logoFileId: tenants.logoFileId, settings: tenants.settings }).from(tenants).where(eq(tenants.id, u.tenantId));
    const [e] = await tx
      .select({ id: employees.id, fullName: employees.fullName, employeeCode: employees.employeeCode, email: employees.email, designation: employees.designation, departmentName: departments.name, joiningDate: employees.joiningDate, exitDate: employees.exitDate, managerName: manager.fullName, userId: employees.userId })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(manager, eq(manager.id, employees.reportingManagerId))
      .where(eq(employees.id, employeeId));
    if (!e || !t) throw notFound('Employee');
    const [me] = u.employeeId ? await tx.select({ name: issuer.fullName, title: issuer.designation }).from(issuer).where(eq(issuer.id, u.employeeId)) : [];
    // Dates are handed to the form as YYYY-MM-DD (date pickers) and formatted when the letter is composed.
    const issueDate = todayIn(t.timezone);
    const senderTitle = me?.title ?? (u.roles.includes('SUPER_ADMIN') ? ROLE_LABELS.SUPER_ADMIN : u.roles.includes('HR') ? 'Human Resources' : u.roles.includes('OPERATIONS') ? 'Operations' : '');
    const values = autoLetterValues({
      company: { name: t.name },
      employee: { fullName: e.fullName, employeeCode: e.employeeCode, email: e.email, designation: e.designation, departmentName: e.departmentName, joiningDate: e.joiningDate, exitDate: e.exitDate, managerName: e.managerName },
      sender: { name: me?.name ?? '', title: senderTitle, email: u.email },
      templateName,
      issueDate,
    });
    return { tenant: t, employee: e, values, issueDate, sender: { name: me?.name ?? '', title: senderTitle } };
  }

  /** The template for one employee with everything known filled in, and the fields still to complete. */
  async draft(templateId: string, employeeId: string) {
    const t = await this.template(templateId);
    if (!t.isActive) throw badRequest('This template is switched off', 'TEMPLATE_INACTIVE');
    const c = await this.context(employeeId, t.name);
    const placeholders = letterPlaceholders(t.subject, t.body, t.emailSubject, t.emailBody);
    const auto = Object.fromEntries(placeholders.flatMap((p) => {
      const v = Object.entries(c.values).find(([k]) => k.toLowerCase() === p.toLowerCase())?.[1];
      return v ? [[p, v]] : [];
    }));
    return {
      template: { id: t.id, name: t.name, category: t.category, subject: t.subject, body: t.body, emailSubject: t.emailSubject, emailBody: t.emailBody },
      employee: { id: c.employee.id, fullName: c.employee.fullName, employeeCode: c.employee.employeeCode, email: c.employee.email, emailValid: emailOk(c.employee.email) },
      placeholders,
      values: auto,
      autoFilled: Object.keys(auto),
    };
  }

  /** Final texts: every placeholder filled from the form values, then the automatic ones. */
  private async compose(input: Omit<IssueLetterInput, 'requestKey'>) {
    const t = await this.template(input.templateId);
    if (!t.isActive) throw badRequest('This template is switched off', 'TEMPLATE_INACTIVE');
    const c = await this.context(input.employeeId, t.name);
    const entered = { ...c.values, ...Object.fromEntries(Object.entries(input.values).filter(([, v]) => v.trim() !== '')) };
    // Date fields must be real dates, number fields numbers; dates are printed as "1 December 2026".
    const { values, invalid } = prepareLetterValues(entered);
    const out = {
      subject: fillPlaceholders(input.subject, values),
      body: fillPlaceholders(input.body, values),
      emailSubject: fillPlaceholders(input.emailSubject, values),
      emailBody: fillPlaceholders(input.emailBody, values),
    };
    const missing = letterPlaceholders(out.subject, out.body, out.emailSubject, out.emailBody);
    const sender = { name: values['Sender Name'] ?? c.sender.name, title: values['Sender Title'] ?? c.sender.title };
    const issueDate = values['Issue Date'] ?? formatLetterDate(c.issueDate);
    return { t, c, values, out, missing, invalid, sender, issueDate };
  }

  private async branding(tenant: { name: string; logoFileId: string | null; settings: { payslipTemplate?: Record<string, unknown>; letterDesign?: Record<string, unknown> } }) {
    let logo: LetterPdfData['logo'] = null;
    if (tenant.logoFileId) {
      try {
        const f = await this.storage.read(tenant.logoFileId);
        logo = { buffer: f.buffer, mimeType: f.mimeType };
      } catch (e) {
        this.logger.warn(`Company logo unavailable for letters: ${(e as Error).message}`);
      }
    }
    // Settings → HR letters design; until it's saved, the salary slip brand colour keeps letters on-brand.
    return { logo, design: letterDesign(tenant.settings.letterDesign, payslipTemplate(tenant.settings.payslipTemplate).primaryColor) };
  }

  /** PDF with the current text; nothing is saved or sent. Unfilled fields stay visible as [Placeholders]. */
  async preview(input: Omit<IssueLetterInput, 'requestKey'>) {
    const { c, out, sender, issueDate } = await this.compose(input);
    const b = await this.branding(c.tenant);
    return renderLetterPdf({ company: c.tenant.name, ...b, referenceNo: 'PREVIEW', issueDate, recipientName: c.employee.fullName, employeeCode: c.employee.employeeCode, subject: out.subject, body: out.body, senderName: sender.name, senderTitle: sender.title, draft: true });
  }

  /* ---------------- Letterhead design (Settings → HR letters) ---------------- */

  async design() {
    const [t] = await this.db.tx.select({ name: tenants.name, logoFileId: tenants.logoFileId, settings: tenants.settings }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    return (await this.branding(t!)).design;
  }

  async saveDesign(design: LetterDesign) {
    const tx = this.db.tx;
    const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    await tx.update(tenants).set({ settings: { ...t!.settings, letterDesign: design } }).where(eq(tenants.id, currentUser().tenantId));
    return this.design();
  }

  /** Sample letter in the given (unsaved) design: example text, nothing stored or sent. */
  async previewDesign(design: LetterDesign) {
    const [t] = await this.db.tx.select({ name: tenants.name, timezone: tenants.timezone, logoFileId: tenants.logoFileId, settings: tenants.settings }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    const b = await this.branding(t!);
    const sample = DEFAULT_LETTER_TEMPLATES.find((x) => x.key === 'PROMOTION')!;
    const values = { 'First Name': 'Ayesha', 'Current Designation': 'Associate Developer', 'New Designation': 'Senior Developer', 'Effective Date': '1 January 2027', 'Manager Name': 'Qasim Omer', 'New Grade': 'L4', 'Amount and Currency': 'PKR 150,000', 'Month or Year': 'month', 'Other Benefits or No Other Changes': 'no other changes', 'Goals Date': '15 January 2027' };
    return renderLetterPdf({ company: t!.name, logo: b.logo, design, referenceNo: 'LTR-SAMPLE', issueDate: formatLetterDate(todayIn(t!.timezone)), recipientName: 'Ayesha Khan', employeeCode: 'EMP-0001', subject: fillPlaceholders(sample.subject, values), body: fillPlaceholders(sample.body, values), senderName: 'Moon Arif', senderTitle: 'HR & Operations Manager', draft: true });
  }

  /* ---------------- Issuing ---------------- */

  /**
   * Issue a letter: PDF on the letterhead, filed in the employee's documents, recorded in the register, one in-app
   * notification to that employee and one email (after the transaction commits) to their registered address.
   * The same `requestKey` returns the first letter instead of issuing again.
   */
  async issue(input: IssueLetterInput) {
    const tx = this.db.tx;
    const u = currentUser();
    const existing = await this.byRequestKey(input.requestKey);
    if (existing) return { ...existing, duplicate: true };

    const { t, c, values, out, missing, invalid, sender, issueDate } = await this.compose(input);
    if (invalid.length) throw new BadRequestException({ message: `Check these fields: ${invalid.map((i) => `${i.field} (${i.message.toLowerCase()})`).join(', ')}`, code: 'INVALID_FIELDS', details: { invalid } });
    if (missing.length) throw new BadRequestException({ message: `Fill in every field before issuing: ${missing.map((m) => `[${m}]`).join(', ')}`, code: 'MISSING_FIELDS', details: { missing } });
    if (!emailOk(c.employee.email)) throw badRequest(`${c.employee.fullName}'s registered email (${c.employee.email}) is not a valid address. Correct it in Edit employee first.`, 'INVALID_EMAIL');

    // One issue at a time per company: keeps reference numbers sequential and makes the duplicate check final.
    await tx.execute(sql`select id from tenants where id = ${u.tenantId} for update`);
    const again = await this.byRequestKey(input.requestKey);
    if (again) return { ...again, duplicate: true };
    const year = new Date().getUTCFullYear();
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(issuedLetters).where(sql`${issuedLetters.referenceNo} like ${`LTR-${year}-%`}`)) as [{ n: number }];
    const referenceNo = `LTR-${year}-${String(n + 1).padStart(4, '0')}`;

    const b = await this.branding(c.tenant);
    const pdf = await renderLetterPdf({ company: c.tenant.name, ...b, referenceNo, issueDate, recipientName: c.employee.fullName, employeeCode: c.employee.employeeCode, subject: out.subject, body: out.body, senderName: sender.name, senderTitle: sender.title });
    const safe = t.name.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    const file = await this.storage.saveGenerated(u.tenantId, pdf, `${safe}-${referenceNo}-${c.employee.employeeCode}.pdf`, 'application/pdf');
    const [doc] = await tx
      .insert(employeeDocuments)
      .values({ tenantId: u.tenantId, employeeId: c.employee.id, fileId: file.id, category: t.documentCategory, title: `${t.name} (${referenceNo})`, source: 'HR', uploadedByUserId: u.userId })
      .returning({ id: employeeDocuments.id });
    const [letter] = await tx
      .insert(issuedLetters)
      .values({
        tenantId: u.tenantId,
        referenceNo,
        templateId: t.id,
        templateName: t.name,
        category: t.category,
        employeeId: c.employee.id,
        subject: out.subject,
        body: out.body,
        values,
        pdfFileId: file.id,
        documentId: doc!.id,
        emailTo: c.employee.email,
        emailSubject: out.emailSubject,
        emailBody: out.emailBody,
        requestKey: input.requestKey,
        issuedByUserId: u.userId,
      })
      .returning();
    // In-app notification for the selected employee only (their own login), linking to their documents.
    await this.notify.notifyEmployees([c.employee.id], { type: 'letter.issued', title: `${t.name} issued to you`, body: `${out.subject} · ${referenceNo}`, link: '/profile?tab=documents' });
    await this.jobs.enqueue('letter-email', { tenantId: u.tenantId, letterId: letter!.id }, { dedupeKey: `letter-email:${letter!.id}:1` });
    return { ...(await this.byId(letter!.id)), duplicate: false };
  }

  private async byRequestKey(requestKey: string) {
    const [r] = await this.db.tx.select({ id: issuedLetters.id }).from(issuedLetters).where(eq(issuedLetters.requestKey, requestKey));
    return r ? this.byId(r.id) : null;
  }

  private registerSelect() {
    return this.db.tx
      .select({
        id: issuedLetters.id,
        referenceNo: issuedLetters.referenceNo,
        templateName: issuedLetters.templateName,
        category: issuedLetters.category,
        subject: issuedLetters.subject,
        employeeId: issuedLetters.employeeId,
        employeeName: employees.fullName,
        employeeCode: employees.employeeCode,
        emailTo: issuedLetters.emailTo,
        emailStatus: issuedLetters.emailStatus,
        emailAttempts: issuedLetters.emailAttempts,
        emailSentAt: issuedLetters.emailSentAt,
        emailError: issuedLetters.emailError,
        documentId: issuedLetters.documentId,
        issuedAt: issuedLetters.issuedAt,
        issuedByEmail: users.email,
      })
      .from(issuedLetters)
      .innerJoin(employees, eq(employees.id, issuedLetters.employeeId))
      .leftJoin(users, eq(users.id, issuedLetters.issuedByUserId));
  }

  async byId(id: string) {
    return one(await this.registerSelect().where(eq(issuedLetters.id, id)), 'Letter');
  }

  /** The company's register (people who issue letters), newest first. */
  async register(q: { search?: string; employeeId?: string; limit?: number }) {
    const conds: SQL[] = [];
    if (q.employeeId) conds.push(eq(issuedLetters.employeeId, q.employeeId));
    if (q.search) conds.push(or(ilike(employees.fullName, like(q.search)), ilike(issuedLetters.referenceNo, like(q.search)), ilike(issuedLetters.templateName, like(q.search)), ilike(issuedLetters.subject, like(q.search)))!);
    return this.registerSelect().where(conds.length ? and(...conds) : undefined).orderBy(desc(issuedLetters.issuedAt)).limit(q.limit ?? 200);
  }

  /** Letters issued to the signed-in employee. */
  async mine(limit = 20) {
    const employeeId = currentUser().employeeId;
    if (!employeeId) return [];
    return this.registerSelect().where(eq(issuedLetters.employeeId, employeeId)).orderBy(desc(issuedLetters.issuedAt)).limit(limit);
  }

  /** Numbers for the dashboard and the Compliance tab. */
  async summary() {
    const [s] = (await this.db.tx
      .select({
        total: sql<number>`count(*)::int`,
        thisMonth: sql<number>`count(*) filter (where ${issuedLetters.issuedAt} >= date_trunc('month', now()))::int`,
        emailFailed: sql<number>`count(*) filter (where ${issuedLetters.emailStatus} = 'FAILED')::int`,
      })
      .from(issuedLetters)) as [{ total: number; thisMonth: number; emailFailed: number }];
    return { ...s, recent: await this.register({ limit: 5 }) };
  }

  /** The PDF: issuers see any letter of the company; employees only their own. */
  async pdf(id: string) {
    const u = currentUser();
    const [l] = await this.db.tx.select({ employeeId: issuedLetters.employeeId, pdfFileId: issuedLetters.pdfFileId }).from(issuedLetters).where(eq(issuedLetters.id, id));
    if (!l?.pdfFileId) throw notFound('Letter');
    if (l.employeeId !== u.employeeId && !u.permissions.has(P.LETTERS_ISSUE)) throw forbidden();
    return this.storage.stream(l.pdfFileId, 'attachment');
  }

  /** HR retries a failed email (refused while one is queued or after it was delivered, so nobody gets it twice). */
  async retryEmail(id: string) {
    const [l] = await this.db.tx
      .update(issuedLetters)
      .set({ emailStatus: 'QUEUED', emailError: null })
      .where(and(eq(issuedLetters.id, id), eq(issuedLetters.emailStatus, 'FAILED')))
      .returning({ id: issuedLetters.id, attempts: issuedLetters.emailAttempts });
    if (!l) throw badRequest('Only a failed email can be retried', 'NOT_FAILED');
    await this.jobs.enqueue('letter-email', { tenantId: currentUser().tenantId, letterId: id }, { dedupeKey: `letter-email:${id}:retry:${l.attempts}:${Date.now()}` });
    return this.byId(id);
  }

  /** Job: email the letter PDF to the employee. The row lock stops two workers sending the same email. */
  async sendEmail(tenantId: string, letterId: string) {
    const outcome = await this.db.inTenant(tenantId, async (tx) => {
      await tx.execute(sql`select id from issued_letters where id = ${letterId} for update`);
      const [l] = await tx.select().from(issuedLetters).where(eq(issuedLetters.id, letterId));
      if (!l || l.emailStatus === 'SENT' || !l.pdfFileId) return { retry: false };
      const attempts = l.emailAttempts + 1;
      try {
        if (!emailOk(l.emailTo)) throw new Error(`Invalid email address: ${l.emailTo}`);
        const file = await this.storage.read(l.pdfFileId);
        await this.mail.deliverWithAttachments({ to: l.emailTo, subject: l.emailSubject, text: l.emailBody }, [{ filename: file.name, content: file.buffer, contentType: 'application/pdf' }]);
        await tx.update(issuedLetters).set({ emailStatus: 'SENT', emailSentAt: new Date(), emailAttempts: attempts, emailError: null }).where(eq(issuedLetters.id, letterId));
        return { retry: false };
      } catch (e) {
        const err = (e as Error).message.slice(0, 500);
        await tx.update(issuedLetters).set({ emailStatus: 'FAILED', emailAttempts: attempts, emailError: err }).where(eq(issuedLetters.id, letterId));
        return { retry: attempts < AUTO_EMAIL_ATTEMPTS && !err.startsWith('Invalid email'), error: err };
      }
    });
    if (outcome.retry) throw new Error(`Letter email failed: ${outcome.error}`);
  }

}
