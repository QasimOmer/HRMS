'use client';

import { Download, FileSignature, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader, EmptyState, type Tone } from '@/components/ui/display';
import Link from '@/components/ui/link';
import { DataTable } from '@/components/ui/table';
import { downloadFile } from '@/lib/api';
import { date, dateTime } from '@/lib/format';
import { useAction } from '@/lib/hooks';

export interface IssuedLetter {
  id: string; referenceNo: string; templateName: string; category: string; subject: string; employeeId: string; employeeName: string; employeeCode: string;
  emailTo: string; emailStatus: 'QUEUED' | 'SENT' | 'FAILED'; emailAttempts: number; emailSentAt: string | null; emailError: string | null; issuedAt: string; issuedByEmail: string | null;
}

const EMAIL_TONE: Record<IssuedLetter['emailStatus'], Tone> = { QUEUED: 'info', SENT: 'success', FAILED: 'danger' };
const EMAIL_LABEL: Record<IssuedLetter['emailStatus'], string> = { QUEUED: 'Sending', SENT: 'Emailed', FAILED: 'Email failed' };

export function LetterEmailBadge({ l }: { l: Pick<IssuedLetter, 'emailStatus' | 'emailError' | 'emailSentAt'> }) {
  return <span title={l.emailError ?? (l.emailSentAt ? `Sent ${dateTime(l.emailSentAt)}` : undefined)}><Badge tone={EMAIL_TONE[l.emailStatus]}>{EMAIL_LABEL[l.emailStatus]}</Badge></span>;
}

export function IssuedLettersTable({ rows, loading, canRetry }: { rows: IssuedLetter[] | undefined; loading?: boolean; canRetry?: boolean }) {
  const retry = useAction<string>('post', (id) => `/letters/issued/${id}/retry-email`, { invalidate: ['/letters', '/dashboard', '/compliance'], success: 'Email queued again' });
  return (
    <DataTable loading={loading} rows={rows} rowKey={(l) => l.id} empty="No letters issued yet." columns={[
      { key: 'r', header: 'Reference', cell: (l) => <span className="font-mono text-xs">{l.referenceNo}</span> },
      { key: 'e', header: 'Employee', cell: (l) => <div><p className="font-medium">{l.employeeName}</p><p className="text-xs text-muted-foreground">{l.employeeCode}</p></div> },
      { key: 't', header: 'Letter', cell: (l) => <div className="min-w-0"><p>{l.templateName}</p><p className="truncate text-xs text-muted-foreground" title={l.subject}>{l.subject}</p></div> },
      { key: 'd', header: 'Issued', hideOnMobile: true, cell: (l) => <span className="text-sm">{dateTime(l.issuedAt)}</span> },
      { key: 's', header: 'Email', cell: (l) => <LetterEmailBadge l={l} /> },
      { key: 'x', header: <span className="sr-only">Actions</span>, cell: (l) => (
        <div className="flex justify-end gap-1">
          <Button size="icon" variant="ghost" aria-label={`Download ${l.referenceNo}`} onClick={() => downloadFile(`/letters/issued/${l.id}/pdf`, `${l.referenceNo}.pdf`).catch((e) => toast.error((e as Error).message))}><Download className="h-4 w-4" /></Button>
          {canRetry && l.emailStatus === 'FAILED' && <Button size="sm" variant="ghost" loading={retry.isPending && retry.variables === l.id} onClick={() => retry.mutate(l.id)}><RotateCcw className="h-3.5 w-3.5" /> Retry email</Button>}
        </div>
      ) },
    ]} />
  );
}

export interface LettersSummary { total: number; thisMonth: number; emailFailed: number; recent: IssuedLetter[] }

/**
 * Issued HR letters on the dashboard and the Compliance overview: the company's recent letters for people who issue
 * them, or the person's own letters. Reads the same register as HR letters, so the lists never disagree.
 */
export function LettersCard({ summary, mine }: { summary?: LettersSummary; mine?: IssuedLetter[] }) {
  const rows = summary?.recent ?? mine ?? [];
  if (!summary && !mine) return null;
  return (
    <Card>
      <CardHeader
        title={summary ? 'Issued letters' : 'My letters'}
        description={summary ? `${summary.thisMonth} this month · ${summary.total} in total${summary.emailFailed ? ` · ${summary.emailFailed} email${summary.emailFailed === 1 ? '' : 's'} failed` : ''}` : 'Official letters HR issued to you'}
        action={<Link className="text-xs text-primary hover:underline" href={summary ? '/letters?tab=issued' : '/profile?tab=documents'}>{summary ? 'All letters' : 'My documents'}</Link>}
      />
      {rows.length ? (
        <ul className="divide-y">
          {rows.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{l.templateName}{summary ? ` · ${l.employeeName}` : ''}</span>
                <span className="block text-xs text-muted-foreground">{l.referenceNo} · {date(l.issuedAt)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {summary && <LetterEmailBadge l={l} />}
                <Button size="icon" variant="ghost" aria-label={`Download ${l.referenceNo}`} onClick={() => downloadFile(`/letters/issued/${l.id}/pdf`, `${l.referenceNo}.pdf`).catch((e) => toast.error((e as Error).message))}><Download className="h-4 w-4" /></Button>
              </span>
            </li>
          ))}
        </ul>
      ) : <EmptyState icon={FileSignature} title={summary ? 'No letters issued yet' : 'No letters yet'} />}
    </Card>
  );
}
