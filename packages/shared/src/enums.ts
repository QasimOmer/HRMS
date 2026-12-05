export const EMPLOYMENT_STATUSES = ['ACTIVE', 'INACTIVE', 'RESIGNED', 'TERMINATED'] as const;
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

/** Organisational hierarchy tiers for the directory org chart (B5). */
/** Ordered top → bottom: the company (root) → CEO → Directors → Management → Department Managers → Team Leads → members. */
export const HIERARCHY_TIERS = ['CEO', 'DIRECTOR', 'MANAGEMENT', 'DEPARTMENT_HEAD', 'TEAM_LEAD', 'MEMBER'] as const;
export type HierarchyTier = (typeof HIERARCHY_TIERS)[number];
export const HIERARCHY_LABELS: Record<HierarchyTier, string> = {
  CEO: 'CEO',
  DIRECTOR: 'Director',
  MANAGEMENT: 'Management',
  DEPARTMENT_HEAD: 'Department Manager',
  TEAM_LEAD: 'Team Lead',
  MEMBER: 'Team Member',
};

/** 0 = top (CEO). Unknown values sort last. */
export function hierarchyRank(tier: string | null | undefined): number {
  const i = HIERARCHY_TIERS.indexOf(tier as HierarchyTier);
  return i < 0 ? HIERARCHY_TIERS.length : i;
}

export interface OrgChartPerson {
  id: string;
  hierarchyTier: string;
  reportingManagerId: string | null;
  departmentId?: string | null;
}

export interface OrgChartPlacement {
  /** Who this person is drawn under; null = directly under the company. */
  parentId: string | null;
  /**
   * How the parent was chosen: MANAGER = their reporting manager; otherwise inferred because no (valid) manager is set:
   * CEO (Directors without a manager go under the CEO), DEPARTMENT (their department's manager), TIER (the nearest higher tier),
   * NONE (placed under the company). `cycle` marks a manager link ignored because it loops back.
   */
  via: 'MANAGER' | 'CEO' | 'DEPARTMENT' | 'TIER' | 'NONE';
  cycle?: boolean;
}

/**
 * Builds the reporting tree (B5): company → CEO → Directors → … using each person's reporting manager.
 * - The CEO always sits directly under the company.
 * - Self-reports, managers outside the list and circular chains are ignored, so the tree is always finite.
 * - People without a usable manager are placed under the right higher-level person so the chart stays one tree:
 *   Directors under the CEO; others under their team lead, their department's manager, or the nearest higher tier
 *   in their department, and finally the CEO. With no CEO at all they hang under the company.
 */
export function buildOrgChart<T extends OrgChartPerson>(
  people: T[],
  opts: { departmentHeads?: Record<string, string | null | undefined>; teamLeads?: Record<string, string | null | undefined> } = {},
): Map<string, OrgChartPlacement> {
  const byId = new Map(people.map((p) => [p.id, p]));
  const rankOf = (id: string) => hierarchyRank(byId.get(id)?.hierarchyTier);
  const placement = new Map<string, OrgChartPlacement>();
  const cycleBroken = new Set<string>();

  // 1) Explicit manager links. The CEO is always at the top; self-reports and unknown managers are dropped.
  const parent = new Map<string, string | null>();
  for (const p of people) {
    const m = p.reportingManagerId;
    parent.set(p.id, p.hierarchyTier !== 'CEO' && m && m !== p.id && byId.has(m) ? m : null);
  }
  // 2) Break every loop at its highest-ranked member (who should be on top), keeping the rest of the chain.
  for (const p of people) {
    const path: string[] = [];
    const index = new Map<string, number>();
    let cur: string | null = p.id;
    while (cur && !index.has(cur)) {
      index.set(cur, path.length);
      path.push(cur);
      cur = parent.get(cur) ?? null;
    }
    if (!cur) continue;
    const ring = path.slice(index.get(cur));
    const top = ring.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
    parent.set(top, null);
    cycleBroken.add(top);
  }

  const isAncestorOf = (candidate: string, child: string) => {
    let cur: string | null = candidate;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === child) return true;
      seen.add(cur);
      cur = parent.get(cur) ?? null;
    }
    return false;
  };
  const ceo = people.filter((p) => p.hierarchyTier === 'CEO').sort((a, b) => a.id.localeCompare(b.id))[0];
  const usable = (candidate: string | null | undefined, child: T): candidate is string =>
    !!candidate && candidate !== child.id && byId.has(candidate) && rankOf(candidate) < hierarchyRank(child.hierarchyTier) && !isAncestorOf(candidate, child.id);

  // 3) Infer a parent for everyone left without one, top-down so higher people are placed first.
  const ordered = [...people].sort((a, b) => hierarchyRank(a.hierarchyTier) - hierarchyRank(b.hierarchyTier) || a.id.localeCompare(b.id));
  for (const p of ordered) {
    const explicit = parent.get(p.id);
    const cycle = cycleBroken.has(p.id) ? { cycle: true } : {};
    if (explicit) {
      placement.set(p.id, { parentId: explicit, via: 'MANAGER', ...cycle });
      continue;
    }
    let chosen: { id: string; via: OrgChartPlacement['via'] } | null = null;
    if (p.hierarchyTier !== 'CEO') {
      const rank = hierarchyRank(p.hierarchyTier);
      const lead = opts.teamLeads?.[p.id];
      const head = p.departmentId ? opts.departmentHeads?.[p.departmentId] : null;
      if (rank <= hierarchyRank('DIRECTOR') && ceo && usable(ceo.id, p)) chosen = { id: ceo.id, via: 'CEO' };
      else if (usable(lead, p)) chosen = { id: lead, via: 'TIER' };
      else if (usable(head, p)) chosen = { id: head, via: 'DEPARTMENT' };
      else {
        for (let r = rank - 1; r > 0 && !chosen; r--) {
          const pick = people.find((x) => x.hierarchyTier === HIERARCHY_TIERS[r] && !!p.departmentId && x.departmentId === p.departmentId && usable(x.id, p));
          if (pick) chosen = { id: pick.id, via: 'TIER' };
        }
        if (!chosen && ceo && usable(ceo.id, p)) chosen = { id: ceo.id, via: 'CEO' };
      }
    }
    if (chosen) parent.set(p.id, chosen.id);
    placement.set(p.id, { parentId: chosen?.id ?? null, via: chosen?.via ?? 'NONE', ...cycle });
  }
  return placement;
}

