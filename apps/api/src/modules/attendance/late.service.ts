import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  PERMISSIONS as P,
  deductionPolicyText,
  fillPlaceholders,
  formatLetterDate,
  isLateDay,
  lateDeductionAmount,
  lateSettings,
  type LateSettings,
} from '@hrms/shared';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { als, currentUser } from '../../common/context';
import { badRequest, conflict, forbidden } from '../../common/errors';
import { dayOfWeek, eachDay, monthRange } from '../../common/tz';
import { ApprovalsService } from '../../core/approvals.service';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { MailService } from '../../core/mail.service';
import { NotificationsService } from '../../core/notifications.service';
import { ScopeService } from '../../core/scope.service';
import { DbService, type Tx } from '../../db/db.service';
import { attendanceDays, departments, employees, holidays, lateDeductions, lateWarnings, tenants, workSchedules } from '../../db/schema';
import { scheduledNetMinutes } from './attendance.logic';
import { AttendanceService } from './attendance.service';

const AUTO_EMAIL_ATTEMPTS = 3;
const emailOk = (e: string) => z.email().safeParse(e).success;
const monthLabel = (period: string) => formatLetterDate(period);
const dateLabel = (d: string) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${d}T00:00:00Z`).getUTCDay()]} ${formatLetterDate(d)}`;
const hhmm = (d: Date | null, tz: string) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d) : null);

interface LateDayRow {
  date: string;
  lateMinutes: number;
  checkIn: Date | null;
  scheduledStart: string | null;
  shiftName: string | null;
}

/**
 * Late attendance management on top of the existing attendance records (attendance_days, which already reflect
 * shifts, approved leave, holidays and corrections). After every attendance recalculation the month is re-evaluated:
 * at the warning threshold the employee gets one warning email (no deduction), later late days in the month are
 * flagged for HR with a proposed deduction that HR must approve before payroll uses it.
 */
