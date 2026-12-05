'use client';

import {
  DEFAULT_PAYSLIP_AUTOMATION,
  DEFAULT_PAYSLIP_TEMPLATE,
  PAYSLIP_FONTS,
  PAYSLIP_FONT_LABELS,
  PAYSLIP_HEADER_LABELS,
  PAYSLIP_HEADER_STYLES,
  PAYSLIP_LOGO_LABELS,
  PAYSLIP_LOGO_POSITIONS,
  PAYSLIP_TABLE_LABELS,
  PAYSLIP_TABLE_STYLES,
  payslipAutomationSchema,
  payslipTemplateSchema,
  type PayslipAutomation,
  type PayslipTemplate,
} from '@hrms/shared';
import { Eye, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CompanyLogo } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/display';
import { Checkbox, Field, FormGrid, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAction, useApi } from '@/lib/hooks';

interface SlipSettings { template: PayslipTemplate; automation: PayslipAutomation; timezone: string }

const SWATCHES = ['#1e40af', '#0f766e', '#7c3aed', '#be123c', '#c2410c', '#0f172a'];

function Color({ label, value, onChange, swatches }: { label: string; value: string; onChange: (v: string) => void; swatches?: string[] }) {
  return (
    <Field label={label}>{(a) => (
      <div className="flex flex-wrap items-center gap-2">
        {swatches?.map((c) => <button key={c} type="button" aria-label={`Use ${c}`} onClick={() => onChange(c)} className={`h-7 w-7 rounded-full ring-offset-2 ring-offset-card ${value === c ? 'ring-2 ring-foreground' : ''}`} style={{ background: c }} />)}
        <input {...a} type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-8 w-12 cursor-pointer rounded border bg-transparent" />
        <span className="font-mono text-xs text-muted-foreground">{value}</span>
      </div>
    )}</Field>
  );
}

/**
 * Settings → Salary slip: the PDF design (with a sample preview that creates nothing and emails nobody) and the
 * monthly email date. Company name and logo always come from Company settings above.
 */
