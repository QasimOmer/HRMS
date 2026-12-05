import { payslipLineCategory, serviceMonths } from '@hrms/shared';
import { calcPayslip, officeAllowanceDays, type PayslipInput } from './payroll.logic';

const base = (over: Partial<PayslipInput> = {}): PayslipInput => ({
  basicSalary: 100_000,
  fullMonthMinutes: 20 * 480,
  employedMinutes: 20 * 480,
  payableMinutes: 20 * 480,
  workingHoursBased: true,
  components: [],
  dailyAllowances: null,
  medicalAllowance: 0,
  paidOvertimeMinutes: 0,
  incentives: [],
  medical: [],
  loans: [],
  manual: [],
  ...over,
});

describe('calcPayslip', () => {
  it('pays full basic for a full month', () => {
    const r = calcPayslip(base());
    expect(r.earnedBasic).toBe(100_000);
    expect(r.net).toBe(100_000);
  });

  it('reduces basic by unworked hours when working-hours based (D1)', () => {
    const r = calcPayslip(base({ payableMinutes: 19 * 480 }));
    expect(r.earnedBasic).toBe(95_000);
  });

  it('prorates joiners even when not hours-based', () => {
    const r = calcPayslip(base({ workingHoursBased: false, employedMinutes: 10 * 480, payableMinutes: 0 }));
    expect(r.earnedBasic).toBe(50_000);
  });

  it('never pays more than basic for extra hours (overtime is separate)', () => {
    const r = calcPayslip(base({ payableMinutes: 25 * 480 }));
    expect(r.earnedBasic).toBe(100_000);
  });

  it('applies fixed and percentage components', () => {
    const r = calcPayslip(
      base({
        components: [
          { kind: 'ALLOWANCE', code: 'HOUSE', label: 'House rent', amount: 10, isPercentOfBasic: true },
          { kind: 'DEDUCTION', code: 'TAX', label: 'Income tax', amount: 5000, isPercentOfBasic: false },
        ],
      }),
    );
    expect(r.totalAllowances).toBe(10_000);
    expect(r.gross).toBe(110_000);
    expect(r.net).toBe(105_000);
  });

  it('pays approved overtime at the hourly rate', () => {
    const r = calcPayslip(base({ paidOvertimeMinutes: 480 }));
    expect(r.lines.find((l) => l.code === 'OVERTIME')?.amount).toBe(5000);
  });

  it('deducts loan instalments without making net negative (D2)', () => {
    const r = calcPayslip(base({ basicSalary: 10_000, loans: [{ id: 'a', installment: 8000, outstanding: 20_000 }, { id: 'b', installment: 5000, outstanding: 5000 }] }));
    expect(r.loanDeductions).toEqual([
      { loanId: 'a', amount: 8000 },
      { loanId: 'b', amount: 2000 },
    ]);
    expect(r.net).toBe(0);
  });

  it('caps a loan instalment at the outstanding balance', () => {
    const r = calcPayslip(base({ loans: [{ id: 'a', installment: 8000, outstanding: 3000 }] }));
    expect(r.loanDeductions[0]?.amount).toBe(3000);
  });

  it('includes incentives, medical reimbursements and manual adjustments', () => {
    const r = calcPayslip(
      base({
        incentives: [{ id: 'i', amount: 7000, label: 'Sales incentive' }],
        medical: [{ id: 'm', amount: 2500 }],
        manual: [{ kind: 'DEDUCTION', code: 'ADJ', label: 'Advance', amount: 1000 }],
      }),
    );
    expect(r.gross).toBe(109_500);
    expect(r.net).toBe(108_500);
  });
});