@Injectable()
export class LateService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly attendance: AttendanceService,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly notify: NotificationsService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit() {
    this.attendance.onRecompute((employeeId, from, to) => this.evaluateRange(employeeId, from, to));
    this.jobs.register('late-email', (p) => this.sendEmail(p.tenantId as string, p.warningId as string));
  }

  /** The company of the current request. Biometric devices push without a signed-in user, so use the request's tenant. */
  private async tenant(tx: Tx = this.db.tx) {
    const tenantId = als.getStore()?.tenantId;
    if (!tenantId) throw new Error('No tenant context');
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
    return t!;
  }
  async settings(): Promise<LateSettings> {
    return lateSettings((await this.tenant()).settings.lateAttendance);
  }

  /* ---------------- Detection & automation ---------------- */

  private async evaluateRange(employeeId: string, from: string, to: string) {
    const periods = new Set<string>();
    for (const d of eachDay(from, to)) periods.add(d.slice(0, 7));
    for (const p of periods) await this.evaluate(employeeId, p);
  }

  /** The person's late days in a month, from the attendance records (one per working day at most). */
  async lateDays(employeeId: string, period: string, s: LateSettings): Promise<LateDayRow[]> {
    const { from, to } = monthRange(period);
    const rows = await this.db.tx
      .select({ d: attendanceDays, shiftName: workSchedules.name })
      .from(attendanceDays)
      .leftJoin(workSchedules, eq(workSchedules.id, attendanceDays.workScheduleId))
      .where(and(eq(attendanceDays.employeeId, employeeId), gte(attendanceDays.date, from), lte(attendanceDays.date, to)))
      .orderBy(asc(attendanceDays.date));
    return rows
      .filter((r) => isLateDay(r.d, s.graceMinutes))
      .map((r) => ({ date: r.d.date, lateMinutes: r.d.lateMinutes, checkIn: r.d.checkIn, scheduledStart: r.d.scheduledStart, shiftName: r.shiftName }));
  }

  async evaluate(employeeId: string, period: string) {
    const tx = this.db.tx;
    const t = await this.tenant();
    const s = lateSettings(t.settings.lateAttendance);
    if (!s.enabled) return;
    const days = await this.lateDays(employeeId, period, s);
    const lateDates = new Set(days.map((d) => d.date));

    // Late days that were corrected, became leave… no longer count: their pending proposals are withdrawn.
    const pending = await tx.select().from(lateDeductions).where(and(eq(lateDeductions.employeeId, employeeId), eq(lateDeductions.period, period), eq(lateDeductions.status, 'PENDING')));
    for (const d of pending.filter((x) => !lateDates.has(x.lateDate))) {
      await tx.update(lateDeductions).set({ status: 'CANCELLED', currentStep: null, decisionNote: 'No longer a late day (attendance corrected, leave or holiday)', decidedAt: new Date() }).where(eq(lateDeductions.id, d.id));
      await this.audit.log(tx, { tenantId: t.id, action: 'late.deduction_cancelled', actorLabel: 'system', entityType: 'late_deduction', entityId: d.id, metadata: { employeeId, date: d.lateDate } });
    }
    if (days.length < s.warningThreshold) return;

    const [emp] = await tx
      .select({ id: employees.id, fullName: employees.fullName, code: employees.employeeCode, email: employees.email, basicSalary: employees.basicSalary, departmentName: departments.name, departmentId: employees.departmentId })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, employeeId));
    if (!emp) return;

    // 1. The first warning, once per month, at the threshold (no deduction for these days).
    const warnedDays = days.slice(0, s.warningThreshold);
    const warning = await this.createWarning(t, s, emp, period, 'WARNING', warnedDays, null);
    if (warning) {
      await this.notify.notifyPermission(P.ATTENDANCE_LATE_MANAGE, { type: 'late.warning', title: `${emp.fullName} reached ${s.warningThreshold} late days in ${monthLabel(period)}`, body: 'A warning email was sent to the employee.', link: `/late-attendance?tab=warnings&employeeId=${emp.id}&period=${period}` });
    }

    // 2. Late days after the warning: flagged for HR, with a proposed deduction when the policy has one.
    const violations = days.slice(s.warningThreshold);
    if (!violations.length) return;
    let proposed = 0;
    if (s.autoProposeDeductions && s.deductionType !== 'NONE') {
      const basis = await this.salaryBasis(employeeId, period, emp.departmentId);
      for (const v of violations) {
        const amount = lateDeductionAmount(s, { basicSalary: emp.basicSalary ?? 0, workingDaysInMonth: basis.workingDays, fullMonthMinutes: basis.fullMonthMinutes, lateMinutes: v.lateMinutes });
        const [row] = await tx
          .insert(lateDeductions)
          .values({ tenantId: t.id, employeeId, period, lateDate: v.date, lateMinutes: v.lateMinutes, proposedAmount: amount, amount, policy: { type: s.deductionType, value: s.deductionValue, threshold: s.warningThreshold } })
          .onConflictDoNothing()
          .returning({ id: lateDeductions.id });
        // Same day became late again after a cancellation: it is reopened for review.
        const reopened = row ? [] : await tx.update(lateDeductions).set({ status: 'PENDING', lateMinutes: v.lateMinutes, proposedAmount: amount, amount, decidedAt: null, decidedByUserId: null, decisionNote: null }).where(and(eq(lateDeductions.employeeId, employeeId), eq(lateDeductions.lateDate, v.date), eq(lateDeductions.status, 'CANCELLED'))).returning({ id: lateDeductions.id });
        const id = row?.id ?? reopened[0]?.id;
        if (!id) continue;
        // HR approval through the existing workflow (Approvals inbox, approver notifications, decision history).
        const wf = await this.approvals.submit('LATE_DEDUCTION', id, employeeId, { title: `Late attendance deduction for ${emp.fullName} (${dateLabel(v.date)})`, link: '/late-attendance?tab=deductions&status=PENDING' });
        await tx.update(lateDeductions).set({ currentStep: wf.currentStep }).where(eq(lateDeductions.id, id));
        proposed++;
        await this.audit.log(tx, { tenantId: t.id, action: 'late.deduction_proposed', actorLabel: 'system', entityType: 'late_deduction', entityId: id, metadata: { employeeId, date: v.date, amount } });
      }
    }
    const repeat = s.repeatNotice === 'AUTO' ? await this.createWarning(t, s, emp, period, 'REPEAT', days, null) : null;
    if (repeat || proposed) {
      await this.notify.notifyPermission(P.ATTENDANCE_LATE_MANAGE, {
        type: 'late.violation',
        title: `Repeated late attendance: ${emp.fullName} (${days.length} late days in ${monthLabel(period)})`,
        body: proposed ? `${proposed} salary deduction${proposed === 1 ? '' : 's'} sent to Approvals.` : 'Review the attendance and decide on further notices.',
        link: `/late-attendance?tab=warnings&employeeId=${emp.id}&period=${period}`,
      });
    }
  }

  /** Working days and net minutes of the month on the person's shifts (same basis as payroll). */
  private async salaryBasis(employeeId: string, period: string, departmentId: string) {
    const { from, to } = monthRange(period);
    const shiftOn = await this.attendance.shiftResolver(employeeId);
    const hols = await this.db.tx.select({ date: holidays.date, dept: holidays.departmentId }).from(holidays).where(and(gte(holidays.date, from), lte(holidays.date, to)));
    const holidaySet = new Set(hols.filter((h) => !h.dept || h.dept === departmentId).map((h) => h.date));
    const working = eachDay(from, to).filter((d) => shiftOn(d).workingDays.includes(dayOfWeek(d)) && !holidaySet.has(d));
    return { workingDays: working.length, fullMonthMinutes: working.reduce((a, d) => a + scheduledNetMinutes(shiftOn(d)), 0) };
  }

  /**
   * Creates a warning / notice and queues its email. Automatic ones are unique per employee, month and kind (a
   * database index), so concurrent recalculations or repeated punches never send a second one.
   */
  private async createWarning(
    t: { id: string; name: string; currency: string },
    s: LateSettings,
    emp: { id: string; fullName: string; code: string; email: string; departmentName: string },
    period: string,
    kind: 'WARNING' | 'REPEAT' | 'NOTICE',
    days: LateDayRow[],
    custom: { subject: string; body: string; requestKey: string } | null,
  ) {
    const tx = this.db.tx;
    const values = {
      'Employee Name': emp.fullName,
      'Employee ID': emp.code,
      Department: emp.departmentName,
      Shift: [...new Set(days.map((d) => d.shiftName).filter(Boolean))].join(', ') || 'Assigned shift',
      'Late Days': String(days.length),
      'Late Dates': days.map((d) => `- ${dateLabel(d.date)}: checked in ${d.lateMinutes} minute${d.lateMinutes === 1 ? '' : 's'} late${d.scheduledStart ? ` (shift starts ${d.scheduledStart})` : ''}`).join('\n') || '- (none recorded)',
      'Warning Threshold': String(s.warningThreshold),
      Month: monthLabel(period),
      'Company Name': t.name,
      'Deduction Policy': deductionPolicyText(s, t.currency),
      'Grace Minutes': String(s.graceMinutes),
    };
    const subject = fillPlaceholders(custom?.subject ?? (kind === 'WARNING' ? s.warningSubject : s.repeatSubject), values);
    const body = fillPlaceholders(custom?.body ?? (kind === 'WARNING' ? s.warningBody : s.repeatBody), values);
    const user = kind === 'NOTICE' ? currentUser() : null;
    const [row] = await tx
      .insert(lateWarnings)
      .values({
        tenantId: t.id,
        employeeId: emp.id,
        period,
        kind,
        lateDays: days.length,
        lateDates: days.map((d) => d.date),
        issuedByUserId: user?.userId ?? null,
        requestKey: custom?.requestKey ?? null,
        emailTo: emp.email,
        emailSubject: subject,
        emailBody: body,
        hrStatus: kind === 'NOTICE' ? 'REVIEWED' : 'OPEN',
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    await this.jobs.enqueue('late-email', { tenantId: t.id, warningId: row.id }, { dedupeKey: `late-email:${row.id}:1` });
    await this.notify.notifyEmployees([emp.id], { type: `late.${kind.toLowerCase()}`, title: subject, body: kind === 'WARNING' ? 'Please arrive on time for your shift. Details were emailed to you.' : 'Details were emailed to you.', link: '/attendance' });
    await this.audit.log(tx, {
      tenantId: t.id,
      action: kind === 'WARNING' ? 'late.warning_issued' : kind === 'REPEAT' ? 'late.repeat_notice_issued' : 'late.notice_issued',
      actorUserId: user?.userId ?? null,
      actorLabel: user ? undefined : 'system',
      entityType: 'late_warning',
      entityId: row.id,
      metadata: { employeeId: emp.id, period, lateDays: days.length },
    });
    return row;
  }

  /** Sends one warning email; called by the job queue (retried up to 3 times), never sends a SENT email again. */
  async sendEmail(tenantId: string, warningId: string) {
    const outcome = await this.db.inTenant(tenantId, async (tx) => {
      await tx.execute(sql`select id from late_warnings where id = ${warningId} for update`);
      const [w] = await tx.select().from(lateWarnings).where(eq(lateWarnings.id, warningId));
      if (!w || w.emailStatus === 'SENT') return { retry: false };
      const attempts = w.emailAttempts + 1;
      try {
        if (!emailOk(w.emailTo)) throw new Error(`Invalid email address: ${w.emailTo}`);
        await this.mail.deliverWithAttachments({ to: w.emailTo, subject: w.emailSubject, text: w.emailBody }, []);
        await tx.update(lateWarnings).set({ emailStatus: 'SENT', emailSentAt: new Date(), emailAttempts: attempts, emailError: null }).where(eq(lateWarnings.id, warningId));
        return { retry: false };
      } catch (e) {
        const err = (e as Error).message.slice(0, 500);
        await tx.update(lateWarnings).set({ emailStatus: 'FAILED', emailAttempts: attempts, emailError: err }).where(eq(lateWarnings.id, warningId));
        return { retry: attempts < AUTO_EMAIL_ATTEMPTS && !err.startsWith('Invalid email'), error: err };
      }
    });
    if (outcome.retry) throw new Error(`Late attendance email failed: ${outcome.error}`);
  }

  /* ---------------- HR actions ---------------- */

  async issueNotice(input: { employeeId: string; period: string; subject: string; body: string; requestKey: string }) {
    const tx = this.db.tx;
    const t = await this.tenant();
    const s = lateSettings(t.settings.lateAttendance);
    const [emp] = await tx
      .select({ id: employees.id, fullName: employees.fullName, code: employees.employeeCode, email: employees.email, departmentName: departments.name })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, input.employeeId));
    if (!emp) throw badRequest('Employee not found', 'NOT_FOUND');
    const [dup] = await tx.select().from(lateWarnings).where(eq(lateWarnings.requestKey, input.requestKey));
    if (dup) return dup; // the same request sent twice
    const days = await this.lateDays(emp.id, input.period, s);
    const row = await this.createWarning(t, s, emp, input.period, 'NOTICE', days, input);
    if (row) return row;
    // The same request arrived twice at the same moment: return the notice the other request created.
    const [same] = await tx.select().from(lateWarnings).where(eq(lateWarnings.requestKey, input.requestKey));
    if (!same) throw conflict('This notice was already sent', 'DUPLICATE');
    return same;
  }

  /** Sends a failed email again, to the employee's current address (HR may have corrected it). */
  async retryEmail(id: string) {
    const [cur] = await this.db.tx.select({ employeeId: lateWarnings.employeeId }).from(lateWarnings).where(eq(lateWarnings.id, id));
    const [emp] = cur ? await this.db.tx.select({ email: employees.email }).from(employees).where(eq(employees.id, cur.employeeId)) : [];
    const [w] = await this.db.tx
      .update(lateWarnings)
      .set({ emailStatus: 'QUEUED', emailError: null, ...(emp ? { emailTo: emp.email } : {}) })
      .where(and(eq(lateWarnings.id, id), eq(lateWarnings.emailStatus, 'FAILED')))
      .returning();
    if (!w) throw badRequest('Only failed emails can be sent again', 'NOT_FAILED');
    await this.jobs.enqueue('late-email', { tenantId: currentUser().tenantId, warningId: id }, { dedupeKey: `late-email:${id}:retry:${w.emailAttempts}` });
    return { id, emailStatus: 'QUEUED' };
  }

  async review(id: string) {
    const [w] = await this.db.tx
      .update(lateWarnings)
      .set({ hrStatus: 'REVIEWED', reviewedByUserId: currentUser().userId, reviewedAt: new Date() })
      .where(and(eq(lateWarnings.id, id), eq(lateWarnings.hrStatus, 'OPEN')))
      .returning();
    if (!w) throw badRequest('Already reviewed', 'ALREADY_REVIEWED');
    return w;
  }

  /**
   * HR decides a proposed deduction through the approval workflow (LATE_DEDUCTION: HR step), which checks the
   * approver's permission, records the decision and notifies the employee. Nobody decides on their own salary, and
   * the amount can only be lowered.
   */
  async decide(id: string, input: { approve: boolean; amount?: number; note?: string }) {
    const tx = this.db.tx;
    const u = currentUser();
    await tx.execute(sql`select id from late_deductions where id = ${id} for update`);
    const [d] = await tx.select().from(lateDeductions).where(eq(lateDeductions.id, id));
    if (!d) throw badRequest('Deduction not found', 'NOT_FOUND');
    if (d.employeeId === u.employeeId) throw forbidden('You cannot decide a deduction on your own salary');
    if (input.approve && input.amount !== undefined && input.amount > d.proposedAmount) throw badRequest('The amount can only be lowered from the policy amount', 'AMOUNT_TOO_HIGH');
    const wf = await this.approvals.decide('LATE_DEDUCTION', { id, status: d.status === 'PENDING' ? 'PENDING' : 'APPROVED', currentStep: d.currentStep, employeeId: d.employeeId }, input.approve, input.note, { title: `Late attendance deduction for ${dateLabel(d.lateDate)}`, link: '/attendance' });
    const [row] = await tx
      .update(lateDeductions)
      .set({ status: wf.status === 'APPROVED' ? 'APPROVED' : wf.status === 'REJECTED' ? 'REJECTED' : 'PENDING', currentStep: wf.final ? null : wf.currentStep, amount: input.approve && input.amount !== undefined ? input.amount : d.amount, decidedByUserId: u.userId, decidedAt: new Date(), decisionNote: input.note ?? null })
      .where(eq(lateDeductions.id, id))
      .returning();
    return row;
  }

  /* ---------------- Reading ---------------- */

  /** Which employees the caller may see: everyone, their team, or only themselves. */
  private async visible(): Promise<string[] | null> {
    const u = currentUser();
    if (u.permissions.has(P.ATTENDANCE_LATE_MANAGE) || u.permissions.has(P.ATTENDANCE_LATE_DEDUCTIONS)) return null;
    return this.scope.visibleEmployeeIds(P.ATTENDANCE_READ_ALL, P.ATTENDANCE_READ_TEAM);
  }

  private dayFilters(q: { search?: string; departmentId?: string; shiftId?: string; employeeId?: string; from?: string; to?: string; period?: string }, ids: string[] | null, grace: number): SQL[] {
    const c: SQL[] = [
      sql`${attendanceDays.checkIn} is not null`,
      sql`${attendanceDays.checkInCorrected} = false`,
      sql`${attendanceDays.lateMinutes} > ${grace}`,
      sql`${attendanceDays.status} not in ('ON_LEAVE','HALF_DAY','HOLIDAY','WEEKEND','ABSENT')`,
    ];
    if (ids) c.push(ids.length ? inArray(attendanceDays.employeeId, ids) : sql`false`);
    if (q.employeeId) c.push(eq(attendanceDays.employeeId, q.employeeId));
    if (q.departmentId) c.push(eq(employees.departmentId, q.departmentId));
    if (q.shiftId) c.push(eq(attendanceDays.workScheduleId, q.shiftId));
    if (q.period) {
      const { from, to } = monthRange(q.period);
      c.push(gte(attendanceDays.date, from), lte(attendanceDays.date, to));
    }
    if (q.from) c.push(gte(attendanceDays.date, q.from));
    if (q.to) c.push(lte(attendanceDays.date, q.to));
    if (q.search) {
      const like = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      c.push(or(sql`${employees.fullName} ilike ${like}`, sql`${employees.employeeCode} ilike ${like}`)!);
    }
    return c;
  }

  /** Late days with the person's month total and warning status (filters, sorting, paging). */
  async records(q: z.infer<typeof import('@hrms/shared').lateListQuery>) {
    const t = await this.tenant();
    const s = lateSettings(t.settings.lateAttendance);
    const ids = await this.visible();
    const conds = this.dayFilters(q, ids, s.graceMinutes);
    const monthCount = sql<number>`(select count(*) from attendance_days x where x.employee_id = ${attendanceDays.employeeId} and to_char(x.date, 'YYYY-MM') = to_char(${attendanceDays.date}, 'YYYY-MM') and x.check_in is not null and x.check_in_corrected = false and x.late_minutes > ${s.graceMinutes} and x.status not in ('ON_LEAVE','HALF_DAY','HOLIDAY','WEEKEND','ABSENT'))::int`;
    const warnKinds = sql<string[]>`(select coalesce(array_agg(distinct w.kind), '{}') from late_warnings w where w.employee_id = ${attendanceDays.employeeId} and w.period = to_char(${attendanceDays.date}, 'YYYY-MM'))`;
    if (q.warning) {
      const has = (kinds: string[]) => sql`exists (select 1 from late_warnings w where w.employee_id = ${attendanceDays.employeeId} and w.period = to_char(${attendanceDays.date}, 'YYYY-MM') and w.kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)}))`;
      if (q.warning === 'NONE') conds.push(sql`${monthCount} < ${s.warningThreshold}`);
      if (q.warning === 'THRESHOLD') conds.push(sql`${monthCount} >= ${s.warningThreshold}`);
      if (q.warning === 'WARNED') conds.push(has(['WARNING']));
      if (q.warning === 'REPEAT') conds.push(has(['REPEAT', 'NOTICE']));
    }
    const order = {
      date_desc: [desc(attendanceDays.date), asc(employees.fullName)],
      date_asc: [asc(attendanceDays.date), asc(employees.fullName)],
      minutes_desc: [desc(attendanceDays.lateMinutes), desc(attendanceDays.date)],
      name_asc: [asc(employees.fullName), desc(attendanceDays.date)],
      count_desc: [desc(monthCount), desc(attendanceDays.date)],
    }[q.sort];
    const base = this.db.tx
      .select({
        id: attendanceDays.id,
        date: attendanceDays.date,
        employeeId: employees.id,
        employeeCode: employees.employeeCode,
        fullName: employees.fullName,
        departmentName: departments.name,
        shiftName: workSchedules.name,
        scheduledStart: attendanceDays.scheduledStart,
        checkIn: attendanceDays.checkIn,
        lateMinutes: attendanceDays.lateMinutes,
        monthLateDays: monthCount,
        warnings: warnKinds,
      })
      .from(attendanceDays)
      .innerJoin(employees, eq(employees.id, attendanceDays.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(workSchedules, eq(workSchedules.id, attendanceDays.workScheduleId))
      .where(and(...conds));
    const rows = await base.orderBy(...order).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [{ n }] = (await this.db.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(attendanceDays)
      .innerJoin(employees, eq(employees.id, attendanceDays.employeeId))
      .where(and(...conds))) as [{ n: number }];
    const items = rows.map((r) => ({
      ...r,
      checkInTime: hhmm(r.checkIn, t.timezone),
      warningStatus: r.warnings.includes('REPEAT') || r.warnings.includes('NOTICE') ? 'REPEAT' : r.warnings.includes('WARNING') ? 'WARNED' : r.monthLateDays >= s.warningThreshold ? 'THRESHOLD' : 'NONE',
    }));
    return { items, total: n, page: q.page, pageSize: q.pageSize };
  }

  /** Dashboard cards for a month (everything counted from the database, scoped to what the caller may see). */
  async summary(period: string) {
    const t = await this.tenant();
    const s = lateSettings(t.settings.lateAttendance);
    const ids = await this.visible();
    const { from, to } = monthRange(period);
    const scopeSql = (col: SQL | unknown) => (ids ? (ids.length ? sql`${col} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`false`) : sql`true`);
    const per = (
      await this.db.tx.execute(sql`
        select employee_id, count(*)::int n from attendance_days
        where date between ${from}::date and ${to}::date and check_in is not null and check_in_corrected = false
          and late_minutes > ${s.graceMinutes} and status not in ('ON_LEAVE','HALF_DAY','HOLIDAY','WEEKEND','ABSENT')
          and ${scopeSql(sql`employee_id`)}
        group by employee_id`)
    ).rows as { employee_id: string; n: number }[];
    const w = (
      await this.db.tx.execute(sql`
        select count(*) filter (where kind = 'WARNING')::int warnings,
               count(*) filter (where kind <> 'WARNING')::int notices,
               count(*) filter (where hr_status = 'OPEN')::int open,
               count(*) filter (where email_status = 'FAILED')::int failed
        from late_warnings where period = ${period} and ${scopeSql(sql`employee_id`)}`)
    ).rows[0] as { warnings: number; notices: number; open: number; failed: number };
    const d = (
      await this.db.tx.execute(sql`
        select count(*) filter (where status = 'PENDING')::int pending,
               count(*) filter (where status in ('APPROVED','PROCESSED'))::int approved,
               coalesce(sum(amount) filter (where status in ('APPROVED','PROCESSED')), 0)::float approved_amount
        from late_deductions where period = ${period} and ${scopeSql(sql`employee_id`)}`)
    ).rows[0] as { pending: number; approved: number; approved_amount: number };
    return {
      period,
      settings: { enabled: s.enabled, graceMinutes: s.graceMinutes, warningThreshold: s.warningThreshold, deductionPolicy: deductionPolicyText(s, t.currency) },
      lateEmployees: per.length,
      lateDays: per.reduce((a, r) => a + r.n, 0),
      atThreshold: per.filter((r) => r.n >= s.warningThreshold).length,
      warningsIssued: w.warnings,
      noticesIssued: w.notices,
      pendingHrActions: w.open + w.failed,
      failedEmails: w.failed,
      pendingDeductions: d.pending,
      approvedDeductions: d.approved,
      approvedDeductionAmount: d.approved_amount,
    };
  }

  async warnings(q: { period?: string; employeeId?: string; kind?: string; emailStatus?: string; hrStatus?: string; page: number; pageSize: number }) {
    const ids = await this.visible();
    const c: SQL[] = [];
    if (ids) c.push(ids.length ? inArray(lateWarnings.employeeId, ids) : sql`false`);
    if (q.period) c.push(eq(lateWarnings.period, q.period));
    if (q.employeeId) c.push(eq(lateWarnings.employeeId, q.employeeId));
    if (q.kind) c.push(eq(lateWarnings.kind, q.kind as 'WARNING'));
    if (q.emailStatus) c.push(eq(lateWarnings.emailStatus, q.emailStatus as 'SENT'));
    if (q.hrStatus) c.push(eq(lateWarnings.hrStatus, q.hrStatus as 'OPEN'));
    const where = c.length ? and(...c) : undefined;
    const rows = await this.db.tx
      .select({ w: lateWarnings, fullName: employees.fullName, employeeCode: employees.employeeCode, departmentName: departments.name })
      .from(lateWarnings)
      .innerJoin(employees, eq(employees.id, lateWarnings.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(where)
      .orderBy(desc(lateWarnings.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ n }] = (await this.db.tx.select({ n: sql<number>`count(*)::int` }).from(lateWarnings).where(where)) as [{ n: number }];
    return { items: rows.map((r) => ({ ...r.w, fullName: r.fullName, employeeCode: r.employeeCode, departmentName: r.departmentName })), total: n, page: q.page, pageSize: q.pageSize };
  }

  async deductions(q: { period?: string; status?: string; employeeId?: string; page: number; pageSize: number }) {
    const ids = await this.visible();
    const c: SQL[] = [];
    if (ids) c.push(ids.length ? inArray(lateDeductions.employeeId, ids) : sql`false`);
    if (q.period) c.push(eq(lateDeductions.period, q.period));
    if (q.status) c.push(eq(lateDeductions.status, q.status as 'PENDING'));
    if (q.employeeId) c.push(eq(lateDeductions.employeeId, q.employeeId));
    const where = c.length ? and(...c) : undefined;
    const rows = await this.db.tx
      .select({ d: lateDeductions, fullName: employees.fullName, employeeCode: employees.employeeCode, departmentName: departments.name })
      .from(lateDeductions)
      .innerJoin(employees, eq(employees.id, lateDeductions.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(where)
      .orderBy(desc(lateDeductions.lateDate))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ n }] = (await this.db.tx.select({ n: sql<number>`count(*)::int` }).from(lateDeductions).where(where)) as [{ n: number }];
    return { items: rows.map((r) => ({ ...r.d, fullName: r.fullName, employeeCode: r.employeeCode, departmentName: r.departmentName })), total: n, page: q.page, pageSize: q.pageSize };
  }

  /** The signed-in employee's own late days, warnings and deductions (never anyone else's). */
  async mine(period: string) {
    const employeeId = this.scope.requireEmployee();
    const t = await this.tenant();
    const s = lateSettings(t.settings.lateAttendance);
    const days = await this.lateDays(employeeId, period, s);
    const warns = await this.db.tx
      .select({ id: lateWarnings.id, kind: lateWarnings.kind, period: lateWarnings.period, lateDays: lateWarnings.lateDays, subject: lateWarnings.emailSubject, createdAt: lateWarnings.createdAt })
      .from(lateWarnings)
      .where(eq(lateWarnings.employeeId, employeeId))
      .orderBy(desc(lateWarnings.createdAt))
      .limit(24);
    const deds = await this.db.tx
      .select({ id: lateDeductions.id, lateDate: lateDeductions.lateDate, amount: lateDeductions.amount, status: lateDeductions.status })
      .from(lateDeductions)
      .where(and(eq(lateDeductions.employeeId, employeeId), inArray(lateDeductions.status, ['PENDING', 'APPROVED', 'PROCESSED'])))
      .orderBy(desc(lateDeductions.lateDate))
      .limit(50);
    return {
      period,
      enabled: s.enabled,
      graceMinutes: s.graceMinutes,
      warningThreshold: s.warningThreshold,
      deductionPolicy: deductionPolicyText(s, t.currency),
      lateDays: days.map((d) => ({ date: d.date, lateMinutes: d.lateMinutes, checkIn: hhmm(d.checkIn, t.timezone), scheduledStart: d.scheduledStart, shiftName: d.shiftName })),
      warnings: warns,
      deductions: deds,
    };
  }

  /** Approved deductions not yet in a finalised payroll (payroll uses these; also those already in this run). */
  static payrollSelect(employeeId: string, period: string, runId: string) {
    return and(eq(lateDeductions.employeeId, employeeId), lte(lateDeductions.period, period), or(and(eq(lateDeductions.status, 'APPROVED'), isNull(lateDeductions.payrollRunId)), eq(lateDeductions.payrollRunId, runId)));
  }
}

