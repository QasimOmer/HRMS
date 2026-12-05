'use client';

import { LATE_WARNING_LABELS, PERMISSIONS as P, type LateWarningKind } from '@hrms/shared';
import { AlarmClock, BadgeAlert, CheckCircle2, Clock, FileWarning, Mail, RotateCw, Search, Settings2, Users, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { DepartmentSelect } from '@/components/domain';
import { useShifts } from '@/components/shifts';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardBody, CardHeader, PageHeader, Stat } from '@/components/ui/display';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Dialog, Tabs } from '@/components/ui/overlay';
import { DataTable, Pagination } from '@/components/ui/table';
import { qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, money, monthLabel, todayLocal } from '@/lib/format';
import { useAction, useApi } from '@/lib/hooks';

interface Summary {
  period: string;
  settings: { enabled: boolean; graceMinutes: number; warningThreshold: number; deductionPolicy: string };
  lateEmployees: number;
  lateDays: number;
  atThreshold: number;
  warningsIssued: number;
  noticesIssued: number;
  pendingHrActions: number;
  failedEmails: number;
  pendingDeductions: number;
  approvedDeductions: number;
  approvedDeductionAmount: number;
}
interface LateRow { id: string; date: string; employeeId: string; employeeCode: string; fullName: string; departmentName: string; shiftName: string | null; scheduledStart: string | null; checkInTime: string | null; lateMinutes: number; monthLateDays: number; warningStatus: 'NONE' | 'THRESHOLD' | 'WARNED' | 'REPEAT' }
interface WarningRow { id: string; employeeId: string; fullName: string; employeeCode: string; departmentName: string; period: string; kind: LateWarningKind; lateDays: number; lateDates: string[]; emailTo: string; emailSubject: string; emailBody: string; emailStatus: 'QUEUED' | 'SENT' | 'FAILED'; emailError: string | null; emailAttempts: number; emailSentAt: string | null; hrStatus: 'OPEN' | 'REVIEWED'; issuedByUserId: string | null; createdAt: string }
interface DeductionRow { id: string; employeeId: string; fullName: string; employeeCode: string; departmentName: string; period: string; lateDate: string; lateMinutes: number; proposedAmount: number; amount: number; status: string; decisionNote: string | null; decidedAt: string | null; processedAt: string | null }
interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

const WARNING_STATUS: Record<LateRow['warningStatus'], { label: string; tone: 'neutral' | 'warning' | 'danger' | 'primary' }> = {
  NONE: { label: 'Below threshold', tone: 'neutral' },
  THRESHOLD: { label: 'Threshold reached', tone: 'warning' },
  WARNED: { label: 'Warned', tone: 'primary' },
  REPEAT: { label: 'Repeated', tone: 'danger' },
};
const EMAIL_TONE = { QUEUED: 'neutral', SENT: 'success', FAILED: 'danger' } as const;
const DEDUCTION_TONE: Record<string, 'neutral' | 'warning' | 'success' | 'danger' | 'primary'> = { PENDING: 'warning', APPROVED: 'success', PROCESSED: 'primary', REJECTED: 'danger', CANCELLED: 'neutral' };
const thisMonth = () => todayLocal().slice(0, 7);

function useQueryState() {
  const params = useSearchParams();
  const router = useRouter();
  const get = (k: string) => params.get(k) ?? '';
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    router.replace(`/late-attendance?${next.toString()}`, { scroll: false });
  };
  return { get, set };
}

