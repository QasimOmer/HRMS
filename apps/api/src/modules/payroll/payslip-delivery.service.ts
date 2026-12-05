import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { AllowanceDetail } from './payroll.logic';
import { PERMISSIONS as P, payslipAutomation, payslipDuePeriod, payslipEmail, payslipTemplate, type PayslipTemplate } from '@hrms/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { als } from '../../common/context';
import { badRequest } from '../../common/errors';
import { localDate, localMinutes } from '../../common/tz';
import { JobsService } from '../../core/jobs.service';
import { MailService } from '../../core/mail.service';
import { NotificationsService } from '../../core/notifications.service';
import { StorageService } from '../../core/storage.service';
import { DbService } from '../../db/db.service';
import { employees, payrollRuns, payslipDeliveries, payslipDispatches, payslips, tenants } from '../../db/schema';
import { renderPayslipPdf, type PayslipPdfData } from './payslip.pdf';

type Trigger = 'AUTO' | 'MANUAL' | 'RETRY';
/** An email attempt that failed this many times stays FAILED until HR retries it. */
const AUTO_EMAIL_ATTEMPTS = 3;
const SENDABLE_RUN_STATUSES = ['APPROVED', 'PAID'] as const;

/**
 * D1 – salary slip PDFs and emails, on top of the existing payroll runs.
 *  - Only approved (or paid) payroll is processed; the figures are the run's payslips (basic, allowances, overtime,
 *    bonuses, incentives, loans, deductions…) exactly as calculated and approved.
 *  - One current PDF per payslip (unique index), stored with the design it was generated with.
 *  - Emails go through the job queue: they are only sent after the database change commits, retried on failure,
 *    and never sent twice for the same queued request.
 *  - Approval (payroll_runs.status), payment (Mark as paid) and email delivery are separate: sending never marks pay as paid.
 */
@Injectable()
export class PayslipDeliveryService implements OnApplicationBootstrap {
  private readonly logger = new Logger('PayslipDelivery');

  constructor(
    private readonly db: DbService,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly storage: StorageService,
    private readonly notify: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    this.jobs.register('payslip-auto', (p) => this.runAuto(p.tenantId as string, p.period as string, p.date as string));
    this.jobs.register('payslip-email', (p) => this.sendEmail(p.tenantId as string, p.deliveryId as string));
  }

  private tenantId(): string {
    const id = als.getStore()?.tenantId;
    if (!id) throw new Error('No tenant context');
    return id;
  }

  /** Company name, logo, currency and time zone from Company Settings, plus the saved slip design. */
  async branding(): Promise<{ name: string; currency: string; timezone: string; template: PayslipTemplate; logo: { buffer: Buffer; mimeType: string } | null; website: string | null }> {
    const [t] = await this.db.tx.select().from(tenants).where(eq(tenants.id, this.tenantId()));
    if (!t) throw new Error('Company not found');
    let logo: { buffer: Buffer; mimeType: string } | null = null;
    if (t.logoFileId) {
      try {
        const f = await this.storage.read(t.logoFileId);
        logo = { buffer: f.buffer, mimeType: f.mimeType };
      } catch (e) {
        this.logger.warn(`Company logo unavailable for salary slips: ${(e as Error).message}`);
      }
    }
    return { name: t.name, currency: t.currency, timezone: t.timezone, template: payslipTemplate(t.settings.payslipTemplate), logo, website: t.settings.companyWebsite || null };
  }

  /** PDF data for one payslip (employee details come from the snapshot taken when payroll was calculated). */
  pdfData(p: typeof payslips.$inferSelect, runStatus: string, b: Awaited<ReturnType<PayslipDeliveryService['branding']>>, template = b.template): PayslipPdfData {
    const s = p.snapshot as Record<string, string>;
    return {
      company: b.name,
      currency: b.currency,
      period: p.period,
      status: runStatus,
      employee: { fullName: s.fullName ?? '', employeeCode: s.employeeCode ?? '', designation: s.designation ?? '', departmentName: s.departmentName ?? '', level: s.level ?? '', joiningDate: s.joiningDate },
      scheduledMinutes: p.scheduledMinutes,
      payableMinutes: p.payableMinutes,
      lines: p.lines,
      gross: p.gross,
      totalDeductions: p.totalDeductions,
      net: p.net,
      template,
      logo: b.logo,
      website: b.website,
      generatedOn: localDate(new Date(), b.timezone),
      allowances: (p.snapshot as { allowances?: AllowanceDetail[] }).allowances,
    };
  }

  /** The current (not superseded) delivery of a payslip, if any. */
  async current(payslipId: string) {
    const [d] = await this.db.tx.select().from(payslipDeliveries).where(and(eq(payslipDeliveries.payslipId, payslipId), isNull(payslipDeliveries.supersededAt)));
    return d ?? null;
  }

