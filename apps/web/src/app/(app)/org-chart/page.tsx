'use client';

import { HIERARCHY_LABELS, HIERARCHY_TIERS, hierarchyRank, type HierarchyTier } from '@hrms/shared';
import { Building2, Minus, Network, Plus, UsersRound, ZoomIn, ZoomOut } from 'lucide-react';
import { CompanyLogo } from '@/components/brand';
import { useAuth } from '@/lib/auth';
import { useMemo, useState } from 'react';
import { Avatar, Card, EmptyState, LoadingRows, PageHeader } from '@/components/ui/display';
import { cn } from '@/lib/format';
import { useApi } from '@/lib/hooks';

interface Node {
  id: string;
  fullName: string;
  designation: string;
  avatarFileId: string | null;
  departmentId: string;
  departmentName: string;
  /** The team they are a member of (Team Leads lead a team rather than being members). */
  teamId: string | null;
  hierarchyTier: HierarchyTier;
  reportingManagerId: string | null;
  /** Who they are drawn under (null = the company), worked out by the API from reporting managers. */
  parentId: string | null;
  /** MANAGER = their reporting manager; anything else = no valid manager set, so the chart placed them. */
  placedBy: 'MANAGER' | 'CEO' | 'DEPARTMENT' | 'TIER' | 'NONE';
  managerIgnored: boolean;
}

interface StructureDept { id: string; name: string; code: string; headEmployeeId: string | null; teams: { id: string; name: string; leadEmployeeId: string }[] }

/** A box in the "Departments & teams" tree: a person, a department, a team or a group of people without a team. */
interface Box { key: string; kind: 'person' | 'department' | 'team' | 'group'; person?: Node; label?: string; sub?: string; children: Box[] }

/**
 * Company → CEO → Directors → Departments → Teams → Team Lead → members (B5). A department sits under the Director
 * its manager reports to (or the Director in that department, else the CEO). Each team keeps its own lead; people
 * in the department without a team are grouped as "Not in a team".
 */
