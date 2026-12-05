'use client';

import { FINANCE_CATEGORY_LABELS, type FinanceCategory } from '@hrms/shared';
import { Banknote, Bus, HandCoins, HeartPulse, Receipt, Scale, TrendingDown, TrendingUp, Utensils, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { DepartmentSelect, EmployeeSelect } from '@/components/domain';
import { Badge, Card, CardBody, CardHeader, KeyValue, Skeleton, Stat, type Tone } from '@/components/ui/display';
import { Field, Input, Select } from '@/components/ui/form';
import { Dialog } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { qs } from '@/lib/api';
import { date, money, monthLabel, todayLocal } from '@/lib/format';
import { useApi } from '@/lib/hooks';

/* ---------------- Types ---------------- */

export interface FinanceFilters { from: string; to: string; departmentId: string; employeeId: string; status: '' | 'PAID' | 'PENDING' }
export interface FinanceTotals {
  revenue: number; otherIncome: number; totalIncome: number; payrollExpense: number; netPayroll: number; salaries: number; otherAllowances: number;
  medicalAllowance: number; medicalClaims: number; medicalTotal: number; food: number; travel: number; tax: number; loanRecoveriesPayroll: number;
  otherDeductions: number; deductions: number; loansIssued: number; loanRecoveries: number; loansOutstanding: number; otherExpenses: number;
  deductionsAndExpenses: number; employeeExpenses: number; totalExpenses: number; netIncome: number; totalOutflow: number;
}
export interface FinanceMonth { period: string; income: number; revenue: number; expenses: number; payroll: number; medical: number; loans: number; food: number; travel: number; net: number }
export interface FinanceDepartment {
  departmentId: string; departmentName: string; salaries: number; medical: number; loansIssued: number; loansOutstanding: number; food: number; travel: number;
  otherAllowances: number; deductions: number; payrollExpense: number; benefits: number; revenue: number; otherExpenses: number; employees: number;
}
export interface FinanceSummary { from: string; to: string; currency: string; totals: FinanceTotals; monthly: FinanceMonth[]; departments: FinanceDepartment[] }

export const defaultFilters = (): FinanceFilters => {
  const now = todayLocal().slice(0, 7);
  const [y, m] = now.split('-').map(Number) as [number, number];
  return { from: new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 7), to: now, departmentId: '', employeeId: '', status: '' };
};
export const filterQs = (f: Partial<FinanceFilters>) => qs({ from: f.from || undefined, to: f.to || undefined, departmentId: f.departmentId || undefined, employeeId: f.employeeId || undefined, status: f.status || undefined });

const STATUS_TONE: Record<string, Tone> = { PAID: 'success', PENDING: 'warning', SUBMITTED: 'info', APPROVED: 'primary', IN_PAYROLL: 'warning', REJECTED: 'danger', CANCELLED: 'neutral', ACTIVE: 'warning', CLOSED: 'success' };
const STATUS_LABEL: Record<string, string> = { PAID: 'Paid', PENDING: 'Approved · payment pending', SUBMITTED: 'Submitted', APPROVED: 'Approved · awaiting payroll', IN_PAYROLL: 'In payroll · payment pending', REJECTED: 'Rejected', CANCELLED: 'Cancelled', ACTIVE: 'Outstanding', CLOSED: 'Repaid' };
export const PayStatus = ({ s }: { s: string }) => <Badge tone={STATUS_TONE[s] ?? 'neutral'}>{STATUS_LABEL[s] ?? s.toLowerCase()}</Badge>;

/* ---------------- Filters ---------------- */