describe('food & travel allowance: office days only (D4)', () => {
  const food = { enabled: true, dailyAmount: 300, minWorkedMinutes: 480, excludeEarlyLeave: true };
  const travel = { enabled: true, dailyAmount: 200, minWorkedMinutes: 240, excludeEarlyLeave: false };
  const day = (over: object) => ({ date: '2026-11-10', status: 'PRESENT', workedMinutes: 480, scheduledMinutes: 480, workFromHome: false, earlyLeave: false, ...over });

  it('counts present or late office days with the required hours', () => {
    expect(officeAllowanceDays(food, [day({}), day({ status: 'LATE' })], false)).toBe(2);
  });
  it('never counts work-from-home days, short days, absences, or early leave when excluded', () => {
    expect(officeAllowanceDays(food, [day({ workedMinutes: 300 }), day({ workFromHome: true }), day({ earlyLeave: true }), day({ status: 'ABSENT' })], false)).toBe(0);
    expect(officeAllowanceDays(travel, [day({ earlyLeave: true, workedMinutes: 300 }), day({ workFromHome: true })], false)).toBe(1);
  });
  it('remote employees get nothing, and a switched-off allowance pays nothing', () => {
    expect(officeAllowanceDays(food, [day({}), day({})], true)).toBe(0);
    expect(officeAllowanceDays({ ...food, enabled: false }, [day({})], false)).toBe(0);
  });
  it('adds separate food and travel lines from the same company-wide settings', () => {
    const days = [day({}), day({}), day({ workFromHome: true }), day({ workedMinutes: 300 })];
    const r = calcPayslip(base({ dailyAllowances: { food, travel, days, remote: false } }));
    expect(r.foodDays).toBe(2);
    expect(r.travelDays).toBe(3);
    expect(r.lines.find((l) => l.code === 'FOOD')?.amount).toBe(600);
    expect(r.lines.find((l) => l.code === 'TRAVEL')?.amount).toBe(600);
    expect(r.gross).toBe(101_200);
    const remote = calcPayslip(base({ dailyAllowances: { food, travel, days, remote: true } }));
    expect(remote.lines.some((l) => l.code === 'FOOD' || l.code === 'TRAVEL')).toBe(false);
  });
});

describe('medical allowance & tax lines', () => {
  it('pays the department medical allowance as its own line, separate from reimbursed claims', () => {
    const r = calcPayslip(base({ medicalAllowance: 5000, medical: [{ id: 'c1', amount: 2500 }] }));
    expect(r.lines.find((l) => l.code === 'MEDICAL_ALLOWANCE')?.amount).toBe(5000);
    expect(r.lines.find((l) => l.code === 'MEDICAL')?.amount).toBe(2500);
    expect(r.gross).toBe(107_500);
  });
  it('marks deductions from tax components so reports count them as tax', () => {
    const r = calcPayslip(base({ components: [{ kind: 'DEDUCTION', code: 'INCOME_TAX', label: 'Income tax', amount: 8000, isPercentOfBasic: false, isTax: true }, { kind: 'DEDUCTION', code: 'EOBI', label: 'EOBI', amount: 370, isPercentOfBasic: false }] }));
    const tax = r.lines.find((l) => l.code === 'INCOME_TAX')!;
    expect(tax.tax).toBe(true);
    expect(payslipLineCategory(tax)).toBe('TAX');
    expect(payslipLineCategory(r.lines.find((l) => l.code === 'EOBI')!)).toBe('OTHER_DEDUCTION');
    expect(r.net).toBe(100_000 - 8370);
  });
  it('classifies every line once: earnings, benefits, reimbursements, deductions', () => {
    expect(payslipLineCategory({ kind: 'EARNING', code: 'BASIC', label: 'Basic salary' })).toBe('SALARY');
    expect(payslipLineCategory({ kind: 'ALLOWANCE', code: 'OVERTIME', label: 'Overtime' })).toBe('SALARY');
    expect(payslipLineCategory({ kind: 'BONUS', code: 'INCENTIVE', label: 'Incentive' })).toBe('SALARY');
    expect(payslipLineCategory({ kind: 'ALLOWANCE', code: 'HOUSE', label: 'House rent' })).toBe('OTHER_ALLOWANCE');
    expect(payslipLineCategory({ kind: 'ALLOWANCE', code: 'MEDICAL', label: 'Medical reimbursement' })).toBe('MEDICAL_CLAIM');
    expect(payslipLineCategory({ kind: 'DEDUCTION', code: 'LOAN', label: 'Loan repayment' })).toBe('LOAN_REPAYMENT');
    expect(payslipLineCategory({ kind: 'DEDUCTION', code: 'WHT', label: 'Withholding tax' })).toBe('TAX');
  });
  it('counts full months of service for medical allowance eligibility', () => {
    expect(serviceMonths('2026-01-15', '2026-04-14')).toBe(2);
    expect(serviceMonths('2026-01-15', '2026-04-15')).toBe(3);
    expect(serviceMonths('2026-05-01', '2026-04-30')).toBe(0);
  });
});

