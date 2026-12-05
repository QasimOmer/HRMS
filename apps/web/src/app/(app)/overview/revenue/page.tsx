'use client';

import { Download, HandCoins, Target, TrendingUp, Trophy, Users } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { QuickActions } from '@/components/overview';
import { Bars } from '@/components/ui/charts';
import { Card, CardBody, CardHeader, ErrorState, PageHeader, Progress, Skeleton, Stat } from '@/components/ui/display';
import { Input } from '@/components/ui/form';
import { DataTable } from '@/components/ui/table';
import { downloadFile, qs } from '@/lib/api';
import { money, monthLabel, todayLocal } from '@/lib/format';
import { useApi } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import Link from '@/components/ui/link';
import { PERMISSIONS as P } from '@hrms/shared';
import { FinanceCards, type FinanceSummary } from '@/components/finance';

interface RevenueOverview {
  currency: string;
  period: string;
  totals: { target: number; achieved: number; pending: number; progress: number | null; incentives: number; people: number };
  byEmployee: { employeeId: string; employeeCode: string; fullName: string; departmentName: string; target: number; achieved: number; pending: number; progress: number | null }[];
  trend: { period: string; target: number; achieved: number }[];
}

/** Company financial cards for the selected month (people with "View financial reports"). */
function CompanyCards({ period }: { period: string }) {
  const { data } = useApi<FinanceSummary>(`/finance/summary${qs({ from: period, to: period })}`, { fresh: true });
  if (!data) return <Skeleton className="h-40" />;
  return (
    <section aria-labelledby="company-heading" className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 id="company-heading" className="text-sm font-semibold text-muted-foreground">Company finances · {monthLabel(period)}</h2>
        <Link className="text-xs text-primary hover:underline" href="/finance">Financial reports</Link>
      </div>
      <FinanceCards t={data.totals} currency={data.currency} />
    </section>
  );
}

/**
 * Revenue overview: recognised revenue = approved KPI results for revenue / sales metrics (pending and rejected results
 * never count). The server decides who may see it (Sales department and people given "View sales revenue").
 */
export default function RevenueOverviewPage() {
  const { can, hasModule } = useAuth();
  const [period, setPeriod] = useState(todayLocal().slice(0, 7));
  const { data, isLoading, error } = useApi<RevenueOverview>(`/sales/overview${qs({ period })}`, { fresh: true });
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile(`/sales/export${qs({ period })}`, `revenue-${period}.csv`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setExporting(false);
    }
  };
  const cur = data?.currency ?? 'PKR';

  return (
    <>
      <PageHeader
        title="Revenue"
        description="Revenue from approved KPI results only. Pending and rejected results are not counted."
        actions={<Input type="month" aria-label="Month" className="w-44" value={period} max={todayLocal().slice(0, 7)} onChange={(e) => e.target.value && setPeriod(e.target.value)} />}
      />
      {error ? <ErrorState message={error.message} /> : isLoading || !data ? <Skeleton className="h-64" /> : (
        <div className="space-y-6">
          {can(P.FINANCE_READ) && hasModule('PAYROLL') && <CompanyCards period={data.period} />}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={`Revenue · ${monthLabel(data.period)}`} icon={TrendingUp} tone="success" value={money(data.totals.achieved, cur)} hint={`${money(data.totals.pending, cur)} awaiting approval`} />
            <Stat label="Target" icon={Target} value={money(data.totals.target, cur)} hint={`${data.totals.people} people with revenue targets`} />
            <Stat label="Achieved" icon={Trophy} tone="info" value={data.totals.progress === null ? '—' : `${data.totals.progress}%`} hint="Of the month's target" />
            <Stat label="Incentives earned" icon={HandCoins} tone="warning" value={money(data.totals.incentives, cur)} />
          </div>
          <QuickActions actions={[
            { onClick: () => void exportCsv(), label: exporting ? 'Exporting…' : 'Export CSV', description: `Revenue report for ${monthLabel(data.period)}`, icon: Download },
            { href: '/kpi', label: 'KPI targets & results', description: 'Set targets, submit and approve results', icon: Target },
            { href: '/directory', label: 'Sales team', description: 'Contacts in the directory', icon: Users },
          ]} />
          <Card>
            <CardHeader title="Revenue trend" description="Approved revenue against target, last 6 months" />
            <CardBody>
              <Bars format={(n) => money(n, cur)} items={data.trend.map((t) => ({ label: monthLabel(t.period).slice(0, 3), value: t.achieved, target: t.target, title: `${monthLabel(t.period)}: ${money(t.achieved, cur)} of ${money(t.target, cur)}` }))} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="By person" description={`${monthLabel(data.period)} · approved results`} />
            <DataTable
              rows={data.byEmployee}
              rowKey={(r) => r.employeeId}
              empty="No revenue this month"
              emptyDescription="Set targets with a metric such as “Sales revenue” on the KPI page."
              columns={[
                { key: 'name', header: 'Name', cell: (r) => <div><p className="font-medium">{r.fullName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
                { key: 'target', header: 'Target', cell: (r) => <span className="tabular-nums">{money(r.target, cur)}</span>, hideOnMobile: true },
                { key: 'achieved', header: 'Approved revenue', cell: (r) => <span className="tabular-nums">{money(r.achieved, cur)}</span> },
                { key: 'pending', header: 'Pending (not counted)', cell: (r) => <span className="tabular-nums text-muted-foreground">{money(r.pending, cur)}</span>, hideOnMobile: true },
                { key: 'progress', header: 'Progress', cell: (r) => <div className="w-28"><Progress value={Math.min(100, r.progress ?? 0)} /><p className="mt-1 text-xs text-muted-foreground">{r.progress === null ? '—' : `${r.progress}%`}</p></div> },
              ]}
            />
          </Card>
        </div>
      )}
    </>
  );
}
