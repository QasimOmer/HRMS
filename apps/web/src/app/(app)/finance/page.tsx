'use client';

import { COMPANY_ENTRY_TYPES, PERMISSIONS as P, companyEntrySchema, type FinanceCategory } from '@hrms/shared';
import { ChartLine, Plus } from 'lucide-react';
import { useState } from 'react';
import { DepartmentSelect, EmployeeSelect } from '@/components/domain';
import { BreakdownDialog, CategoryBreakdown, FinanceCards, FinanceFilterBar, MonthlyBars, PayStatus, StatementPanel, defaultFilters, filterQs, type FinanceFilters, type FinanceSummary } from '@/components/finance';
import { DeleteButton } from '@/components/delete-button';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, EmptyState, ErrorState, KeyValue, PageHeader, Skeleton } from '@/components/ui/display';
import { Field, FormGrid, Input, Select } from '@/components/ui/form';
import { Dialog, Tabs } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { useAuth } from '@/lib/auth';
import { fieldError, useZodForm } from '@/lib/form';
import { date, money, monthLabel, todayLocal } from '@/lib/format';
import { useAction, useApi } from '@/lib/hooks';

type Open = { title: string; categories: FinanceCategory[]; filters: Partial<FinanceFilters> } | null;
const OPEN_TITLES: Record<string, { title: string; categories: FinanceCategory[] }> = {
  PAYROLL: { title: 'Payroll expense by employee', categories: ['SALARY', 'OTHER_ALLOWANCE', 'MEDICAL_ALLOWANCE', 'MEDICAL_CLAIM', 'FOOD', 'TRAVEL'] },
  DEDUCTIONS: { title: 'Deductions by employee', categories: ['TAX', 'OTHER_DEDUCTION', 'LOAN_REPAYMENT'] },
  MEDICAL_CLAIM: { title: 'Medical claims & allowance', categories: ['MEDICAL_CLAIM', 'MEDICAL_ALLOWANCE'] },
  LOAN: { title: 'Loans', categories: ['LOAN'] },
  FOOD: { title: 'Food allowance', categories: ['FOOD'] },
  TRAVEL: { title: 'Travel allowance', categories: ['TRAVEL'] },
};

function Overview({ f, setOpen }: { f: FinanceFilters; setOpen: (o: Open) => void }) {
  const { data, isLoading, error } = useApi<FinanceSummary>(`/finance/summary${filterQs(f)}`, { fresh: true });
  const [series, setSeries] = useState<'payroll' | 'medical' | 'loans' | 'food' | 'travel'>('payroll');
  if (error) return <ErrorState message={error.message} />;
  if (isLoading || !data) return <Skeleton className="h-96" />;
  const t = data.totals;
  const m = (n: number) => money(n, data.currency);
  const open = (k: string) => setOpen({ ...OPEN_TITLES[k]!, filters: f });
  return (
    <div className="space-y-6">
      <FinanceCards t={t} currency={data.currency} onOpen={(k) => open(k)} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Company income" />
          <CardBody><KeyValue items={[['Revenue from approved KPIs', m(t.revenue)], ['Other recorded income', m(t.otherIncome)], ['Total income', <strong key="i">{m(t.totalIncome)}</strong>]]} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="Company outflow" description="Payroll at gross cost, loans paid out and other expenses" />
          <CardBody><KeyValue items={[['Salaries (basic, overtime, bonuses)', m(t.salaries)], ['Medical claims & allowances', m(t.medicalTotal)], ['Food allowances', m(t.food)], ['Travel allowances', m(t.travel)], ['Other employee allowances', m(t.otherAllowances)], ['Loans disbursed', m(t.loansIssued)], ['Other company expenses', m(t.otherExpenses)], ['Total outflow', <strong key="o">{m(t.totalOutflow)}</strong>]]} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="Financial summary" description="Deductions and loan recoveries are withheld from gross pay: shown here, never counted as income or a second expense. Loans are receivables, not expenses." />
          <CardBody><KeyValue items={[['Total income', m(t.totalIncome)], ['Employee-related expenses', m(t.employeeExpenses)], ['Other company expenses', m(t.otherExpenses)], ['Deductions & recoveries', `${m(t.deductions)} (tax ${m(t.tax)}, loans ${m(t.loanRecoveriesPayroll)}, other ${m(t.otherDeductions)})`], ['Net company income', <strong key="n" className={t.netIncome < 0 ? 'text-danger' : 'text-success'}>{m(t.netIncome)}</strong>]]} /></CardBody>
        </Card>
      </div>
      <Card>
        <CardHeader title="Monthly income and expenses" description={`${monthLabel(data.from)} – ${monthLabel(data.to)}`} />
        <CardBody><MonthlyBars months={data.monthly} currency={data.currency} series={[{ key: 'income', label: 'Income', color: 'var(--success)' }, { key: 'expenses', label: 'Expenses', color: 'var(--danger)' }]} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Monthly costs" action={<Select aria-label="Cost to show" className="w-44" value={series} onChange={(e) => setSeries(e.target.value as typeof series)}><option value="payroll">Payroll</option><option value="medical">Medical claims & allowances</option><option value="loans">Loans issued</option><option value="food">Food allowance</option><option value="travel">Travel allowance</option></Select>} />
        <CardBody><MonthlyBars months={data.monthly} currency={data.currency} series={[{ key: series, label: { payroll: 'Payroll', medical: 'Medical', loans: 'Loans issued', food: 'Food allowance', travel: 'Travel allowance' }[series], color: 'var(--primary)' }]} /></CardBody>
      </Card>
    </div>
  );
}

