import { ForbiddenException, Injectable } from '@nestjs/common';
import { PERMISSIONS as P, lateSettings, type PunchType } from '@hrms/shared';
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { als } from '../../common/context';
import { badRequest, notFound } from '../../common/errors';
import { addDays, eachDay, localDate, timeToMinutes, todayIn, zonedInstant } from '../../common/tz';
import { DbService } from '../../db/db.service';
import {
  attendanceDays,
  attendanceDevices,
  attendancePunches,
  compensationRequests,
  departments,
  employeeShiftAssignments,
  employees,
  heldPunches,
  holidays,
  leaveRequests,
  wfhRequests,
  leaveTypes,
  overtimeRecords,
  tenants,
  workSchedules,
} from '../../db/schema';
import { NotificationsService } from '../../core/notifications.service';
import { ScopeService } from '../../core/scope.service';
import { computeDay, scheduledNetMinutes, type Schedule } from './attendance.logic';
import type { DevicePunch } from './biometric';

/** A shift day starts at most this long before its shift (early arrivals); earlier punches belong to the shift before. */
const EARLY_ARRIVAL_MS = 4 * 60 * 60_000;

/**
 * Which shift day a punch belongs to. Days don't end at midnight: a shift day runs from shortly before its shift
 * starts until shortly before the next shift starts (4 hours before, or halfway through the time off when that is
 * shorter). So signing out at 12:30 am after a 3 pm–9 pm or 10 pm–6 am shift counts for the shift that started the
 * day before, and an early arrival counts for the shift it is early for.
 */
export interface ShiftCalendar {
  shiftOn: (date: string) => Schedule;
  /** First and last (exclusive) instant of a shift day. */
  window: (date: string) => [Date, Date];
  dateOf: (at: Date) => string;
}
export function shiftCalendar(shiftOn: (date: string) => Schedule, tz: string): ShiftCalendar {
  const cache = new Map<string, Date>();
  // The boundary between shift day `date` and the next one.
  const boundaryAfter = (date: string) => {
    const hit = cache.get(date);
    if (hit) return hit;
    const cur = shiftOn(date);
    const next = addDays(date, 1);
    const nextStart = zonedInstant(next, shiftOn(next).startTime.slice(0, 5), tz).getTime();
    const overnight = timeToMinutes(cur.endTime) <= timeToMinutes(cur.startTime);
    const curEnd = zonedInstant(overnight ? next : date, cur.endTime.slice(0, 5), tz).getTime();
    const gap = Math.max(0, nextStart - curEnd);
    const b = new Date(nextStart - Math.min(EARLY_ARRIVAL_MS, gap / 2));
    cache.set(date, b);
    return b;
  };
  const window = (date: string): [Date, Date] => [boundaryAfter(addDays(date, -1)), boundaryAfter(date)];
  const dateOf = (at: Date) => {
    const d = localDate(at, tz);
    if (at < boundaryAfter(addDays(d, -1))) return addDays(d, -1);
    if (at >= boundaryAfter(d)) return addDays(d, 1);
    return d;
  };
  return { shiftOn, window, dateOf };
}

const FALLBACK_SCHEDULE: Schedule = { startTime: '09:00', endTime: '18:00', breakMinutes: 60, workingDays: [1, 2, 3, 4, 5] };