export function FinanceFilterBar({ value, onChange, hide = [] }: { value: FinanceFilters; onChange: (f: FinanceFilters) => void; hide?: (keyof FinanceFilters)[] }) {
  const set = (patch: Partial<FinanceFilters>) => onChange({ ...value, ...patch });
  return (
    <Card className="mb-4">
      <CardBody className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="From month">{(a) => <Input {...a} type="month" value={value.from} max={value.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />}</Field>
        <Field label="To month">{(a) => <Input {...a} type="month" value={value.to} min={value.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />}</Field>
        {!hide.includes('departmentId') && <Field label="Department">{(a) => <DepartmentSelect {...a} includeAll="All departments" value={value.departmentId} onChange={(e) => set({ departmentId: e.target.value })} />}</Field>}
        {!hide.includes('employeeId') && <Field label="Employee">{(a) => <EmployeeSelect {...a} placeholder="All employees" value={value.employeeId} onChange={(e) => set({ employeeId: e.target.value })} />}</Field>}
        {!hide.includes('status') && <Field label="Payment status">{(a) => <Select {...a} value={value.status} onChange={(e) => set({ status: e.target.value as FinanceFilters['status'] })}><option value="">All</option><option value="PAID">Paid</option><option value="PENDING">Not yet paid</option></Select>}</Field>}
      </CardBody>
    </Card>
  );
}

/* ---------------- Cards ---------------- */

/** A stat that opens its employee-level breakdown. */
function OpenStat({ onOpen, ...p }: Parameters<typeof Stat>[0] & { onOpen?: () => void }) {
  if (!onOpen) return <Stat {...p} />;
  return <button type="button" onClick={onOpen} className="block w-full rounded-lg text-left transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none" aria-label={`${p.label}: show breakdown`}><Stat {...p} /></button>;
}

/** The eight headline cards (Revenue dashboard and Financial reports). */
export function FinanceCards({ t, currency, onOpen }: { t: FinanceTotals; currency: string; onOpen?: (c: FinanceCategory | 'PAYROLL' | 'DEDUCTIONS') => void }) {
  const m = (n: number) => money(n, currency);
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Stat label="Revenue (approved KPIs)" icon={TrendingUp} tone="success" value={m(t.revenue)} hint={t.otherIncome ? `+ ${m(t.otherIncome)} other income` : 'Pending and rejected results excluded'} />
      <OpenStat label="Payroll expense" icon={Banknote} value={m(t.payrollExpense)} hint={`Gross pay · ${m(t.netPayroll)} net to employees`} onOpen={onOpen && (() => onOpen('PAYROLL'))} />
      <OpenStat label="Medical claims & allowances" icon={HeartPulse} tone="info" value={m(t.medicalTotal)} hint={`${m(t.medicalClaims)} claims · ${m(t.medicalAllowance)} allowance`} onOpen={onOpen && (() => onOpen('MEDICAL_CLAIM'))} />
      <OpenStat label="Employee loans" icon={HandCoins} tone="warning" value={m(t.loansIssued)} hint={`Issued · ${m(t.loansOutstanding)} outstanding`} onOpen={onOpen && (() => onOpen('LOAN'))} />
      <OpenStat label="Food allowances" icon={Utensils} value={m(t.food)} hint="Office days only" onOpen={onOpen && (() => onOpen('FOOD'))} />
      <OpenStat label="Travel allowances" icon={Bus} value={m(t.travel)} hint="Office days only" onOpen={onOpen && (() => onOpen('TRAVEL'))} />
      <OpenStat label="Deductions & company expenses" icon={TrendingDown} tone="danger" value={m(t.deductionsAndExpenses)} hint={`Tax ${m(t.tax)} · other deductions ${m(t.otherDeductions)} · expenses ${m(t.otherExpenses)}`} onOpen={onOpen && (() => onOpen('DEDUCTIONS'))} />
      <Stat label="Net company income" icon={Scale} tone={t.netIncome >= 0 ? 'success' : 'danger'} value={m(t.netIncome)} hint="Income − payroll expense − other expenses" />
    </div>
  );
}

/* ---------------- Charts ---------------- */

/** Monthly bars, one or two series side by side (e.g. income vs expenses). */
export function MonthlyBars({ months, series, currency, height = 180 }: { months: FinanceMonth[]; series: { key: keyof FinanceMonth; label: string; color: string }[]; currency: string; height?: number }) {
  const max = Math.max(1, ...months.flatMap((m) => series.map((s) => Number(m[s.key]) || 0)));
  if (!months.length) return <p className="py-8 text-center text-sm text-muted-foreground">No data for this period</p>;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
        {series.map((s) => <span key={String(s.key)} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden />{s.label}</span>)}
      </div>
      <div className="overflow-x-auto">
        {/* Each month is one column holding its bars and its label, so labels always line up with their bars. */}
        <div className="flex min-w-fit gap-3" role="list">
          {months.map((m) => (
            <div key={m.period} role="listitem" className="flex flex-col items-center">
              <div className="flex items-end gap-0.5" style={{ height }}>
                {series.map((s) => {
                  const v = Number(m[s.key]) || 0;
                  return <div key={String(s.key)} className="w-3 rounded-t-sm sm:w-4" style={{ height: `${(v / max) * 100}%`, background: s.color, minHeight: v > 0 ? 2 : 0 }} title={`${monthLabel(m.period)} · ${s.label}: ${money(v, currency)}`}><span className="sr-only">{`${monthLabel(m.period)} ${s.label}: ${money(v, currency)}`}</span></div>;
                })}
              </div>
              <span className="mt-1 text-[10px] text-muted-foreground" aria-hidden>{monthLabel(m.period).slice(0, 3)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Drill-down ---------------- */

interface ItemRow { category: FinanceCategory; employeeId: string; employeeName: string; employeeCode: string; departmentName: string; amount: number; date: string; period: string | null; status: string; details: string }
interface ClaimRow { id: string; employeeName: string; employeeCode: string; departmentName: string; amount: number; approvedAmount: number | null; claimDate: string; description: string; stage: string; paidAmount: number; paymentDate: string | null; submittedAt: string; decidedAt: string | null; runPeriod: string | null }
interface LoanRow { id: string; employeeName: string; employeeCode: string; departmentName: string; principal: number; installment: number; repaid: number; outstanding: number; status: string; issuedAt: string; startPeriod: string }

export function ItemsTable({ rows, currency, loading }: { rows?: ItemRow[]; currency: string; loading?: boolean }) {
  return (
    <DataTable loading={loading} rows={rows} rowKey={(r) => `${r.category}-${r.employeeId}-${r.period}`} empty="No payments in this period" columns={[
      { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.employeeName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
      { key: 'p', header: 'Payroll month', cell: (r) => (r.period ? monthLabel(r.period) : '—') },
      { key: 'a', header: 'Amount', cell: (r) => <span className="tabular-nums font-medium">{money(r.amount, currency)}</span> },
      { key: 's', header: 'Status', cell: (r) => <PayStatus s={r.status} /> },
      { key: 'd', header: 'Payment date', hideOnMobile: true, cell: (r) => (r.status === 'PAID' ? date(r.date) : <span className="text-muted-foreground">—</span>) },
      { key: 'x', header: 'Details', hideOnMobile: true, cell: (r) => <span className="text-xs text-muted-foreground">{r.details}</span> },
    ]} />
  );
}

export function ClaimsTable({ rows, currency, loading }: { rows?: ClaimRow[]; currency: string; loading?: boolean }) {
  return (
    <DataTable loading={loading} rows={rows} rowKey={(r) => r.id} empty="No medical claims in this period" columns={[
      { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.employeeName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
      { key: 'c', header: 'Claimed', cell: (r) => <div><p className="tabular-nums">{money(r.amount, currency)}</p><p className="text-xs text-muted-foreground">{date(r.claimDate)} · {r.description}</p></div> },
      { key: 'a', header: 'Approved', cell: (r) => <span className="tabular-nums">{r.approvedAmount !== null && !['SUBMITTED', 'REJECTED', 'CANCELLED'].includes(r.stage) ? money(r.approvedAmount ?? r.amount, currency) : '—'}</span> },
      { key: 's', header: 'Status', cell: (r) => <div><PayStatus s={r.stage} />{r.runPeriod && <p className="mt-0.5 text-xs text-muted-foreground">Payroll {monthLabel(r.runPeriod)}</p>}</div> },
      { key: 'd', header: 'Payment date', cell: (r) => (r.paymentDate ? date(r.paymentDate) : <span className="text-muted-foreground">—</span>) },
      { key: 't', header: 'Trail', hideOnMobile: true, cell: (r) => <span className="text-xs text-muted-foreground">Submitted {date(r.submittedAt)}{r.decidedAt ? ` · decided ${date(r.decidedAt)}` : ''}</span> },
    ]} />
  );
}

export function LoansTable({ rows, currency, loading }: { rows?: LoanRow[]; currency: string; loading?: boolean }) {
  return (
    <DataTable loading={loading} rows={rows} rowKey={(r) => r.id} empty="No loans issued in this period" columns={[
      { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.employeeName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
      { key: 'p', header: 'Issued', cell: (r) => <div><p className="tabular-nums">{money(r.principal, currency)}</p><p className="text-xs text-muted-foreground">{date(r.issuedAt)}</p></div> },
      { key: 'i', header: 'Instalment', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.installment, currency)}/month from {monthLabel(r.startPeriod)}</span> },
      { key: 'r', header: 'Repaid', cell: (r) => <span className="tabular-nums">{money(r.repaid, currency)}</span> },
      { key: 'o', header: 'Outstanding', cell: (r) => <span className="tabular-nums font-medium">{money(r.outstanding, currency)}</span> },
      { key: 's', header: 'Status', cell: (r) => <PayStatus s={r.outstanding > 0 ? 'ACTIVE' : 'CLOSED'} /> },
    ]} />
  );
}

/** Employee-level rows for one category with the current filters. */
export function CategoryBreakdown({ category, filters, currency }: { category: FinanceCategory; filters: Partial<FinanceFilters>; currency: string }) {
  const { data, isLoading } = useApi<{ rows: unknown[]; total: number; outstanding?: number; approvedTotal?: number }>(`/finance/transactions/${category}${filterQs(filters)}`, { fresh: true });
  const total = data ? (category === 'MEDICAL_CLAIM' ? `${money(data.total, currency)} paid · ${money(data.approvedTotal ?? 0, currency)} approved` : category === 'LOAN' ? `${money(data.total, currency)} issued · ${money(data.outstanding ?? 0, currency)} outstanding` : money(data.total, currency)) : '…';
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{FINANCE_CATEGORY_LABELS[category]}: <strong className="text-foreground">{total}</strong></p>
      {category === 'MEDICAL_CLAIM' ? <ClaimsTable rows={data?.rows as ClaimRow[]} currency={currency} loading={isLoading} />
        : category === 'LOAN' ? <LoansTable rows={data?.rows as LoanRow[]} currency={currency} loading={isLoading} />
        : <ItemsTable rows={data?.rows as ItemRow[]} currency={currency} loading={isLoading} />}
    </div>
  );
}

export function BreakdownDialog({ open, onClose, title, categories, filters, currency }: { open: boolean; onClose: () => void; title: string; categories: FinanceCategory[]; filters: Partial<FinanceFilters>; currency: string }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={title} size="xl">
      <div className="space-y-6">{categories.map((c) => <CategoryBreakdown key={c} category={c} filters={filters} currency={currency} />)}</div>
    </Dialog>
  );
}

/* ---------------- Employee statement ---------------- */

interface Statement {
  employee: { fullName: string; employeeCode: string; departmentName: string; designation: string; basicSalary: number | null; workArrangement: string };
  from: string; to: string; currency: string;
  totals: Record<string, number>;
  payslips: { id: string; period: string; gross: number; totalDeductions: number; net: number; status: string; date: string }[];
  claims: ClaimRow[];
  loans: { id: string; principal: number; installment: number; repaid: number; outstanding: number; status: string; createdAt: string; startPeriod: string }[];
}

/** One employee's financial statement: earnings, benefits, reimbursements, loans and deductions kept apart. */
export function StatementView({ path }: { path: string }) {
  const { data, isLoading, error } = useApi<Statement>(path, { fresh: true });
  if (error) return <p className="text-sm text-danger">{error.message}</p>;
  if (isLoading || !data) return <Skeleton className="h-64" />;
  const m = (n: number | null | undefined) => money(n ?? 0, data.currency);
  const t = data.totals;
  const Section = ({ title, icon: Icon, items }: { title: string; icon: typeof Wallet; items: [string, ReactNode][] }) => (
    <Card><CardHeader title={<span className="inline-flex items-center gap-2"><Icon className="h-4 w-4 text-primary" aria-hidden /> {title}</span>} /><CardBody><KeyValue items={items} /></CardBody></Card>
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{data.employee.fullName} · {data.employee.employeeCode} · {data.employee.departmentName} · {data.employee.workArrangement === 'REMOTE' ? 'Remote' : 'Office'} · {monthLabel(data.from)} – {monthLabel(data.to)}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Gross earnings" icon={Wallet} value={m(t.gross)} />
        <Stat label="Total deductions" icon={TrendingDown} tone="danger" value={m(t.totalDeductions)} />
        <Stat label="Net salary" icon={Receipt} tone="success" value={m(t.net)} hint={`${m(t.netPaid)} paid so far`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Salary earnings" icon={Banknote} items={[['Current basic salary', m(data.employee.basicSalary)], ['Basic, overtime & bonuses paid', m(t.basicAndOvertime)], ['Other allowances', m(t.otherAllowances)], ['Total earnings', m(t.salaryEarnings)]]} />
        <Section title="Company-funded benefits" icon={HeartPulse} items={[['Medical allowance', m(t.medicalAllowance)], ['Food allowance', m(t.food)], ['Travel allowance', m(t.travel)], ['Total benefits', m(t.benefits)]]} />
        <Section title="Reimbursements" icon={Receipt} items={[['Medical claims reimbursed', m(t.medicalClaims)], ['Claims in this period', `${data.claims.length}`]]} />
        <Section title="Deductions" icon={TrendingDown} items={[['Tax deducted', m(t.tax)], ['Loan repayments (payroll)', m(t.loanRepaymentsPayroll)], ['Other deductions', m(t.otherDeductions)], ['Total deductions', m(t.totalDeductions)]]} />
        <Section title="Loans" icon={HandCoins} items={[['Loans received', m(t.loansReceived)], ['Repaid in this period', m(t.loanRepaymentsAll)], ['Outstanding balance', m(t.loansOutstanding)]]} />
      </div>
      <Card>
        <CardHeader title="Salary payments" description="Gross pay already includes the benefits and reimbursements above; deductions come out of it." />
        <DataTable rows={data.payslips} rowKey={(p) => p.id} empty="No approved payroll in this period" columns={[
          { key: 'p', header: 'Month', cell: (p) => monthLabel(p.period) },
          { key: 'g', header: 'Gross', cell: (p) => <span className="tabular-nums">{m(p.gross)}</span> },
          { key: 'd', header: 'Deductions', cell: (p) => <span className="tabular-nums text-danger">−{m(p.totalDeductions)}</span> },
          { key: 'n', header: 'Net', cell: (p) => <span className="tabular-nums font-medium">{m(p.net)}</span> },
          { key: 's', header: 'Payment', cell: (p) => <div><PayStatus s={p.status} />{p.status === 'PAID' && <p className="mt-0.5 text-xs text-muted-foreground">{date(p.date)}</p>}</div> },
        ]} />
      </Card>
      {data.claims.length > 0 && <Card><CardHeader title="Medical claims" /><ClaimsTable rows={data.claims.map((c) => ({ ...c, employeeName: data.employee.fullName, employeeCode: data.employee.employeeCode, departmentName: data.employee.departmentName }))} currency={data.currency} /></Card>}
    </div>
  );
}

/** Filters + statement, for the signed-in employee (My salary slips) or anyone (Financial reports). */
export function StatementPanel({ employeeId, self }: { employeeId?: string; self?: boolean }) {
  const [f, setF] = useState<FinanceFilters>(defaultFilters);
  const path = self ? `/finance/me/statement${filterQs({ from: f.from, to: f.to })}` : employeeId ? `/finance/employees/${employeeId}/statement${filterQs({ from: f.from, to: f.to })}` : null;
  return (
    <div>
      <FinanceFilterBar value={f} onChange={setF} hide={['departmentId', 'employeeId', 'status']} />
      {path ? <StatementView path={path} /> : <p className="text-sm text-muted-foreground">Choose an employee.</p>}
    </div>
  );
}
