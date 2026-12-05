import { z } from 'zod';
import { isoDate, money, optionalText, trimmed, uuid } from './common';
import { isSafeHttpUrl } from './profile';

/* ---------- Allowances (D4) ---------- */

/**
 * Food and travel allowances: one company-wide setting (Payroll → Allowances), applied to every eligible employee in
 * every department. Paid per day worked in the office: remote employees and work-from-home days never qualify.
 */
export const dailyAllowanceSchema = z.object({
  enabled: z.boolean(),
  /** Paid for each qualifying office day. */
  dailyAmount: money,
  /** Minimum minutes worked that day. */
  minWorkedMinutes: z.coerce.number().int().min(0).max(24 * 60),
  /** Days the person left early don't qualify. */
  excludeEarlyLeave: z.boolean(),
});
export type DailyAllowance = z.infer<typeof dailyAllowanceSchema>;

export const allowanceSettingsSchema = z.object({ food: dailyAllowanceSchema, travel: dailyAllowanceSchema });
export type AllowanceSettings = z.infer<typeof allowanceSettingsSchema>;

export const DEFAULT_ALLOWANCES: AllowanceSettings = {
  food: { enabled: false, dailyAmount: 300, minWorkedMinutes: 480, excludeEarlyLeave: true },
  travel: { enabled: false, dailyAmount: 0, minWorkedMinutes: 240, excludeEarlyLeave: false },
};

export function allowanceSettings(saved?: Partial<Record<keyof AllowanceSettings, Partial<DailyAllowance>>> | Record<string, unknown> | null): AllowanceSettings {
  const s = (saved ?? {}) as Partial<Record<keyof AllowanceSettings, Partial<DailyAllowance>>>;
  const r = allowanceSettingsSchema.safeParse({ food: { ...DEFAULT_ALLOWANCES.food, ...(s.food ?? {}) }, travel: { ...DEFAULT_ALLOWANCES.travel, ...(s.travel ?? {}) } });
  return r.success ? r.data : DEFAULT_ALLOWANCES;
}

/** Fixed monthly medical allowance, switched on per department (separate from reimbursed medical claims). */
export const departmentMedicalAllowanceSchema = z.object({
  departmentId: uuid,
  enabled: z.boolean(),
  /** Paid every month to each eligible employee of the department. */
  monthlyAmount: money,
  /** Eligible after this many full months of service (0 = from the joining month). */
  minServiceMonths: z.coerce.number().int().min(0).max(120),
});
export type DepartmentMedicalAllowanceInput = z.infer<typeof departmentMedicalAllowanceSchema>;

/** Where the person normally works. Remote employees never get food or travel allowance. */
export const WORK_ARRANGEMENTS = ['OFFICE', 'REMOTE'] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];
export const WORK_ARRANGEMENT_LABELS: Record<WorkArrangement, string> = { OFFICE: 'Office', REMOTE: 'Remote' };

