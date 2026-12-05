import { HIERARCHY_LABELS } from '@hrms/shared';

interface TeamInfo {
  team: { teamName: string; leadName?: string | null } | null;
  ledTeams?: { teamName: string }[];
}

/** Team shown on profiles: the team they belong to, or the team(s) they lead. */
export function teamLabel(emp: TeamInfo): string {
  if (emp.team) return emp.team.teamName;
  if (emp.ledTeams?.length) return emp.ledTeams.map((t) => t.teamName).join(', ');
  return 'Not in a team';
}

export function teamLeadLabel(emp: TeamInfo): string {
  if (emp.team) return emp.team.leadName ?? '—';
  if (emp.ledTeams?.length) return 'Leads this team';
  return '—';
}

/** Pay level and position in the org chart, e.g. "L3 – Senior Developer · Team Lead". */
export function orgLevelLabel(emp: { levelCode: string; levelTitle: string; hierarchyTier: string }): string {
  const tier = HIERARCHY_LABELS[emp.hierarchyTier as keyof typeof HIERARCHY_LABELS];
  return [`${emp.levelCode} – ${emp.levelTitle}`, tier].filter(Boolean).join(' · ');
}
