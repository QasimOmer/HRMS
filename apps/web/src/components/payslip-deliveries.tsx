'use client';

import { PERMISSIONS as P } from '@hrms/shared';
import { FileText, MailCheck, RefreshCw, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader, type Tone } from '@/components/ui/display';
import { useConfirm } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateTime } from '@/lib/format';
import { useAction, useApi } from '@/lib/hooks';

interface Delivery {
  id: string;
  payslipId: string;
  employeeId: string;
  fullName: string;
  pdfStatus: 'PENDING' | 'GENERATED' | 'FAILED';
  pdfGeneratedAt: string | null;
  pdfError: string | null;
  emailTo: string | null;
  emailStatus: 'NOT_SENT' | 'QUEUED' | 'SENT' | 'FAILED';
  emailAttempts: number;
  emailQueuedAt: string | null;
  emailSentAt: string | null;
  emailError: string | null;
  trigger: 'AUTO' | 'MANUAL' | 'RESEND';
}

interface Dispatch { id: string; period: string; payrollRunId: string | null; trigger: string; status: string; generated: number; queued: number; failed: number; message: string | null; createdAt: string }

const PDF_TONE: Record<Delivery['pdfStatus'], Tone> = { PENDING: 'neutral', GENERATED: 'success', FAILED: 'danger' };
const EMAIL_TONE: Record<Delivery['emailStatus'], Tone> = { NOT_SENT: 'neutral', QUEUED: 'info', SENT: 'success', FAILED: 'danger' };
const EMAIL_LABEL: Record<Delivery['emailStatus'], string> = { NOT_SENT: 'Not sent', QUEUED: 'Queued', SENT: 'Sent', FAILED: 'Failed' };

/**
 * D1 – salary slip PDFs and emails for one approved payroll run. Approval, payment ("Mark as paid") and email
 * delivery are shown and handled separately: sending a slip never marks the salary as paid.
 */