describe('food & travel allowance details on the salary slip', () => {
  const day = (d: number, worked: number, extra: Partial<{ status: string; workFromHome: boolean; earlyLeave: boolean }> = {}) => ({ date: `2026-11-${String(d).padStart(2, '0')}`, status: 'PRESENT', workedMinutes: worked, scheduledMinutes: 480, workFromHome: false, earlyLeave: false, ...extra });
  const rule = (enabled: boolean, dailyAmount: number, minWorkedMinutes: number) => ({ enabled, dailyAmount, minWorkedMinutes, excludeEarlyLeave: false });
  // 4 full office days, 1 short office day (5 h), 1 work-from-home day.
  const days = [day(2, 540), day(3, 540), day(4, 540), day(5, 540), day(6, 300), day(9, 480, { workFromHome: true })];
  const slip = (food: boolean, travel: boolean, remote = false) =>
    calcPayslip(base({ dailyAllowances: { food: rule(food, 300, 480), travel: rule(travel, 200, 240), days, remote } }));

  it('both allowances: details match the earnings lines exactly (no double counting)', () => {
    const r = slip(true, true);
    expect(r.allowances).toEqual([
      expect.objectContaining({ code: 'FOOD', dailyRate: 300, officeDays: 5, payableDays: 4, amount: 1200 }),
      expect.objectContaining({ code: 'TRAVEL', dailyRate: 200, officeDays: 5, payableDays: 5, amount: 1000 }),
    ]);
    expect(r.lines.filter((l) => l.code === 'FOOD').map((l) => l.amount)).toEqual([1200]);
    expect(r.lines.filter((l) => l.code === 'TRAVEL').map((l) => l.amount)).toEqual([1000]);
    expect(r.gross).toBe(100_000 + 1200 + 1000);
  });
  it('only food / only travel: the other allowance has no detail and no line', () => {
    expect(slip(true, false).allowances.map((a) => a.code)).toEqual(['FOOD']);
    expect(slip(true, false).lines.some((l) => l.code === 'TRAVEL')).toBe(false);
    expect(slip(false, true).allowances.map((a) => a.code)).toEqual(['TRAVEL']);
    expect(slip(false, true).lines.some((l) => l.code === 'FOOD')).toBe(false);
  });
  it('neither (both off, or a remote employee): no allowance section and no lines', () => {
    for (const r of [slip(false, false), slip(true, true, true)]) {
      expect(r.allowances).toEqual([]);
      expect(r.lines.some((l) => l.code === 'FOOD' || l.code === 'TRAVEL')).toBe(false);
    }
  });
  it('eligible but no qualifying day (only short days): no food row, travel still paid', () => {
    const short = [day(2, 300), day(3, 300)];
    const r = calcPayslip(base({ dailyAllowances: { food: rule(true, 300, 480), travel: rule(true, 200, 240), days: short, remote: false } }));
    expect(r.allowances.map((a) => [a.code, a.payableDays, a.amount])).toEqual([['TRAVEL', 2, 400]]);
  });
  it('work-from-home days are not office days; officeAllowanceDays gives the same paid days as before', () => {
    expect(officeAllowanceDays(rule(true, 300, 480), days, false)).toBe(4);
    expect(officeAllowanceDays(rule(true, 300, 480), days, true)).toBe(0);
  });
});