function Departments({ f, setOpen }: { f: FinanceFilters; setOpen: (o: Open) => void }) {
  const { data, isLoading } = useApi<FinanceSummary>(`/finance/summary${filterQs(f)}`, { fresh: true });
  const cur = data?.currency ?? 'PKR';
  const cell = (deptId: string, deptName: string, value: number, title: string, categories: FinanceCategory[]) => (
    <button type="button" className="tabular-nums text-primary hover:underline disabled:text-muted-foreground disabled:no-underline" disabled={!value} onClick={() => setOpen({ title: `${deptName}: ${title}`, categories, filters: { ...f, departmentId: deptId } })}>{money(value, cur)}</button>
  );
  return (
    <Card>
      <CardHeader title="Department financial breakdown" description="Click any amount to see the employees behind it." />
      <DataTable loading={isLoading} rows={data?.departments} rowKey={(d) => d.departmentId} empty="No payroll in this period" columns={[
        { key: 'n', header: 'Department', cell: (d) => <div><p className="font-medium">{d.departmentName}</p><p className="text-xs text-muted-foreground">{d.employees} paid</p></div> },
        { key: 's', header: 'Salaries', cell: (d) => cell(d.departmentId, d.departmentName, d.salaries, 'salaries', ['SALARY']) },
        { key: 'm', header: 'Medical', cell: (d) => cell(d.departmentId, d.departmentName, d.medical, 'medical claims & allowance', ['MEDICAL_CLAIM', 'MEDICAL_ALLOWANCE']) },
        { key: 'l', header: 'Loans issued / outstanding', cell: (d) => <span className="inline-flex flex-wrap gap-1">{cell(d.departmentId, d.departmentName, d.loansIssued, 'loans', ['LOAN'])}<span className="text-muted-foreground">/ {money(d.loansOutstanding, cur)}</span></span> },
        { key: 'f', header: 'Food', cell: (d) => cell(d.departmentId, d.departmentName, d.food, 'food allowance', ['FOOD']) },
        { key: 't', header: 'Travel', cell: (d) => cell(d.departmentId, d.departmentName, d.travel, 'travel allowance', ['TRAVEL']) },
        { key: 'd', header: 'Deductions', cell: (d) => cell(d.departmentId, d.departmentName, d.deductions, 'deductions', ['TAX', 'OTHER_DEDUCTION', 'LOAN_REPAYMENT']) },
        { key: 'p', header: 'Payroll expense', cell: (d) => cell(d.departmentId, d.departmentName, d.payrollExpense, 'payroll expense', ['SALARY', 'OTHER_ALLOWANCE', 'MEDICAL_ALLOWANCE', 'MEDICAL_CLAIM', 'FOOD', 'TRAVEL']) },
        { key: 'b', header: 'Benefits paid', cell: (d) => cell(d.departmentId, d.departmentName, d.benefits, 'benefits paid', ['MEDICAL_ALLOWANCE', 'MEDICAL_CLAIM', 'FOOD', 'TRAVEL']) },
      ]} />
    </Card>
  );
}

