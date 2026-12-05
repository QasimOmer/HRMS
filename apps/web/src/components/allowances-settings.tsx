'use client';

import { PERMISSIONS as P, allowanceSettingsSchema, type AllowanceSettings, type DailyAllowance } from '@hrms/shared';
import { Bus, HeartPulse, Utensils } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardBody, CardHeader, LoadingRows } from '@/components/ui/display';
import { Checkbox, Field, FormGrid, Input } from '@/components/ui/form';
import { DataTable } from '@/components/ui/table';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money } from '@/lib/format';
import { useApi } from '@/lib/hooks';

interface MedicalRow { id: string; name: string; isActive: boolean; enabled: boolean; monthlyAmount: number; minServiceMonths: number }
interface AllowancesData extends AllowanceSettings { medical: MedicalRow[]; remoteEmployees: number }

function DailyCard({ title, icon: Icon, value, onChange, currency, disabled }: { title: string; icon: typeof Utensils; value: DailyAllowance; onChange: (v: DailyAllowance) => void; currency: string; disabled: boolean }) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="inline-flex items-center gap-2 font-medium"><Icon className="h-4 w-4 text-primary" aria-hidden /> {title}</p>
        <Badge tone={value.enabled ? 'success' : 'neutral'}>{value.enabled ? `${money(value.dailyAmount, currency)} per office day` : 'Off'}</Badge>
      </div>
      <Checkbox label={`Pay ${title.toLowerCase()}`} checked={value.enabled} disabled={disabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
      <FormGrid>
        <Field label="Amount per office day">{(a) => <Input {...a} type="number" min={0} value={value.dailyAmount} disabled={disabled || !value.enabled} onChange={(e) => onChange({ ...value, dailyAmount: Number(e.target.value) })} />}</Field>
        <Field label="Minimum hours worked that day">{(a) => <Input {...a} type="number" min={0} max={24} step={0.5} value={value.minWorkedMinutes / 60} disabled={disabled || !value.enabled} onChange={(e) => onChange({ ...value, minWorkedMinutes: Math.round(Number(e.target.value) * 60) })} />}</Field>
      </FormGrid>
      <Checkbox label="Not on days the person left early" checked={value.excludeEarlyLeave} disabled={disabled || !value.enabled} onChange={(e) => onChange({ ...value, excludeEarlyLeave: e.target.checked })} />
    </div>
  );
}

function MedicalRowEditor({ row, currency, canEdit, onSaved }: { row: MedicalRow; currency: string; canEdit: boolean; onSaved: () => void }) {
  const [v, setV] = useState({ enabled: row.enabled, monthlyAmount: row.monthlyAmount, minServiceMonths: row.minServiceMonths });
  const [busy, setBusy] = useState(false);
  useEffect(() => setV({ enabled: row.enabled, monthlyAmount: row.monthlyAmount, minServiceMonths: row.minServiceMonths }), [row]);
  const dirty = v.enabled !== row.enabled || v.monthlyAmount !== row.monthlyAmount || v.minServiceMonths !== row.minServiceMonths;
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/payroll/allowances/medical', { departmentId: row.id, ...v });
      toast.success(`${row.name}: medical allowance ${v.enabled ? 'saved' : 'switched off'}`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Checkbox label="On" checked={v.enabled} disabled={!canEdit} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
      <div className="w-36"><Input aria-label={`${row.name} monthly amount`} type="number" min={0} value={v.monthlyAmount} disabled={!canEdit || !v.enabled} onChange={(e) => setV({ ...v, monthlyAmount: Number(e.target.value) })} /></div>
      <div className="w-28"><Input aria-label={`${row.name} months of service`} type="number" min={0} max={120} value={v.minServiceMonths} disabled={!canEdit || !v.enabled} onChange={(e) => setV({ ...v, minServiceMonths: Number(e.target.value) })} /></div>
      {canEdit && <Button size="sm" variant={dirty ? 'primary' : 'outline'} disabled={!dirty} loading={busy} onClick={() => void save()}>Save</Button>}
      <span className="text-xs text-muted-foreground">{row.enabled ? `${money(row.monthlyAmount, currency)}/month${row.minServiceMonths ? ` after ${row.minServiceMonths} month${row.minServiceMonths === 1 ? '' : 's'}` : ''}` : 'Not offered'}</span>
    </div>
  );
}

/**
 * D4 allowances, all in one place:
 *  - food and travel: one company-wide setting for every eligible employee, office days only;
 *  - medical allowance: a fixed monthly amount per department (separate from reimbursed medical claims).
 */
export function AllowancesPanel() {
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const currency = me?.tenant.currency ?? 'PKR';
  const canEdit = can(P.FOOD_ALLOWANCE_MANAGE);
  const { data, isLoading } = useApi<AllowancesData>('/payroll/allowances');
  const [v, setV] = useState<AllowanceSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setV({ food: data.food, travel: data.travel }); }, [data]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/payroll/allowances'] });
  const save = async () => {
    const r = allowanceSettingsSchema.safeParse(v);
    if (!r.success) return toast.error(r.error.issues[0]?.message ?? 'Check the amounts');
    setBusy(true);
    try {
      await api.put('/payroll/allowances', r.data);
      toast.success('Food and travel allowances saved. They apply from the next payroll calculation.');
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (isLoading || !data || !v) return <Card><LoadingRows /></Card>;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Food & travel allowance" description={`One setting for the whole company: every employee in every department who works the day in the office gets it. Remote employees${data.remoteEmployees ? ` (${data.remoteEmployees} now)` : ''} and work-from-home days never qualify; it follows attendance automatically and is added to payroll.`} />
        <CardBody className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <DailyCard title="Food allowance" icon={Utensils} value={v.food} onChange={(food) => setV({ ...v, food })} currency={currency} disabled={!canEdit} />
            <DailyCard title="Travel allowance" icon={Bus} value={v.travel} onChange={(travel) => setV({ ...v, travel })} currency={currency} disabled={!canEdit} />
          </div>
          {canEdit && <Button loading={busy} onClick={() => void save()}>Save food & travel allowance</Button>}
          <p className="text-xs text-muted-foreground">Set an employee to Remote in Edit employee, and record work-from-home days through Leave → Work from home or the sign-in “Work from home” switch.</p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={<span className="inline-flex items-center gap-2"><HeartPulse className="h-4 w-4 text-primary" aria-hidden /> Medical allowance by department</span>} description="A fixed amount paid every month through payroll to each employee of the department, once they have the required months of service. Reimbursed medical claims are separate (Payroll → Medical claims)." />
        <DataTable rows={data.medical.filter((d) => d.isActive || d.enabled)} rowKey={(d) => d.id} empty="No departments yet" columns={[
          { key: 'n', header: 'Department', cell: (d) => <span className="font-medium">{d.name}</span> },
          { key: 'e', header: <span>Offered · amount per month · months of service</span>, cell: (d) => <MedicalRowEditor row={d} currency={currency} canEdit={canEdit} onSaved={() => void refresh()} /> },
        ]} />
      </Card>
    </div>
  );
}
