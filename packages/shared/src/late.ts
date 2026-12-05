import { z } from 'zod';
import { trimmed, uuid } from './schemas/common';

/**
 * Late attendance management: what counts as a late day, when the warning email goes out, what happens after it,
 * and how salary deductions are proposed (always reviewed by HR before payroll uses them).
 */
export const LATE_DEDUCTION_TYPES = ['NONE', 'DAY_FRACTION', 'FIXED', 'LATE_MINUTES'] as const;
export type LateDeductionType = (typeof LATE_DEDUCTION_TYPES)[number];
export const LATE_DEDUCTION_LABELS: Record<LateDeductionType, string> = {
  NONE: 'No salary deduction',
  DAY_FRACTION: "Part of a day's basic salary per late day",
  FIXED: 'Fixed amount per late day',
  LATE_MINUTES: 'Pay for the minutes late',
};
export const LATE_REPEAT_MODES = ['AUTO', 'MANUAL'] as const;
export const LATE_REPEAT_LABELS: Record<(typeof LATE_REPEAT_MODES)[number], string> = {
  AUTO: 'Send the repeated-violation notice automatically (once a month), HR can send more',
  MANUAL: 'HR decides and sends notices from the Late attendance page',
};

export const LATE_PLACEHOLDERS = ['Employee Name', 'Employee ID', 'Department', 'Shift', 'Late Days', 'Late Dates', 'Warning Threshold', 'Month', 'Company Name', 'Deduction Policy', 'Grace Minutes'] as const;

export const DEFAULT_LATE_TEMPLATES = {
  warningSubject: 'Warning – Late Attendance (3 Late Days)',
  warningBody: `Dear [Employee Name],

Our attendance records show that you arrived late on [Late Days] separate working days in [Month]:

[Late Dates]

Employee ID: [Employee ID]
Department: [Department]
Shift: [Shift]

Please make sure you arrive on time for your shift. This is a formal warning: continued late attendance may result in salary deductions according to company policy ([Deduction Policy]). This warning itself carries no deduction.

If any of these dates is wrong, please contact HR so the attendance can be corrected.

Regards,
HR Department
[Company Name]`,
  repeatSubject: 'Notice – Repeated Late Attendance',
  repeatBody: `Dear [Employee Name],

You already received a warning about late attendance this month. You have now arrived late on [Late Days] working days in [Month]:

[Late Dates]

Employee ID: [Employee ID]
Department: [Department]
Shift: [Shift]

Further late arrivals may result in salary deductions after review and approval by HR. Company policy: [Deduction Policy].

Please contact HR if you have questions or if any of these dates is wrong.

Regards,
HR Department
[Company Name]`,
};

const money = z.coerce.number().min(0).max(10_000_000);
export const lateSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    /** Minutes after the shift start that are still on time. */
    graceMinutes: z.coerce.number().int().min(0, 'Cannot be negative').max(120, 'At most 120 minutes'),
    /** Separate late working days in a month that trigger the official warning. */
    warningThreshold: z.coerce.number().int().min(1).max(31),
    repeatNotice: z.enum(LATE_REPEAT_MODES),
    /** Late days after the warning (same month) get a proposed deduction for HR to review. */
    autoProposeDeductions: z.boolean(),
    deductionType: z.enum(LATE_DEDUCTION_TYPES),
    /** DAY_FRACTION: share of one day's basic (0.5 = half a day); FIXED: amount; LATE_MINUTES: unused. */
    deductionValue: money,
    warningSubject: trimmed(3, 200),
    warningBody: trimmed(10, 5000),
    repeatSubject: trimmed(3, 200),
    repeatBody: trimmed(10, 5000),
  })
  .refine((s) => s.deductionType !== 'DAY_FRACTION' || (s.deductionValue > 0 && s.deductionValue <= 1), { message: 'Enter a share of a day between 0.05 and 1 (e.g. 0.5 = half a day)', path: ['deductionValue'] })
  .refine((s) => s.deductionType !== 'FIXED' || s.deductionValue > 0, { message: 'Enter the amount per late day', path: ['deductionValue'] });
export type LateSettings = z.infer<typeof lateSettingsSchema>;

