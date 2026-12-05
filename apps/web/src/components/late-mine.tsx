'use client';

import { LATE_WARNING_LABELS, type LateWarningKind } from '@hrms/shared';
import { AlarmClock } from 'lucide-react';
import { Badge, Card, CardBody, CardHeader } from '@/components/ui/display';
import { useAuth } from '@/lib/auth';
import { date, money, monthLabel } from '@/lib/format';
import { useApi } from '@/lib/hooks';

interface Mine {
  period: string;
  enabled: boolean;
  graceMinutes: number;
  warningThreshold: number;
  deductionPolicy: string;
  lateDays: { date: string; lateMinutes: number; checkIn: string | null; scheduledStart: string | null; shiftName: string | null }[];
  warnings: { id: string; kind: LateWarningKind; period: string; lateDays: number; subject: string; createdAt: string }[];
  deductions: { id: string; lateDate: string; amount: number; status: string }[];
}

/** Attendance → my late days this month, warnings received and deductions (the person's own data only). */
export function MyLateAttendance() {
  const { me } = useAuth();
  const { data } = useApi<Mine>(me?.employee ? '/late/me' : null);
  if (!data || !data.enabled) return null;
  const n = data.lateDays.length;
  const left = data.warningThreshold - n;
  return (
    <Card>
      <CardHeader
        title={<span className="flex items-center gap-2"><AlarmClock className="h-4 w-4 text-warning" aria-hidden /> My late days · {monthLabel(data.period)}</span>}
        description={`Late means checking in more than ${data.graceMinutes} minute${data.graceMinutes === 1 ? '' : 's'} after your shift starts. A warning is sent after ${data.warningThreshold} late days in a month; after that: ${data.deductionPolicy}, approved by HR.`}
      />
      <CardBody className="space-y-4 text-sm">
        <p>
          <span className="text-2xl font-semibold tabular-nums">{n}</span> late day{n === 1 ? '' : 's'} this month{' '}
          {n === 0 ? <Badge tone="success">on time</Badge> : left > 0 ? <Badge tone="warning">{left} more before a warning</Badge> : <Badge tone="danger">warning threshold reached</Badge>}
        </p>
        {n > 0 && (
          <ul className="divide-y rounded-md border">
            {data.lateDays.map((d) => (
              <li key={d.date} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                <span>{date(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <span className="text-muted-foreground tabular-nums">{d.scheduledStart ?? '—'} → {d.checkIn ?? '—'} · <span className="text-destructive">{d.lateMinutes} min late</span>{d.shiftName ? ` · ${d.shiftName}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
        {data.warnings.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Warnings and notices</p>
            <ul className="space-y-1">
              {data.warnings.map((w) => <li key={w.id} className="flex flex-wrap justify-between gap-2"><span>{LATE_WARNING_LABELS[w.kind]} · {monthLabel(w.period)}</span><span className="text-muted-foreground">{date(w.createdAt)}</span></li>)}
            </ul>
          </div>
        )}
        {data.deductions.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Salary deductions</p>
            <ul className="space-y-1">
              {data.deductions.map((d) => <li key={d.id} className="flex flex-wrap justify-between gap-2"><span>{date(d.lateDate)}</span><span className="tabular-nums">{money(d.amount, me?.tenant.currency)} <Badge tone={d.status === 'PENDING' ? 'warning' : 'neutral'}>{d.status === 'PENDING' ? 'awaiting HR' : d.status === 'APPROVED' ? 'next salary' : 'deducted'}</Badge></span></li>)}
            </ul>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
