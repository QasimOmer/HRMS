import type { PayslipLine } from '../../db/schema';
import { round2 } from '../../common/util';

export interface AttendanceDayLite {
  date: string;
  status: string;
  workedMinutes: number;
  scheduledMinutes: number;
  workFromHome: boolean;
  earlyLeave: boolean;
}

export interface ComponentLite {
  kind: 'ALLOWANCE' | 'DEDUCTION';
  code: string;
  label: string;
  amount: number;
  isPercentOfBasic: boolean;
  isTax?: boolean;
}

/** Company-wide daily allowance (food or travel): paid per qualifying office day. */
export interface DailyAllowanceRule {
  enabled: boolean;
  dailyAmount: number;
  minWorkedMinutes: number;
  excludeEarlyLeave: boolean;
}

export interface PayslipInput {
  basicSalary: number;
  /** Net working minutes for every working day of the month (rate basis). */
  fullMonthMinutes: number;
  /** Net working minutes for the days the person was employed this month. */
  employedMinutes: number;
  /** Minutes the person should be paid for (worked + paid leave + credited half-days), capped per day. */
  payableMinutes: number;
  workingHoursBased: boolean;
  components: ComponentLite[];
  /** Food and travel allowances: the company-wide rules, the month's attendance and whether the person works remotely. */
  dailyAllowances: { food: DailyAllowanceRule; travel: DailyAllowanceRule; days: AttendanceDayLite[]; remote: boolean } | null;
  /** Fixed monthly medical allowance from the department (0 when the department doesn't offer it or not yet eligible). */
  medicalAllowance: number;
  paidOvertimeMinutes: number;
  incentives: { id: string; amount: number; label: string }[];
  medical: { id: string; amount: number }[];
  loans: { id: string; installment: number; outstanding: number }[];
  /** Late attendance deductions approved by HR. */
  lateDeductions?: { id: string; amount: number }[];
  manual: PayslipLine[];
}

export interface PayslipResult {
  earnedBasic: number;
  totalAllowances: number;
  totalDeductions: number;
  gross: number;
  net: number;
  lines: PayslipLine[];
  loanDeductions: { loanId: string; amount: number }[];
  foodDays: number;
  travelDays: number;
  /** Food / travel allowances paid this month, with how they were worked out (none when not paid). */
  allowances: AllowanceDetail[];
}

/**
 * D4: days that earn a food or travel allowance: worked in the office (never remote employees, never work-from-home
 * days), present or late, at least the required minutes, and not an early-leave day when the rule excludes those.
 */
export function officeAllowanceDays(rule: DailyAllowanceRule, days: AttendanceDayLite[], remote: boolean): number {
  return allowanceDetail('FOOD', rule, days, remote)?.payableDays ?? 0;
}

/** How a food or travel allowance was worked out for a salary slip (shown on the slip and its PDF). */
export interface AllowanceDetail {
  code: 'FOOD' | 'TRAVEL';
  label: string;
  dailyRate: number;
  /** Working days attended in the office (present or late, not work from home). */
  officeDays: number;
  /** Office days that met the rule (minimum hours, not an early-leave day when excluded): the days paid. */
  payableDays: number;
  amount: number;
  minWorkedMinutes: number;
  excludeEarlyLeave: boolean;
}

/** The allowance for an eligible employee (rule on, office worker, a daily amount set); null when not eligible. */
export function allowanceDetail(code: AllowanceDetail['code'], rule: DailyAllowanceRule, days: AttendanceDayLite[], remote: boolean): AllowanceDetail | null {
  if (!rule.enabled || remote || !(rule.dailyAmount > 0)) return null;
  const office = days.filter((d) => ['PRESENT', 'LATE'].includes(d.status) && !d.workFromHome);
  const payableDays = office.filter((d) => d.workedMinutes >= rule.minWorkedMinutes && !(rule.excludeEarlyLeave && d.earlyLeave)).length;
  return {
    code,
    label: code === 'FOOD' ? 'Food allowance' : 'Travel allowance',
    dailyRate: rule.dailyAmount,
    officeDays: office.length,
    payableDays,
    amount: round2(payableDays * rule.dailyAmount),
    minWorkedMinutes: rule.minWorkedMinutes,
    excludeEarlyLeave: rule.excludeEarlyLeave,
  };
}