export const DEFAULT_LATE_SETTINGS: LateSettings = {
  enabled: true,
  graceMinutes: 0,
  warningThreshold: 3,
  repeatNotice: 'AUTO',
  autoProposeDeductions: true,
  deductionType: 'DAY_FRACTION',
  deductionValue: 0.5,
  ...DEFAULT_LATE_TEMPLATES,
};

/** Stored settings (possibly partial or from an older version) merged over the defaults. */
export function lateSettings(raw: unknown): LateSettings {
  const merged = { ...DEFAULT_LATE_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const r = lateSettingsSchema.safeParse(merged);
  return r.success ? r.data : DEFAULT_LATE_SETTINGS;
}

export function deductionPolicyText(s: Pick<LateSettings, 'deductionType' | 'deductionValue' | 'warningThreshold'>, currency = ''): string {
  const after = `for each late day after the warning in the same month (${s.warningThreshold} late days)`;
  switch (s.deductionType) {
    case 'NONE':
      return 'no automatic salary deduction';
    case 'DAY_FRACTION':
      return s.deductionValue === 1 ? `one day's basic salary ${after}` : `${s.deductionValue} of a day's basic salary ${after}`;
    case 'FIXED':
      return `${currency ? `${currency} ` : ''}${s.deductionValue.toLocaleString('en-US')} ${after}`;
    case 'LATE_MINUTES':
      return `pay for the minutes late ${after}`;
  }
}

/** Proposed deduction for one late day (rounded to 2 decimals). */
export function lateDeductionAmount(s: Pick<LateSettings, 'deductionType' | 'deductionValue'>, i: { basicSalary: number; workingDaysInMonth: number; fullMonthMinutes: number; lateMinutes: number }): number {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  switch (s.deductionType) {
    case 'NONE':
      return 0;
    case 'FIXED':
      return r2(s.deductionValue);
    case 'DAY_FRACTION':
      return i.workingDaysInMonth > 0 ? r2((i.basicSalary / i.workingDaysInMonth) * s.deductionValue) : 0;
    case 'LATE_MINUTES':
      return i.fullMonthMinutes > 0 ? r2((i.basicSalary / i.fullMonthMinutes) * i.lateMinutes) : 0;
  }
}

/** Statuses that never count as a late day: approved leave, holidays, weekly offs and absence. */
export const LATE_EXCLUDED_STATUSES = ['ON_LEAVE', 'HALF_DAY', 'HOLIDAY', 'WEEKEND', 'ABSENT'] as const;
/** A late day: checked in after the shift start plus the grace period, on a working day, check-in not set by an approved correction. */
export function isLateDay(d: { status: string; checkIn: Date | string | null; lateMinutes: number; checkInCorrected?: boolean | null }, graceMinutes: number): boolean {
  return !!d.checkIn && !d.checkInCorrected && d.lateMinutes > graceMinutes && !(LATE_EXCLUDED_STATUSES as readonly string[]).includes(d.status);
}

export const LATE_WARNING_KINDS = ['WARNING', 'REPEAT', 'NOTICE'] as const;
export type LateWarningKind = (typeof LATE_WARNING_KINDS)[number];
export const LATE_WARNING_LABELS: Record<LateWarningKind, string> = { WARNING: 'First warning', REPEAT: 'Repeated violation notice', NOTICE: 'Official notice (HR)' };
export const LATE_DEDUCTION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'PROCESSED', 'CANCELLED'] as const;

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
export const lateNoticeSchema = z.object({
  employeeId: uuid,
  period,
  subject: trimmed(3, 200),
  body: trimmed(10, 5000),
  /** Idempotency key from the form, so a double click sends one notice. */
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{12,64}$/),
});
export const lateDeductionDecisionSchema = z.object({
  approve: z.boolean(),
  /** HR may adjust the proposed amount when approving. */
  amount: z.coerce.number().min(0).max(10_000_000).optional(),
  note: z.string().trim().max(500).optional(),
});
export const lateListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(100).optional(),
  departmentId: uuid.optional(),
  shiftId: uuid.optional(),
  employeeId: uuid.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  period: period.optional(),
  warning: z.enum(['NONE', 'THRESHOLD', 'WARNED', 'REPEAT']).optional(),
  sort: z.enum(['date_desc', 'date_asc', 'minutes_desc', 'name_asc', 'count_desc']).default('date_desc'),
});