function PayrollTab({ f }: { f: FinanceFilters }) {
  const { data, isLoading } = useApi<{ rows: { id: string; period: string; employeeName: string; employeeCode: string; departmentName: string; gross: number; tax: number; loanRepayment: number; otherDeductions: number; totalDeductions: number; net: number; status: string; date: string }[]; totals: { gross: number; deductions: number; net: number } }>(`/finance/payroll${filterQs(f)}`, { fresh: true });
  const { me } = useAuth();
  const cur = me?.tenant.currency ?? 'PKR';
  return (
    <Card>
      <CardHeader title="Salary payments" description={data ? `${money(data.totals.gross, cur)} gross · ${money(data.totals.deductions, cur)} deductions · ${money(data.totals.net, cur)} net` : undefined} />
      <DataTable loading={isLoading} rows={data?.rows} rowKey={(r) => r.id} empty="No approved payroll in this period" columns={[
        { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.employeeName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
        { key: 'p', header: 'Month', cell: (r) => monthLabel(r.period) },
        { key: 'g', header: 'Gross', cell: (r) => <span className="tabular-nums">{money(r.gross, cur)}</span> },
        { key: 't', header: 'Tax', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.tax, cur)}</span> },
        { key: 'l', header: 'Loan', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.loanRepayment, cur)}</span> },
        { key: 'o', header: 'Other ded.', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.otherDeductions, cur)}</span> },
        { key: 'n', header: 'Net paid', cell: (r) => <span className="tabular-nums font-medium">{money(r.net, cur)}</span> },
        { key: 's', header: 'Payment', cell: (r) => <div><PayStatus s={r.status} />{r.status === 'PAID' && <p className="mt-0.5 text-xs text-muted-foreground">{date(r.date)}</p>}</div> },
      ]} />
    </Card>
  );
}

function Entries({ f }: { f: FinanceFilters }) {
  const { can, me } = useAuth();
  const cur = me?.tenant.currency ?? 'PKR';
  const key = `/finance/entries${filterQs({ from: f.from, to: f.to, departmentId: f.departmentId })}`;
  const { data, isLoading } = useApi<{ id: string; type: string; category: string; amount: number; date: string; description: string | null; departmentName: string | null }[]>(key, { fresh: true });
  const [open, setOpen] = useState(false);
  const form = useZodForm(companyEntrySchema, { type: 'EXPENSE', category: '', amount: 0, date: todayLocal(), departmentId: null } as never);
  const add = useAction('post', '/finance/entries', { invalidate: ['/finance'], success: 'Entry recorded', onSuccess: () => { setOpen(false); form.reset({ type: 'EXPENSE', category: '', amount: 0, date: todayLocal(), departmentId: null } as never); } });
  return (
    <Card>
      <CardHeader title="Other company income & expenses" description="Anything not already in payroll, loans or KPI revenue: rent, utilities, software, other income. Used in the company totals." action={can(P.FINANCE_MANAGE) && <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Record</Button>} />
      <DataTable loading={isLoading} rows={data} rowKey={(r) => r.id} empty="Nothing recorded in this period" columns={[
        { key: 'd', header: 'Date', cell: (r) => date(r.date) },
        { key: 't', header: 'Type', cell: (r) => <PayStatus s={r.type === 'INCOME' ? 'PAID' : 'REJECTED'} /> },
        { key: 'c', header: 'Category', cell: (r) => <div><p className="font-medium">{r.category}</p>{r.description && <p className="text-xs text-muted-foreground">{r.description}</p>}</div> },
        { key: 'dep', header: 'Department', hideOnMobile: true, cell: (r) => r.departmentName ?? 'Company' },
        { key: 'a', header: 'Amount', cell: (r) => <span className={`tabular-nums font-medium ${r.type === 'INCOME' ? 'text-success' : 'text-danger'}`}>{r.type === 'INCOME' ? '+' : '−'}{money(r.amount, cur)}</span> },
        { key: 'x', header: '', cell: (r) => (can(P.FINANCE_MANAGE) ? <DeleteButton iconOnly path={`/finance/entries/${r.id}`} what={`the "${r.category}" entry`} invalidate={['/finance']} /> : null) },
      ]} />
      <Dialog open={open} onOpenChange={setOpen} title="Record income or expense" footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button loading={add.isPending} onClick={form.handleSubmit((v) => add.mutate(v))}>Save</Button></>}>
        <div className="space-y-4">
          <FormGrid>
            <Field label="Type">{(a) => <Select {...a} {...form.register('type')}>{COMPANY_ENTRY_TYPES.map((t) => <option key={t} value={t}>{t === 'INCOME' ? 'Income' : 'Expense'}</option>)}</Select>}</Field>
            <Field label="Date" required error={fieldError(form, 'date')}>{(a) => <Input {...a} type="date" {...form.register('date')} />}</Field>
          </FormGrid>
          <FormGrid>
            <Field label="Category" required error={fieldError(form, 'category')} hint="e.g. Office rent, Utilities, Software">{(a) => <Input {...a} maxLength={60} {...form.register('category')} />}</Field>
            <Field label="Amount" required error={fieldError(form, 'amount')}>{(a) => <Input {...a} type="number" step="0.01" min={0} {...form.register('amount', { valueAsNumber: true })} />}</Field>
          </FormGrid>
          <Field label="Department" hint="Optional: counts in that department's breakdown">{(a) => <DepartmentSelect {...a} includeAll="Whole company" {...form.register('departmentId', { setValueAs: (v: string) => (v === '' ? null : v) })} />}</Field>
          <Field label="Description" error={fieldError(form, 'description')}>{(a) => <Input {...a} maxLength={500} {...form.register('description')} />}</Field>
        </div>
      </Dialog>
    </Card>
  );
}