export function PayslipDeliveriesCard({ runId, period, runStatus, slipCount }: { runId: string; period: string; runStatus: string; slipCount: number }) {
  const { can } = useAuth();
  const key = `/payroll/runs/${runId}/slips`;
  const { data, isLoading } = useApi<Delivery[]>(key, { refetchInterval: 15_000 });
  const { data: history } = useApi<Dispatch[]>('/payroll/slip-dispatches');
  const { confirm, node } = useConfirm();
  const inv = [key, '/payroll/slip-dispatches'];
  const result = (r: { message: string }) => r.message;
  const generate = useAction<{ send: boolean }, { message: string }>('post', `/payroll/runs/${runId}/slips/generate`, { invalidate: inv, success: result });
  const retry = useAction<undefined, { message: string }>('post', `/payroll/runs/${runId}/slips/retry-failed`, { invalidate: inv, success: result });
  const resend = useAction<string>('post', (id) => `/payroll/slip-deliveries/${id}/resend`, { invalidate: inv, success: 'Email queued' });

  const approved = ['APPROVED', 'PAID'].includes(runStatus);
  const manage = can(P.PAYROLL_PROCESS) && approved;
  const rows = data ?? [];
  const sent = rows.filter((d) => d.emailStatus === 'SENT').length;
  const failed = rows.filter((d) => d.emailStatus === 'FAILED' || d.pdfStatus === 'FAILED').length;
  const generated = rows.filter((d) => d.pdfStatus === 'GENERATED').length;
  const runHistory = (history ?? []).filter((h) => h.payrollRunId === runId || h.period === period).slice(0, 8);

  return (
    <Card className="mb-6">
      <CardHeader
        title="Salary slip PDFs & emails"
        description={approved
          ? `${generated} of ${slipCount} PDFs generated · ${sent} emailed${failed ? ` · ${failed} failed` : ''}. Sending slips doesn't change the payment status; use "Mark as paid" once salaries are paid.`
          : 'Salary slips are generated and emailed once this payroll is approved by HR and Operations.'}
        action={manage ? (
          <div className="flex flex-wrap gap-1">
            <Button size="sm" loading={generate.isPending} onClick={async () => { if (await confirm({ title: 'Generate and email salary slips?', body: 'PDFs are generated for everyone in this payroll who does not have one yet, and each person who has not received theirs is emailed their own slip. People who already received it are not emailed again.', confirmLabel: 'Generate & email' })) generate.mutate({ send: true }); }}><Send className="h-3.5 w-3.5" /> Generate & email</Button>
            <Button size="sm" variant="outline" loading={generate.isPending} onClick={() => generate.mutate({ send: false })}><FileText className="h-3.5 w-3.5" /> Generate PDFs only</Button>
            {failed > 0 && <Button size="sm" variant="outline" loading={retry.isPending} onClick={() => retry.mutate(undefined)}><RefreshCw className="h-3.5 w-3.5" /> Retry failed ({failed})</Button>}
          </div>
        ) : undefined}
      />
      {approved && (
        <DataTable loading={isLoading} rows={rows} rowKey={(d) => d.id} empty="No salary slips generated yet." columns={[
          { key: 'n', header: 'Employee', cell: (d) => <div><p className="font-medium">{d.fullName}</p><p className="text-xs text-muted-foreground">{d.emailTo ?? '—'}</p></div> },
          { key: 'p', header: 'PDF', cell: (d) => <span title={d.pdfError ?? undefined}><Badge tone={PDF_TONE[d.pdfStatus]}>{d.pdfStatus === 'GENERATED' ? 'Generated' : d.pdfStatus === 'FAILED' ? 'Failed' : 'Pending'}</Badge></span> },
          { key: 'e', header: 'Email', cell: (d) => (
            <div title={d.emailError ?? undefined}>
              <Badge tone={EMAIL_TONE[d.emailStatus]}>{EMAIL_LABEL[d.emailStatus]}</Badge>
              <p className="mt-0.5 text-xs text-muted-foreground">{d.emailSentAt ? dateTime(d.emailSentAt) : d.emailError ? d.emailError.slice(0, 60) : d.emailAttempts ? `${d.emailAttempts} attempt${d.emailAttempts === 1 ? '' : 's'}` : ''}</p>
            </div>
          ) },
          { key: 'x', header: <span className="sr-only">Actions</span>, cell: (d) => (
            <div className="flex justify-end gap-1">
              {d.pdfStatus === 'GENERATED' && <Button size="icon" variant="ghost" aria-label={`Download ${d.fullName}'s slip`} onClick={() => downloadFile(`/payroll/payslips/${d.payslipId}/pdf`, `salary-slip-${period}.pdf`).catch((e) => toast.error(e.message))}><FileText className="h-4 w-4" /></Button>}
              {manage && d.pdfStatus === 'GENERATED' && d.emailStatus !== 'QUEUED' && (
                <Button size="sm" variant="ghost" loading={resend.isPending && resend.variables === d.id} onClick={async () => { if (d.emailStatus !== 'SENT' || (await confirm({ title: `Send ${d.fullName}'s slip again?`, body: `It was already emailed${d.emailSentAt ? ` on ${dateTime(d.emailSentAt)}` : ''}.`, confirmLabel: 'Send again' }))) resend.mutate(d.id); }}>
                  <MailCheck className="h-3.5 w-3.5" /> {d.emailStatus === 'SENT' ? 'Resend' : d.emailStatus === 'FAILED' ? 'Retry' : 'Send'}
                </Button>
              )}
            </div>
          ) },
        ]} />
      )}
      {runHistory.length > 0 && (
        <div className="border-t px-5 py-3">
          <p className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">History</p>
          <ul className="space-y-1 text-sm">
            {runHistory.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-2">
                <span><Badge tone={h.status === 'COMPLETED' ? 'success' : h.status === 'SKIPPED' ? 'neutral' : h.status === 'PARTIAL' ? 'warning' : 'danger'}>{h.status.toLowerCase()}</Badge> <span className="text-muted-foreground">{h.trigger === 'AUTO' ? 'Scheduled' : h.trigger === 'RETRY' ? 'Retry' : 'Manual'} · {h.message}</span></span>
                <span className="text-xs text-muted-foreground">{dateTime(h.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {node}
    </Card>
  );
}
