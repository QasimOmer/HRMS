'use client';

import { PERMISSIONS as P } from '@hrms/shared';
import { Clock, History } from 'lucide-react';
import { forwardRef, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardBody, CardHeader } from '@/components/ui/display';
import { Field, Select } from '@/components/ui/form';
import { Dialog } from '@/components/ui/overlay';
import { useAuth } from '@/lib/auth';
import { useAction, useApi } from '@/lib/hooks';
import { date } from '@/lib/format';

/** A company shift (Settings → Working hours). */
export interface Shift {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  workingDays: number[];
  isDefault: boolean;
  isActive: boolean;
}
export interface ShiftHistoryRow {
  id: string;
  effectiveFrom: string;
  workScheduleId: string | null;
  shiftName: string | null;
  startTime: string | null;
  endTime: string | null;
  assignedBy: string | null;
  createdAt: string;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const shiftHours = (s: { startTime: string | null; endTime: string | null }) => (s.startTime && s.endTime ? `${s.startTime.slice(0, 5)} – ${s.endTime.slice(0, 5)}` : '');
export const shiftLabel = (s: Shift) => `${s.name} (${shiftHours(s)}, ${s.workingDays.map((d) => DAYS[d]).join(' ')})`;

/** Shifts come from the company's own shift settings; nothing is hard-coded here. */
export function useShifts(enabled = true) {
  return useApi<Shift[]>(enabled ? '/work-schedules' : null);
}

/**
 * Shift dropdown: only active shifts can be picked. An employee's current shift that has since been deactivated is
 * still shown (so the form doesn't silently change it), marked as inactive.
 */
export const ShiftSelect = forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement> & { current?: string | null }>(function ShiftSelect({ current, ...props }, ref) {
  const { data } = useShifts();
  const options = (data ?? []).filter((s) => s.isActive || s.id === current);
  return (
    <Select ref={ref} {...props}>
      <option value="">{data && !options.length ? 'No active shifts: add one in Settings → Working hours' : 'Select a shift…'}</option>
      {options.map((s) => (
        <option key={s.id} value={s.id} disabled={!s.isActive}>
          {shiftLabel(s)}{s.isActive ? '' : ' (inactive)'}
        </option>
      ))}
    </Select>
  );
});

/** Employee profile → Shift assignment: the current shift, changing it (HR / Admin) and the history. */
export function ShiftAssignmentCard({ employeeId, currentId }: { employeeId: string; currentId: string | null }) {
  const { can } = useAuth();
  const manage = can(P.EMPLOYEES_MANAGE);
  const { data: shifts } = useShifts();
  const { data: history, isLoading } = useApi<ShiftHistoryRow[]>(`/employees/${employeeId}/shifts`);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setPick(currentId ?? ''); setErr(null); } }, [open, currentId]);
  const current = shifts?.find((s) => s.id === currentId);
  const change = useAction('put', `/employees/${employeeId}/shift`, {
    invalidate: [`/employees/${employeeId}`, `/employees/${employeeId}/shifts`, '/employees'],
    success: 'Shift updated. It applies from today; earlier attendance keeps its shift.',
    onSuccess: () => setOpen(false),
  });
  const submit = () => {
    if (!pick) return setErr('Select a shift');
    change.mutate({ workScheduleId: pick });
  };
  return (
    <Card>
      <CardHeader
        title="Shift assignment"
        description="Attendance, check-in lateness, leave day counts and payroll use the shift in effect on each day."
        action={manage && <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Clock className="h-3.5 w-3.5" /> {currentId ? 'Change shift' : 'Assign shift'}</Button>}
      />
      <CardBody className="space-y-4">
        <div className="text-sm">
          {current ? (
            <p><span className="font-medium">{current.name}</span> <span className="text-muted-foreground">{shiftHours(current)} · break {current.breakMinutes} min · {current.workingDays.map((d) => DAYS[d]).join(', ')}</span> {!current.isActive && <Badge>inactive</Badge>}</p>
          ) : (
            <p className="text-muted-foreground">No shift assigned: the department or company default shift applies.</p>
          )}
        </div>
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"><History className="h-3.5 w-3.5" /> History</p>
          {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !history?.length ? <p className="text-sm text-muted-foreground">No changes recorded yet.</p> : (
            <ul className="divide-y rounded-md border text-sm" aria-label="Shift history">
              {history.map((h, i) => (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span><span className="font-medium">{h.shiftName ?? 'Department / company default'}</span> {h.startTime && <span className="text-muted-foreground">{shiftHours(h)}</span>} {i === 0 && <Badge tone="primary">current</Badge>}</span>
                  <span className="text-xs text-muted-foreground">from {date(h.effectiveFrom)}{h.assignedBy ? ` · by ${h.assignedBy}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardBody>
      <Dialog open={open} onOpenChange={setOpen} title={currentId ? 'Change shift' : 'Assign shift'}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button loading={change.isPending} onClick={submit}>Save shift</Button></>}>
        <div className="space-y-3">
          <Field label="Shift" required error={err ?? undefined} hint="Only active shifts can be assigned. Manage shifts in Settings → Working hours.">
            {(a) => <ShiftSelect {...a} current={currentId} value={pick} onChange={(e) => { setPick(e.target.value); setErr(null); }} />}
          </Field>
          <p className="text-xs text-muted-foreground">The new shift applies from today. Attendance already recorded for earlier days is not changed.</p>
        </div>
      </Dialog>
    </Card>
  );
}