/** Full months between two dates (YYYY-MM-DD). */
export function serviceMonths(joiningDate: string, asOf: string): number {
  const [y1, m1, d1] = joiningDate.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = asOf.split('-').map(Number) as [number, number, number];
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

/* ---------- Company website (salary slips) ---------- */

/** Official company website, printed as a link on every salary slip. Empty = none. */
export const companyWebsiteSchema = z
  .string()
  .trim()
  .max(300, 'Keep the link to 300 characters or fewer')
  .transform((v) => (!v ? '' : /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`))
  .refine((v) => v === '' || isSafeHttpUrl(v), 'Enter a web address like https://www.example.com');

/* ---------- Finance reports ---------- */

/** Report categories. Every amount comes from payslips, loans, medical claims, approved KPIs or recorded company entries. */
export const FINANCE_CATEGORIES = ['SALARY', 'MEDICAL_ALLOWANCE', 'MEDICAL_CLAIM', 'FOOD', 'TRAVEL', 'OTHER_ALLOWANCE', 'TAX', 'LOAN_REPAYMENT', 'OTHER_DEDUCTION', 'LOAN'] as const;
export type FinanceCategory = (typeof FINANCE_CATEGORIES)[number];
export const FINANCE_CATEGORY_LABELS: Record<FinanceCategory, string> = {
  SALARY: 'Salary earnings',
  MEDICAL_ALLOWANCE: 'Medical allowance',
  MEDICAL_CLAIM: 'Medical claims',
  FOOD: 'Food allowance',
  TRAVEL: 'Travel allowance',
  OTHER_ALLOWANCE: 'Other allowances',
  TAX: 'Tax deducted',
  LOAN_REPAYMENT: 'Loan repayments',
  OTHER_DEDUCTION: 'Other deductions',
  LOAN: 'Loans issued',
};
/** What each category is, so nothing is counted twice: earnings, company-funded benefits, reimbursements, deductions, loans. */
export const FINANCE_CATEGORY_GROUP: Record<FinanceCategory, 'EARNING' | 'BENEFIT' | 'REIMBURSEMENT' | 'DEDUCTION' | 'LOAN'> = {
  SALARY: 'EARNING',
  OTHER_ALLOWANCE: 'EARNING',
  MEDICAL_ALLOWANCE: 'BENEFIT',
  FOOD: 'BENEFIT',
  TRAVEL: 'BENEFIT',
  MEDICAL_CLAIM: 'REIMBURSEMENT',
  TAX: 'DEDUCTION',
  LOAN_REPAYMENT: 'DEDUCTION',
  OTHER_DEDUCTION: 'DEDUCTION',
  LOAN: 'LOAN',
};

/**
 * Which report category a payslip line belongs to. Salary earnings = basic pay, overtime and bonuses/incentives.
 * `tax` is set on lines from salary components marked as tax; older payslips fall back to the line's code/label.
 */
export function payslipLineCategory(l: { kind: string; code: string; label: string; tax?: boolean }): FinanceCategory {
  if (l.kind === 'DEDUCTION') {
    if (l.code === 'LOAN') return 'LOAN_REPAYMENT';
    if (l.tax || /tax/i.test(l.code) || /\btax\b/i.test(l.label)) return 'TAX';
    return 'OTHER_DEDUCTION';
  }
  if (l.code === 'MEDICAL') return 'MEDICAL_CLAIM';
  if (l.code === 'MEDICAL_ALLOWANCE') return 'MEDICAL_ALLOWANCE';
  if (l.code === 'FOOD') return 'FOOD';
  if (l.code === 'TRAVEL') return 'TRAVEL';
  if (l.kind === 'EARNING' || l.kind === 'BONUS' || l.code === 'OVERTIME' || l.code === 'INCENTIVE') return 'SALARY';
  return 'OTHER_ALLOWANCE';
}

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
export const financeQuerySchema = z.object({
  /** Payroll months from / to (inclusive), YYYY-MM. Defaults to the last 12 months. */
  from: month.optional(),
  to: month.optional(),
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
  /** PAID = payment confirmed; PENDING = approved but not yet paid (or loan outstanding / claim awaiting payroll). */
  status: z.enum(['PAID', 'PENDING']).optional(),
});
export type FinanceQuery = z.infer<typeof financeQuerySchema>;

/** Other company income and expenses (rent, utilities, other revenue…), recorded by Finance. */
export const COMPANY_ENTRY_TYPES = ['INCOME', 'EXPENSE'] as const;
export const companyEntrySchema = z.object({
  type: z.enum(COMPANY_ENTRY_TYPES),
  category: trimmed(2, 60),
  amount: money.refine((v) => v > 0, 'Must be positive'),
  date: isoDate,
  description: optionalText(500),
  departmentId: uuid.nullable().optional(),
});
export type CompanyEntryInput = z.infer<typeof companyEntrySchema>;
