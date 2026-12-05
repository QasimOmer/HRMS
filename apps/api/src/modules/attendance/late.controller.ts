import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { PERMISSIONS as P, lateDeductionDecisionSchema, lateListQuery, lateNoticeSchema, lateSettings, lateSettingsSchema, type LateSettings } from '@hrms/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { currentUser } from '../../common/context';
import { Audit, RequireAny, RequireModule } from '../../common/decorators';
import { todayIn } from '../../common/tz';
import { zp } from '../../common/zod.pipe';
import { DbService } from '../../db/db.service';
import { tenants } from '../../db/schema';
import { LateService } from './late.service';

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25) };
const warningQuery = z.object({ period: period.optional(), employeeId: z.uuid().optional(), kind: z.enum(['WARNING', 'REPEAT', 'NOTICE']).optional(), emailStatus: z.enum(['QUEUED', 'SENT', 'FAILED']).optional(), hrStatus: z.enum(['OPEN', 'REVIEWED']).optional(), ...paging });
const deductionQuery = z.object({ period: period.optional(), status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'PROCESSED', 'CANCELLED']).optional(), employeeId: z.uuid().optional(), ...paging });

/** Late attendance: dashboard, records, warnings & notices, deductions (HR approval) and the company policy. */
@RequireModule('ATTENDANCE')
@Controller('late')
export class LateController {
  constructor(
    private readonly svc: LateService,
    private readonly db: DbService,
  ) {}

  private async thisMonth() {
    const [t] = await this.db.tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    return todayIn(t!.tz).slice(0, 7);
  }

  /** Dashboard cards (HR, Operations, Company Admin; Team Leads see their team). */
  @Get('summary')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS, P.ATTENDANCE_READ_ALL, P.ATTENDANCE_READ_TEAM)
  async summary(@Query(zp(z.object({ period: period.optional() }))) q: { period?: string }) {
    return this.svc.summary(q.period ?? (await this.thisMonth()));
  }

  @Get('records')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS, P.ATTENDANCE_READ_ALL, P.ATTENDANCE_READ_TEAM)
  records(@Query(zp(lateListQuery)) q: z.infer<typeof lateListQuery>) {
    return this.svc.records(q);
  }

  @Get('warnings')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS, P.ATTENDANCE_READ_ALL, P.ATTENDANCE_READ_TEAM)
  warnings(@Query(zp(warningQuery)) q: z.infer<typeof warningQuery>) {
    return this.svc.warnings(q);
  }

  @Get('deductions')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS, P.ATTENDANCE_READ_ALL)
  deductions(@Query(zp(deductionQuery)) q: z.infer<typeof deductionQuery>) {
    return this.svc.deductions(q);
  }

  /** HR sends an additional official notice (any number; a request key stops double clicks sending two). */
  @Post('notices')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE)
  @Audit('late.notice_requested', 'employee')
  notice(@Body(zp(lateNoticeSchema)) body: z.infer<typeof lateNoticeSchema>) {
    return this.svc.issueNotice(body);
  }

  @Post('warnings/:id/retry')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE)
  @Audit('late.email_retried', 'late_warning')
  retry(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.retryEmail(id);
  }

  @Post('warnings/:id/review')
  @RequireAny(P.ATTENDANCE_LATE_MANAGE)
  @Audit('late.warning_reviewed', 'late_warning')
  review(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.review(id);
  }

  /** HR approves (optionally adjusting the amount) or rejects a proposed deduction; payroll only uses approved ones. */
  @Post('deductions/:id/decision')
  @RequireAny(P.ATTENDANCE_LATE_DEDUCTIONS)
  @Audit('late.deduction_decided', 'late_deduction')
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(zp(lateDeductionDecisionSchema)) body: z.infer<typeof lateDeductionDecisionSchema>) {
    return this.svc.decide(id, body);
  }

  /** The signed-in employee's own late days, warnings and deductions. */
  @Get('me')
  async mine(@Query(zp(z.object({ period: period.optional() }))) q: { period?: string }) {
    return this.svc.mine(q.period ?? (await this.thisMonth()));
  }

  /* ---------------- Company policy & email templates (Company Admin) ---------------- */

  @Get('settings')
  @RequireAny(P.TENANT_SETTINGS, P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS)
  async getSettings() {
    return this.svc.settings();
  }

  @Put('settings')
  @RequireAny(P.TENANT_SETTINGS)
  @Audit('late.settings_updated', 'tenant')
  async putSettings(@Body(zp(lateSettingsSchema)) body: LateSettings) {
    const u = currentUser();
    const [t] = await this.db.tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, u.tenantId));
    await this.db.tx.update(tenants).set({ settings: { ...t!.settings, lateAttendance: body } }).where(eq(tenants.id, u.tenantId));
    return lateSettings(body);
  }
}
