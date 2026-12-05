'use client';

import { DEFAULT_LETTER_DESIGN, LETTER_FONTS, LETTER_FONT_LABELS, LETTER_LOGO_LABELS, LETTER_LOGO_POSITIONS, letterDesignSchema, type LetterDesign } from '@hrms/shared';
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

const SWATCHES = ['#1e40af', '#0f766e', '#7c3aed', '#be123c', '#c2410c', '#0f172a'];

/**
 * Settings → HR letters: the letterhead every newly issued letter uses. Company name and logo come from Company
 * settings. Letters already issued keep the PDF they were issued with.
 */
export function LetterDesignPanel() {
  const { me } = useAuth();
  const { data } = useApi<LetterDesign>('/letters/design');
  const [d, setD] = useState<LetterDesign>(DEFAULT_LETTER_DESIGN);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const urlRef = useRef<string | null>(null);
  useEffect(() => { if (data) setD(data); }, [data]);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  const set = (p: Partial<LetterDesign>) => setD((x) => ({ ...x, ...p }));
  const ok = letterDesignSchema.safeParse(d).success;
  const save = useAction('put', '/letters/design', { invalidate: ['/letters/design'], success: 'Letter design saved. New letters use it; letters already issued keep theirs.', body: () => d });
  const runPreview = async () => {
    setBusy(true);
    try {
      const blob = await api.post<Blob>('/letters/design/preview', { design: d });
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(blob);
      setPreview(urlRef.current);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!data) return null;
  return (
    <Card>
      <CardHeader title="HR letter design" description="The letterhead on every official letter issued from HR letters. Preview shows a sample promotion letter; nothing is issued or sent." />
      <CardBody className="flex flex-wrap items-start gap-8">
        <div className="min-w-0 flex-[1_1_24rem] space-y-5">
          <div className="flex items-center gap-3 rounded-md border bg-muted/30 p-3 text-sm">
            <CompanyLogo name={me?.tenant.name ?? 'Company'} logoFileId={me?.tenant.logoFileId} />
            <div>
              <p className="font-medium">{me?.tenant.name}</p>
              <p className="text-xs text-muted-foreground">Name and logo come from Company settings (PNG or JPG logos appear on the PDF).</p>
            </div>
          </div>
          <Field label="Brand colour" hint="Letterhead rule and headings">{(a) => (
            <div className="flex flex-wrap items-center gap-2">
              {SWATCHES.map((c) => <button key={c} type="button" aria-label={`Use ${c}`} onClick={() => set({ brandColor: c })} className={`h-7 w-7 rounded-full ring-offset-2 ring-offset-card ${d.brandColor === c ? 'ring-2 ring-foreground' : ''}`} style={{ background: c }} />)}
              <input {...a} type="color" value={d.brandColor} onChange={(e) => set({ brandColor: e.target.value })} className="h-8 w-12 cursor-pointer rounded border bg-transparent" />
            </div>
          )}</Field>
          <FormGrid>
            <Field label="Font">{(a) => <Select {...a} value={d.font} onChange={(e) => set({ font: e.target.value as LetterDesign['font'] })}>{LETTER_FONTS.map((f) => <option key={f} value={f}>{LETTER_FONT_LABELS[f]}</option>)}</Select>}</Field>
            <Field label="Logo">{(a) => <Select {...a} value={d.logoPosition} onChange={(e) => set({ logoPosition: e.target.value as LetterDesign['logoPosition'] })}>{LETTER_LOGO_POSITIONS.map((l) => <option key={l} value={l}>{LETTER_LOGO_LABELS[l]}</option>)}</Select>}</Field>
          </FormGrid>
          <Field label="Header line" hint="Optional, under the company name: address, phone, registration number">{(a) => <Input {...a} maxLength={200} placeholder="e.g. Office 12, Gulberg III, Lahore · +92 42 1234567" value={d.headerText} onChange={(e) => set({ headerText: e.target.value })} />}</Field>
          <Field label="Footer" hint="Optional; the reference and page numbers are always printed">{(a) => <Input {...a} maxLength={300} placeholder="e.g. www.company.com · hr@company.com" value={d.footerText} onChange={(e) => set({ footerText: e.target.value })} />}</Field>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Checkbox label="Show the reference number in the header" checked={d.showReference} onChange={(e) => set({ showReference: e.target.checked })} />
            <Checkbox label="Signature line above the signer's name" checked={d.signatureLine} onChange={(e) => set({ signatureLine: e.target.checked })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" loading={busy} disabled={!ok} onClick={() => void runPreview()}><Eye className="h-4 w-4" /> Preview PDF</Button>
            <Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate(undefined)}>Save design</Button>
            <Button variant="ghost" onClick={() => setD(DEFAULT_LETTER_DESIGN)}><RotateCcw className="h-4 w-4" /> Default design</Button>
          </div>
        </div>
        <div className="min-w-0 flex-[1_1_22rem]">
          <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Preview (sample)</p>
          {preview ? <iframe title="Letter design preview" src={preview} className="h-[640px] w-full rounded-md border bg-white" /> : <div className="flex h-64 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">Click “Preview PDF” to see the letterhead before saving.</div>}
        </div>
      </CardBody>
    </Card>
  );
}