function EmployeeStatement() {
  const [employeeId, setEmployeeId] = useState('');
  return (
    <div className="space-y-4">
      <Card><CardBody className="max-w-md p-4"><Field label="Employee">{(a) => <EmployeeSelect {...a} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} />}</Field></CardBody></Card>
      {employeeId ? <StatementPanel employeeId={employeeId} /> : <Card><EmptyState icon={ChartLine} title="Choose an employee to see their financial statement" /></Card>}
    </div>
  );
}

/** Company financial reports (Payroll module, "View financial reports"). */
export default function FinancePage() {
  const { me } = useAuth();
  const cur = me?.tenant.currency ?? 'PKR';
  const [f, setF] = useState<FinanceFilters>(defaultFilters);
  const [open, setOpen] = useState<Open>(null);
  const [tab, setTab] = useState('overview');
  const cat = (c: FinanceCategory[], title: string) => (
    <Card><CardHeader title={title} /><CardBody className="space-y-6">{c.map((x) => <CategoryBreakdown key={x} category={x} filters={f} currency={cur} />)}</CardBody></Card>
  );
  return (
    <>
      <PageHeader title="Financial reports" description="Payroll costs, allowances, medical claims, loans, deductions and revenue from approved KPIs, with each employee and department behind every number." />
      {tab !== 'statement' && <FinanceFilterBar value={f} onChange={setF} hide={tab === 'overview' || tab === 'departments' || tab === 'entries' ? ['status'] : []} />}
      <Tabs value={tab} onValueChange={setTab} tabs={[
        { value: 'overview', label: 'Overview', content: <Overview f={f} setOpen={setOpen} /> },
        { value: 'medical', label: 'Medical', content: cat(['MEDICAL_CLAIM', 'MEDICAL_ALLOWANCE'], 'Medical claims & medical allowance') },
        { value: 'loans', label: 'Loans', content: cat(['LOAN', 'LOAN_REPAYMENT'], 'Loans issued and payroll repayments') },
        { value: 'food', label: 'Food allowance', content: cat(['FOOD'], 'Food allowance paid') },
        { value: 'travel', label: 'Travel allowance', content: cat(['TRAVEL'], 'Travel allowance paid') },
        { value: 'payroll', label: 'Payroll', content: <PayrollTab f={f} /> },
        { value: 'deductions', label: 'Deductions', content: cat(['TAX', 'OTHER_DEDUCTION', 'LOAN_REPAYMENT'], 'Tax and other deductions') },
        { value: 'departments', label: 'Departments', content: <Departments f={f} setOpen={setOpen} /> },
        { value: 'statement', label: 'Employee statement', content: <EmployeeStatement /> },
        { value: 'entries', label: 'Income & expenses', content: <Entries f={f} /> },
      ]} />
      <BreakdownDialog open={!!open} onClose={() => setOpen(null)} title={open?.title ?? ''} categories={open?.categories ?? []} filters={open?.filters ?? {}} currency={cur} />
    </>
  );
}