/** Late attendance: one place for HR to see late days, warnings, notices and salary deductions awaiting approval. */
function LateAttendance() {
  const { can, me } = useAuth();
  const { get, set } = useQueryState();
  const period = get('period') || thisMonth();
  const tab = get('tab') || 'overview';
  const manage = can(P.ATTENDANCE_LATE_MANAGE);
  const approve = can(P.ATTENDANCE_LATE_DEDUCTIONS);
  const seesDeductions = approve || manage || can(P.ATTENDANCE_READ_ALL);
  const { data: s, isLoading, error } = useApi<Summary>(`/late/summary${qs({ period })}`);
  const go = (t: string, extra: Record<string, string | undefined> = {}) => set({ tab: t, page: undefined, ...extra });
  const currency = me?.tenant.currency;

  const cards = s && [
    { label: 'Late employees', value: s.lateEmployees, hint: `${s.lateDays} late day${s.lateDays === 1 ? '' : 's'} in ${monthLabel(period)}`, icon: Users, tone: 'primary' as const, to: () => go('records', { warning: undefined }) },
    { label: 'Reached the warning threshold', value: s.atThreshold, hint: `${s.settings.warningThreshold}+ late days`, icon: BadgeAlert, tone: 'warning' as const, to: () => go('records', { warning: 'THRESHOLD', sort: 'count_desc' }) },
    { label: 'Warnings issued', value: s.warningsIssued, hint: `${s.noticesIssued} further notice${s.noticesIssued === 1 ? '' : 's'}`, icon: FileWarning, tone: 'primary' as const, to: () => go('warnings', { kind: 'WARNING' }) },
    { label: 'Pending HR actions', value: s.pendingHrActions, hint: s.failedEmails ? `${s.failedEmails} failed email${s.failedEmails === 1 ? '' : 's'}` : 'Warnings to review', icon: AlarmClock, tone: 'danger' as const, to: () => go('warnings', { hrStatus: 'OPEN', kind: undefined }) },
    ...(seesDeductions
      ? [
          { label: 'Deductions awaiting approval', value: s.pendingDeductions, hint: 'HR must approve before payroll', icon: Wallet, tone: 'warning' as const, to: () => go('deductions', { status: 'PENDING' }) },
          { label: 'Approved deductions', value: s.approvedDeductions, hint: money(s.approvedDeductionAmount, currency), icon: CheckCircle2, tone: 'success' as const, to: () => go('deductions', { status: 'APPROVED' }) },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Late attendance"
        description={s ? `Grace period ${s.settings.graceMinutes} min · warning after ${s.settings.warningThreshold} late days in a month · ${s.settings.deductionPolicy}` : 'Late check-ins measured against each person’s shift.'}
        actions={
          <div className="flex items-center gap-2">
            <Input type="month" aria-label="Month" className="w-auto" value={period} max={thisMonth()} onChange={(e) => e.target.value && set({ period: e.target.value, page: undefined })} />
          </div>
        }
      />
      {s && !s.settings.enabled && <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">Late attendance warnings are switched off in Settings → Late attendance. Late days are still listed.</p>}
      {error && <p className="mb-4 text-sm text-destructive">{(error as Error).message}</p>}
      <Tabs
        value={tab}
        onValueChange={(t) => go(t)}
        tabs={[
          {
            value: 'overview',
            label: 'Overview',
            content: (
              <div className="space-y-6">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {isLoading && Array.from({ length: 6 }, (_, i) => <Card key={i} className="h-24 animate-pulse p-4"><span className="sr-only">Loading</span></Card>)}
                  {cards?.map((c) => (
                    <button key={c.label} type="button" onClick={c.to} className="rounded-lg text-left transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none" aria-label={`${c.label}: ${c.value}. Open the list`}>
                      <Stat label={c.label} value={c.value} hint={c.hint} icon={c.icon} tone={c.tone} />
                    </button>
                  ))}
                </div>
                <Card>
                  <CardHeader title="Quick actions" />
                  <CardBody className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => go('records', { warning: undefined })}><Clock className="h-4 w-4" /> All late attendance</Button>
                    <Button variant="outline" size="sm" onClick={() => go('records', { warning: 'THRESHOLD', sort: 'count_desc' })}><BadgeAlert className="h-4 w-4" /> Employees at the threshold</Button>
                    <Button variant="outline" size="sm" onClick={() => go('warnings', { kind: undefined })}><FileWarning className="h-4 w-4" /> Warnings & notices</Button>
                    {seesDeductions && <Button variant="outline" size="sm" onClick={() => go('deductions', { status: 'PENDING' })}><Wallet className="h-4 w-4" /> Salary deductions</Button>}
                    <Button variant="outline" size="sm" onClick={() => go('warnings', { kind: undefined, emailStatus: undefined })}><Mail className="h-4 w-4" /> Email history</Button>
                    {can(P.TENANT_SETTINGS) && <Link href="/settings?tab=late"><Button variant="outline" size="sm"><Settings2 className="h-4 w-4" /> Late attendance settings</Button></Link>}
                    <Link href="/attendance"><Button variant="outline" size="sm">Attendance reports</Button></Link>
                  </CardBody>
                </Card>
                <RecordsTable period={period} compact />
              </div>
            ),
          },
          { value: 'records', label: 'Late attendance', content: <RecordsTable period={period} /> },
          { value: 'warnings', label: 'Warnings & notices', content: <WarningsTable period={period} manage={manage} /> },
          { value: 'deductions', label: 'Salary deductions', hidden: !seesDeductions, content: <DeductionsTable period={period} approve={approve} currency={currency} /> },
        ]}
      />
    </>
  );
}

/** All late days with filters (the overview shows the latest ten). */
function RecordsTable({ period, compact = false }: { period: string; compact?: boolean }) {
  const { get, set } = useQueryState();
  const { data: shifts } = useShifts();
  const [search, setSearch] = useState(get('search'));
  useEffect(() => {
    if (compact) return;
    const t = setTimeout(() => search !== get('search') && set({ search: search || undefined, page: undefined }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const page = compact ? 1 : Number(get('page') || 1);
  const pageSize = compact ? 10 : 25;
  const query = compact
    ? { period, page: 1, pageSize, sort: 'date_desc' }
    : { period, page, pageSize, search: get('search') || undefined, departmentId: get('departmentId') || undefined, shiftId: get('shiftId') || undefined, warning: get('warning') || undefined, employeeId: get('employeeId') || undefined, from: get('from') || undefined, to: get('to') || undefined, sort: get('sort') || 'date_desc' };
  const { data, isLoading, error } = useApi<Paged<LateRow>>(`/late/records${qs(query)}`);
  const filtered = !compact && ['search', 'departmentId', 'shiftId', 'warning', 'employeeId', 'from', 'to'].some((k) => get(k));
  return (
    <Card>
      {compact ? (
        <CardHeader title="Recent late attendance" description={`Latest late check-ins in ${monthLabel(period)}`} action={<Button size="sm" variant="ghost" onClick={() => set({ tab: 'records' })}>View all</Button>} />
      ) : (
        <div className="flex flex-wrap gap-2 border-b p-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input className="pl-9" placeholder="Search name or employee ID…" aria-label="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <DepartmentSelect includeAll="All departments" aria-label="Department" className="w-auto" value={get('departmentId')} onChange={(e) => set({ departmentId: e.target.value || undefined, page: undefined })} />
          <Select aria-label="Shift" className="w-auto" value={get('shiftId')} onChange={(e) => set({ shiftId: e.target.value || undefined, page: undefined })}>
            <option value="">All shifts</option>
            {shifts?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
          <Select aria-label="Warning status" className="w-auto" value={get('warning')} onChange={(e) => set({ warning: e.target.value || undefined, page: undefined })}>
            <option value="">Any warning status</option>
            <option value="NONE">Below threshold</option>
            <option value="THRESHOLD">Threshold reached</option>
            <option value="WARNED">Warned</option>
            <option value="REPEAT">Repeated violations</option>
          </Select>
          <Input type="date" aria-label="From date" className="w-auto" value={get('from')} onChange={(e) => set({ from: e.target.value || undefined, page: undefined })} />
          <Input type="date" aria-label="To date" className="w-auto" value={get('to')} onChange={(e) => set({ to: e.target.value || undefined, page: undefined })} />
          <Select aria-label="Sort by" className="w-auto" value={get('sort') || 'date_desc'} onChange={(e) => set({ sort: e.target.value, page: undefined })}>
            <option value="date_desc">Newest first</option>
            <option value="date_asc">Oldest first</option>
            <option value="minutes_desc">Most minutes late</option>
            <option value="count_desc">Most late days</option>
            <option value="name_asc">Name A–Z</option>
          </Select>
          {filtered && <Button variant="ghost" size="sm" onClick={() => { setSearch(''); set({ search: undefined, departmentId: undefined, shiftId: undefined, warning: undefined, employeeId: undefined, from: undefined, to: undefined, page: undefined }); }}>Clear filters</Button>}
        </div>
      )}
      <DataTable
        loading={isLoading}
        error={error}
        rows={data?.items}
        rowKey={(r) => r.id}
        empty={filtered ? 'No late days match these filters' : `No late check-ins in ${monthLabel(period)}`}
        columns={[
          { key: 'e', header: 'Employee', cell: (r) => <div><Link href={`/employees/${r.employeeId}`} className="font-medium hover:underline">{r.fullName}</Link><p className="text-xs text-muted-foreground">{r.employeeCode}</p></div> },
          { key: 'd', header: 'Department & shift', hideOnMobile: true, cell: (r) => <div><p>{r.departmentName}</p><p className="text-xs text-muted-foreground">{r.shiftName ?? 'Assigned shift'}</p></div> },
          { key: 'dt', header: 'Date', cell: (r) => date(r.date, { weekday: 'short', day: 'numeric', month: 'short' }) },
          { key: 't', header: 'Scheduled / actual', cell: (r) => <span className="tabular-nums">{r.scheduledStart ?? '—'} → <span className="font-medium">{r.checkInTime ?? '—'}</span></span> },
          { key: 'm', header: 'Minutes late', cell: (r) => <span className="font-medium text-destructive tabular-nums">{r.lateMinutes}</span> },
          { key: 'c', header: 'Late days (month)', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{r.monthLateDays}</span> },
          { key: 'w', header: 'Warning', cell: (r) => <Badge tone={WARNING_STATUS[r.warningStatus].tone}>{WARNING_STATUS[r.warningStatus].label}</Badge> },
          { key: 'a', header: '', cell: (r) => <Link href={`/late-attendance?tab=warnings&employeeId=${r.employeeId}&period=${r.date.slice(0, 7)}`} className="text-xs text-primary hover:underline">History</Link> },
        ]}
      />
      {!compact && data && <Pagination page={page} pageSize={pageSize} total={data.total} onPage={(p) => set({ page: String(p) })} />}
    </Card>
  );
}

function WarningsTable({ period, manage }: { period: string; manage: boolean }) {
  const { get, set } = useQueryState();
  const page = Number(get('page') || 1);
  const query = { period, page, pageSize: 25, kind: get('kind') || undefined, emailStatus: get('emailStatus') || undefined, hrStatus: get('hrStatus') || undefined, employeeId: get('employeeId') || undefined };
  const { data, isLoading, error } = useApi<Paged<WarningRow>>(`/late/warnings${qs(query)}`);
  const [view, setView] = useState<WarningRow | null>(null);
  const [notice, setNotice] = useState(false);
  const retry = useAction<string>('post', (id) => `/late/warnings/${id}/retry`, { invalidate: ['/late'], success: 'Email queued again' });
  const review = useAction<string>('post', (id) => `/late/warnings/${id}/review`, { invalidate: ['/late'], success: 'Marked as reviewed' });
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Select aria-label="Type" className="w-auto" value={get('kind')} onChange={(e) => set({ kind: e.target.value || undefined, page: undefined })}>
          <option value="">All types</option>
          {(Object.keys(LATE_WARNING_LABELS) as LateWarningKind[]).map((k) => <option key={k} value={k}>{LATE_WARNING_LABELS[k]}</option>)}
        </Select>
        <Select aria-label="Email" className="w-auto" value={get('emailStatus')} onChange={(e) => set({ emailStatus: e.target.value || undefined, page: undefined })}>
          <option value="">Any email status</option>
          <option value="SENT">Sent</option>
          <option value="FAILED">Failed</option>
          <option value="QUEUED">Queued</option>
        </Select>
        <Select aria-label="HR review" className="w-auto" value={get('hrStatus')} onChange={(e) => set({ hrStatus: e.target.value || undefined, page: undefined })}>
          <option value="">Reviewed or not</option>
          <option value="OPEN">Needs HR review</option>
          <option value="REVIEWED">Reviewed</option>
        </Select>
        {get('employeeId') && <Button variant="ghost" size="sm" onClick={() => set({ employeeId: undefined })}>Show all employees</Button>}
        {manage && <Button size="sm" className="ml-auto" onClick={() => setNotice(true)}><FileWarning className="h-4 w-4" /> Issue official notice</Button>}
      </div>
      <DataTable
        loading={isLoading}
        error={error}
        rows={data?.items}
        rowKey={(r) => r.id}
        onRowClick={setView}
        empty={`No warnings or notices in ${monthLabel(period)}`}
        columns={[
          { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.fullName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
          { key: 'k', header: 'Type', cell: (r) => <div><p>{LATE_WARNING_LABELS[r.kind]}</p><p className="text-xs text-muted-foreground">{r.lateDays} late days · {r.issuedByUserId ? 'by HR' : 'automatic'}</p></div> },
          { key: 's', header: 'Email', cell: (r) => <div><Badge tone={EMAIL_TONE[r.emailStatus]}>{r.emailStatus.toLowerCase()}</Badge>{r.emailStatus === 'FAILED' && <p className="mt-1 max-w-56 truncate text-xs text-destructive" title={r.emailError ?? ''}>{r.emailError}</p>}</div> },
          { key: 'd', header: 'Date', hideOnMobile: true, cell: (r) => <div><p>{dateTime(r.createdAt)}</p>{r.emailSentAt && <p className="text-xs text-muted-foreground">sent {dateTime(r.emailSentAt)}</p>}</div> },
          { key: 'h', header: 'HR', cell: (r) => <Badge tone={r.hrStatus === 'OPEN' ? 'warning' : 'neutral'}>{r.hrStatus === 'OPEN' ? 'to review' : 'reviewed'}</Badge> },
          ...(manage
            ? [{
                key: 'a',
                header: '',
                cell: (r: WarningRow) => (
                  <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                    {r.emailStatus === 'FAILED' && <Button size="sm" variant="outline" loading={retry.isPending} onClick={() => retry.mutate(r.id)}><RotateCw className="h-3.5 w-3.5" /> Retry</Button>}
                    {r.hrStatus === 'OPEN' && <Button size="sm" variant="ghost" loading={review.isPending} onClick={() => review.mutate(r.id)}>Mark reviewed</Button>}
                  </div>
                ),
              }]
            : []),
        ]}
      />
      {data && <Pagination page={page} pageSize={25} total={data.total} onPage={(p) => set({ page: String(p) })} />}
      <Dialog open={!!view} onOpenChange={(o) => !o && setView(null)} title={view?.emailSubject ?? ''} description={view ? `${LATE_WARNING_LABELS[view.kind]} to ${view.fullName} (${view.emailTo})` : ''} size="lg">
        {view && (
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">Late dates: {view.lateDates.map((d) => date(d, { day: 'numeric', month: 'short' })).join(', ')} · email {view.emailStatus.toLowerCase()} after {view.emailAttempts} attempt{view.emailAttempts === 1 ? '' : 's'}</p>
            <pre className="max-h-96 overflow-auto rounded-md border bg-muted/30 p-3 font-sans text-sm whitespace-pre-wrap">{view.emailBody}</pre>
          </div>
        )}
      </Dialog>
      {manage && <NoticeDialog open={notice} onOpenChange={setNotice} period={period} employeeId={get('employeeId')} />}
    </Card>
  );
}

/** HR issues an additional official notice to one employee (the repeated-violation template, editable). */
function NoticeDialog({ open, onOpenChange, period, employeeId }: { open: boolean; onOpenChange: (o: boolean) => void; period: string; employeeId: string }) {
  const { data: settings } = useApi<{ repeatSubject: string; repeatBody: string }>(open ? '/late/settings' : null);
  const { data: candidates } = useApi<Paged<LateRow>>(open ? `/late/records${qs({ period, warning: 'THRESHOLD', pageSize: 200, sort: 'count_desc' })}` : null);
  const people = useMemo(() => [...new Map((candidates?.items ?? []).map((r) => [r.employeeId, r])).values()], [candidates]);
  const [v, setV] = useState({ employeeId: '', subject: '', body: '' });
  const [key, setKey] = useState('');
  useEffect(() => {
    if (open) {
      setV({ employeeId, subject: settings?.repeatSubject ?? '', body: settings?.repeatBody ?? '' });
      setKey(crypto.randomUUID().replace(/-/g, ''));
    }
  }, [open, settings, employeeId]);
  const send = useAction('post', '/late/notices', { invalidate: ['/late'], success: 'Notice sent to the employee', onSuccess: () => onOpenChange(false), body: () => ({ ...v, period, requestKey: key }) });
  const valid = v.employeeId && v.subject.trim().length >= 3 && v.body.trim().length >= 10;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Issue an official notice" description={`Emailed to the employee only, recorded in their warning history (${monthLabel(period)}). Placeholders such as [Late Dates] are filled in.`} size="lg"
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={send.isPending} disabled={!valid} onClick={() => send.mutate(undefined)}>Send notice</Button></>}>
      <div className="space-y-4">
        <Field label="Employee" required hint="People at or above the warning threshold this month">{(a) => (
          <Select {...a} value={v.employeeId} onChange={(e) => setV({ ...v, employeeId: e.target.value })}>
            <option value="">Select…</option>
            {people.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.fullName} ({p.employeeCode}) · {p.monthLateDays} late days</option>)}
          </Select>
        )}</Field>
        <Field label="Subject" required>{(a) => <Input {...a} maxLength={200} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />}</Field>
        <Field label="Message" required>{(a) => <Textarea {...a} rows={12} maxLength={5000} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function DeductionsTable({ period, approve, currency }: { period: string; approve: boolean; currency?: string }) {
  const { get, set } = useQueryState();
  const myEmployeeId = useAuth().me?.employee?.id;
  const page = Number(get('page') || 1);
  const status = get('status') || 'PENDING';
  const { data, isLoading, error } = useApi<Paged<DeductionRow>>(`/late/deductions${qs({ period, status: status === 'ALL' ? undefined : status, page, pageSize: 25, employeeId: get('employeeId') || undefined })}`);
  const [decide, setDecide] = useState<{ row: DeductionRow; approve: boolean } | null>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { if (decide) { setAmount(String(decide.row.amount)); setNote(''); } }, [decide]);
  const act = useAction('post', () => `/late/deductions/${decide!.row.id}/decision`, {
    invalidate: ['/late', '/payroll'],
    success: () => (decide?.approve ? 'Deduction approved: it will be on the next payroll' : 'Deduction rejected'),
    onSuccess: () => setDecide(null),
    body: () => ({ approve: decide!.approve, ...(decide!.approve ? { amount: Number(amount) } : {}), note: note || undefined }),
  });
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Select aria-label="Status" className="w-auto" value={status} onChange={(e) => set({ status: e.target.value, page: undefined })}>
          <option value="PENDING">Awaiting HR approval</option>
          <option value="APPROVED">Approved (next payroll)</option>
          <option value="PROCESSED">Processed in payroll</option>
          <option value="REJECTED">Rejected</option>
          <option value="CANCELLED">Cancelled (no longer late)</option>
          <option value="ALL">All</option>
        </Select>
        <p className="text-xs text-muted-foreground">Proposed for each late day after the warning. Nothing is deducted until HR approves.</p>
      </div>
      <DataTable
        loading={isLoading}
        error={error}
        rows={data?.items}
        rowKey={(r) => r.id}
        empty="No deductions here"
        columns={[
          { key: 'e', header: 'Employee', cell: (r) => <div><p className="font-medium">{r.fullName}</p><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
          { key: 'd', header: 'Late day', cell: (r) => <div><p>{date(r.lateDate, { weekday: 'short', day: 'numeric', month: 'short' })}</p><p className="text-xs text-muted-foreground">{r.lateMinutes} min late · payroll {monthLabel(r.period)}</p></div> },
          { key: 'a', header: 'Amount', cell: (r) => <div className="tabular-nums"><p className="font-medium">{money(r.amount, currency)}</p>{r.amount !== r.proposedAmount && <p className="text-xs text-muted-foreground">proposed {money(r.proposedAmount, currency)}</p>}</div> },
          { key: 's', header: 'Status', cell: (r) => <div><Badge tone={DEDUCTION_TONE[r.status] ?? 'neutral'}>{r.status.toLowerCase()}</Badge>{r.decisionNote && <p className="mt-1 max-w-56 truncate text-xs text-muted-foreground" title={r.decisionNote}>{r.decisionNote}</p>}</div> },
          ...(approve
            ? [{
                key: 'x',
                header: '',
                cell: (r: DeductionRow) => r.status !== 'PENDING' ? null : r.employeeId === myEmployeeId ? (
                  <span className="text-xs text-muted-foreground">Your own salary: another HR approver decides</span>
                ) : (
                  <div className="flex gap-1">
                    <Button size="sm" onClick={() => setDecide({ row: r, approve: true })}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => setDecide({ row: r, approve: false })}>Reject</Button>
                  </div>
                ),
              }]
            : []),
        ]}
      />
      {data && <Pagination page={page} pageSize={25} total={data.total} onPage={(p) => set({ page: String(p) })} />}
      <Dialog open={!!decide} onOpenChange={(o) => !o && setDecide(null)} title={decide?.approve ? 'Approve deduction' : 'Reject deduction'} description={decide ? `${decide.row.fullName}, late ${decide.row.lateMinutes} min on ${date(decide.row.lateDate)}` : ''}
        footer={<><Button variant="outline" onClick={() => setDecide(null)}>Cancel</Button><Button loading={act.isPending} variant={decide?.approve ? 'primary' : 'danger'} disabled={decide?.approve ? !(Number(amount) >= 0) : false} onClick={() => act.mutate(undefined)}>{decide?.approve ? 'Approve' : 'Reject'}</Button></>}>
        <div className="space-y-4">
          {decide?.approve && <Field label="Amount" required hint={`Policy amount ${money(decide.row.proposedAmount, currency)}; you may lower it`}>{(a) => <Input {...a} type="number" min={0} step="1" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>}
          <Field label="Note" hint="Optional, kept with the decision">{(a) => <Textarea {...a} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
      </Dialog>
    </Card>
  );
}

export default function LateAttendancePage() {
  return (
    <Suspense>
      <LateAttendance />
    </Suspense>
  );
}