function buildStructure(people: Node[], depts: StructureDept[]): Box[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  // Someone who leads two teams appears twice, so keys count occurrences (stable across reloads).
  const seenKeys = new Map<string, number>();
  const personBox = (p: Node, children: Box[] = []): Box => {
    const n = (seenKeys.get(p.id) ?? 0) + 1;
    seenKeys.set(p.id, n);
    return { key: `p:${p.id}:${n}`, kind: 'person', person: p, children };
  };
  const sortP = (a: Node, b: Node) => hierarchyRank(a.hierarchyTier) - hierarchyRank(b.hierarchyTier) || a.fullName.localeCompare(b.fullName);
  const ceos = people.filter((p) => p.hierarchyTier === 'CEO').sort(sortP);
  const directors = people.filter((p) => p.hierarchyTier === 'DIRECTOR').sort(sortP);
  const directorBoxes = new Map(directors.map((d) => [d.id, personBox(d)]));
  const ceoBox = ceos[0] ? personBox(ceos[0]) : null;
  const top: Box[] = [];
  if (ceoBox) top.push(ceoBox, ...ceos.slice(1).map((c) => personBox(c)));
  for (const d of directors) (ceoBox ? ceoBox.children : top).push(directorBoxes.get(d.id)!);

  const directorAbove = (id: string | null | undefined): string | null => {
    const seen = new Set<string>();
    let cur = id ? byId.get(id) : undefined;
    while (cur && !seen.has(cur.id)) {
      if (cur.hierarchyTier === 'DIRECTOR') return cur.id;
      seen.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return null;
  };

  for (const d of depts) {
    const inDept = people.filter((p) => p.departmentId === d.id && p.hierarchyTier !== 'CEO' && p.hierarchyTier !== 'DIRECTOR');
    if (!inDept.length && !d.teams.length) continue;
    const head = d.headEmployeeId ? byId.get(d.headEmployeeId) : undefined;
    const managers = [...new Set([...(head && head.hierarchyTier !== 'CEO' && head.hierarchyTier !== 'DIRECTOR' ? [head] : []), ...inDept.filter((p) => p.hierarchyTier === 'DEPARTMENT_HEAD' || p.hierarchyTier === 'MANAGEMENT')])];
    const placed = new Set(managers.map((m) => m.id));
    const teamBoxes: Box[] = d.teams.map((t) => {
      const lead = byId.get(t.leadEmployeeId);
      const members = people.filter((p) => p.teamId === t.id && p.id !== t.leadEmployeeId).sort(sortP);
      members.forEach((m) => placed.add(m.id));
      if (lead) placed.add(lead.id);
      const memberBoxes = members.map((m) => personBox(m));
      return { key: `t:${t.id}`, kind: 'team', label: t.name, sub: `${members.length} member${members.length === 1 ? '' : 's'}${lead ? '' : ' · lead inactive'}`, children: lead ? [personBox(lead, memberBoxes)] : memberBoxes };
    });
    const loose = inDept.filter((p) => !placed.has(p.id)).sort(sortP);
    if (loose.length) teamBoxes.push({ key: `g:${d.id}`, kind: 'group', label: 'Not in a team', sub: `${loose.length} ${loose.length === 1 ? 'person' : 'people'}`, children: loose.map((p) => personBox(p)) });
    const deptBox: Box = {
      key: `d:${d.id}`,
      kind: 'department',
      label: d.name,
      sub: [managers.length ? `Manager: ${managers.map((m) => m.fullName).join(', ')}` : 'No department manager', `${d.teams.length} team${d.teams.length === 1 ? '' : 's'}`].join(' · '),
      children: teamBoxes,
    };
    const dir = directorAbove(head?.id) ?? directorAbove(managers[0]?.id) ?? directors.find((x) => x.departmentId === d.id)?.id ?? null;
    (dir ? directorBoxes.get(dir)!.children : ceoBox ? ceoBox.children : top).push(deptBox);
  }
  return top;
}

function StructureNode({ box }: { box: Box }) {
  const [open, setOpen] = useState(true);
  const kids = box.children;
  const toggle = kids.length > 0 && (
    <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Collapse' : 'Expand'}
      className="absolute -bottom-3 left-1/2 z-10 flex h-6 min-w-6 -translate-x-1/2 items-center justify-center gap-0.5 rounded-full border bg-card px-1.5 text-[11px] font-medium text-muted-foreground shadow-sm hover:border-primary hover:text-primary">
      {open ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}{kids.length}
    </button>
  );
  const card = box.kind === 'person' && box.person ? (
    <div className="org-card relative flex w-48 flex-col items-center rounded-xl border bg-card px-3 pt-3 pb-3 text-center shadow-sm">
      <Avatar name={box.person.fullName} fileId={box.person.avatarFileId} size="md" />
      <p className="mt-1.5 w-full truncate text-sm font-semibold" title={box.person.fullName}>{box.person.fullName}</p>
      <p className="w-full truncate text-xs text-muted-foreground">{box.person.designation}</p>
      <span className="mt-1.5 rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-medium text-primary">{HIERARCHY_LABELS[box.person.hierarchyTier] ?? box.person.hierarchyTier}</span>
      {toggle}
    </div>
  ) : (
    <div className={cn('relative flex w-52 items-center gap-2.5 rounded-xl border-2 px-3 py-2.5 text-left shadow-sm', box.kind === 'department' ? 'border-primary/40 bg-primary-soft' : box.kind === 'team' ? 'border-dashed border-primary/40 bg-card' : 'border-dashed bg-muted/40')}>
      {box.kind === 'department' ? <Building2 className="h-5 w-5 shrink-0 text-primary" aria-hidden /> : <UsersRound className="h-5 w-5 shrink-0 text-primary" aria-hidden />}
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold" title={box.label}>{box.label}</p>
        <p className="truncate text-[11px] text-muted-foreground" title={box.sub}>{box.kind === 'team' ? `Team · ${box.sub}` : box.sub}</p>
      </div>
      {toggle}
    </div>
  );
  return (
    <li>
      {card}
      {open && kids.length > 0 && <ul>{kids.map((k) => <StructureNode key={k.key} box={k} />)}</ul>}
    </li>
  );
}

function Person({ n, small }: { n: Node; small?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5 rounded-md border bg-card p-2.5 shadow-xs', small ? 'min-w-48' : 'min-w-56')}>
      <Avatar name={n.fullName} fileId={n.avatarFileId} size={small ? 'sm' : 'md'} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{n.fullName}</p>
        <p className="truncate text-xs text-muted-foreground">{n.designation} · {n.departmentName}</p>
      </div>
    </div>
  );
}

/** One person in the reporting tree: a card, with their reports below it (collapsible). */
function TreeNode({ node, all }: { node: Node; all: Map<string, Node[]> }) {
  const kids = all.get(node.id) ?? [];
  const [open, setOpen] = useState(true);
  return (
    <li>
      <div className="org-card relative flex w-52 flex-col items-center rounded-xl border bg-card px-3 pt-4 pb-3 text-center shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
        <Avatar name={node.fullName} fileId={node.avatarFileId} size="lg" />
        <p className="mt-2 w-full truncate text-sm font-semibold" title={node.fullName}>{node.fullName}</p>
        <p className="w-full truncate text-xs text-muted-foreground" title={`${node.designation} · ${node.departmentName}`}>{node.designation}</p>
        <p className="w-full truncate text-xs text-muted-foreground">{node.departmentName}</p>
        <span className="mt-2 rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-medium text-primary">{HIERARCHY_LABELS[node.hierarchyTier] ?? node.hierarchyTier}</span>
        {node.placedBy !== 'MANAGER' && node.hierarchyTier !== 'CEO' && (
          <span className="mt-1 text-[10px] text-warning" title={node.managerIgnored ? 'Their reporting manager would create a loop, so it was ignored. Fix it in Edit employee.' : 'No reporting manager is set. Placed here by level and department; set one in Edit employee.'}>
            {node.managerIgnored ? 'Manager link ignored (loop)' : 'No manager set'}
          </span>
        )}
        {kids.length > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? `Hide ${node.fullName}'s ${kids.length} reports` : `Show ${node.fullName}'s ${kids.length} reports`}
            className="absolute -bottom-3 left-1/2 z-10 flex h-6 min-w-6 -translate-x-1/2 items-center justify-center gap-0.5 rounded-full border bg-card px-1.5 text-[11px] font-medium text-muted-foreground shadow-sm hover:border-primary hover:text-primary">
            {open ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}{kids.length}
          </button>
        )}
      </div>
      {open && kids.length > 0 && <ul>{kids.map((k) => <TreeNode key={k.id} node={k} all={all} />)}</ul>}
    </li>
  );
}

