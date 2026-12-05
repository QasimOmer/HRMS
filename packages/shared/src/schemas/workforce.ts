import { z } from 'zod';
import { COMPENSATION_TYPES, PUNCH_TYPES } from '../enums';
import { isoDate, isoDateTime, optionalText, period, time, trimmed, uuid } from './common';

export const workScheduleSchema = z
  .object({
    name: trimmed(2, 80),
    startTime: time,
    endTime: time,
    breakMinutes: z.coerce.number().int().min(0).max(240),
    workingDays: z.array(z.number().int().min(0).max(6)).min(1), // 0 = Sunday
    isDefault: z.boolean().default(false),
    /** Inactive shifts can't be assigned to employees (they stay on past records). */
    isActive: z.boolean().default(true),
  })
  .refine((s) => s.isActive || !s.isDefault, { message: 'The default shift must be active', path: ['isActive'] });

/** HR assigns an employee's shift. It applies from today; earlier days keep the shift they were worked on. */
export const shiftAssignmentSchema = z.object({
  workScheduleId: z.uuid({ error: 'Select a shift' }),
});
export type ShiftAssignmentInput = z.infer<typeof shiftAssignmentSchema>;
export type WorkScheduleInput = z.infer<typeof workScheduleSchema>;

/** BIO-02: device registration. ZKTeco ADMS devices are identified by serial number. */
export const DEVICE_PROTOCOLS = ['ZKTECO_ADMS', 'HIKVISION_ISAPI', 'GENERIC'] as const;
export const deviceSchema = z.object({
  name: trimmed(2, 80),
  protocol: z.enum(DEVICE_PROTOCOLS).default('GENERIC'),
  serialNumber: z.string().trim().max(64).regex(/^[A-Za-z0-9-]*$/, 'Letters, digits and dashes only').optional(),
  location: optionalText(120),
});

/** Biometric device push (C1). */
export const devicePunchSchema = z.object({
  punches: z
    .array(
      z.object({
        employeeCode: z.string().trim().min(1).max(40),
        at: isoDateTime,
        type: z.enum(PUNCH_TYPES).optional(),
      }),
    )
    .min(1)
    .max(1000),
});

export const manualPunchSchema = z.object({
  employeeId: uuid,
  at: isoDateTime,
  type: z.enum(PUNCH_TYPES),
  note: optionalText(300),
});

export const attendanceQuery = z.object({
  from: isoDate,
  to: isoDate,
  employeeId: uuid.optional(),
  departmentId: uuid.optional(),
});

export const attendanceCorrectionSchema = z.object({
  date: isoDate,
  checkIn: time.optional(),
  checkOut: time.optional(),
  reason: trimmed(5, 1000),
}).refine((v) => v.checkIn || v.checkOut, { message: 'Provide check-in or check-out', path: ['checkIn'] });

export const overtimeDecisionSchema = z.object({
  approve: z.boolean(),
  workDescription: optionalText(1000),
  approvedMinutes: z.coerce.number().int().min(0).max(24 * 60).optional(),
  comment: optionalText(1000),
}).refine((v) => !v.approve || (v.workDescription && v.workDescription.length >= 5), {
  message: 'Describe the work performed during overtime',
  path: ['workDescription'],
});

export const compensationRequestSchema = z.object({
  type: z.enum(COMPENSATION_TYPES),
  minutes: z.coerce.number().int().min(30).max(100 * 60),
  date: isoDate.optional(), // required for HALF_DAY and REDUCED_HOURS
  reason: trimmed(5, 1000),
})
  .refine((v) => v.type !== 'HALF_DAY' || !!v.date, { message: 'Pick the half-day date', path: ['date'] })
  // OVT-07: e.g. 2 hours overtime → 2 hours fewer required on the chosen working day.
  .refine((v) => v.type !== 'REDUCED_HOURS' || !!v.date, { message: 'Pick the working day to shorten', path: ['date'] });

export const leaveTypeSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z_]{2,20}$/),
  name: trimmed(2, 60),
  annualAllowance: z.coerce.number().min(0).max(365),
  isPaid: z.boolean().default(true),
  derivedFromOvertime: z.boolean().default(false),
  carryForward: z.boolean().default(false),
  carryForwardMax: z.coerce.number().min(0).max(365).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1e3a8a'),
  isActive: z.boolean().default(true),
});

export const leaveRequestSchema = z
  .object({
    leaveTypeId: uuid,
    startDate: isoDate,
    endDate: isoDate,
    halfDay: z.boolean().default(false),
    reason: trimmed(3, 1000),
  })
  .refine((v) => v.startDate <= v.endDate, { message: 'End date must be on or after start date', path: ['endDate'] })
  .refine((v) => !v.halfDay || v.startDate === v.endDate, { message: 'Half day must be a single date', path: ['halfDay'] });
export type LeaveRequestInput = z.infer<typeof leaveRequestSchema>;

export const leaveCancelSchema = z.object({ reason: trimmed(5, 1000) });

/** Work from home request: one or more days, approved like leave (Team Lead → HR). */
export const wfhRequestSchema = z
  .object({
    startDate: isoDate,
    endDate: isoDate,
    reason: trimmed(3, 1000),
  })
  .refine((v) => v.startDate <= v.endDate, { message: 'End date must be on or after start date', path: ['endDate'] })
  .refine((v) => (Date.parse(v.endDate) - Date.parse(v.startDate)) / 864e5 < 31, { message: 'Ask for at most 31 days at a time', path: ['endDate'] });
export type WfhRequestInput = z.infer<typeof wfhRequestSchema>;

export const leaveAllocationSchema = z.object({
  employeeId: uuid,
  leaveTypeId: uuid,
  year: z.coerce.number().int().min(2000).max(2100),
  days: z.coerce.number().min(-365).max(365),
  reason: trimmed(3, 300),
});

export const holidaySchema = z.object({
  name: trimmed(2, 100),
  date: isoDate,
  type: z.enum(['PUBLIC', 'COMPANY']),
  departmentId: uuid.nullable().optional(),
});

export const calendarEventSchema = z
  .object({
    title: trimmed(2, 150),
    description: optionalText(2000),
    startDate: isoDate,
    endDate: isoDate,
    visibility: z.enum(['COMPANY', 'DEPARTMENT']),
    departmentId: uuid.nullable().optional(),
  })
  .refine((v) => v.startDate <= v.endDate, { message: 'End must be on or after start', path: ['endDate'] })
  .refine((v) => v.visibility === 'COMPANY' || !!v.departmentId, { message: 'Pick a department', path: ['departmentId'] });

export const calendarQuery = z.object({
  month: period,
  employeeId: uuid.optional(),
  departmentId: uuid.optional(),
});