/** B2 onboarding documents (uploaded once by the employee) and B3 HR-issued documents. */
export const ONBOARDING_DOC_CATEGORIES = ['CNIC_FRONT', 'CNIC_BACK', 'PHOTO', 'EDUCATION', 'OTHER_ONBOARDING'] as const;
export const EMPLOYMENT_DOC_CATEGORIES = [
  'OFFER_LETTER',
  'APPOINTMENT_LETTER',
  'RESIGNATION_LETTER',
  'TERMINATION_LETTER',
  'OTHER_EMPLOYMENT',
] as const;
export const DOC_CATEGORIES = [...ONBOARDING_DOC_CATEGORIES, ...EMPLOYMENT_DOC_CATEGORIES] as const;
export type DocCategory = (typeof DOC_CATEGORIES)[number];
export const DOC_CATEGORY_LABELS: Record<DocCategory, string> = {
  CNIC_FRONT: 'CNIC (front)',
  CNIC_BACK: 'CNIC (back)',
  PHOTO: 'Photograph',
  EDUCATION: 'Education certificate',
  OTHER_ONBOARDING: 'Other document',
  OFFER_LETTER: 'Offer letter',
  APPOINTMENT_LETTER: 'Appointment letter',
  RESIGNATION_LETTER: 'Resignation letter',
  TERMINATION_LETTER: 'Termination letter',
  OTHER_EMPLOYMENT: 'Other employment document',
};
/** Documents an employee must upload before onboarding is complete. */
export const REQUIRED_ONBOARDING_DOCS: DocCategory[] = ['CNIC_FRONT', 'CNIC_BACK', 'PHOTO'];

/** C5 calendar colours. */
export const ATTENDANCE_STATUSES = [
  'PRESENT',
  'LATE',
  'ABSENT',
  'ON_LEAVE',
  'HALF_DAY',
  'HOLIDAY',
  'WEEKEND',
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
export const ATTENDANCE_COLORS: Record<AttendanceStatus, string> = {
  PRESENT: '#16a34a', // green: satisfactory
  LATE: '#eab308', // yellow: late / irregular
  ABSENT: '#dc2626', // red
  ON_LEAVE: '#1e3a8a', // navy blue
  HALF_DAY: '#1e3a8a',
  HOLIDAY: '#7c3aed',
  WEEKEND: '#94a3b8',
};

export const PUNCH_TYPES = ['IN', 'OUT', 'BREAK_START', 'BREAK_END'] as const;
export type PunchType = (typeof PUNCH_TYPES)[number];

export const COMPENSATION_TYPES = ['PAID', 'HALF_DAY', 'REDUCED_HOURS'] as const;
export type CompensationType = (typeof COMPENSATION_TYPES)[number];

export const POLICY_CATEGORIES = [
  'COMPANY',
  'HR',
  'LEAVE',
  'ATTENDANCE',
  'LATE_ARRIVAL',
  'STIPEND',
  'OTHER',
] as const;
export type PolicyCategory = (typeof POLICY_CATEGORIES)[number];
export const POLICY_CATEGORY_LABELS: Record<PolicyCategory, string> = {
  COMPANY: 'Company policies & procedures',
  HR: 'HR policies',
  LEAVE: 'Leave policy',
  ATTENDANCE: 'Attendance policy',
  LATE_ARRIVAL: 'Late arrival policy',
  STIPEND: 'Stipend policy',
  OTHER: 'Other company guidelines',
};

export const COMPLAINT_CATEGORIES = ['HARASSMENT', 'DISCRIMINATION', 'MISCONDUCT', 'SAFETY', 'FRAUD', 'OTHER'] as const;
export const COMPLAINT_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export const QUERY_STATUSES = ['PENDING', 'IN_PROGRESS', 'RESOLVED'] as const;
export type QueryStatus = (typeof QUERY_STATUSES)[number];
export const QUERY_CATEGORIES = ['GENERAL', 'PAYROLL', 'ATTENDANCE', 'LEAVE', 'IT', 'OTHER'] as const;

export const SURVEY_QUESTION_TYPES = ['TEXT', 'RATING', 'SINGLE_CHOICE', 'MULTI_CHOICE'] as const;
export const SURVEY_KINDS = ['PERFORMANCE', 'TEAM', 'DEPARTMENT', 'GENERAL'] as const;
export const SURVEY_AUDIENCES = ['ALL', 'DEPARTMENT', 'TEAM'] as const;
export const SURVEY_STATUSES = ['DRAFT', 'OPEN', 'CLOSED'] as const;

export const PAYROLL_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PAID'] as const;
export type PayrollStatus = (typeof PAYROLL_STATUSES)[number];

export const POST_TYPES = ['POST', 'ANNOUNCEMENT', 'BIRTHDAY'] as const;
export const COMMUNITY_POSTING_MODES = ['EVERYONE', 'GRANTED_ONLY', 'STAFF_ONLY'] as const;
export type CommunityPostingMode = (typeof COMMUNITY_POSTING_MODES)[number];

export const INCENTIVE_TYPES = ['FIXED', 'PERCENT_OF_EXCESS'] as const;
