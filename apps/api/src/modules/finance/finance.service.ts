import { Injectable } from '@nestjs/common';
import { FINANCE_CATEGORIES, FINANCE_CATEGORY_GROUP, payslipLineCategory, type FinanceCategory, type FinanceQuery } from '@hrms/shared';
import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { currentUser } from '../../common/context';
import { badRequest } from '../../common/errors';
import { monthRange, todayIn } from '../../common/tz';
import { one, round2, tenantInfo } from '../../common/util';
import { DbService } from '../../db/db.service';
import { companyEntries, departments, employees, loanRepayments, loans, medicalClaims, payrollRuns, payslips, type PayslipLine } from '../../db/schema';

/** Payroll that counts as a company cost: approved (payment pending) or paid. Drafts and runs under review don't. */
const COUNTED_RUNS = ['APPROVED', 'PAID'] as const;
const sumBy = <T>(xs: T[], f: (x: T) => number) => round2(xs.reduce((a, x) => a + f(x), 0));

export interface FinanceItem {
  category: FinanceCategory;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  departmentId: string | null;
  departmentName: string;
  amount: number;
  /** Payment date (paid payroll / loan issue date), or the end of the payroll month while payment is pending. */
  date: string;
  period: string | null;
  status: 'PAID' | 'PENDING' | string;
  details: string;
  /** Medical claims: claimed vs approved; loans: principal, repaid, outstanding. */
  extra?: Record<string, unknown>;
}

interface Range {
  from: string; // YYYY-MM
  to: string; // YYYY-MM
  fromDate: string;
  toDate: string;
  months: string[];
}

/**
 * D1–D4 financial reports, built only from existing records so every figure is traceable:
 *  - payroll earnings, allowances and deductions: payslip lines of approved / paid payroll runs;
 *  - medical claims: the claims (submitted → approved → included in payroll → paid);
 *  - loans and repayments: loans and loan_repayments (payroll and manual);
 *  - revenue: approved KPI submissions for revenue/sales metrics; other income/expenses: company entries.
 * Deductions (tax, loan recoveries, other) are part of gross pay withheld from employees: they are shown, never added
 * to income or subtracted a second time. Loans are receivables, shown as cash out and recoveries, not as expense.
 */
@Injectable()
export class FinanceService {
  constructor(private readonly db: DbService) {}