/** B5 – company structure: the company, then the CEO, Directors, Department Managers, Team Leads and their teams. */
export default function OrgChartPage() {
  const { data, isLoading } = useApi<Node[]>('/directory/org-chart', { fresh: true });
  const { data: structure } = useApi<StructureDept[]>('/directory/org-structure', { fresh: true });
  const [view, setView] = useState<'tiers' | 'reporting' | 'teams'>('tiers');
  const [zoom, setZoom] = useState(1);
  const { me } = useAuth();
  const { byTier, roots, children, unplaced } = useMemo(() => {
    const list = data ?? [];
    const ids = new Set(list.map((n) => n.id));
    const order = (n: Node) => hierarchyRank(n.hierarchyTier);
    const sort = (a: Node, b: Node) => order(a) - order(b) || a.fullName.localeCompare(b.fullName);
    const children = new Map<string, Node[]>();
    for (const n of list) if (n.parentId && ids.has(n.parentId)) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
    for (const k of children.keys()) children.get(k)!.sort(sort);
    const roots = list.filter((n) => !n.parentId || !ids.has(n.parentId)).sort(sort);
    const known = new Set<string>(HIERARCHY_TIERS);
    const byTier = HIERARCHY_TIERS.map((t) => ({ tier: t, people: list.filter((n) => n.hierarchyTier === t) })).filter((g) => g.people.length);
    const other = list.filter((n) => !known.has(n.hierarchyTier));
    if (other.length) byTier.push({ tier: 'MEMBER', people: other });
    return { byTier, roots, children, unplaced: list.filter((n) => n.placedBy !== 'MANAGER' && n.hierarchyTier !== 'CEO').length };
  }, [data]);
  const boxes = useMemo(() => (data && structure ? buildStructure(data, structure) : []), [data, structure]);

  return (
    <>
      <PageHeader
        title="Organisation chart"
        description="Company structure from top to bottom."
        actions={
          <div className="flex rounded-md border p-0.5" role="group" aria-label="View">
            {(['tiers', 'reporting', 'teams'] as const).map((v) => (
              <button key={v} onClick={() => setView(v)} aria-pressed={view === v} className={cn('rounded px-3 py-1 text-sm', view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>
                {v === 'tiers' ? 'By level' : v === 'reporting' ? 'Reporting lines' : 'Departments & teams'}
              </button>
            ))}
          </div>
        }
      />
      {isLoading ? (
        <Card><LoadingRows /></Card>
      ) : !data?.length ? (
        <Card><EmptyState icon={Network} title="No one here yet" /></Card>
      ) : view === 'tiers' ? (
        <div className="space-y-6">
          {byTier.map((g, i) => (
            <section key={g.tier} aria-label={HIERARCHY_LABELS[g.tier]}>
              <div className="mb-2 flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-white">{i + 1}</span>
                <h2 className="text-sm font-semibold">{HIERARCHY_LABELS[g.tier]}</h2>
                <span className="text-xs text-muted-foreground">{g.people.length}</span>
              </div>
              <div className="flex flex-wrap gap-3">{g.people.map((n) => <Person key={n.id} n={n} />)}</div>
            </section>
          ))}
        </div>
      ) : (
        <Card className="relative overflow-hidden">
          {view === 'reporting' && unplaced > 0 && (
            <p className="absolute top-3 left-3 z-10 max-w-[60%] rounded-md bg-warning-soft px-2.5 py-1 text-xs text-warning">
              {unplaced} {unplaced === 1 ? 'person has' : 'people have'} no reporting manager set and {unplaced === 1 ? 'is' : 'are'} placed by level. Set managers in Edit employee.
            </p>
          )}
          <div className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-lg border bg-card/90 p-1 shadow-sm backdrop-blur">
            <button type="button" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(1)))} className="rounded p-1.5 hover:bg-muted" aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
            <span className="w-10 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(1)))} className="rounded p-1.5 hover:bg-muted" aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button>
            <button type="button" onClick={() => setZoom(1)} className="rounded px-2 py-1 text-xs hover:bg-muted">Reset</button>
          </div>
          <div className="overflow-auto p-8 pt-14">
            <div className="org-tree mx-auto w-max origin-top transition-transform" style={{ transform: `scale(${zoom})` }}>
              <ul>
                <li>
                  {/* The company is the root; the CEO sits directly under it and everyone else follows their reporting line. */}
                  <div className="flex w-56 items-center gap-3 rounded-xl border-2 border-primary/40 bg-primary-soft px-4 py-3 shadow-sm">
                    <CompanyLogo name={me?.tenant.name ?? 'Company'} logoFileId={me?.tenant.logoFileId} />
                    <div className="min-w-0 text-left">
                      <p className="truncate text-sm font-semibold">{me?.tenant.name}</p>
                      <p className="text-xs text-muted-foreground">{data.length} people</p>
                    </div>
                  </div>
                  {view === 'reporting' ? <ul>{roots.map((r) => <TreeNode key={r.id} node={r} all={children} />)}</ul> : <ul>{boxes.map((b) => <StructureNode key={b.key} box={b} />)}</ul>}
                </li>
              </ul>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}
