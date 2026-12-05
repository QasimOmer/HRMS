'use client';

import { LETTER_CATEGORIES, LETTER_CATEGORY_LABELS, PERMISSIONS as P, letterFieldInfo, letterPlaceholders, letterTemplateSchema, type LetterCategory } from '@hrms/shared';
import { Eye, FileSignature, Mail, Plus, RotateCcw, Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { EmployeeSelect } from '@/components/domain';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '@/components/ui/display';
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from '@/components/ui/form';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, Tabs, useConfirm } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useApi } from '@/lib/hooks';
import { IssuedLettersTable, type IssuedLetter } from '@/components/letters';

interface Template {
  id: string; key: string | null; name: string; category: LetterCategory; subject: string; body: string; emailSubject: string; emailBody: string;
  isActive: boolean; isDefault: boolean; modified: boolean; updatedAt: string;
}
interface Draft {
  template: { id: string; name: string; subject: string; body: string; emailSubject: string; emailBody: string };
  employee: { id: string; fullName: string; employeeCode: string; email: string; emailValid: boolean };
  placeholders: string[];
  values: Record<string, string>;
  autoFilled: string[];
}

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');


/* ---------------- Issue a letter ---------------- */

/**
 * One [Placeholder] on the issue form: a date picker for dates, a month picker, a number box, a list for either/or
 * fields, or text. Every field is required (marked *); the note under it says what it is for.
 */
