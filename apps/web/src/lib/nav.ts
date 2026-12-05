import { PERMISSIONS as P, type Module, type Permission } from '@hrms/shared';
import {
  AlarmClock,
  FileSignature,
  BadgeCheck,
  Banknote,
  Building2,
  CalendarDays,
  CalendarRange,
  Clock,
  Contact,
  CreditCard,
  FileText,
  Gift,
  HandCoins,
  HeartPulse,
  History,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  ChartLine,
  LogOut,
  Megaphone,
  MessageSquareWarning,
  Network,
  Receipt,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  UserMinus,
  Users,
  UsersRound,
  Utensils,
  Vote,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown when the user holds any of these permissions. Empty = everyone. */
  any?: Permission[];
  teamLead?: boolean;
  employeeOnly?: boolean;
  /** Only shown when the company's plan includes this module. */
  module?: Module;
  /** Medical claims: only for people the company offers them to (or who manage claims). */
  medical?: boolean;
  /** Revenue: Sales department or "View sales revenue" (checked by the server, GET /sales/access). */
  sales?: boolean;
}

/**
 * A sidebar entry. Groups with several pages show only the group in the sidebar;
 * its pages appear as tabs at the top of the page (H3 navigation structure).
 */
export interface NavGroup {
  label: string;
  /** Label (and icon) when the group's main page is hidden for this person, e.g. "Employee directory" for staff. */
  limited?: { label: string; icon: LucideIcon };
  icon: LucideIcon;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  { label: 'Dashboard', icon: LayoutDashboard, items: [{ href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard }] },
  { label: 'Approvals', icon: Inbox, items: [{ href: '/approvals', label: 'Approvals', icon: Inbox }] },
  {
    label: 'Employees',
    icon: Users,
    limited: { label: 'Employee directory', icon: Contact },
    items: [
      // Everyone: staff see a directory-based overview, HR / Team Leads see their records.
      { href: '/overview/employees', label: 'Overview', icon: LayoutGrid },
      { href: '/employees', label: 'Profiles', icon: Users, any: [P.EMPLOYEES_READ_ALL, P.EMPLOYEES_READ_TEAM] },
      { href: '/directory', label: 'Directory', icon: Contact },
      { href: '/org-chart', label: 'Org chart', icon: Network },
      { href: '/headcount', label: 'Headcount & reports', icon: TrendingUp, any: [P.HEADCOUNT_READ] },
      { href: '/departments', label: 'Departments & levels', icon: Building2, any: [P.DEPARTMENTS_MANAGE] },
      { href: '/shift-assignment', label: 'Shift assignment', icon: Clock, any: [P.EMPLOYEES_MANAGE] },
      { href: '/teams', label: 'Teams', icon: UsersRound, any: [P.TEAMS_MANAGE, P.TEAMS_MANAGE_OWN] },
      { href: '/promotions', label: 'Promotions', icon: BadgeCheck, any: [P.PROMOTIONS_MANAGE] },
      { href: '/resignations', label: 'Resignations', icon: UserMinus },
    ],
  },
  {
    label: 'Attendance & leave',
    icon: Clock,
    items: [
      { href: '/overview/leave', label: 'Overview', icon: LayoutGrid, module: 'LEAVE' },
      { href: '/attendance', label: 'Attendance', icon: Clock, module: 'ATTENDANCE' },
      { href: '/late-attendance', label: 'Late attendance', icon: AlarmClock, module: 'ATTENDANCE', any: [P.ATTENDANCE_LATE_MANAGE, P.ATTENDANCE_LATE_DEDUCTIONS, P.ATTENDANCE_READ_ALL, P.ATTENDANCE_READ_TEAM] },
      { href: '/overtime', label: 'Overtime & compensation', icon: Timer, module: 'ATTENDANCE' },
      { href: '/leave', label: 'Leave & holidays', icon: CalendarRange, module: 'LEAVE' },
      { href: '/calendar', label: 'Calendar', icon: CalendarDays },
    ],
  },
  {
    label: 'Payroll',
    icon: Banknote,
    items: [
      { href: '/payroll', label: 'Payroll', icon: Banknote, any: [P.PAYROLL_READ_ALL], module: 'PAYROLL' },
      { href: '/payslips', label: 'My salary slips', icon: Receipt, employeeOnly: true, module: 'PAYROLL' },
      { href: '/loans', label: 'Loans', icon: HandCoins, module: 'PAYROLL' },
      { href: '/medical', label: 'Medical claims', icon: HeartPulse, module: 'PAYROLL', medical: true },
      { href: '/food-allowance', label: 'Allowances', icon: Utensils, any: [P.FOOD_ALLOWANCE_MANAGE], module: 'PAYROLL' },
      { href: '/finance', label: 'Financial reports', icon: ChartLine, any: [P.FINANCE_READ], module: 'PAYROLL' },
    ],
  },
  { label: 'KPI & performance', icon: Target, items: [{ href: '/kpi', label: 'KPI & performance', icon: Target, module: 'PERFORMANCE' }] },
  { label: 'Revenue', icon: ChartLine, items: [{ href: '/overview/revenue', label: 'Revenue overview', icon: ChartLine, module: 'PERFORMANCE', sales: true }] },
  {
    label: 'Compliance',
    icon: FileText,
    items: [
      { href: '/overview/compliance', label: 'Overview', icon: LayoutGrid, module: 'COMPLIANCE' },
      { href: '/policies', label: 'Policies & documents', icon: FileText, module: 'COMPLIANCE' },
      { href: '/guidelines', label: 'Community guidelines', icon: ScrollText, module: 'COMMUNITY' },
      { href: '/complaints', label: 'Complaints', icon: MessageSquareWarning, module: 'COMPLIANCE' },
      { href: '/queries', label: 'Queries & support', icon: LifeBuoy, module: 'COMPLIANCE' },
      { href: '/surveys', label: 'Surveys', icon: Vote, module: 'COMPLIANCE' },
      { href: '/letters', label: 'HR letters', icon: FileSignature, module: 'HR_LETTERS', any: [P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE] },
    ],
  },
  {
    label: 'Community',
    icon: Sparkles,
    items: [
      { href: '/community', label: 'Feed', icon: Sparkles, module: 'COMMUNITY' },
      { href: '/announcements', label: 'Announcements', icon: Megaphone, module: 'COMMUNITY' },
      { href: '/birthdays', label: 'Birthdays', icon: Gift, module: 'COMMUNITY' },
      { href: '/community/moderation', label: 'Moderation', icon: ShieldAlert, module: 'COMMUNITY', any: [P.COMMUNITY_MODERATE, P.EMPLOYEES_MANAGE] },
    ],
  },
  {
    label: 'Access & roles',
    icon: ShieldCheck,
    items: [
      { href: '/overview/access', label: 'Overview', icon: LayoutGrid, any: [P.USERS_MANAGE_ACCESS, P.ROLES_MANAGE, P.AUDIT_READ] },
      { href: '/access/users', label: 'Users & access', icon: KeyRound, any: [P.USERS_MANAGE_ACCESS] },
      { href: '/access/roles', label: 'Roles & permissions', icon: ShieldCheck, any: [P.ROLES_MANAGE] },
      { href: '/access/audit', label: 'Audit trail', icon: History, any: [P.AUDIT_READ] },
    ],
  },
  {
    label: 'Settings',
    icon: Settings,
    items: [
      { href: '/overview/settings', label: 'Overview', icon: LayoutGrid, any: [P.TENANT_SETTINGS, P.ATTENDANCE_MANAGE, P.LEAVE_MANAGE, P.DIRECTORY_SETTINGS] },
      { href: '/settings', label: 'Settings', icon: Settings, any: [P.TENANT_SETTINGS, P.ATTENDANCE_MANAGE, P.LEAVE_MANAGE, P.DIRECTORY_SETTINGS, P.PAYROLL_PROCESS, P.FOOD_ALLOWANCE_MANAGE, P.LETTERS_TEMPLATES_MANAGE] },
      { href: '/billing', label: 'Billing & plan', icon: CreditCard, any: [P.TENANT_SETTINGS] },
    ],
  },
];

/** True when `pathname` is `href` or a page below it. */
export const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The nav item a path belongs to: the longest matching href wins (e.g. /community/guidelines → Feed). */
export function activeItem(pathname: string, items: NavItem[]): NavItem | undefined {
  return items.filter((i) => matches(pathname, i.href)).sort((a, b) => b.href.length - a.href.length)[0];
}

export const LogoutIcon = LogOut;
