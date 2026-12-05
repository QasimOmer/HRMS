'use client';

import { Download, Receipt } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { PayslipView, type Payslip } from '@/components/payslip-view';
import { StatementPanel } from '@/components/finance';
import { Button } from '@/components/ui/button';
import { Badge, Card, EmptyState, LoadingRows, PageHeader, Skeleton } from '@/components/ui/display';
import { Dialog } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, money, monthLabel } from '@/lib/format';
import { useApi } from '@/lib/hooks';

interface Row { id: string; period: string; gross: number; net: number; totalDeductions: number; status: string; paymentStatus: 'PAID' | 'PENDING'; paidAt: string | null; emailStatus: string | null; emailSentAt: string | null }

/** D1 – monthly salary slips (web + PDF) and previous payment records. */
export default function PayslipsPage() {
  const { me } = useAuth();
  const currency = me?.tenant.currency ?? 'PKR';
  const { data, isLoading } = useApi<Row[]>('/payroll/me/payslips');
  const [open, setOpen] = useState<string | null>(null);
  const { data: slip } = useApi<Payslip>(open ? `/payroll/payslips/${open}` : null);
  return (
    <>
      <PageHeader title="My salary slips" description="Your salary slips and payment history. Only you and payroll staff can see these. Download any month as a PDF." />
      <Card>
        {isLoading ? <LoadingRows /> : !data?.length ? <EmptyState icon={Receipt} title="No salary slips yet" description="Slips appear here once payroll is approved by HR and Operations." /> : (
          <DataTable rows={data} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r.id)} columns={[
            { key: 'p', header: 'Month', cell: (r) => <span className="font-medium">{monthLabel(r.period)}</span> },
            { key: 'g', header: 'Gross', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.gross, currency)}</span> },
            { key: 'd', header: 'Deductions', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{money(r.totalDeductions, currency)}</span> },
            { key: 'n', header: 'Net pay', cell: (r) => <span className="font-semibold tabular-nums">{money(r.net, currency)}</span> },
            // Approval, payment and email are separate: an emailed slip isn't "paid" until payroll confirms payment.
            { key: 's', header: 'Payment', cell: (r) => <Badge tone={r.paymentStatus === 'PAID' ? 'success' : 'warning'}>{r.paymentStatus === 'PAID' ? `Paid${r.paidAt ? ` ${date(r.paidAt)}` : ''}` : 'Approved · payment pending'}</Badge> },
            { key: 'e', header: 'Emailed', hideOnMobile: true, cell: (r) => <span className="text-sm text-muted-foreground">{r.emailStatus === 'SENT' && r.emailSentAt ? date(r.emailSentAt) : r.emailStatus === 'QUEUED' ? 'Sending…' : '—'}</span> },
            { key: 'x', header: <span className="sr-only">Download</span>, cell: (r) => <Button size="icon" variant="ghost" aria-label={`Download ${monthLabel(r.period)} slip`} onClick={(e) => { e.stopPropagation(); downloadFile(`/payroll/payslips/${r.id}/pdf`, `salary-slip-${r.period}.pdf`).catch((err) => toast.error(err.message)); }}><Download className="h-4 w-4" /></Button> },
          ]} />
        )}
      </Card>
      {/* Own figures only: the API answers /finance/me with the signed-in employee's records. */}
      <section aria-labelledby="statement-heading" className="mt-8">
        <h2 id="statement-heading" className="mb-3 text-lg font-semibold">My financial statement</h2>
        <StatementPanel self />
      </section>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)} title="Salary slip" size="lg">
        {slip ? <PayslipView slip={slip} currency={currency} /> : <Skeleton className="h-64" />}
      </Dialog>
    </>
  );
}