function LetterField({ name, value, auto, error, onChange }: { name: string; value: string; auto: boolean; error?: string; onChange: (v: string) => void }) {
  const info = letterFieldInfo(name);
  const hint = auto ? `${info.hint} Filled in automatically; you can change it.` : info.hint;
  return (
    <Field label={name} required hint={hint} error={error} className={info.kind === 'longtext' ? 'sm:col-span-2 lg:col-span-3' : undefined}>
      {(a) =>
        info.kind === 'date' ? <Input {...a} type="date" value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''} onChange={(e) => onChange(e.target.value)} />
        : info.kind === 'month' ? <Input {...a} type="month" value={/^\d{4}-\d{2}$/.test(value) ? value : ''} onChange={(e) => onChange(e.target.value)} />
        : info.kind === 'number' ? <Input {...a} type="number" min={0} step="any" inputMode="numeric" placeholder={info.example ? `e.g. ${info.example}` : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
        : info.kind === 'choice' && info.options ? (
          <Select {...a} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">Select…</option>
            {[...info.options, ...(value && !info.options.includes(value) ? [value] : [])].map((o) => <option key={o} value={o}>{o}</option>)}
          </Select>
        )
        : info.kind === 'longtext' ? <Textarea {...a} rows={3} maxLength={2000} placeholder={info.example ? `e.g. ${info.example}` : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
        : <Input {...a} maxLength={2000} placeholder={info.example ? `e.g. ${info.example}` : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
      }
    </Field>
  );
}

function IssueLetter({ templates, onIssued }: { templates: Template[]; onIssued: () => void }) {
  const [templateId, setTemplateId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [texts, setTexts] = useState({ subject: '', body: '', emailSubject: '', emailBody: '' });
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'issue' | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const requestKey = useRef(newKey());
  const urlRef = useRef<string | null>(null);
  const { confirm, node } = useConfirm();
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  // Choosing a template and an employee loads the letter with everything the HRMS knows filled in.
  useEffect(() => {
    if (!templateId || !employeeId) { setDraft(null); return; }
    let live = true;
    setLoading(true);
    api.get<Draft>(`/letters/draft?templateId=${templateId}&employeeId=${employeeId}`)
      .then((d) => {
        if (!live) return;
        setDraft(d);
        setTexts({ subject: d.template.subject, body: d.template.body, emailSubject: d.template.emailSubject, emailBody: d.template.emailBody });
        setValues(d.values);
        setMissing([]);
        setInvalid({});
        setPreview(null);
        requestKey.current = newKey();
      })
      .catch((e) => toast.error((e as Error).message))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [templateId, employeeId]);

  // Fields follow the text: editing the letter can add or remove [Placeholders].
  const fields = useMemo(() => letterPlaceholders(texts.subject, texts.body, texts.emailSubject, texts.emailBody), [texts]);
  const empty = fields.filter((f) => !values[f]?.trim());
  const body = () => ({ templateId, employeeId, ...texts, values: Object.fromEntries(fields.filter((f) => values[f]?.trim()).map((f) => [f, values[f]!])) });

  const runPreview = async () => {
    setBusy('preview');
    try {
      const blob = await api.post<Blob>('/letters/preview', body());
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(blob);
      setPreview(urlRef.current);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const issue = async () => {
    setInvalid({});
    if (empty.length) {
      setMissing(empty);
      return toast.error(`Fill in ${empty.length} more field${empty.length === 1 ? '' : 's'} first`);
    }
    if (!(await confirm({ title: `Issue ${draft?.template.name} to ${draft?.employee.fullName}?`, body: `The PDF is filed in their documents, they get an in-app notification, and it is emailed to ${draft?.employee.email}.`, confirmLabel: 'Issue & send' }))) return;
    setBusy('issue');
    try {
      const r = await api.post<IssuedLetter & { duplicate: boolean }>('/letters/issue', { ...body(), requestKey: requestKey.current });
      toast.success(r.duplicate ? `Already issued as ${r.referenceNo}; nothing was sent twice` : `${r.referenceNo} issued and emailed to ${r.emailTo}`);
      requestKey.current = newKey();
      setTemplateId('');
      setEmployeeId('');
      setDraft(null);
      setPreview(null);
      onIssued();
    } catch (e) {
      const err = e as ApiError;
      const det = err.details as { missing?: string[]; invalid?: { field: string; message: string }[] } | undefined;
      if (det?.missing) setMissing(det.missing);
      if (det?.invalid) setInvalid(Object.fromEntries(det.invalid.map((i) => [i.field, i.message])));
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  const options = templates.filter((t) => t.isActive).map((t) => ({ value: t.id, label: t.name, hint: LETTER_CATEGORY_LABELS[t.category] ?? t.category, keywords: t.subject }));
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Issue a letter" description="Choose the letter and the employee. Their details, the company and your name are filled in automatically; complete the rest, check the preview, then issue." />
        <CardBody>
          <FormGrid>
            <Field label="Letter" required>{(a) => <Combobox {...a} value={templateId} onChange={setTemplateId} options={options} placeholder="Choose a letter…" searchPlaceholder="Search letters…" />}</Field>
            <Field label="Employee" required>{(a) => <EmployeeSelect {...a} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} />}</Field>
          </FormGrid>
          {loading && <p className="mt-3 text-sm text-muted-foreground">Loading the letter…</p>}
          {draft && !draft.employee.emailValid && <p className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{draft.employee.fullName}&apos;s registered email ({draft.employee.email}) is not valid. Correct it in Edit employee before issuing.</p>}
        </CardBody>
      </Card>

      {draft && (
        <>
          <Card>
            <CardHeader title="Details" description={fields.length ? `${fields.length - empty.length} of ${fields.length} filled in. Everything in [brackets] in the letter or email needs a value.` : 'Nothing left to fill in.'} />
            <CardBody>
              {!fields.length ? <p className="text-sm text-muted-foreground">All details are complete.</p> : (
                <FormGrid cols={3}>
                  {fields.map((f) => (
                    <LetterField key={f} name={f} value={values[f] ?? ''} auto={draft.autoFilled.includes(f)} error={invalid[f] ?? (missing.includes(f) && !values[f]?.trim() ? 'Required' : undefined)} onChange={(x) => setValues((v) => ({ ...v, [f]: x }))} />
                  ))}
                </FormGrid>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Letter" description="Edit the wording for this letter only (the template stays as it is). Blank lines separate paragraphs; “## ” starts a heading; “- Label: value” makes a detail row." />
            <CardBody className="space-y-4">
              <Field label="Subject" required>{(a) => <Input {...a} maxLength={200} value={texts.subject} onChange={(e) => setTexts((t) => ({ ...t, subject: e.target.value }))} />}</Field>
              <Field label="Letter text" required>{(a) => <Textarea {...a} rows={14} value={texts.body} onChange={(e) => setTexts((t) => ({ ...t, body: e.target.value }))} />}</Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title={<span className="inline-flex items-center gap-2"><Mail className="h-4 w-4 text-primary" aria-hidden /> Email to {draft.employee.fullName}</span>} description={`Sent to ${draft.employee.email} only, with the letter attached as a PDF.`} />
            <CardBody className="space-y-4">
              <Field label="Email subject" required>{(a) => <Input {...a} maxLength={250} value={texts.emailSubject} onChange={(e) => setTexts((t) => ({ ...t, emailSubject: e.target.value }))} />}</Field>
              <Field label="Email text" required>{(a) => <Textarea {...a} rows={9} value={texts.emailBody} onChange={(e) => setTexts((t) => ({ ...t, emailBody: e.target.value }))} />}</Field>
            </CardBody>
          </Card>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {empty.length > 0 && <p className="mr-auto text-sm text-muted-foreground">{empty.length} field{empty.length === 1 ? '' : 's'} still empty (shown as [brackets] in the preview).</p>}
            <Button variant="outline" loading={busy === 'preview'} onClick={() => void runPreview()}><Eye className="h-4 w-4" /> Preview PDF</Button>
            <Button loading={busy === 'issue'} disabled={!draft.employee.emailValid || !texts.subject.trim() || !texts.body.trim() || !texts.emailSubject.trim() || !texts.emailBody.trim()} onClick={() => void issue()}><Send className="h-4 w-4" /> Issue & send</Button>
          </div>
          {preview && <iframe title="Letter preview" src={preview} className="h-[720px] w-full rounded-md border bg-white" />}
        </>
      )}
      {node}
    </div>
  );
}

/* ---------------- Issued letters ---------------- */


function Register() {
  const [search, setSearch] = useState('');
  const { data, isLoading } = useApi<IssuedLetter[]>(`/letters/issued${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`, { fresh: true });
  return (
    <Card>
      <CardHeader title="Issued letters" description="Every letter issued in your company. Also listed under Compliance and in each employee's documents." action={<Input aria-label="Search letters" placeholder="Search name, letter or reference…" className="w-64" value={search} onChange={(e) => setSearch(e.target.value)} />} />
      <IssuedLettersTable rows={data} loading={isLoading} canRetry />
    </Card>
  );
}

/* ---------------- Templates ---------------- */

type TemplateForm = { id?: string; name: string; category: LetterCategory; subject: string; body: string; emailSubject: string; emailBody: string; isActive: boolean; isDefault?: boolean };

function Templates({ templates, canEdit }: { templates: Template[]; canEdit: boolean }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState<TemplateForm | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, node } = useConfirm();
  const refresh = () => qc.invalidateQueries({ queryKey: ['/letters/templates'] });
  const q = search.trim().toLowerCase();
  const shown = templates.filter((t) => !q || t.name.toLowerCase().includes(q) || t.subject.toLowerCase().includes(q));

  const save = async () => {
    if (!edit) return;
    const r = letterTemplateSchema.safeParse(edit);
    if (!r.success) {
      setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setBusy(true);
    try {
      if (edit.id) await api.put(`/letters/templates/${edit.id}`, r.data);
      else await api.post('/letters/templates', r.data);
      toast.success('Template saved');
      setEdit(null);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      setEdit(null);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card>
      <CardHeader title="Letter & email templates" description="Your company's own copies: changes here only affect your company. Each letter has a matching email used when it is issued."
        action={<div className="flex flex-wrap gap-2"><Input aria-label="Search templates" placeholder="Search…" className="w-48" value={search} onChange={(e) => setSearch(e.target.value)} />{canEdit && <Button size="sm" onClick={() => { setErrors({}); setEdit({ name: '', category: 'EMPLOYMENT', subject: '', body: 'Dear [First Name],\n\n', emailSubject: '[Document Name] | [Company Name]', emailBody: 'Dear [First Name],\n\nPlease find attached your [Document Name] issued on [Issue Date].\n\nBest Regards,\n[Sender Name]\n[Sender Title]\n[Company Name]', isActive: true }); }}><Plus className="h-3.5 w-3.5" /> New template</Button>}</div>} />
      <DataTable rows={shown} rowKey={(t) => t.id} onRowClick={canEdit ? (t) => { setErrors({}); setEdit({ id: t.id, name: t.name, category: t.category, subject: t.subject, body: t.body, emailSubject: t.emailSubject, emailBody: t.emailBody, isActive: t.isActive, isDefault: t.isDefault }); } : undefined} columns={[
        { key: 'n', header: 'Letter', cell: (t) => <div><p className="font-medium">{t.name}</p><p className="text-xs text-muted-foreground">{t.subject}</p></div> },
        { key: 'c', header: 'Category', hideOnMobile: true, cell: (t) => LETTER_CATEGORY_LABELS[t.category] ?? t.category },
        { key: 's', header: 'Status', cell: (t) => <div className="flex flex-wrap gap-1">{!t.isActive && <Badge>Off</Badge>}{!t.isDefault ? <Badge tone="info">Custom</Badge> : t.modified ? <Badge tone="primary">Edited</Badge> : <Badge>Library</Badge>}</div> },
      ]} />
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)} title={edit?.id ? `Edit ${edit.name}` : 'New template'} size="xl"
        description="Use [Placeholders] for anything that changes per letter. [Issue Date], [Company Name], [Employee Full Name], [First Name], [Employee ID], [Designation], [Department], [Joining Date], [Manager Name], [Sender Name] and [Sender Title] are filled in automatically."
        footer={<>
          {edit?.id && edit.isDefault && <span className="mr-auto"><Button variant="ghost" onClick={async () => { if (edit.id && (await confirm({ title: 'Reset to the library wording?', body: 'Your changes to this template are replaced. Letters already issued are not affected.', confirmLabel: 'Reset' }))) await run(() => api.post(`/letters/templates/${edit.id}/reset`), 'Template reset'); }}><RotateCcw className="h-4 w-4" /> Reset to library</Button></span>}
          {edit?.id && !edit.isDefault && <span className="mr-auto"><Button variant="ghost" className="text-danger" onClick={async () => { if (edit.id && (await confirm({ title: `Delete ${edit.name}?`, body: 'Letters already issued with it are kept.', confirmLabel: 'Delete', danger: true }))) await run(() => api.del(`/letters/templates/${edit.id}`), 'Template deleted'); }}>Delete</Button></span>}
          <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Save template</Button>
        </>}>
        {edit && (
          <div className="space-y-4">
            <FormGrid cols={3}>
              <Field label="Name" required error={errors.name}>{(a) => <Input {...a} maxLength={120} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
              <Field label="Category">{(a) => <Select {...a} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value as LetterCategory })}>{LETTER_CATEGORIES.map((c) => <option key={c} value={c}>{LETTER_CATEGORY_LABELS[c]}</option>)}</Select>}</Field>
              <div className="pt-7"><Checkbox label="Available when issuing" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /></div>
            </FormGrid>
            <Field label="Letter subject" required error={errors.subject}>{(a) => <Input {...a} maxLength={200} value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} />}</Field>
            <Field label="Letter text" required error={errors.body} hint="Blank lines separate paragraphs; “## ” starts a heading; “- Label: value” makes a detail row. Date, recipient, subject and sign-off are added by the letterhead.">{(a) => <Textarea {...a} rows={12} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />}</Field>
            <Field label="Email subject" required error={errors.emailSubject}>{(a) => <Input {...a} maxLength={250} value={edit.emailSubject} onChange={(e) => setEdit({ ...edit, emailSubject: e.target.value })} />}</Field>
            <Field label="Email text" required error={errors.emailBody}>{(a) => <Textarea {...a} rows={8} value={edit.emailBody} onChange={(e) => setEdit({ ...edit, emailBody: e.target.value })} />}</Field>
          </div>
        )}
      </Dialog>
      {node}
    </Card>
  );
}

/* ---------------- Page ---------------- */

/** HR letters & emails (plan module HR_LETTERS; the app shell shows an upgrade note when the plan lacks it). */
export default function LettersPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const allowed = can(P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE);
  const { data: templates } = useApi<Template[]>(allowed ? '/letters/templates' : null);
  const [tab, setTab] = useState(() => (typeof window === 'undefined' ? 'issue' : new URLSearchParams(window.location.search).get('tab') ?? (can(P.LETTERS_ISSUE) ? 'issue' : 'templates')));
  if (!allowed) return <Card><EmptyState icon={FileSignature} title="Only HR, Operations and Company Admins issue letters" description="Letters issued to you are in your profile under Documents." /></Card>;
  return (
    <>
      <PageHeader title="HR letters" description="Official letters from your company's templates: issued as PDF, filed in the employee's documents and emailed to them. The letterhead design is under Settings → HR letters." />
      <Tabs value={tab} onValueChange={setTab} tabs={[
        { value: 'issue', label: 'Issue a letter', hidden: !can(P.LETTERS_ISSUE), content: templates ? <IssueLetter templates={templates} onIssued={() => { qc.invalidateQueries({ predicate: (q) => ['/letters', '/dashboard', '/compliance', '/employees'].some((k) => String(q.queryKey[0]).startsWith(k)) }); setTab('issued'); }} /> : null },
        { value: 'issued', label: 'Issued letters', hidden: !can(P.LETTERS_ISSUE), content: <Register /> },
        { value: 'templates', label: 'Templates', content: templates ? <Templates templates={templates} canEdit={can(P.LETTERS_TEMPLATES_MANAGE)} /> : null },
      ]} />
    </>
  );
}