  async range(q: Pick<FinanceQuery, 'from' | 'to'>): Promise<Range> {
    const t = await tenantInfo(this.db.tx);
    const thisMonth = todayIn(t.timezone).slice(0, 7);
    const [y, m] = thisMonth.split('-').map(Number) as [number, number];
    const yearAgo = new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 7);
    const from = q.from ?? yearAgo;
    const to = q.to ?? thisMonth;
    if (from > to) throw badRequest('The start month must be before the end month', 'BAD_RANGE');
    const months: string[] = [];
    for (let p = from; p <= to; ) {
      months.push(p);
      const [py, pm] = p.split('-').map(Number) as [number, number];
      p = new Date(Date.UTC(py, pm, 1)).toISOString().slice(0, 7);
      if (months.length > 60) throw badRequest('Choose at most 5 years', 'RANGE_TOO_LONG');
    }
    return { from, to, fromDate: `${from}-01`, toDate: monthRange(to).to, months };
  }

  /* ---------------- Source rows ---------------- */

  /** Payslips of approved / paid payroll in the range, with the department they were paid under. */
  private async slips(r: Range, q: FinanceQuery) {
    const conds: SQL[] = [inArray(payrollRuns.status, [...COUNTED_RUNS]), gte(payslips.period, r.from), lte(payslips.period, r.to)];
    if (q.employeeId) conds.push(eq(payslips.employeeId, q.employeeId));
    if (q.status === 'PAID') conds.push(eq(payrollRuns.status, 'PAID'));
    if (q.status === 'PENDING') conds.push(eq(payrollRuns.status, 'APPROVED'));
    const rows = await this.db.tx
      .select({
        id: payslips.id,
        period: payslips.period,
        runStatus: payrollRuns.status,
        paidAt: payrollRuns.paidAt,
        employeeId: payslips.employeeId,
        employeeName: employees.fullName,
        employeeCode: employees.employeeCode,
        currentDepartmentId: employees.departmentId,
        currentDepartmentName: departments.name,
        snapshot: payslips.snapshot,
        basicSalary: payslips.basicSalary,
        gross: payslips.gross,
        net: payslips.net,
        totalDeductions: payslips.totalDeductions,
        lines: payslips.lines,
      })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.payrollRunId))
      .innerJoin(employees, eq(employees.id, payslips.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(and(...conds))
      .orderBy(asc(payslips.period), asc(employees.fullName));
    // Department at the time of payroll (older payslips without it: the current department).
    const deptNames = new Map((await this.db.tx.select({ id: departments.id, name: departments.name }).from(departments)).map((d) => [d.id, d.name]));
    return rows
      .map((s) => {
        const snap = s.snapshot as { departmentId?: string; departmentName?: string };
        const departmentId = snap.departmentId ?? s.currentDepartmentId;
        return { ...s, departmentId, departmentName: snap.departmentName ?? deptNames.get(departmentId) ?? s.currentDepartmentName, status: s.runStatus === 'PAID' ? 'PAID' : 'PENDING', date: s.paidAt ? s.paidAt.toISOString().slice(0, 10) : monthRange(s.period).to };
      })
      .filter((s) => !q.departmentId || s.departmentId === q.departmentId);
  }

  /** Payslip lines grouped per payslip and category: one transaction each (e.g. a month's food allowance for a person). */
  private slipItems(slips: Awaited<ReturnType<FinanceService['slips']>>): FinanceItem[] {
    const out: FinanceItem[] = [];
    for (const s of slips) {
      const byCat = new Map<FinanceCategory, { amount: number; labels: string[] }>();
      for (const l of s.lines as PayslipLine[]) {
        const c = payslipLineCategory(l);
        const cur = byCat.get(c) ?? { amount: 0, labels: [] };
        cur.amount += l.amount;
        cur.labels.push(l.label);
        byCat.set(c, cur);
      }
      for (const [category, v] of byCat) {
        if (!(v.amount > 0)) continue;
        out.push({ category, employeeId: s.employeeId, employeeName: s.employeeName, employeeCode: s.employeeCode, departmentId: s.departmentId, departmentName: s.departmentName, amount: round2(v.amount), date: s.date, period: s.period, status: s.status, details: `${s.period}: ${v.labels.join(', ')}` });
      }
    }
    return out;
  }

  /** Medical claims from submission to payment. Claims are dated by their claim date. */
  async claims(r: Range, q: FinanceQuery) {
    const conds: SQL[] = [gte(medicalClaims.claimDate, r.fromDate), lte(medicalClaims.claimDate, r.toDate)];
    if (q.employeeId) conds.push(eq(medicalClaims.employeeId, q.employeeId));
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    const rows = await this.db.tx
      .select({
        id: medicalClaims.id,
        employeeId: medicalClaims.employeeId,
        employeeName: employees.fullName,
        employeeCode: employees.employeeCode,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        amount: medicalClaims.amount,
        approvedAmount: medicalClaims.approvedAmount,
        claimDate: medicalClaims.claimDate,
        description: medicalClaims.description,
        status: medicalClaims.status,
        submittedAt: medicalClaims.createdAt,
        payrollRunId: medicalClaims.payrollRunId,
        runStatus: payrollRuns.status,
        runPeriod: payrollRuns.period,
        paidAt: payrollRuns.paidAt,
        decidedAt: sql<string | null>`(select max(a.created_at) from approval_actions a where a.workflow = 'MEDICAL_CLAIM' and a.entity_id = ${medicalClaims.id} and a.action in ('APPROVE','REJECT'))`,
      })
      .from(medicalClaims)
      .innerJoin(employees, eq(employees.id, medicalClaims.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(payrollRuns, eq(payrollRuns.id, medicalClaims.payrollRunId))
      .where(and(...conds))
      .orderBy(desc(medicalClaims.claimDate));
    const stage = (c: (typeof rows)[number]) =>
      c.status === 'REJECTED' || c.status === 'CANCELLED' ? c.status
      : c.status === 'PENDING' ? 'SUBMITTED'
      : c.runStatus === 'PAID' ? 'PAID'
      : c.payrollRunId ? 'IN_PAYROLL'
      : 'APPROVED';
    return rows
      .map((c) => ({ ...c, stage: stage(c), paidAmount: c.runStatus === 'PAID' ? (c.approvedAmount ?? c.amount) : 0, paymentDate: c.paidAt ? c.paidAt.toISOString().slice(0, 10) : null }))
      .filter((c) => !q.status || (q.status === 'PAID' ? c.stage === 'PAID' : c.stage !== 'PAID' && c.stage !== 'REJECTED' && c.stage !== 'CANCELLED'));
  }

  /** Loans issued in the range (HR-created: creation date; requests: approval date), with repayments and balance. */
  async loanRows(r: Range, q: FinanceQuery) {
    const issued = sql<string>`coalesce((select max(a.created_at) from approval_actions a where a.workflow = 'LOAN_REQUEST' and a.entity_id = ${loans.id} and a.action = 'APPROVE'), ${loans.createdAt})`;
    const conds: SQL[] = [inArray(loans.status, ['ACTIVE', 'CLOSED']), sql`${issued}::date between ${r.fromDate}::date and ${r.toDate}::date`];
    if (q.employeeId) conds.push(eq(loans.employeeId, q.employeeId));
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    const rows = await this.db.tx
      .select({
        id: loans.id,
        employeeId: loans.employeeId,
        employeeName: employees.fullName,
        employeeCode: employees.employeeCode,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        principal: loans.principal,
        installment: loans.installment,
        startPeriod: loans.startPeriod,
        status: loans.status,
        reason: loans.reason,
        issuedAt: sql<string>`(${issued})::date::text`,
        repaid: sql<number>`coalesce((select sum(r.amount) from loan_repayments r where r.loan_id = ${loans.id}), 0)::float`,
      })
      .from(loans)
      .innerJoin(employees, eq(employees.id, loans.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(and(...conds))
      .orderBy(desc(sql`${issued}`));
    return rows
      .map((l) => ({ ...l, outstanding: round2(Math.max(0, l.principal - l.repaid)) }))
      .filter((l) => !q.status || (q.status === 'PAID' ? l.outstanding <= 0 : l.outstanding > 0));
  }

  /** All repayments (payroll deductions and manual payments) made in the range. */
  private async repayments(r: Range, q: FinanceQuery) {
    const conds: SQL[] = [gte(loanRepayments.paidOn, r.fromDate), lte(loanRepayments.paidOn, r.toDate)];
    if (q.employeeId) conds.push(eq(loans.employeeId, q.employeeId));
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    return this.db.tx
      .select({ amount: loanRepayments.amount, paidOn: loanRepayments.paidOn, source: loanRepayments.source, departmentId: employees.departmentId })
      .from(loanRepayments)
      .innerJoin(loans, eq(loans.id, loanRepayments.loanId))
      .innerJoin(employees, eq(employees.id, loans.employeeId))
      .where(and(...conds));
  }

  /** Recognised revenue: approved KPI submissions for revenue / sales metrics (pending and rejected never count). */
  async revenue(r: Range, q: FinanceQuery) {
    const rows = (
      await this.db.tx.execute(sql`
        select s.period, e.department_id as "departmentId", sum(s.achieved_value)::float as amount
        from kpi_submissions s
        join employees e on e.id = s.employee_id
        left join kpi_targets t on t.id = s.target_id
        where s.status = 'APPROVED' and s.period between ${r.from} and ${r.to}
          and (coalesce(t.metric, s.metric) ilike '%revenue%' or coalesce(t.metric, s.metric) ilike '%sales%')
          ${q.employeeId ? sql`and s.employee_id = ${q.employeeId}` : sql``}
          ${q.departmentId ? sql`and e.department_id = ${q.departmentId}` : sql``}
        group by s.period, e.department_id`)
    ).rows as { period: string; departmentId: string; amount: number }[];
    return rows;
  }

  private async entries(r: Range, q: FinanceQuery) {
    const conds: SQL[] = [gte(companyEntries.date, r.fromDate), lte(companyEntries.date, r.toDate)];
    if (q.departmentId) conds.push(eq(companyEntries.departmentId, q.departmentId));
    return this.db.tx
      .select({ id: companyEntries.id, type: companyEntries.type, category: companyEntries.category, amount: companyEntries.amount, date: companyEntries.date, description: companyEntries.description, departmentId: companyEntries.departmentId, departmentName: departments.name })
      .from(companyEntries)
      .leftJoin(departments, eq(departments.id, companyEntries.departmentId))
      .where(and(...conds))
      .orderBy(desc(companyEntries.date));
  }

  /* ---------------- Reports ---------------- */

  /** Company summary: cards, outflow / income, monthly series and department breakdown. */
  async summary(q: FinanceQuery) {
    const r = await this.range(q);
    // Company entries belong to the company, not to one employee: leave them out of an employee-filtered view.
    const [slips, loanList, repaid, rev, entries] = await Promise.all([this.slips(r, q), this.loanRows(r, { ...q, status: undefined }), this.repayments(r, q), this.revenue(r, q), q.employeeId ? Promise.resolve([]) : this.entries(r, q)]);
    const items = this.slipItems(slips);
    const cat = (c: FinanceCategory, xs = items) => sumBy(xs.filter((i) => i.category === c), (i) => i.amount);
    const payrollExpense = sumBy(slips, (s) => s.gross);
    const income = { revenue: sumBy(rev, (x) => x.amount), other: sumBy(entries.filter((e) => e.type === 'INCOME'), (e) => e.amount) };
    const otherExpenses = sumBy(entries.filter((e) => e.type === 'EXPENSE'), (e) => e.amount);
    const loansIssued = sumBy(loanList, (l) => l.principal);
    const totals = {
      revenue: income.revenue,
      otherIncome: income.other,
      totalIncome: round2(income.revenue + income.other),
      payrollExpense,
      netPayroll: sumBy(slips, (s) => s.net),
      salaries: cat('SALARY'),
      otherAllowances: cat('OTHER_ALLOWANCE'),
      medicalAllowance: cat('MEDICAL_ALLOWANCE'),
      medicalClaims: cat('MEDICAL_CLAIM'),
      medicalTotal: round2(cat('MEDICAL_ALLOWANCE') + cat('MEDICAL_CLAIM')),
      food: cat('FOOD'),
      travel: cat('TRAVEL'),
      tax: cat('TAX'),
      loanRecoveriesPayroll: cat('LOAN_REPAYMENT'),
      otherDeductions: cat('OTHER_DEDUCTION'),
      deductions: round2(cat('TAX') + cat('LOAN_REPAYMENT') + cat('OTHER_DEDUCTION')),
      loansIssued,
      loanRecoveries: sumBy(repaid, (x) => x.amount),
      loansOutstanding: await this.outstanding(q),
      otherExpenses,
      /** Card: tax + other employee deductions + other company expenses (each transaction once). */
      deductionsAndExpenses: round2(cat('TAX') + cat('OTHER_DEDUCTION') + otherExpenses),
      employeeExpenses: payrollExpense,
      totalExpenses: round2(payrollExpense + otherExpenses),
      /** Income minus payroll cost (gross) and other expenses. Deductions are already inside gross; loans are receivables. */
      netIncome: round2(income.revenue + income.other - payrollExpense - otherExpenses),
      totalOutflow: round2(payrollExpense + loansIssued + otherExpenses),
    };
    const monthly = r.months.map((m) => {
      const ms = slips.filter((s) => s.period === m);
      const mi = items.filter((i) => i.period === m);
      const me = entries.filter((e) => e.date.slice(0, 7) === m);
      const revenue = sumBy(rev.filter((x) => x.period === m), (x) => x.amount);
      const otherIncome = sumBy(me.filter((e) => e.type === 'INCOME'), (e) => e.amount);
      const payroll = sumBy(ms, (s) => s.gross);
      const otherExp = sumBy(me.filter((e) => e.type === 'EXPENSE'), (e) => e.amount);
      return {
        period: m,
        income: round2(revenue + otherIncome),
        revenue,
        expenses: round2(payroll + otherExp),
        payroll,
        medical: round2(cat('MEDICAL_ALLOWANCE', mi) + cat('MEDICAL_CLAIM', mi)),
        loans: sumBy(loanList.filter((l) => l.issuedAt.slice(0, 7) === m), (l) => l.principal),
        food: cat('FOOD', mi),
        travel: cat('TRAVEL', mi),
        net: round2(revenue + otherIncome - payroll - otherExp),
      };
    });
    const deptRows = await this.db.tx.select({ id: departments.id, name: departments.name }).from(departments).orderBy(asc(departments.name));
    const outstandingByDept = await this.outstandingByDepartment();
    const departmentsOut = deptRows
      .filter((d) => !q.departmentId || d.id === q.departmentId)
      .map((d) => {
        const di = items.filter((i) => i.departmentId === d.id);
        const ds = slips.filter((s) => s.departmentId === d.id);
        const benefits = round2(cat('MEDICAL_ALLOWANCE', di) + cat('MEDICAL_CLAIM', di) + cat('FOOD', di) + cat('TRAVEL', di));
        return {
          departmentId: d.id,
          departmentName: d.name,
          salaries: cat('SALARY', di),
          medical: round2(cat('MEDICAL_ALLOWANCE', di) + cat('MEDICAL_CLAIM', di)),
          loansIssued: sumBy(loanList.filter((l) => l.departmentId === d.id), (l) => l.principal),
          loansOutstanding: outstandingByDept.get(d.id) ?? 0,
          food: cat('FOOD', di),
          travel: cat('TRAVEL', di),
          otherAllowances: cat('OTHER_ALLOWANCE', di),
          deductions: round2(cat('TAX', di) + cat('LOAN_REPAYMENT', di) + cat('OTHER_DEDUCTION', di)),
          payrollExpense: sumBy(ds, (s) => s.gross),
          benefits,
          revenue: sumBy(rev.filter((x) => x.departmentId === d.id), (x) => x.amount),
          otherExpenses: sumBy(entries.filter((e) => e.type === 'EXPENSE' && e.departmentId === d.id), (e) => e.amount),
          employees: new Set(ds.map((s) => s.employeeId)).size,
        };
      })
      .filter((d) => q.departmentId || d.employees > 0 || d.loansIssued > 0 || d.loansOutstanding > 0 || d.revenue > 0 || d.otherExpenses > 0);
    return { from: r.from, to: r.to, currency: (await tenantInfo(this.db.tx)).currency, totals, monthly, departments: departmentsOut };
  }

  private async outstanding(q: FinanceQuery) {
    const conds: SQL[] = [eq(loans.status, 'ACTIVE')];
    if (q.employeeId) conds.push(eq(loans.employeeId, q.employeeId));
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    const [row] = (await this.db.tx
      .select({ s: sql<number>`coalesce(sum(${loans.principal} - coalesce((select sum(r.amount) from loan_repayments r where r.loan_id = ${loans.id}), 0)), 0)::float` })
      .from(loans)
      .innerJoin(employees, eq(employees.id, loans.employeeId))
      .where(and(...conds))) as [{ s: number }];
    return round2(row?.s ?? 0);
  }

  private async outstandingByDepartment() {
    const rows = await this.db.tx
      .select({ d: employees.departmentId, s: sql<number>`coalesce(sum(${loans.principal} - coalesce((select sum(r.amount) from loan_repayments r where r.loan_id = ${loans.id}), 0)), 0)::float` })
      .from(loans)
      .innerJoin(employees, eq(employees.id, loans.employeeId))
      .where(eq(loans.status, 'ACTIVE'))
      .groupBy(employees.departmentId);
    return new Map(rows.map((r) => [r.d, round2(r.s)]));
  }

  /**
   * Employee-level rows for one category (the drill-down behind every card and department figure).
   * SALARY…OTHER_DEDUCTION: from payslips; MEDICAL_CLAIM: the claims themselves (with stage and payment date);
   * LOAN: loans with repayments and balance.
   */
  async transactions(category: FinanceCategory, q: FinanceQuery) {
    const r = await this.range(q);
    if (category === 'MEDICAL_CLAIM') {
      const claims = await this.claims(r, q);
      return { category, rows: claims, total: sumBy(claims, (c) => c.paidAmount || 0), approvedTotal: sumBy(claims.filter((c) => !['SUBMITTED', 'REJECTED', 'CANCELLED'].includes(c.stage)), (c) => c.approvedAmount ?? c.amount) };
    }
    if (category === 'LOAN') {
      const rows = await this.loanRows(r, q);
      return { category, rows, total: sumBy(rows, (l) => l.principal), outstanding: sumBy(rows, (l) => l.outstanding) };
    }
    const items = this.slipItems(await this.slips(r, q)).filter((i) => i.category === category);
    return { category, rows: items, total: sumBy(items, (i) => i.amount) };
  }

  /** Payroll tab: one row per payslip (gross, deductions, net, payment status). */
  async payroll(q: FinanceQuery) {
    const r = await this.range(q);
    const slips = await this.slips(r, q);
    const rows = slips.map((s) => {
      const lines = s.lines as PayslipLine[];
      const c = (cat: FinanceCategory) => sumBy(lines.filter((l) => payslipLineCategory(l) === cat), (l) => l.amount);
      return { id: s.id, period: s.period, employeeId: s.employeeId, employeeName: s.employeeName, employeeCode: s.employeeCode, departmentId: s.departmentId, departmentName: s.departmentName, gross: s.gross, tax: c('TAX'), loanRepayment: c('LOAN_REPAYMENT'), otherDeductions: c('OTHER_DEDUCTION'), totalDeductions: s.totalDeductions, net: s.net, status: s.status, date: s.date };
    });
    return { rows, totals: { gross: sumBy(rows, (x) => x.gross), deductions: sumBy(rows, (x) => x.totalDeductions), net: sumBy(rows, (x) => x.net) } };
  }

  /** One employee's financial statement for the range. Callers check access (finance staff, or the person). */
  async statement(employeeId: string, q: FinanceQuery) {
    const r = await this.range(q);
    const fq = { ...q, employeeId, departmentId: undefined };
    const [emp] = await this.db.tx
      .select({ id: employees.id, fullName: employees.fullName, employeeCode: employees.employeeCode, departmentName: departments.name, designation: employees.designation, basicSalary: employees.basicSalary, workArrangement: employees.workArrangement })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, employeeId));
    one(emp ? [emp] : [], 'Employee');
    const [slips, claims, loanList, repaid] = await Promise.all([this.slips(r, fq), this.claims(r, fq), this.allLoans(employeeId), this.repayments(r, fq)]);
    const items = this.slipItems(slips);
    const cat = (c: FinanceCategory) => sumBy(items.filter((i) => i.category === c), (i) => i.amount);
    const byGroup = (g: string) => round2(FINANCE_CATEGORIES.filter((c) => FINANCE_CATEGORY_GROUP[c] === g).reduce((a, c) => a + cat(c), 0));
    return {
      employee: emp,
      from: r.from,
      to: r.to,
      currency: (await tenantInfo(this.db.tx)).currency,
      totals: {
        salaryEarnings: byGroup('EARNING'),
        basicAndOvertime: cat('SALARY'),
        otherAllowances: cat('OTHER_ALLOWANCE'),
        benefits: byGroup('BENEFIT'),
        medicalAllowance: cat('MEDICAL_ALLOWANCE'),
        food: cat('FOOD'),
        travel: cat('TRAVEL'),
        reimbursements: byGroup('REIMBURSEMENT'),
        medicalClaims: cat('MEDICAL_CLAIM'),
        gross: sumBy(slips, (s) => s.gross),
        tax: cat('TAX'),
        loanRepaymentsPayroll: cat('LOAN_REPAYMENT'),
        otherDeductions: cat('OTHER_DEDUCTION'),
        totalDeductions: sumBy(slips, (s) => s.totalDeductions),
        net: sumBy(slips, (s) => s.net),
        netPaid: sumBy(slips.filter((s) => s.status === 'PAID'), (s) => s.net),
        loansReceived: sumBy(loanList, (l) => l.principal),
        loanRepaymentsAll: sumBy(repaid, (x) => x.amount),
        loansOutstanding: sumBy(loanList, (l) => l.outstanding),
      },
      payslips: slips.map((s) => ({ id: s.id, period: s.period, gross: s.gross, totalDeductions: s.totalDeductions, net: s.net, status: s.status, date: s.date })),
      items,
      claims,
      loans: loanList,
    };
  }

  /** Every loan of one employee (balances are as of today, whatever the range). */
  private async allLoans(employeeId: string) {
    const rows = await this.db.tx
      .select({
        id: loans.id,
        principal: loans.principal,
        installment: loans.installment,
        startPeriod: loans.startPeriod,
        status: loans.status,
        createdAt: loans.createdAt,
        repaid: sql<number>`coalesce((select sum(r.amount) from loan_repayments r where r.loan_id = ${loans.id}), 0)::float`,
      })
      .from(loans)
      .where(and(eq(loans.employeeId, employeeId), inArray(loans.status, ['ACTIVE', 'CLOSED'])))
      .orderBy(desc(loans.createdAt));
    return rows.map((l) => ({ ...l, outstanding: round2(Math.max(0, l.principal - l.repaid)) }));
  }

  /* ---------------- Other company income & expenses ---------------- */

  async listEntries(q: FinanceQuery) {
    return this.entries(await this.range(q), q);
  }

  async addEntry(input: { type: 'INCOME' | 'EXPENSE'; category: string; amount: number; date: string; description?: string; departmentId?: string | null }) {
    return one(await this.db.tx.insert(companyEntries).values({ ...input, departmentId: input.departmentId ?? null, tenantId: currentUser().tenantId, recordedByUserId: currentUser().userId }).returning());
  }

  async removeEntry(id: string) {
    one(await this.db.tx.delete(companyEntries).where(eq(companyEntries.id, id)).returning({ id: companyEntries.id }), 'Entry');
    return { id, deleted: true };
  }
}