  /**
   * Generate missing PDFs for an approved run and (optionally) queue the emails that haven't gone out.
   * Safe to call repeatedly: existing PDFs are reused and sent emails are not sent again.
   */
  async dispatch(runId: string, trigger: Trigger, opts: { send: boolean; userId?: string | null; runDate: string }) {
    const tx = this.db.tx;
    const tenantId = this.tenantId();
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
    if (!run) throw badRequest('Payroll run not found');
    if (!(SENDABLE_RUN_STATUSES as readonly string[]).includes(run.status)) {
      const msg = `Payroll for ${run.period} is ${run.status.replace('_', ' ').toLowerCase()}. Salary slips are only generated for approved payroll.`;
      await tx.insert(payslipDispatches).values({ tenantId, period: run.period, payrollRunId: run.id, trigger, status: 'SKIPPED', message: msg, runDate: opts.runDate, createdByUserId: opts.userId ?? null });
      if (trigger !== 'AUTO') throw badRequest(msg, 'RUN_NOT_APPROVED');
      return { status: 'SKIPPED' as const, generated: 0, queued: 0, failed: 0, message: msg };
    }
    const slips = await tx.select().from(payslips).where(eq(payslips.payrollRunId, runId)).orderBy(asc(payslips.createdAt));
    const existing = await tx.select().from(payslipDeliveries).where(and(eq(payslipDeliveries.payrollRunId, runId), isNull(payslipDeliveries.supersededAt)));
    const byPayslip = new Map(existing.map((d) => [d.payslipId, d]));
    const emails = new Map(
      (slips.length ? await tx.select({ id: employees.id, email: employees.email }).from(employees).where(inArray(employees.id, slips.map((s) => s.employeeId))) : []).map((e) => [e.id, e.email]),
    );
    const b = await this.branding();
    let generated = 0;
    let failed = 0;
    for (const slip of slips) {
      const cur = byPayslip.get(slip.id);
      if (cur?.pdfStatus === 'GENERATED') continue;
      try {
        const pdf = await renderPayslipPdf(this.pdfData(slip, run.status, b));
        const code = (slip.snapshot as Record<string, string>).employeeCode ?? slip.employeeId.slice(0, 8);
        const file = await this.storage.saveGenerated(tenantId, pdf, `salary-slip-${slip.period}-${code}.pdf`, 'application/pdf');
        const values = { pdfFileId: file.id, pdfStatus: 'GENERATED' as const, pdfGeneratedAt: new Date(), pdfError: null, design: b.template as unknown as Record<string, unknown>, emailTo: emails.get(slip.employeeId) ?? null };
        if (cur) await tx.update(payslipDeliveries).set(values).where(eq(payslipDeliveries.id, cur.id));
        else {
          const [row] = await tx
            .insert(payslipDeliveries)
            .values({ tenantId, payslipId: slip.id, payrollRunId: runId, employeeId: slip.employeeId, period: slip.period, trigger: trigger === 'AUTO' ? 'AUTO' : 'MANUAL', ...values })
            .onConflictDoNothing()
            .returning({ id: payslipDeliveries.id });
          // Someone else generated it at the same moment: keep theirs, drop this copy.
          if (!row) {
            await this.storage.discard(file.id);
            continue;
          }
        }
        generated++;
      } catch (e) {
        failed++;
        const err = (e as Error).message.slice(0, 500);
        this.logger.warn(`Salary slip PDF failed for payslip ${slip.id}: ${err}`);
        if (cur) await tx.update(payslipDeliveries).set({ pdfStatus: 'FAILED', pdfError: err }).where(eq(payslipDeliveries.id, cur.id));
        else await tx.insert(payslipDeliveries).values({ tenantId, payslipId: slip.id, payrollRunId: runId, employeeId: slip.employeeId, period: slip.period, pdfStatus: 'FAILED', pdfError: err, trigger: trigger === 'AUTO' ? 'AUTO' : 'MANUAL' }).onConflictDoNothing();
      }
    }
    let queued = 0;
    if (opts.send) {
      const ready = await tx
        .select({ id: payslipDeliveries.id, emailStatus: payslipDeliveries.emailStatus })
        .from(payslipDeliveries)
        .where(and(eq(payslipDeliveries.payrollRunId, runId), isNull(payslipDeliveries.supersededAt), eq(payslipDeliveries.pdfStatus, 'GENERATED')));
      for (const d of ready) {
        // NOT_SENT always; FAILED only when HR asks for a retry (automatic retries happen in the email job itself).
        if (d.emailStatus === 'NOT_SENT' || (trigger === 'RETRY' && d.emailStatus === 'FAILED')) {
          await this.queueEmail(d.id, trigger === 'RETRY' ? 'RESEND' : undefined);
          queued++;
        }
      }
    }
    const status = failed ? (generated || queued ? 'PARTIAL' : 'FAILED') : 'COMPLETED';
    const message = `${generated} PDF${generated === 1 ? '' : 's'} generated, ${queued} email${queued === 1 ? '' : 's'} queued${failed ? `, ${failed} failed` : ''}.`;
    // Automatic runs that found nothing to do aren't logged every day.
    if (trigger !== 'AUTO' || generated || queued || failed) {
      await tx.insert(payslipDispatches).values({ tenantId, period: run.period, payrollRunId: run.id, trigger, status, generated, queued, failed, message, runDate: opts.runDate, createdByUserId: opts.userId ?? null });
    }
    if (failed) await this.notify.notifyPermission(P.PAYROLL_PROCESS, { type: 'payroll.slips_failed', title: `Salary slips for ${run.period}: ${failed} failed`, body: message, link: `/payroll/runs/${run.id}` }, opts.userId ?? undefined);
    return { status, generated, queued, failed, message };
  }