@Injectable()
export class AttendanceService {
  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
    private readonly notify: NotificationsService,
  ) {}

  private tenantId(): string {
    const t = als.getStore()?.tenantId;
    if (!t) throw new Error('No tenant context');
    return t;
  }

  async tenant() {
    const [t] = await this.db.tx.select().from(tenants).where(eq(tenants.id, this.tenantId()));
    return t!;
  }

  /**
   * The employee's shift on a date (today when omitted): the shift assignment in effect that day (shift history) →
   * department shift hours (CAL-02) → company default. Past days keep the shift they were worked on.
   */
  async scheduleFor(employeeId: string, date?: string): Promise<Schedule> {
    return (await this.shiftResolver(employeeId))(date ?? todayIn((await this.tenant()).timezone));
  }

  /** The employee's shift days (punches after midnight stay with the shift they finish). */
  async shiftCalendarFor(employeeId: string): Promise<ShiftCalendar> {
    return shiftCalendar(await this.shiftResolver(employeeId), (await this.tenant()).timezone);
  }

  /**
   * A corrected check-in/out time on a shift day as an instant: a check-out at or before the check-in (or before the
   * shift day begins) is on the next calendar day, e.g. 9 pm → 12:30 am. Times that fall in another shift day are refused.
   */
  async correctionTimes(employeeId: string, date: string, checkIn?: string, checkOut?: string) {
    const cal = await this.shiftCalendarFor(employeeId);
    const tz = (await this.tenant()).timezone;
    const [from, to] = cal.window(date);
    const inAt = checkIn ? zonedInstant(date, checkIn.slice(0, 5), tz) : undefined;
    let outAt = checkOut ? zonedInstant(date, checkOut.slice(0, 5), tz) : undefined;
    if (outAt && ((inAt && outAt <= inAt) || (!inAt && outAt < from))) outAt = zonedInstant(addDays(date, 1), checkOut!.slice(0, 5), tz);
    for (const [at, what] of [[inAt, 'check-in'], [outAt, 'check-out']] as const) {
      if (at && (at < from || at >= to)) throw badRequest(`That ${what} time falls in another day's shift. Choose the day the shift started.`, 'OUTSIDE_SHIFT_DAY');
    }
    if (inAt && outAt && outAt.getTime() - inAt.getTime() > 20 * 60 * 60_000) throw badRequest('Check-out is more than 20 hours after check-in', 'SHIFT_TOO_LONG');
    return { inAt, outAt };
  }

  /** Loads an employee's shift history once and resolves the shift for any date (used for date ranges). */
  async shiftResolver(employeeId: string): Promise<(date: string) => Schedule> {
    const tx = this.db.tx;
    const [row] = await tx
      .select({ own: employees.workScheduleId, dept: departments.workScheduleId })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, employeeId));
    const history = await tx
      .select({ from: employeeShiftAssignments.effectiveFrom, sid: employeeShiftAssignments.workScheduleId })
      .from(employeeShiftAssignments)
      .where(eq(employeeShiftAssignments.employeeId, employeeId))
      .orderBy(asc(employeeShiftAssignments.effectiveFrom));
    const all = await tx.select().from(workSchedules);
    const byId = new Map(all.map((s) => [s.id, s]));
    const fallback = (sid: string | null | undefined): Schedule =>
      (sid && byId.get(sid)) || (row?.dept && byId.get(row.dept)) || all.find((s) => s.isDefault) || FALLBACK_SCHEDULE;
    return (date: string) => {
      if (!history.length) return fallback(row?.own);
      let a = history[0]!; // days before the first entry (e.g. before joining) use the first shift
      for (const h of history) if (h.from <= date) a = h;
      return fallback(a.sid);
    };
  }

  async dailyScheduledMinutes(employeeId: string) {
    return scheduledNetMinutes(await this.scheduleFor(employeeId));
  }

  /**
   * Called after attendance days are recalculated (punches, corrections, leave decisions…), e.g. by late attendance
   * management. Registered at start-up; runs in the same transaction.
   */
  private readonly afterRecompute: ((employeeId: string, from: string, to: string) => Promise<void>)[] = [];
  onRecompute(fn: (employeeId: string, from: string, to: string) => Promise<void>) {
    this.afterRecompute.push(fn);
  }

  /** Recompute attendance_days for an employee over a date range (only up to today). */
  async recompute(employeeId: string, from: string, to: string) {
    const tx = this.db.tx;
    const t = await this.tenant();
    const today = todayIn(t.timezone);
    const end = to > today ? today : to;
    if (from > end) return;
    const [emp] = await tx.select().from(employees).where(eq(employees.id, employeeId));
    if (!emp) return;
    const shiftOn = await this.shiftResolver(employeeId);
    const cal = shiftCalendar(shiftOn, t.timezone);
    const grace = lateSettings(t.settings.lateAttendance).graceMinutes;

    const startInstant = zonedInstant(addDays(from, -1), '00:00', t.timezone);
    const endInstant = zonedInstant(addDays(end, 2), '00:00', t.timezone);
    const punches = await tx
      .select()
      .from(attendancePunches)
      .where(and(eq(attendancePunches.employeeId, employeeId), gte(attendancePunches.punchedAt, startInstant), lte(attendancePunches.punchedAt, endInstant)))
      .orderBy(asc(attendancePunches.punchedAt));
    const hols = await tx
      .select()
      .from(holidays)
      .where(and(gte(holidays.date, from), lte(holidays.date, end), or(isNull(holidays.departmentId), eq(holidays.departmentId, emp.departmentId))));
    const leaves = await tx
      .select()
      .from(leaveRequests)
      .where(and(eq(leaveRequests.employeeId, employeeId), eq(leaveRequests.status, 'APPROVED'), lte(leaveRequests.startDate, end), gte(leaveRequests.endDate, from)));
    const approvedComp = await tx
      .select({ date: compensationRequests.date, type: compensationRequests.type, minutes: compensationRequests.minutes })
      .from(compensationRequests)
      .where(and(eq(compensationRequests.employeeId, employeeId), inArray(compensationRequests.type, ['HALF_DAY', 'REDUCED_HOURS']), eq(compensationRequests.status, 'APPROVED')));
    const wfh = await tx
      .select({ startDate: wfhRequests.startDate, endDate: wfhRequests.endDate })
      .from(wfhRequests)
      .where(and(eq(wfhRequests.employeeId, employeeId), eq(wfhRequests.status, 'APPROVED'), lte(wfhRequests.startDate, end), gte(wfhRequests.endDate, from)));
    const halfDays = approvedComp.filter((c) => c.type === 'HALF_DAY');
    const reducedOn = (date: string) => approvedComp.filter((c) => c.type === 'REDUCED_HOURS' && c.date === date).reduce((a, c) => a + c.minutes, 0);

    for (const date of eachDay(from, end)) {
      if (date < emp.joiningDate || (emp.exitDate && date > emp.exitDate)) continue;
      const dayPunches = punches.filter((p) => cal.dateOf(p.punchedAt) === date);
      const leave = leaves.find((l) => l.startDate <= date && l.endDate >= date);
      const workFromHome = wfh.some((w) => w.startDate <= date && w.endDate >= date);
      const r = computeDay({
        workFromHome,
        date,
        tz: t.timezone,
        schedule: shiftOn(date),
        punches: dayPunches.map((p) => ({ at: p.punchedAt, type: p.type as PunchType | null, source: p.source })),
        isHoliday: hols.some((h) => h.date === date),
        leave: leave ? (leave.halfDay ? 'HALF' : 'FULL') : 'NONE',
        compensationHalfDay: halfDays.some((h) => h.date === date),
        reducedMinutes: reducedOn(date),
        overtimeThresholdMinutes: t.settings.overtimeThresholdMinutes,
        graceMinutes: grace,
        isFuture: date >= today,
      });
      const status = r.status === 'PENDING' ? 'ABSENT' : r.status;
      if (r.status === 'PENDING') {
        // Nothing to store yet for today.
        await tx.delete(attendanceDays).where(and(eq(attendanceDays.employeeId, employeeId), eq(attendanceDays.date, date)));
        continue;
      }
      const values = {
        checkIn: r.checkIn,
        checkOut: r.checkOut,
        breakMinutes: r.breakMinutes,
        workedMinutes: r.workedMinutes,
        scheduledMinutes: r.scheduledMinutes,
        lateMinutes: r.lateMinutes,
        overtimeMinutes: r.overtimeMinutes,
        checkInCorrected: r.checkInCorrected,
        workScheduleId: (shiftOn(date) as Schedule & { id?: string }).id ?? null,
        scheduledStart: shiftOn(date).startTime.slice(0, 5),
        status,
        skippedBreak: r.skippedBreak,
        earlyLeave: r.earlyLeave,
        // Approved WFH marks the day; otherwise HR's manual WFH flag on the day is left as it is.
        ...(workFromHome ? { workFromHome: true } : {}),
      };
      await tx
        .insert(attendanceDays)
        .values({ tenantId: t.id, employeeId, date, ...values })
        .onConflictDoUpdate({ target: [attendanceDays.employeeId, attendanceDays.date], set: values });

      // C2: completed days with overtime get an overtime record awaiting Team Lead approval.
      if (date < today) await this.syncOvertime(employeeId, date, r.overtimeMinutes);
    }
    for (const fn of this.afterRecompute) await fn(employeeId, from, end);
  }

  private async syncOvertime(employeeId: string, date: string, minutes: number) {
    const tx = this.db.tx;
    const [existing] = await tx.select().from(overtimeRecords).where(and(eq(overtimeRecords.employeeId, employeeId), eq(overtimeRecords.date, date)));
    if (existing) {
      if (existing.status === 'PENDING') {
        if (minutes === 0) await tx.delete(overtimeRecords).where(eq(overtimeRecords.id, existing.id));
        else if (existing.minutes !== minutes) await tx.update(overtimeRecords).set({ minutes }).where(eq(overtimeRecords.id, existing.id));
      }
      return;
    }
    if (minutes <= 0) return;
    await tx.insert(overtimeRecords).values({ tenantId: this.tenantId(), employeeId, date, minutes, status: 'PENDING', currentStep: 'TEAM_LEAD' });
    const lead = await this.scope.teamLeadOf(employeeId);
    const [emp] = await tx.select({ name: employees.fullName }).from(employees).where(eq(employees.id, employeeId));
    const n = { type: 'approval.overtime', title: 'Overtime awaiting your approval', body: `${emp?.name}: ${Math.round(minutes / 6) / 10}h on ${date}`, link: '/attendance/overtime' };
    if (lead?.userId && lead.employeeId !== employeeId) await this.notify.notifyUsers([lead.userId], n);
    else await this.notify.notifyPermission(P.OVERTIME_APPROVE_TL, n);
  }

  /** Store punches (deduplicated) and recompute affected days. Returns counts. */
  async ingest(
    punches: { employeeId: string; at: Date; type?: PunchType | null; note?: string }[],
    source: 'DEVICE' | 'IMPORT' | 'MANUAL' | 'CORRECTION' | 'WEB',
    deviceId?: string,
  ) {
    if (!punches.length) return { inserted: 0 };
    const tx = this.db.tx;
    const t = await this.tenant();
    // Tenant isolation: only employees of this company (the select is filtered by RLS). Foreign keys alone
    // don't stop a punch here from pointing at another company's employee id.
    const ids = [...new Set(punches.map((p) => p.employeeId))];
    const own = await tx.select({ id: employees.id }).from(employees).where(inArray(employees.id, ids));
    if (own.length !== ids.length) throw notFound('Employee');
    const inserted = await tx
      .insert(attendancePunches)
      .values(punches.map((p) => ({ tenantId: t.id, employeeId: p.employeeId, punchedAt: p.at, type: p.type ?? null, source, deviceId, note: p.note })))
      .onConflictDoNothing()
      .returning({ id: attendancePunches.id });
    // A punch after midnight can finish the previous day's shift: recalculate its shift day and its calendar day.
    const affected = new Map<string, Set<string>>();
    const calendars = new Map<string, ShiftCalendar>();
    for (const p of punches) {
      if (!calendars.has(p.employeeId)) calendars.set(p.employeeId, shiftCalendar(await this.shiftResolver(p.employeeId), t.timezone));
      if (!affected.has(p.employeeId)) affected.set(p.employeeId, new Set());
      affected.get(p.employeeId)!.add(localDate(p.at, t.timezone)).add(calendars.get(p.employeeId)!.dateOf(p.at));
    }
    for (const [emp, dates] of affected) {
      const sorted = [...dates].sort();
      await this.recompute(emp, sorted[0]!, sorted[sorted.length - 1]!);
    }
    return { inserted: inserted.length };
  }

  async employeeIdsByCode(codes: string[]) {
    const rows = await this.db.tx
      .select({ id: employees.id, code: employees.employeeCode })
      .from(employees)
      .where(inArray(employees.employeeCode, [...new Set(codes)]));
    return new Map(rows.map((r) => [r.code, r.id]));
  }

  /** BIO-04: device user ID → employee, using the HR mapping first and the employee code as a fallback. */
  async resolveDeviceUsers(deviceUserIds: string[]) {
    const ids = [...new Set(deviceUserIds)];
    if (!ids.length) return new Map<string, string>();
    const rows = await this.db.tx
      .select({ id: employees.id, code: employees.employeeCode, bio: employees.biometricUserId })
      .from(employees)
      .where(or(inArray(employees.biometricUserId, ids), inArray(employees.employeeCode, ids)));
    const map = new Map<string, string>();
    for (const r of rows) if (r.code && ids.includes(r.code) && !map.has(r.code)) map.set(r.code, r.id);
    for (const r of rows) if (r.bio) map.set(r.bio, r.id); // explicit mapping wins
    return map;
  }

  /**
   * Stores punches received from a device. Known users go straight to attendance; unknown device user IDs
   * are held for HR (BIO-04). Re-sent punches after an outage are ignored by unique keys (BIO-03).
   */
  async ingestDevicePunches(deviceId: string, punches: DevicePunch[]) {
    const tx = this.db.tx;
    const t = await this.tenant();
    if (!t.modules.includes('BIOMETRIC')) {
      throw new ForbiddenException({ message: "Biometric devices are not included in this company's plan", code: 'MODULE_DISABLED' });
    }
    const map = await this.resolveDeviceUsers(punches.map((p) => p.deviceUserId));
    const known = punches.filter((p) => map.has(p.deviceUserId));
    const unknown = punches.filter((p) => !map.has(p.deviceUserId));
    const res = await this.ingest(known.map((p) => ({ employeeId: map.get(p.deviceUserId)!, at: p.at, type: p.type })), 'DEVICE', deviceId);
    let held = 0;
    if (unknown.length) {
      const rows = await tx
        .insert(heldPunches)
        .values(unknown.map((p) => ({ tenantId: this.tenantId(), deviceId, deviceUserId: p.deviceUserId, punchedAt: p.at, type: p.type })))
        .onConflictDoNothing()
        .returning({ id: heldPunches.id });
      held = rows.length;
      if (held) await this.notify.notifyPermission(P.ATTENDANCE_MANAGE, { type: 'attendance.unknown_device_user', title: 'Punches from an unknown device user', body: `Device user ID ${[...new Set(unknown.map((u) => u.deviceUserId))].join(', ')} isn't linked to an employee`, link: '/attendance?tab=admin' });
    }
    const now = new Date();
    await tx.update(attendanceDevices).set({ lastSeenAt: now, ...(punches.length ? { lastSyncAt: now } : {}) }).where(eq(attendanceDevices.id, deviceId));
    return { received: punches.length, inserted: res.inserted, held, unknownDeviceUserIds: [...new Set(unknown.map((u) => u.deviceUserId))] };
  }

  /** Minutes of approved overtime still available for compensation (C2). */
  async overtimeBalance(employeeId: string) {
    const tx = this.db.tx;
    const [earned] = await tx
      .select({ m: sql<number>`coalesce(sum(coalesce(${overtimeRecords.approvedMinutes}, ${overtimeRecords.minutes})), 0)::int` })
      .from(overtimeRecords)
      .where(and(eq(overtimeRecords.employeeId, employeeId), eq(overtimeRecords.status, 'APPROVED')));
    const [usedComp] = await tx
      .select({ m: sql<number>`coalesce(sum(${compensationRequests.minutes}), 0)::int` })
      .from(compensationRequests)
      .where(and(eq(compensationRequests.employeeId, employeeId), inArray(compensationRequests.status, ['PENDING', 'APPROVED'])));
    const [usedLeave] = await tx
      .select({ d: sql<number>`coalesce(sum(${leaveRequests.days}), 0)::float` })
      .from(leaveRequests)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
      .where(and(eq(leaveRequests.employeeId, employeeId), eq(leaveTypes.derivedFromOvertime, true), inArray(leaveRequests.status, ['PENDING', 'APPROVED'])));
    const dayMinutes = await this.dailyScheduledMinutes(employeeId);
    const earnedM = earned?.m ?? 0;
    const used = (usedComp?.m ?? 0) + Math.round((usedLeave?.d ?? 0) * dayMinutes);
    return { earnedMinutes: earnedM, usedMinutes: used, availableMinutes: Math.max(0, earnedM - used), dayMinutes };
  }
}
