'use client';

import { PERMISSIONS as P } from '@hrms/shared';
import { Pencil, Plus, Search, Trash2, UserPlus, UsersRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DecisionButtons, DepartmentSelect, EmployeeSelect } from '@/components/domain';
import { Button } from '@/components/ui/button';
import { Avatar, Card, CardHeader, EmptyState, LoadingRows, PageHeader, StatusBadge } from '@/components/ui/display';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form';
import { Dialog, useConfirm } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { useAuth } from '@/lib/auth';
import { cn, date } from '@/lib/format';
import { useAction, useApi } from '@/lib/hooks';
import { DeleteButton } from '@/components/delete-button';

interface Team { id: string; name: string; departmentId: string; departmentName: string; leadEmployeeId: string; leadName: string; isActive: boolean; memberCount: number }
interface Member { employeeId: string; fullName: string; employeeCode: string; designation: string; avatarFileId: string | null; email: string; addedAt: string }
const normName = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Team name with the department's existing team names listed (searchable), so a name isn't used twice in one department.
 * Shown while creating or editing a team; the server refuses duplicates too.
 */
function TeamNameField({ value, onChange, departmentId, teams, exceptId }: { value: string; onChange: (v: string) => void; departmentId: string; teams: Team[] | undefined; exceptId?: string }) {
  const [q, setQ] = useState('');
  const inDept = (teams ?? []).filter((t) => t.departmentId === departmentId && t.id !== exceptId);
  const taken = !!value.trim() && inDept.some((t) => normName(t.name) === normName(value));
  const shown = inDept.filter((t) => !q.trim() || t.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="space-y-2">
      <Field label="Team name" required error={taken ? 'This department already has a team with this name' : undefined} hint={departmentId ? undefined : 'Choose the department first to see its teams'}>
        {(a) => <Input {...a} maxLength={80} value={value} onChange={(e) => onChange(e.target.value)} />}
      </Field>
      {departmentId && (
        <div className="rounded-md border bg-muted/30 p-2">
          <div className="mb-2 flex items-center gap-2">
            <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            <input aria-label="Search this department's teams" placeholder={`Search ${inDept.length} existing team${inDept.length === 1 ? '' : 's'} in this department…`} value={q} onChange={(e) => setQ(e.target.value)} className="w-full bg-transparent text-sm outline-none" />
          </div>
          {!inDept.length ? <p className="text-xs text-muted-foreground">No teams in this department yet.</p> : !shown.length ? <p className="text-xs text-muted-foreground">No team matches “{q}”.</p> : (
            <ul className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {shown.map((t) => (
                <li key={t.id} className={cn('rounded-full border bg-card px-2 py-0.5 text-xs', normName(t.name) === normName(value) && 'border-danger text-danger')} title={`Lead: ${t.leadName}`}>{t.name}{!t.isActive && ' (inactive)'}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

interface Transfer { id: string; employeeName: string; fromTeam: string | null; toTeam: string; reason: string | null; status: string; currentStep: string | null; createdAt: string }

export default function TeamsPage() {
  const { can, me } = useAuth();
  const admin = can(P.TEAMS_MANAGE);
  const { data: teams, isLoading } = useApi<Team[]>('/teams');
  const visibleTeams = admin ? teams : teams?.filter((t) => me?.user.ledTeamIds.includes(t.id));
  const [selected, setSelected] = useState('');
  const team = visibleTeams?.find((t) => t.id === selected) ?? visibleTeams?.[0];
  const { data: members, isLoading: mLoading } = useApi<Member[]>(team ? `/teams/${team.id}/members` : null);
  const { data: transfers } = useApi<Transfer[]>('/team-transfers');
  const [newTeam, setNewTeam] = useState(false);
  const [form, setForm] = useState({ name: '', departmentId: '', leadEmployeeId: '' });
  const [editing, setEditing] = useState<{ id: string; name: string; departmentId: string; leadEmployeeId: string; isActive: boolean } | null>(null);
  const [search, setSearch] = useState('');
  // Teams grouped by department: one department can have many teams, each with its own lead.
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (visibleTeams ?? []).filter((t) => !q || [t.name, t.departmentName, t.leadName].some((x) => x.toLowerCase().includes(q)));
    const map = new Map<string, { name: string; teams: Team[] }>();
    for (const t of list) map.set(t.departmentId, { name: t.departmentName, teams: [...(map.get(t.departmentId)?.teams ?? []), t] });
    return [...map.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [visibleTeams, search]);
  const nameTaken = (name: string, departmentId: string, exceptId?: string) => !!teams?.some((t) => t.departmentId === departmentId && t.id !== exceptId && normName(t.name) === normName(name));
  const [addOpen, setAddOpen] = useState(false);
  const [addId, setAddId] = useState('');
  const [reason, setReason] = useState('');
  const { confirm, node } = useConfirm();

  const create = useAction('post', '/teams', { invalidate: ['/teams', '/directory', '/employees'], success: 'Team created', onSuccess: () => { setNewTeam(false); setForm({ name: '', departmentId: '', leadEmployeeId: '' }); } });
  const update = useAction<NonNullable<typeof editing>>('put', (v) => `/teams/${v.id}`, { invalidate: ['/teams', '/directory', '/employees'], success: 'Team updated', body: ({ id: _id, ...v }) => v, onSuccess: () => setEditing(null) });
  const add = useAction<{ employeeId: string; reason?: string }, { added: boolean; transferRequested: boolean; currentTeam?: string; currentLead?: string }>('post', () => `/teams/${team!.id}/members`, {
    invalidate: ['/teams', '/team-transfers', '/directory', '/employees'],
    onSuccess: (r) => {
      setAddOpen(false);
      setAddId('');
      setReason('');
      if (r.transferRequested && !r.added) toast.info(`This person is in ${r.currentTeam} (lead: ${r.currentLead}). A transfer request was sent for approval.`);
      else toast.success('Member added');
    },
  });
  const remove = useAction<string>('del', (id) => `/teams/${team!.id}/members/${id}`, { invalidate: ['/teams', '/directory', '/employees'], success: 'Member removed' });

  return (
    <>
      <PageHeader title="Teams" description="Team Leads manage their own team. Adding someone who's already in another team sends a transfer request." actions={admin && <Button onClick={() => setNewTeam(true)}><Plus className="h-4 w-4" /> New team</Button>} />
      {isLoading ? <Card><LoadingRows /></Card> : !visibleTeams?.length ? (
        <Card><EmptyState icon={UsersRound} title="No teams yet" description={admin ? 'Create a team and assign a Team Lead.' : "You don't lead a team yet."} /></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
          <Card className="h-fit">
            <div className="border-b p-2">
              <Input aria-label="Search teams" placeholder="Search team, department or lead…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="p-2">
              {!groups.length && <p className="px-3 py-2 text-sm text-muted-foreground">No team matches.</p>}
              {groups.map(([deptId, g]) => (
                <div key={deptId} className="mb-2">
                  <p className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{g.name} · {g.teams.length} team{g.teams.length === 1 ? '' : 's'}</p>
                  <ul>
                    {g.teams.map((t) => (
                      <li key={t.id}>
                        <button onClick={() => setSelected(t.id)} aria-current={team?.id === t.id} className={cn('w-full rounded-md px-3 py-2 text-left hover:bg-muted', team?.id === t.id && 'bg-primary-soft text-primary')}>
                          <p className="text-sm font-medium">{t.name}{!t.isActive && <span className="ml-1 text-xs text-muted-foreground">(inactive)</span>}</p>
                          <p className="text-xs text-muted-foreground">Lead: {t.leadName} · {t.memberCount} members</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Card>
          {team && (
            <Card>
              <CardHeader title={team.name} description={`Lead: ${team.leadName} · ${team.departmentName}`} action={<div className="flex flex-wrap gap-1"><Button size="sm" onClick={() => setAddOpen(true)}><UserPlus className="h-3.5 w-3.5" /> Add member</Button>{admin && <Button size="sm" variant="outline" onClick={() => setEditing({ id: team.id, name: team.name, departmentId: team.departmentId, leadEmployeeId: team.leadEmployeeId, isActive: team.isActive })}><Pencil className="h-3.5 w-3.5" /> Edit team</Button>}{admin && <DeleteButton path={`/teams/${team.id}`} what={`the ${team.name} team`} invalidate={['/teams']} onDeleted={() => setSelected('')} detail="Members become unassigned. Teams with transfer history can't be deleted." />}</div>} />
              <DataTable loading={mLoading} rows={members} rowKey={(m) => m.employeeId} empty="No members yet" columns={[
                { key: 'n', header: 'Member', cell: (m) => <div className="flex items-center gap-3"><Avatar name={m.fullName} fileId={m.avatarFileId} size="sm" /><div><p className="font-medium">{m.fullName}</p><p className="text-xs text-muted-foreground">{m.designation}</p></div></div> },
                { key: 'c', header: 'ID', hideOnMobile: true, cell: (m) => <span className="font-mono text-xs">{m.employeeCode}</span> },
                { key: 'a', header: 'Since', hideOnMobile: true, cell: (m) => date(m.addedAt) },
                { key: 'x', header: <span className="sr-only">Remove</span>, cell: (m) => <Button size="icon" variant="ghost" aria-label={`Remove ${m.fullName}`} onClick={async () => { if (await confirm({ title: `Remove ${m.fullName} from ${team.name}?`, danger: true, confirmLabel: 'Remove' })) remove.mutate(m.employeeId); }}><Trash2 className="h-4 w-4 text-danger" /></Button> },
              ]} />
            </Card>
          )}
        </div>
      )}

      {!!transfers?.length && (
        <Card className="mt-6">
          <CardHeader title="Team transfer requests" />
          <DataTable rows={transfers} rowKey={(t) => t.id} columns={[
            { key: 'e', header: 'Employee', cell: (t) => <span className="font-medium">{t.employeeName}</span> },
            { key: 'm', header: 'Move', cell: (t) => <span className="text-sm">{t.fromTeam ?? '—'} → {t.toTeam}</span> },
            { key: 'r', header: 'Reason', hideOnMobile: true, cell: (t) => <span className="text-muted-foreground">{t.reason ?? '—'}</span> },
            { key: 's', header: 'Status', cell: (t) => <StatusBadge status={t.status} step={t.currentStep} /> },
            { key: 'a', header: '', cell: (t) => t.status === 'PENDING' && can(P.TEAM_TRANSFER_APPROVE) ? <DecisionButtons path={`/team-transfers/${t.id}/decision`} invalidate={['/team-transfers', '/teams']} /> : null },
          ]} />
        </Card>
      )}

      <Dialog open={newTeam} onOpenChange={setNewTeam} title="New team" footer={<><Button variant="outline" onClick={() => setNewTeam(false)}>Cancel</Button><Button loading={create.isPending} disabled={form.name.trim().length < 2 || !form.departmentId || !form.leadEmployeeId || nameTaken(form.name, form.departmentId)} onClick={() => create.mutate({ ...form, name: form.name.trim() })}>Create</Button></>}>
        <div className="space-y-4">
          <Field label="Department" required hint="A department can have any number of teams, each with its own Team Lead.">{(a) => <DepartmentSelect {...a} value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })} />}</Field>
          <TeamNameField value={form.name} onChange={(name) => setForm({ ...form, name })} departmentId={form.departmentId} teams={teams} />
          <Field label="Team Lead" required hint="They'll get the Team Lead role automatically.">{(a) => <EmployeeSelect {...a} value={form.leadEmployeeId} onChange={(e) => setForm({ ...form, leadEmployeeId: e.target.value })} />}</Field>
        </div>
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={`Edit ${editing?.name ?? 'team'}`} description="Rename the team, move it to another department or change its Team Lead. Members stay in the team."
        footer={<><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button loading={update.isPending} disabled={!editing || editing.name.trim().length < 2 || !editing.departmentId || !editing.leadEmployeeId || nameTaken(editing.name, editing.departmentId, editing.id)} onClick={() => editing && update.mutate({ ...editing, name: editing.name.trim() })}>Save</Button></>}>
        {editing && (
          <div className="space-y-4">
            <Field label="Department" required hint="All members must already be in the new department.">{(a) => <DepartmentSelect {...a} value={editing.departmentId} onChange={(e) => setEditing({ ...editing, departmentId: e.target.value })} />}</Field>
            <TeamNameField value={editing.name} onChange={(name) => setEditing({ ...editing, name })} departmentId={editing.departmentId} teams={teams} exceptId={editing.id} />
            <Field label="Team Lead" required hint="They get the Team Lead role automatically. If they were a member of this team they now lead it instead.">{(a) => <EmployeeSelect {...a} value={editing.leadEmployeeId} onChange={(e) => setEditing({ ...editing, leadEmployeeId: e.target.value })} />}</Field>
            <Checkbox label="Active" checked={editing.isActive} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked })} />
          </div>
        )}
      </Dialog>
      <Dialog open={addOpen} onOpenChange={setAddOpen} title={`Add member to ${team?.name ?? ''}`} footer={<><Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button><Button loading={add.isPending} disabled={!addId} onClick={() => add.mutate({ employeeId: addId, reason: reason || undefined })}>Add</Button></>}>
        <div className="space-y-4">
          <Field label="Employee" required hint={`Only people in ${team?.departmentName ?? 'this department'}. Moving between teams keeps their department.`}>{(a) => <EmployeeSelect {...a} value={addId} onChange={(e) => setAddId(e.target.value)} filter={(e) => e.id !== team?.leadEmployeeId && !members?.some((m) => m.employeeId === e.id) && e.departmentId === team?.departmentId} />}</Field>
          <Field label="Reason" hint="Used if this person needs a transfer from another team.">{(a) => <Textarea {...a} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
      </Dialog>
      {node}
    </>
  );
}