  /** Mark an email as queued and hand it to the job queue (sent only after this transaction commits). */
  async queueEmail(deliveryId: string, trigger?: 'RESEND') {
    const tx = this.db.tx;
    const [d] = await tx
      .update(payslipDeliveries)
      .set({ emailStatus: 'QUEUED', emailQueuedAt: new Date(), emailError: null, ...(trigger ? { trigger } : {}) })
      .where(and(eq(payslipDeliveries.id, deliveryId), isNull(payslipDeliveries.supersededAt), eq(payslipDeliveries.pdfStatus, 'GENERATED'), sql`${payslipDeliveries.emailStatus} <> 'QUEUED'`))
      .returning({ id: payslipDeliveries.id });
    if (!d) return false;
    await this.jobs.enqueue('payslip-email', { tenantId: this.tenantId(), deliveryId }, { dedupeKey: `payslip-email:${deliveryId}:${Date.now()}` });
    return true;
  }

  /** HR re-sends one slip (also after it was sent). Refused while an email for it is already on its way. */
  async resend(deliveryId: string) {
    const d = (await this.db.tx.select().from(payslipDeliveries).where(eq(payslipDeliveries.id, deliveryId)))[0];
    if (!d || d.supersededAt) throw badRequest('This salary slip is no longer current. Generate the slips again.', 'NOT_CURRENT');
    if (d.pdfStatus !== 'GENERATED') throw badRequest('The PDF for this slip was not generated. Use "Generate slips" first.', 'NO_PDF');
    if (d.emailStatus === 'QUEUED') throw badRequest('An email for this slip is already queued.', 'ALREADY_QUEUED');
    await this.queueEmail(deliveryId, 'RESEND');
    return { id: deliveryId, emailStatus: 'QUEUED' as const };
  }

  /** Job: email one employee their own slip. The row lock stops two workers sending the same email. */
  async sendEmail(tenantId: string, deliveryId: string) {
    const outcome = await this.db.inTenant(tenantId, async (tx) => {
      const locked = await tx.execute(sql`select id from payslip_deliveries where id = ${deliveryId} for update`);
      if (!locked.rows.length) return { retry: false };
      const [d] = await tx.select().from(payslipDeliveries).where(eq(payslipDeliveries.id, deliveryId));
      // Superseded (payroll reopened), already sent, or never queued: nothing to do.
      if (!d || d.supersededAt || d.pdfStatus !== 'GENERATED' || !d.pdfFileId || !['QUEUED', 'FAILED'].includes(d.emailStatus)) return { retry: false };
      const [emp] = await tx.select({ fullName: employees.fullName, email: employees.email }).from(employees).where(eq(employees.id, d.employeeId));
      const attempts = d.emailAttempts + 1;
      try {
        if (!emp?.email) throw new Error('The employee has no registered email address');
        const file = await this.storage.read(d.pdfFileId);
        const { subject, text } = payslipEmail(emp.fullName, d.period);
        await this.mail.deliverWithAttachments({ to: emp.email, subject, text }, [{ filename: file.name, content: file.buffer, contentType: 'application/pdf' }]);
        await tx.update(payslipDeliveries).set({ emailStatus: 'SENT', emailSentAt: new Date(), emailTo: emp.email, emailAttempts: attempts, emailError: null }).where(eq(payslipDeliveries.id, deliveryId));
        return { retry: false };
      } catch (e) {
        const err = (e as Error).message.slice(0, 500);
        await tx.update(payslipDeliveries).set({ emailStatus: 'FAILED', emailAttempts: attempts, emailError: err, emailTo: emp?.email ?? d.emailTo }).where(eq(payslipDeliveries.id, deliveryId));
        return { retry: attempts < AUTO_EMAIL_ATTEMPTS, error: err };
      }
    });
    // Throwing outside the transaction keeps the FAILED status and lets the job queue retry with back-off.
    if (outcome.retry) throw new Error(`Salary slip email failed: ${outcome.error}`);
  }

