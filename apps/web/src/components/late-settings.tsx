'use client';

import { DEFAULT_LATE_SETTINGS, LATE_DEDUCTION_LABELS, LATE_DEDUCTION_TYPES, LATE_PLACEHOLDERS, LATE_REPEAT_LABELS, LATE_REPEAT_MODES, PERMISSIONS as P, deductionPolicyText, lateSettingsSchema, type LateSettings } from '@hrms/shared';
import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/display';
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from '@/components/ui/form';
import { useAuth } from '@/lib/auth';
import { useAction, useApi } from '@/lib/hooks';

/**
 * Settings → Late attendance: grace period, warning threshold, what happens after the warning, the salary deduction
 * policy (always approved by HR before payroll) and the two email templates. Company Admin edits; HR can read.
 */
export function LateSettingsPanel() {
  const { can, me } = useAuth();
  const edit = can(P.TENANT_SETTINGS);
  const { data } = useApi<LateSettings>('/late/settings');
  const [s, setS] = useState<LateSettings>(DEFAULT_LATE_SETTINGS);
  useEffect(() => { if (data) setS(data); }, [data]);
  const set = (p: Partial<LateSettings>) => setS((x) => ({ ...x, ...p }));
  const parsed = lateSettingsSchema.safeParse(s);
  const err = (k: keyof LateSettings) => (parsed.success ? undefined : parsed.error.issues.find((i) => i.path[0] === k)?.message);
  const save = useAction('put', '/late/settings', { invalidate: ['/late'], success: 'Late attendance settings saved. They apply from the next attendance update.', body: () => s });
  if (!data) return null;
  const num = (v: string) => (v === '' ? (0 as number) : Number(v));
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Late attendance policy" description="Late days are counted from attendance (each person’s shift, approved leave, holidays and corrections are taken into account). Applies to this company only." />
        <CardBody className="space-y-5">
          <Checkbox label="Send late attendance warnings and propose deductions" checked={s.enabled} disabled={!edit} onChange={(e) => set({ enabled: e.target.checked })} />
          <FormGrid>
            <Field label="Grace period (minutes)" required error={err('graceMinutes')} hint="Arriving within this many minutes after the shift start is on time">{(a) => <Input {...a} type="number" min={0} max={120} disabled={!edit} value={s.graceMinutes} onChange={(e) => set({ graceMinutes: num(e.target.value) })} />}</Field>
            <Field label="Warning after (late days in a month)" required error={err('warningThreshold')} hint="Separate working days; the first warning never deducts salary">{(a) => <Input {...a} type="number" min={1} max={31} disabled={!edit} value={s.warningThreshold} onChange={(e) => set({ warningThreshold: num(e.target.value) })} />}</Field>
          </FormGrid>
          <Field label="After the warning" hint="Every further late day in the month is flagged for HR">{(a) => (
            <Select {...a} disabled={!edit} value={s.repeatNotice} onChange={(e) => set({ repeatNotice: e.target.value as LateSettings['repeatNotice'] })}>
              {LATE_REPEAT_MODES.map((m) => <option key={m} value={m}>{LATE_REPEAT_LABELS[m]}</option>)}
            </Select>
          )}</Field>
          <FormGrid>
            <Field label="Salary deduction policy" hint="Proposed for each late day after the warning">{(a) => (
              <Select {...a} disabled={!edit} value={s.deductionType} onChange={(e) => set({ deductionType: e.target.value as LateSettings['deductionType'] })}>
                {LATE_DEDUCTION_TYPES.map((t) => <option key={t} value={t}>{LATE_DEDUCTION_LABELS[t]}</option>)}
              </Select>
            )}</Field>
            {(s.deductionType === 'DAY_FRACTION' || s.deductionType === 'FIXED') && (
              <Field label={s.deductionType === 'DAY_FRACTION' ? 'Share of a day (0.5 = half a day)' : `Amount per late day (${me?.tenant.currency ?? ''})`} required error={err('deductionValue')}>{(a) => <Input {...a} type="number" min={0} step={s.deductionType === 'DAY_FRACTION' ? '0.05' : '50'} disabled={!edit} value={s.deductionValue} onChange={(e) => set({ deductionValue: num(e.target.value) })} />}</Field>
            )}
          </FormGrid>
          <Checkbox label="Create the proposed deductions automatically (HR still approves each one)" checked={s.autoProposeDeductions} disabled={!edit || s.deductionType === 'NONE'} onChange={(e) => set({ autoProposeDeductions: e.target.checked })} />
          <p className="rounded-md bg-muted/40 p-3 text-sm">
            <span className="font-medium">HR approval is always required:</span> proposed deductions wait for someone with “Approve late deductions” and only approved ones reach payroll and the salary slip. Policy in emails: “{deductionPolicyText(s, me?.tenant.currency)}”.
          </p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Email templates" description={`Sent to the employee only. Placeholders: ${LATE_PLACEHOLDERS.map((p) => `[${p}]`).join(' ')}`} />
        <CardBody className="space-y-5">
          <Field label="First warning: subject" required error={err('warningSubject')}>{(a) => <Input {...a} maxLength={200} disabled={!edit} value={s.warningSubject} onChange={(e) => set({ warningSubject: e.target.value })} />}</Field>
          <Field label="First warning: message" required error={err('warningBody')}>{(a) => <Textarea {...a} rows={12} maxLength={5000} disabled={!edit} value={s.warningBody} onChange={(e) => set({ warningBody: e.target.value })} />}</Field>
          <Field label="Repeated violation: subject" required error={err('repeatSubject')}>{(a) => <Input {...a} maxLength={200} disabled={!edit} value={s.repeatSubject} onChange={(e) => set({ repeatSubject: e.target.value })} />}</Field>
          <Field label="Repeated violation: message" required error={err('repeatBody')}>{(a) => <Textarea {...a} rows={12} maxLength={5000} disabled={!edit} value={s.repeatBody} onChange={(e) => set({ repeatBody: e.target.value })} />}</Field>
          {edit ? (
            <div className="flex flex-wrap gap-2">
              <Button loading={save.isPending} disabled={!parsed.success} onClick={() => save.mutate(undefined)}>Save settings</Button>
              <Button variant="ghost" onClick={() => setS({ ...s, warningSubject: DEFAULT_LATE_SETTINGS.warningSubject, warningBody: DEFAULT_LATE_SETTINGS.warningBody, repeatSubject: DEFAULT_LATE_SETTINGS.repeatSubject, repeatBody: DEFAULT_LATE_SETTINGS.repeatBody })}><RotateCcw className="h-4 w-4" /> Default templates</Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Only the Company Admin can change these settings.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