export function calcPayslip(i: PayslipInput): PayslipResult {
  const lines: PayslipLine[] = [];
  const ratePerMinute = i.fullMonthMinutes > 0 ? i.basicSalary / i.fullMonthMinutes : 0;

  // D1: working-hours-based basic pay (otherwise prorated only by employment days).
  const basisMinutes = i.workingHoursBased ? Math.min(i.payableMinutes, i.employedMinutes) : i.employedMinutes;
  const earnedBasic = round2(Math.min(i.basicSalary, ratePerMinute * basisMinutes));
  lines.push({ kind: 'EARNING', code: 'BASIC', label: 'Basic salary', amount: earnedBasic });

  for (const c of i.components) {
    const amount = round2(c.isPercentOfBasic ? (i.basicSalary * c.amount) / 100 : c.amount);
    if (amount > 0) lines.push({ kind: c.kind === 'ALLOWANCE' ? 'ALLOWANCE' : 'DEDUCTION', code: c.code, label: c.label, amount, ...(c.kind === 'DEDUCTION' && c.isTax ? { tax: true } : {}) });
  }

  if (i.medicalAllowance > 0) lines.push({ kind: 'ALLOWANCE', code: 'MEDICAL_ALLOWANCE', label: 'Medical allowance', amount: round2(i.medicalAllowance) });

  // Food and travel: one calculation per allowance; the earnings line and the slip's detail use the same figures.
  const allowances: AllowanceDetail[] = [];
  if (i.dailyAllowances) {
    const a = i.dailyAllowances;
    for (const d of [allowanceDetail('FOOD', a.food, a.days, a.remote), allowanceDetail('TRAVEL', a.travel, a.days, a.remote)]) {
      // Shown only when paid: no empty section or zero amount for an allowance the person didn't earn this month.
      if (!d || d.amount <= 0) continue;
      allowances.push(d);
      lines.push({ kind: 'ALLOWANCE', code: d.code, label: `${d.label} (${d.payableDays} office day${d.payableDays === 1 ? '' : 's'})`, amount: d.amount });
    }
  }
  const foodDays = allowances.find((d) => d.code === 'FOOD')?.payableDays ?? 0;
  const travelDays = allowances.find((d) => d.code === 'TRAVEL')?.payableDays ?? 0;

  if (i.paidOvertimeMinutes > 0) {
    lines.push({ kind: 'ALLOWANCE', code: 'OVERTIME', label: `Overtime (${Math.round(i.paidOvertimeMinutes / 6) / 10}h)`, amount: round2(ratePerMinute * i.paidOvertimeMinutes) });
  }
  for (const inc of i.incentives) lines.push({ kind: 'BONUS', code: 'INCENTIVE', label: inc.label, amount: round2(inc.amount) });
  const medicalTotal = i.medical.reduce((a, m) => a + m.amount, 0);
  if (medicalTotal > 0) lines.push({ kind: 'ALLOWANCE', code: 'MEDICAL', label: 'Medical reimbursement', amount: round2(medicalTotal) });

  const lateTotal = (i.lateDeductions ?? []).reduce((a, d) => a + d.amount, 0);
  const lateCount = (i.lateDeductions ?? []).length;
  if (lateTotal > 0) lines.push({ kind: 'DEDUCTION', code: 'LATE_ATTENDANCE', label: `Late attendance deduction (${lateCount} day${lateCount === 1 ? '' : 's'}, approved by HR)`, amount: round2(lateTotal) });

  for (const m of i.manual) lines.push({ ...m, manual: true });

  const sum = (kinds: PayslipLine['kind'][]) => round2(lines.filter((l) => kinds.includes(l.kind)).reduce((a, l) => a + l.amount, 0));
  const totalAllowances = sum(['ALLOWANCE', 'BONUS']);
  const gross = round2(earnedBasic + totalAllowances);
  let deductions = sum(['DEDUCTION']);

  // D2: loan instalments, never pushing net pay below zero.
  const loanDeductions: { loanId: string; amount: number }[] = [];
  for (const loan of i.loans) {
    const room = Math.max(0, gross - deductions);
    const amount = round2(Math.min(loan.installment, loan.outstanding, room));
    if (amount <= 0) continue;
    loanDeductions.push({ loanId: loan.id, amount });
    lines.push({ kind: 'DEDUCTION', code: 'LOAN', label: 'Loan repayment', amount });
    deductions = round2(deductions + amount);
  }

  const net = round2(Math.max(0, gross - deductions));
  return { earnedBasic, totalAllowances, totalDeductions: deductions, gross, net, lines, loanDeductions, foodDays, travelDays, allowances };
}