  /** Called when payroll is reopened: its PDFs stay on file but are no longer the current slips. */
  async supersede(runId: string) {
    await this.db.tx.update(payslipDeliveries).set({ supersededAt: new Date() }).where(and(eq(payslipDeliveries.payrollRunId, runId), isNull(payslipDeliveries.supersededAt)));
  }

  /* ---------------- Scheduling ---------------- */

  /**
   * Called by the scheduler every few minutes for every active company (no one needs to be signed in). When the
   * configured day and time has arrived in the company's time zone, one job per company, month and day is queued
   * (the dedupe key makes this safe with several API instances).
   */
  async enqueueDue(t: { id: string; timezone: string; modules: string[]; settings: { payslipAutomation?: Record<string, unknown> } }, now = new Date()) {
    if (!t.modules.includes('PAYROLL')) return;
    const a = payslipAutomation(t.settings.payslipAutomation);
    if (!a.enabled) return;
    const today = localDate(now, t.timezone);
    const due = payslipDuePeriod(a, today, localMinutes(now, t.timezone));
    if (!due) return;
    await this.jobs.enqueue('payslip-auto', { tenantId: t.id, period: due.period, date: today }, { dedupeKey: `payslip-auto:${t.id}:${due.period}:${today}` });
  }

  /** Job: process the month's approved payroll automatically. */
  async runAuto(tenantId: string, period: string, date: string) {
    await this.db.inTenant(tenantId, async (tx) => {
      const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.period, period));
      if (!run || !(SENDABLE_RUN_STATUSES as readonly string[]).includes(run.status)) {
        // Tell payroll staff once per month that the date arrived but payroll isn't approved yet.
        const [already] = await tx.select({ id: payslipDispatches.id }).from(payslipDispatches).where(and(eq(payslipDispatches.period, period), eq(payslipDispatches.trigger, 'AUTO'), eq(payslipDispatches.status, 'SKIPPED'))).limit(1);
        const msg = run ? `Payroll for ${period} is not approved yet (${run.status.replace('_', ' ').toLowerCase()}). Slips will be sent automatically once it is approved.` : `No payroll has been processed for ${period} yet. Slips will be sent automatically once it is approved.`;
        if (!already) {
          await tx.insert(payslipDispatches).values({ tenantId, period, payrollRunId: run?.id ?? null, trigger: 'AUTO', status: 'SKIPPED', message: msg, runDate: date });
          await this.notify.notifyPermission(P.PAYROLL_PROCESS, { type: 'payroll.slips_waiting', title: `Salary slips for ${period} are waiting for approved payroll`, body: msg, link: run ? `/payroll/runs/${run.id}` : '/payroll' });
        }
        return;
      }
      await this.dispatch(run.id, 'AUTO', { send: true, runDate: date });
    });
  }

  /* ---------------- Reads ---------------- */

  async forRun(runId: string) {
    return this.db.tx
      .select({
        id: payslipDeliveries.id,
        payslipId: payslipDeliveries.payslipId,
        employeeId: payslipDeliveries.employeeId,
        fullName: employees.fullName,
        pdfStatus: payslipDeliveries.pdfStatus,
        pdfGeneratedAt: payslipDeliveries.pdfGeneratedAt,
        pdfError: payslipDeliveries.pdfError,
        emailTo: payslipDeliveries.emailTo,
        emailStatus: payslipDeliveries.emailStatus,
        emailAttempts: payslipDeliveries.emailAttempts,
        emailQueuedAt: payslipDeliveries.emailQueuedAt,
        emailSentAt: payslipDeliveries.emailSentAt,
        emailError: payslipDeliveries.emailError,
        trigger: payslipDeliveries.trigger,
      })
      .from(payslipDeliveries)
      .innerJoin(employees, eq(employees.id, payslipDeliveries.employeeId))
      .where(and(eq(payslipDeliveries.payrollRunId, runId), isNull(payslipDeliveries.supersededAt)))
      .orderBy(asc(employees.fullName));
  }

  async history(limit = 100) {
    return this.db.tx.select().from(payslipDispatches).orderBy(desc(payslipDispatches.createdAt)).limit(limit);
  }
}