export function PayslipSettingsPanel() {
  const { me } = useAuth();
  const { data } = useApi<SlipSettings>('/payroll/slip-settings');
  const [t, setT] = useState<PayslipTemplate>(DEFAULT_PAYSLIP_TEMPLATE);
  const [a, setA] = useState<PayslipAutomation>(DEFAULT_PAYSLIP_AUTOMATION);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const urlRef = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    setT(data.template);
    setA(data.automation);
  }, [data]);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  const set = (patch: Partial<PayslipTemplate>) => setT((x) => ({ ...x, ...patch }));
  const tErr = payslipTemplateSchema.safeParse(t).success ? null : 'Check the design fields';
  const aCheck = payslipAutomationSchema.safeParse(a);
  const saveDesign = useAction('put', '/payroll/slip-settings', { invalidate: ['/payroll/slip-settings'], success: 'Salary slip design saved. New slips use it; slips already generated keep their design.', body: () => ({ template: t }) });
  const saveSchedule = useAction('put', '/payroll/slip-settings', { invalidate: ['/payroll/slip-settings'], success: 'Salary slip schedule saved', body: () => ({ automation: a }) });

  const runPreview = async () => {
    setPreviewing(true);
    try {
      const blob = await api.post<Blob>('/payroll/slip-settings/preview', { template: t });
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(blob);
      setPreview(urlRef.current);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPreviewing(false);
    }
  };

  if (!data) return null;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Salary slip design" description="How salary slip PDFs look. The company name and logo come from Company settings, so they stay in one place. Preview shows a sample slip with example figures; it creates no payroll records and sends no email." />
        <CardBody className="flex flex-wrap items-start gap-8">
          <div className="min-w-0 flex-[1_1_24rem] space-y-5">
            <div className="flex items-center gap-3 rounded-md border bg-muted/30 p-3 text-sm">
              <CompanyLogo name={me?.tenant.name ?? 'Company'} logoFileId={me?.tenant.logoFileId} />
              <div>
                <p className="font-medium">{me?.tenant.name}</p>
                <p className="text-xs text-muted-foreground">{me?.tenant.logoFileId ? 'Company logo is used (PNG or JPG; other formats show initials).' : 'No logo yet: the slip shows the company initials. Add one under Company.'}</p>
              </div>
            </div>
            <Color label="Brand colour (header, net pay)" value={t.primaryColor} onChange={(v) => set({ primaryColor: v })} swatches={SWATCHES} />
            <FormGrid>
              <Color label="Table heading colour" value={t.accentColor} onChange={(v) => set({ accentColor: v })} />
              <Color label="Text colour" value={t.textColor} onChange={(v) => set({ textColor: v })} />
            </FormGrid>
            <FormGrid cols={3}>
              <Field label="Font">{(x) => <Select {...x} value={t.font} onChange={(e) => set({ font: e.target.value as PayslipTemplate['font'] })}>{PAYSLIP_FONTS.map((f) => <option key={f} value={f}>{PAYSLIP_FONT_LABELS[f]}</option>)}</Select>}</Field>
              <Field label="Text size">{(x) => <Input {...x} type="number" step={0.5} min={8} max={12} value={t.baseFontSize} onChange={(e) => set({ baseFontSize: Math.min(12, Math.max(8, Number(e.target.value) || 9.5)) })} />}</Field>
              <Field label="Header">{(x) => <Select {...x} value={t.headerStyle} onChange={(e) => set({ headerStyle: e.target.value as PayslipTemplate['headerStyle'] })}>{PAYSLIP_HEADER_STYLES.map((h) => <option key={h} value={h}>{PAYSLIP_HEADER_LABELS[h]}</option>)}</Select>}</Field>
              <Field label="Logo position">{(x) => <Select {...x} value={t.logoPosition} onChange={(e) => set({ logoPosition: e.target.value as PayslipTemplate['logoPosition'] })}>{PAYSLIP_LOGO_POSITIONS.map((l) => <option key={l} value={l}>{PAYSLIP_LOGO_LABELS[l]}</option>)}</Select>}</Field>
              <Field label="Salary table">{(x) => <Select {...x} value={t.tableStyle} onChange={(e) => set({ tableStyle: e.target.value as PayslipTemplate['tableStyle'] })}>{PAYSLIP_TABLE_STYLES.map((s) => <option key={s} value={s}>{PAYSLIP_TABLE_LABELS[s]}</option>)}</Select>}</Field>
              <Field label="Title">{(x) => <Input {...x} maxLength={60} value={t.title} onChange={(e) => set({ title: e.target.value })} />}</Field>
            </FormGrid>
            <Field label="Header line" hint="Optional, under the company name: address, registration number…">{(x) => <Input {...x} maxLength={200} value={t.headerText} onChange={(e) => set({ headerText: e.target.value })} />}</Field>
            <Field label="Footer">{(x) => <Input {...x} maxLength={300} value={t.footerText} onChange={(e) => set({ footerText: e.target.value })} />}</Field>
            <Field label="Signature line" hint="Optional, e.g. Head of HR. Empty = no signature block.">{(x) => <Input {...x} maxLength={80} value={t.signatureLabel} onChange={(e) => set({ signatureLabel: e.target.value })} />}</Field>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Checkbox label="Show scheduled and paid hours" checked={t.showAttendance} onChange={(e) => set({ showAttendance: e.target.checked })} />
              <Checkbox label="Show level" checked={t.showLevel} onChange={(e) => set({ showLevel: e.target.checked })} />
              <Checkbox label="Show joining date" checked={t.showJoiningDate} onChange={(e) => set({ showJoiningDate: e.target.checked })} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" loading={previewing} disabled={!!tErr} onClick={() => void runPreview()}><Eye className="h-4 w-4" /> Preview PDF</Button>
              <Button loading={saveDesign.isPending} disabled={!!tErr} onClick={() => saveDesign.mutate(undefined)}>Save design</Button>
              <Button variant="ghost" onClick={() => setT(DEFAULT_PAYSLIP_TEMPLATE)}><RotateCcw className="h-4 w-4" /> Default design</Button>
            </div>
            {tErr && <p className="text-sm text-danger">{tErr}</p>}
          </div>
          <div className="min-w-0 flex-[1_1_22rem]">
            <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Preview (sample)</p>
            {preview ? (
              <iframe title="Salary slip preview" src={preview} className="h-[640px] w-full rounded-md border bg-white" />
            ) : (
              <div className="flex h-64 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">Click “Preview PDF” to see the design before saving.</div>
            )}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Monthly salary slip emails" description={`On this date each month, approved payroll is processed automatically: every employee gets their own salary slip PDF at their registered email address (company time zone: ${data.timezone}). Payroll that isn't approved yet is sent as soon as it is. Nobody needs to be signed in.`} />
        <CardBody className="max-w-2xl space-y-4">
          <Checkbox label="Send salary slips automatically" checked={a.enabled} onChange={(e) => setA({ ...a, enabled: e.target.checked })} />
          <FormGrid cols={3}>
            <Field label="Day of month" hint="29–31 use the last day in shorter months">{(x) => <Input {...x} type="number" min={1} max={31} value={a.dayOfMonth} onChange={(e) => setA({ ...a, dayOfMonth: Number(e.target.value) })} />}</Field>
            <Field label="Time">{(x) => <Input {...x} type="time" value={a.sendTime} onChange={(e) => setA({ ...a, sendTime: e.target.value })} />}</Field>
            <Field label="Payroll month">{(x) => <Select {...x} value={a.periodOffset} onChange={(e) => setA({ ...a, periodOffset: e.target.value as PayslipAutomation['periodOffset'] })}><option value="PREVIOUS">Previous month</option><option value="CURRENT">Current month</option></Select>}</Field>
          </FormGrid>
          <p className="text-xs text-muted-foreground">Salary slips can also be generated, emailed, retried or re-sent by hand from each payroll run. Emailing a slip never marks the salary as paid: use “Mark as paid” on the run for that.</p>
          {!aCheck.success && <p className="text-sm text-danger">{aCheck.error.issues[0]?.message}</p>}
          <Button loading={saveSchedule.isPending} disabled={!aCheck.success} onClick={() => saveSchedule.mutate(undefined)}>Save schedule</Button>
        </CardBody>
      </Card>
    </div>
  );
}
