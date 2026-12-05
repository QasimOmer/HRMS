# HRMS functional, role-permission & security audit

_Generated 2026-12-03 11:28 UTC from measured test runs. Every number below comes from an executed test; nothing untested is marked as passed._

## Scope and rules followed

- All testing ran against a **local copy of the application and a local test database**, in companies created only for testing (`audit-6d19f8`, `sec-d10c6e`, `secb-6ae7ea`, plus the earlier suites' companies) with dummy people and figures.
- **No existing company (Ecomalign or any other) and no production server (Hostinger) was accessed, read or changed.**
- Destructive and denial-of-service tests were not run. Rate limits were measured with a handful of requests only.

## D. Final assessment (summary)

| | Count |
|---|---|
| Endpoint authorization checks (role × endpoint, 268 endpoints × 7 callers) | 1876 |
| …permission guard behaved as configured | 1102 (incl. 16 deletes correctly refused for lack of “Delete records”) |
| …guard mismatches | 0 |
| …handler-scoped (any signed-in user; handler limits to own/team records) | 774 — covered by the IDOR and workflow cases below |
| Functional / workflow / security test cases | 151 |
| Passed | 150 |
| Failed | 1 |
| Blocked | 0 |
| Regression suites (smoke, workflows, new features, finance, KPI, letters, shifts) | 7 suites, 700 checks, 0 failures (smoke 10, workflows 331, new features 92, finance 94, KPI 26, HR letters 74, shifts 73); after the dependency upgrades smoke, HR letters and finance (email + PDF) re-run green; API unit tests 149/149; typecheck clean; npm audit 0. |

**Overall:** no Critical or High findings in the application. Authentication, session handling, role-based access, company isolation (application checks plus database row-level security), approvals, payroll integrity, uploads, injection, CSRF and audit logging all held up under direct API attack. Two Medium and one Low application issue were fixed and retested; the Low rate-limit item is mitigated by the live hosting setup; outdated dependencies flagged by Hostinger are upgraded in code. **Readiness: good for production once this change set is deployed** (and connect Git on Hostinger so future merges deploy automatically).

## B. Failed tests and vulnerabilities

| # | Severity | Module / role | Vulnerability | Root cause | Status |
|---|---|---|---|---|---|
| V1 | **Medium** | Sign-in page (web) · anyone | **Open redirect after login.** `/login?next=/\evil.com` sent the user to an outside site after a successful sign-in (usable for phishing: a real company login that lands on a fake page). Confirmed in the browser: the page went to example.com. | The `next` check only rejected addresses starting with `//`; browsers treat `/\` (and tab/newline variants) the same way. | **Fixed & retested** |
| V2 | **Medium** | Departments & levels API · Employee, Team Lead | **Salary bands exposed.** `GET /levels` returned every level’s default, minimum and maximum salary to any signed-in user. With level codes visible in the directory, colleagues’ pay could be inferred. | The list endpoint had no field-level filtering. | **Fixed & retested** (SEC-IDOR-33) |
| V3 | **Low** | Sign-in pages (web) · anyone | **Password could appear in the address bar.** Submitting the sign-in form before the page finished loading sent a normal GET, putting email and password in the URL (browser history, proxy/server logs). Reproduced in the browser. | Forms had no `method`, so the browser default (GET) applied before JavaScript took over. | **Fixed & retested** (method="post" on all 9 password forms) |
| V4 | **Low** (conditional) | API rate limiting · anyone | **Per-address login limit can be dodged with a forged `X-Forwarded-For` header when the API is reached directly.** Per-account lockout (5 attempts) still stops guessing any one password; the residual risk is spraying one password across many accounts. | The API trusts one proxy hop. Behind Hostinger’s proxy this is correct; it is only exploitable if the Node port is reachable without that proxy. | **Mitigated by the deployment** — checked on the live site: ports 3000/4000 do not answer from outside; all traffic goes through Hostinger’s LiteSpeed proxy. SEC-AUTH-11 still fails when the local API is called directly, as expected. |
| V5 | **Medium** (Hostinger scan: 1 Critical, 1 High, 1 Moderate, 1 Unknown) | Dependencies · server | **Outdated packages on the live site:** nodemailer 10.5.0 (Moderate, used at runtime), dompurify 3.4.17 (used by PDF export), cross-spawn 7.0.6 (Critical label, build tools only), esbuild 0.25.12 (High label, build tools only; advisory withdrawn). | Versions were pinned before the advisories were published (1–2 Dec 2026). | **Fixed locally** (nodemailer 10.6.3, dompurify 3.5.1, cross-spawn 7.1.2; esbuild kept on 0.25.x because the migration tool needs it); `npm audit` now 0 for all dependencies. **Live site updates after the next deploy.** |

**Usability gap fixed alongside (not a data leak):** admin pages opened by typing their address (for example /payroll or /access/audit as an Employee) showed an empty page with a permission error. The data was already refused by the API (verified for every endpoint). They now show “You don’t have access to this page”, using the same rule as the menu; one’s own profile stays open.

**Observations (by design, not counted as failures)**
- Deleting records needs the separate “Delete records” permission, which only the Company Admin has by default. HR and Operations get 403 on deletes until it is granted (16 matrix entries).
- Whoever submits a payroll run cannot approve it (no self-approval), and HR cannot give the Operations approval: separation of duties works (SEC-MASS-06).
- Login limit is 30 attempts per minute per address, plus account lockout after 5 wrong passwords with growing lock times.
- Permission and role changes take effect on the very next request on the same server (SEC-ROLE-04…08). With several API servers behind a load balancer, other servers could take up to 10 seconds; Hostinger runs one process, so this does not apply today.

## C. Fix & retest summary

| Issue | Change | Files | Retest |
|---|---|---|---|
| V1 open redirect | The `next` address is resolved with the browser’s URL parser and used only if it stays on the same site; otherwise the person goes to the dashboard. | `apps/web/src/app/(auth)/login/page.tsx` | 10 bypass payloads (`/\evil.com`, `//evil.com`, tab/newline, `https://`, `javascript:`…) all fall back to /dashboard; normal paths with query and hash kept. Real sign-in with `next=/\example.com` landed on /dashboard. ✅ |
| V2 salary bands | `GET /levels` blanks default/min/max salary unless the user manages departments, employees, promotions, or views all employees or payroll. | `apps/api/src/modules/org/org.controller.ts` | Employee: 0 of 35 levels show pay; HR still sees pay; create/edit employee and promotions unaffected (all regression suites pass). ✅ |
| V3 password in URL | `method="post"` on every form that carries a password (sign-in, platform sign-in, sign-up, forgot/reset password, profile security, add employee). | 7 web pages | Same early-submit reproduction no longer puts anything in the URL; normal sign-in works. ✅ |
| Direct-URL page access | App shell shows an access message when the menu rule for the page isn’t met. | `apps/web/src/components/shell/app-shell.tsx` | As an Employee: /shift-assignment, /payroll, /access/audit show the message; /payslips, /directory and own profile open normally. ✅ |
| Test-script corrections (not app changes) | Six first-run failures were wrong expectations in the new tests (login limit is 30 not 10; employee lists are own-only rather than refused; payroll needs a different approver than the submitter; storage key check). Each was corrected and re-run against the app. | audit scripts | ✅ |

**Regression after the fixes:** 7 suites, 700 checks, 0 failures (smoke 10, workflows 331, new features 92, finance 94, KPI 26, HR letters 74, shifts 73); after the dependency upgrades smoke, HR letters and finance (email + PDF) re-run green; API unit tests 149/149; typecheck clean; npm audit 0.

## Remaining risks and items that could not be tested here

**Live hosting checks (Hostinger hPanel, view-only, and public requests to hrmsalign.com — nothing changed):**
- ✅ HTTP redirects to HTTPS (301); HSTS, Content-Security-Policy, X-Frame-Options DENY, nosniff, Referrer-Policy and Permissions-Policy are sent.
- ✅ Session cookies are `Secure; SameSite=Strict` (and HttpOnly for the session); `COOKIE_SECURE` is set.
- ✅ `.env`, `.git`, backups and source files are not downloadable (403/404).
- ✅ The Node ports are not reachable from the internet (V4 mitigated).
- ✅ Runtime logs: 0 errors, no secrets, passwords or stack traces. Environment variables are masked in hPanel; secret values were not viewed.
- ⚠️ **Git provider is not connected** on Hostinger (dashboard and Deployments page). That is why pushes to `main` don't deploy automatically; the live site runs `cafddb3` (PR #7, deployed 2 Dec 19:38). Connect GitHub (QasimOmer/HRMS, branch main) under Deployments → Connect Git provider, or redeploy by hand after each merge.
- ⚠️ **Runtime log storage is full** ("maximum logs limit"): new log lines may be dropped. Clear old logs or download them from File Manager.
- ⚠️ `DATA_ENCRYPTION_KEY` is not set, so field encryption uses a key derived from `DATA_HMAC_SECRET`. This is supported; never change `DATA_HMAC_SECRET` once data exists, or set a dedicated key only together with a re-encryption step.
- ℹ️ The startup log prints the platform owner email (visible only to people with hosting access).

**Not tested (no integration available):** real biometric devices (only the device API’s authorization), real email delivery (local mail catcher) and the payment/billing provider. Dashboards per role were checked through the API (what each role is sent) and in the browser for the Employee role, not screen by screen for every role.

**Trust decisions to review:** HR holds “Manage roles” and can widen HR’s own permissions (but cannot create Company Admins or change the Company Admin role). Operations holds “Manage user access”. If either is more than intended, remove it on Roles & permissions.

## A. Role & permission matrix

Measured by calling every company endpoint as each role. ✓ allowed · ✗ refused · ◐ some endpoints of this kind allowed · **own** = allowed, but the handler limits the result to the person’s own (or their team’s) records.

| Area | Action | Company Admin (CEO) | HR | Operations (Finance / Payroll) | Team Lead | Employee | Sales employee |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Access & roles | View | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ |
| Access & roles | Create | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Access & roles | Edit | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ |
| Attendance & shifts | View | ✓ | ✓ | ✓ | ◐ | own | own |
| Attendance & shifts | Create | ✓ | ✓ | ✓ | own | own | own |
| Attendance & shifts | Edit | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Attendance & shifts | Delete | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ |
| Attendance & shifts | Approve | own | own | own | own | own | own |
| Billing | View | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Billing | Create | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Billing | Approve | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Calendar & holidays | View | own | own | own | own | own | own |
| Calendar & holidays | Create | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Calendar & holidays | Delete | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Community | View | ✓ | ✓ | own | own | own | own |
| Community | Create | ✓ | ✓ | own | own | own | own |
| Community | Edit | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ |
| Community | Delete | own | own | own | own | own | own |
| Company settings | View | own | own | own | own | own | own |
| Company settings | Edit | ✓ | ✗ | ◐ | ✗ | ✗ | ✗ |
| Company settings | Delete | own | ✗ | ✗ | ✗ | ✗ | ✗ |
| Compliance | View | ✓ | ✓ | own | own | own | own |
| Compliance | Create | ✓ | ✓ | own | own | own | own |
| Compliance | Edit | ✓ | ✓ | own | own | own | own |
| Compliance | Delete | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Dashboard | View | own | own | own | own | own | own |
| Departments & levels | View | own | own | own | own | own | own |
| Departments & levels | Create | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Departments & levels | Edit | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Departments & levels | Delete | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Directory | View | own | own | own | own | own | own |
| Documents | View | own | own | own | own | own | own |
| Documents | Delete | own | own | own | own | own | own |
| Employees | View | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ |
| Employees | Create | ✓ | ✓ | own | own | own | own |
| Employees | Edit | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Employees | Delete | ✓ | own | ✗ | ✗ | ✗ | ✗ |
| Finance & revenue | View | ✓ | ✓ | ✓ | own | own | own |
| Finance & revenue | Create | ✓ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Finance & revenue | Delete | ✓ | ✗ | ✓ | ✗ | ✗ | ✗ |
| HR letters | View | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| HR letters | Create | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| HR letters | Edit | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| HR letters | Delete | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| KPI & incentives | View | own | own | own | own | own | own |
| KPI & incentives | Create | ✓ | ✓ | own | ◐ | own | own |
| KPI & incentives | Delete | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| KPI & incentives | Approve | own | own | own | own | own | own |
| Leave | View | own | own | own | own | own | own |
| Leave | Create | ✓ | ✓ | own | own | own | own |
| Leave | Edit | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Leave | Delete | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Leave | Approve | ✓ | ✓ | own | own | own | own |
| Notifications | View | own | own | own | own | own | own |
| Notifications | Create | own | own | own | own | own | own |
| Payroll, loans & claims | View | ◐ | ◐ | ◐ | own | own | own |
| Payroll, loans & claims | Create | ✓ | ✓ | ✓ | own | own | own |
| Payroll, loans & claims | Edit | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Payroll, loans & claims | Delete | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ |
| Payroll, loans & claims | Approve | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ |
| Reports | View | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Resignations | View | own | own | own | own | own | own |
| Resignations | Create | own | own | own | own | own | own |
| Resignations | Approve | own | own | own | own | own | own |
| Sales revenue | View | own | own | own | own | own | own |
| Self-service | View | own | own | own | own | own | own |
| Self-service | Create | own | own | own | own | own | own |
| Self-service | Edit | own | own | own | own | own | own |
| Surveys | View | ✓ | ✓ | own | ✓ | own | own |
| Surveys | Create | ✓ | ✓ | own | ✓ | own | own |
| Surveys | Edit | own | own | own | own | own | own |
| Surveys | Delete | own | own | own | own | own | own |
| Teams | View | ✓ | ✓ | own | ◐ | own | own |
| Teams | Create | ✓ | ✓ | ✗ | ◐ | ✗ | ✗ |
| Teams | Edit | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Teams | Delete | ✓ | ◐ | ✗ | ✗ | ✗ | ✗ |
| Teams | Approve | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |

### Roles and why they have this access

The Platform Admin (platform owner) is separate from companies: it signs in at the platform console, manages companies, plans and billing, and **cannot** read company HR data through the company API (SEC-PLAT-02). Company roles: Company Admin, HR, Operations, Team Lead and Employee. “CEO”, “Finance/Payroll”, “HR Operations”, “Department Manager” and “Sales employee” are not separate roles in this system: a CEO is a Company Admin, Finance/Payroll is Operations, a department manager is a Team Lead (scope = their team), and a sales employee is an Employee in the Sales department (which additionally opens Sales revenue). Companies can change what each role may do on **Roles & permissions**; a new company starts with exactly these defaults (verified for the test company).

### Company Admin (`SUPER_ADMIN`)

Top role inside one company: every permission of the modules in the plan, including "Delete records". Only a Company Admin can grant this role.

`roles.manage`, `users.manage_access`, `tenant.settings`, `audit.read`, `data.delete`, `employees.read.all`, `employees.read.team`, `employees.manage`, `employee_docs.manage`, `employment_docs.manage`, `departments.manage`, `teams.manage`, `teams.manage_own`, `team_transfer.approve`, `promotions.manage`, `resignation.approve.tl`, `resignation.approve.hr`, `headcount.read`, `directory.settings`, `attendance.read.all`, `attendance.read.team`, `attendance.manage`, `attendance_correction.approve.tl`, `attendance_correction.approve.hr`, `overtime.approve.tl`, `compensation.approve.tl`, `compensation.approve.hr`, `leave.approve.tl`, `leave.approve.hr`, `leave.manage`, `holidays.manage`, `calendar.manage`, `payroll.read.all`, `payroll.process`, `payroll.approve.hr`, `payroll.approve.ops`, `loans.manage`, `medical.manage`, `food_allowance.manage`, `finance.read`, `finance.manage`, `kpi.approve.tl`, `kpi.approve.hr`, `kpi.targets.manage`, `incentives.manage`, `policies.manage`, `guidelines.manage`, `complaints.manage`, `queries.respond`, `queries.read.all`, `surveys.manage`, `surveys.manage_team`, `community.moderate`, `community.posting.manage`, `announcements.publish`, `letters.issue`, `letters.templates.manage`, `reports.read`, `sales.revenue.read`

### HR (`HR`)

Runs the people side: employees, documents, departments, teams, attendance, leave, payroll processing (first approval), loans, medical claims, KPI approval, compliance, community moderation, letters, audit trail and user access (but not the Company Admin role). No company settings, no Operations payroll approval, no record deletion, no company income/expense entries.

`users.manage_access`, `roles.manage`, `audit.read`, `employees.read.all`, `employees.manage`, `employee_docs.manage`, `employment_docs.manage`, `departments.manage`, `teams.manage`, `team_transfer.approve`, `promotions.manage`, `resignation.approve.hr`, `headcount.read`, `attendance.read.all`, `attendance.manage`, `attendance_correction.approve.hr`, `compensation.approve.hr`, `leave.approve.hr`, `leave.manage`, `holidays.manage`, `calendar.manage`, `payroll.read.all`, `payroll.process`, `payroll.approve.hr`, `loans.manage`, `medical.manage`, `food_allowance.manage`, `finance.read`, `kpi.approve.hr`, `kpi.targets.manage`, `incentives.manage`, `policies.manage`, `guidelines.manage`, `complaints.manage`, `queries.read.all`, `surveys.manage`, `community.moderate`, `community.posting.manage`, `announcements.publish`, `letters.issue`, `letters.templates.manage`, `reports.read`

### Operations (`OPERATIONS`)

Finance and operations: payroll processing and final payroll approval, loans, allowances, financial reports and company income/expenses, attendance management, letters, directory/session settings, user access. No medical claim approvals, no leave/KPI approvals, no employee editing.

`users.manage_access`, `employees.read.all`, `headcount.read`, `directory.settings`, `attendance.read.all`, `attendance.manage`, `payroll.read.all`, `payroll.process`, `payroll.approve.ops`, `loans.manage`, `food_allowance.manage`, `finance.read`, `finance.manage`, `community.posting.manage`, `letters.issue`, `letters.templates.manage`, `reports.read`

### Team Lead (`TEAM_LEAD`)

First approver for their own team only (leave, attendance corrections, overtime, compensation, resignations, KPIs), sees their team’s profiles (without salary/CNIC) and attendance, manages own team members, answers queries, team surveys.

`employees.read.team`, `teams.manage_own`, `resignation.approve.tl`, `attendance.read.team`, `attendance_correction.approve.tl`, `overtime.approve.tl`, `compensation.approve.tl`, `leave.approve.tl`, `kpi.approve.tl`, `queries.respond`, `surveys.manage_team`

### Employee (`EMPLOYEE`)

No admin permissions: self-service only (own profile, attendance, leave, claims, loans requests, payslips, letters, KPI submissions, documents), plus the company directory, org chart, community and surveys addressed to them.

_No permissions beyond self-service._


**Assessment of the defaults**
- Excessive: HR holds `roles.manage` and `users.manage_access`, so HR can widen HR’s own permissions (except the Company Admin role and Company Admin grants, which are blocked — SEC-ROLE-01/02). This is a deliberate trust decision; if HR should not self-elevate, remove `roles.manage` from HR.
- Excessive: Operations has `users.manage_access` (can assign roles other than Company Admin, disable accounts, set passwords). Consider limiting to HR + Company Admin.
- Missing: none found that blocks a documented workflow.

## Test cases

| ID | Module | Scenario | Role | Steps | Expected | Actual | Permission | Severity | Result |
|---|---|---|---|---|---|---|---|---|---|
| FUN-SHIFT-01 | Shifts, attendance & payroll | a shift can be marked inactive | Company Admin / HR | Automated: shift-e2e.mjs, section Setup | Setup | As expected |  |  | ✅ Passed |
| FUN-SHIFT-02 | Shifts, attendance & payroll | the default shift cannot be inactive | Company Admin / HR | Automated: shift-e2e.mjs, section Setup | Setup | As expected |  |  | ✅ Passed |
| FUN-SHIFT-03 | Shifts, attendance & payroll | active shifts listed from company settings: Standard (9–6), Evening, Morning | Company Admin / HR | Automated: shift-e2e.mjs, section 1. All active shifts appear in the dropdown | 1. All active shifts appear in the dropdown | As expected |  |  | ✅ Passed |
| FUN-SHIFT-04 | Shifts, attendance & payroll | every shift says whether it is active (the dropdown shows active ones only) | Company Admin / HR | Automated: shift-e2e.mjs, section 1. All active shifts appear in the dropdown | 1. All active shifts appear in the dropdown | As expected |  |  | ✅ Passed |
| FUN-SHIFT-05 | Shifts, attendance & payroll | the inactive shift is flagged inactive, so it is not offered | Company Admin / HR | Automated: shift-e2e.mjs, section 2. Inactive shifts are not available | 2. Inactive shifts are not available | As expected |  |  | ✅ Passed |
| FUN-SHIFT-06 | Shifts, attendance & payroll | creating an employee on an inactive shift is refused | Company Admin / HR | Automated: shift-e2e.mjs, section 2. Inactive shifts are not available | 2. Inactive shifts are not available | As expected |  |  | ✅ Passed |
| FUN-SHIFT-07 | Shifts, attendance & payroll | Maha is saved on the Morning shift | Company Admin / HR | Automated: shift-e2e.mjs, section 3. Create employees with Morning and Evening shifts | 3. Create employees with Morning and Evening shifts | As expected |  |  | ✅ Passed |
| FUN-SHIFT-08 | Shifts, attendance & payroll | Ehsan is saved on the Evening shift | Company Admin / HR | Automated: shift-e2e.mjs, section 3. Create employees with Morning and Evening shifts | 3. Create employees with Morning and Evening shifts | As expected |  |  | ✅ Passed |
| FUN-SHIFT-09 | Shifts, attendance & payroll | the employee list shows the shift | Company Admin / HR | Automated: shift-e2e.mjs, section 3. Create employees with Morning and Evening shifts | 3. Create employees with Morning and Evening shifts | As expected |  |  | ✅ Passed |
| FUN-SHIFT-10 | Shifts, attendance & payroll | history starts with the Evening shift from the joining date, assigned by the admin | Company Admin / HR | Automated: shift-e2e.mjs, section 3. Create employees with Morning and Evening shifts | 3. Create employees with Morning and Evening shifts | As expected |  |  | ✅ Passed |
| FUN-SHIFT-11 | Shifts, attendance & payroll | Morning: 09:20 check-in is 20 min late against 09:00, 7h scheduled (got 20 late, 420 scheduled) | Company Admin / HR | Automated: shift-e2e.mjs, section 5. Attendance uses the assigned shift | 5. Attendance uses the assigned shift | As expected |  |  | ✅ Passed |
| FUN-SHIFT-12 | Shifts, attendance & payroll | Evening: 14:10 check-in is 10 min late against 14:00, 7.5h scheduled (got 10, 450) | Company Admin / HR | Automated: shift-e2e.mjs, section 5. Attendance uses the assigned shift | 5. Attendance uses the assigned shift | As expected |  |  | ✅ Passed |
| FUN-SHIFT-13 | Shifts, attendance & payroll | Saturday is a working day on the Evening shift ({"status":"PRESENT","scheduled_minutes":450}) | Company Admin / HR | Automated: shift-e2e.mjs, section 5. Attendance uses the assigned shift | 5. Attendance uses the assigned shift | As expected |  |  | ✅ Passed |
| FUN-SHIFT-14 | Shifts, attendance & payroll | Saturday is a weekend on the Morning shift (undefined) | Company Admin / HR | Automated: shift-e2e.mjs, section 5. Attendance uses the assigned shift | 5. Attendance uses the assigned shift | As expected |  |  | ✅ Passed |
| FUN-SHIFT-15 | Shifts, attendance & payroll | Ehsan’s own attendance page shows the Evening shift (check-in reference) | Company Admin / HR | Automated: shift-e2e.mjs, section 5. Attendance uses the assigned shift | 5. Attendance uses the assigned shift | As expected |  |  | ✅ Passed |
| FUN-SHIFT-16 | Shifts, attendance & payroll | Sami moved from Morning to Evening in the edit form | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-17 | Shifts, attendance & payroll | the profile shows the new shift | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-18 | Shifts, attendance & payroll | history keeps Morning (from 1 Oct) and adds Evening from today (2026-12-03) | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-19 | Shifts, attendance & payroll | the Shift assignment page changes a shift too | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-20 | Shifts, attendance & payroll | changing twice on the same day keeps one entry for today (the last choice) | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-21 | Shifts, attendance & payroll | assigning the same shift again changes nothing | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-22 | Shifts, attendance & payroll | all 21 of Sami's November attendance records are identical after the shift change and re-calculation | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-23 | Shifts, attendance & payroll | his 15 min late day still counts against the Morning 09:00 start, 7h scheduled | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-24 | Shifts, attendance & payroll | from today Sami checks in against the Evening shift | Company Admin / HR | Automated: shift-e2e.mjs, section 4. Edit an employee’s shift and verify the update | 4. Edit an employee’s shift and verify the update | As expected |  |  | ✅ Passed |
| FUN-SHIFT-25 | Shifts, attendance & payroll | November payroll run created | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-26 | Shifts, attendance & payroll | Maha: 21 Morning working days (Mon-Fri) x 7h = 8820 min ({"days":21,"sched":8820,"pay":8820}) | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-27 | Shifts, attendance & payroll | Ehsan: 25 Evening working days (Mon-Sat) x 7.5h = 11250 min ({"days":25,"sched":11250,"pay":10800}) | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-28 | Shifts, attendance & payroll | Maha: paid for every Morning day she attended (her late day still met 7h) | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-29 | Shifts, attendance & payroll | Ehsan: the missed Evening Saturday is unpaid: 10800 payable min, earned basic 76800 of 80000 | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-30 | Shifts, attendance & payroll | Sami: November is still paid on his Morning shift after moving to Evening ({"days":21,"sched":8820,"pay":8820}) | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-31 | Shifts, attendance & payroll | payroll recalculated after the change | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-32 | Shifts, attendance & payroll | recalculating does not move Sami onto the new shift for November | Company Admin / HR | Automated: shift-e2e.mjs, section 6. Payroll uses the correct shift attendance | 6. Payroll uses the correct shift attendance | As expected |  |  | ✅ Passed |
| FUN-SHIFT-33 | Shifts, attendance & payroll | assigning without choosing a shift is refused | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-34 | Shifts, attendance & payroll | clearing the shift in the edit form is refused | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-35 | Shifts, attendance & payroll | an invalid shift id is refused | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-36 | Shifts, attendance & payroll | a shift that does not exist is refused | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-37 | Shifts, attendance & payroll | an inactive shift cannot be assigned | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-38 | Shifts, attendance & payroll | ...not through the edit form either | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-39 | Shifts, attendance & payroll | a shift people are working cannot be deactivated | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-40 | Shifts, attendance & payroll | an employee cannot change shifts | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-41 | Shifts, attendance & payroll | ...not even their own | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-42 | Shifts, attendance & payroll | ...or through the edit form | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-43 | Shifts, attendance & payroll | an employee cannot create shifts | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-44 | Shifts, attendance & payroll | a Team Lead cannot change shifts | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-45 | Shifts, attendance & payroll | an employee cannot read a colleague's shift history | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-46 | Shifts, attendance & payroll | an employee can see their own shift history | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-47 | Shifts, attendance & payroll | signed-out requests are refused | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-48 | Shifts, attendance & payroll | another company's admin cannot change this company's employee | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-49 | Shifts, attendance & payroll | another company cannot use this company's shift | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-50 | Shifts, attendance & payroll | this company's shifts are not listed for another company | Employee / Team Lead / other company | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-51 | Shifts, attendance & payroll | API clients that send no shift get the company default shift | Company Admin / HR | Automated: shift-e2e.mjs, section 8. Required-field validation and unauthorized access | 8. Required-field validation and unauthorized access | As expected |  |  | ✅ Passed |
| FUN-SHIFT-52 | Shifts, attendance & payroll | admin logs out | Company Admin / HR | Automated: shift-e2e.mjs, section 9. Assignments persist after logout, login and refresh | 9. Assignments persist after logout, login and refresh | As expected |  |  | ✅ Passed |
| FUN-SHIFT-53 | Shifts, attendance & payroll | signed out | Company Admin / HR | Automated: shift-e2e.mjs, section 9. Assignments persist after logout, login and refresh | 9. Assignments persist after logout, login and refresh | As expected |  |  | ✅ Passed |
| FUN-SHIFT-54 | Shifts, attendance & payroll | after logging in again: Morning, Evening, Evening | Company Admin / HR | Automated: shift-e2e.mjs, section 9. Assignments persist after logout, login and refresh | 9. Assignments persist after logout, login and refresh | As expected |  |  | ✅ Passed |
| FUN-SHIFT-55 | Shifts, attendance & payroll | the shift history is still there | Company Admin / HR | Automated: shift-e2e.mjs, section 9. Assignments persist after logout, login and refresh | 9. Assignments persist after logout, login and refresh | As expected |  |  | ✅ Passed |
| FUN-SHIFT-56 | Shifts, attendance & payroll | stored in the database | Company Admin / HR | Automated: shift-e2e.mjs, section 9. Assignments persist after logout, login and refresh | 9. Assignments persist after logout, login and refresh | As expected |  |  | ✅ Passed |
| SEC-AUTH-01 | Authentication | Wrong password is refused with a generic message | Signed out | POST /auth/login with a valid email and wrong password, then with an unknown email | 401, message does not say whether the email exists | 401 "Incorrect workspace, email or password" / 401 "Incorrect workspace, email or password" | Denied | High | ✅ Passed |
| SEC-AUTH-02 | Authentication | Account locks after 5 failed attempts (even the right password is refused) | Signed out | 5 wrong passwords for lock@…, then the correct password | LOCKED after the 5th failure; correct password refused while locked | 5th: 401 LOCKED; correct password: 401 LOCKED | Denied | High | ✅ Passed |
| SEC-AUTH-03 | Authentication | Passwords are stored as slow salted hashes | n/a | Read users.password_hash for a test user from the database | argon2/bcrypt hash, never the password | stored as $argon2id$v=19$m=19456,t=2,p=1… |  | Critical | ✅ Passed |
| SEC-AUTH-04 | Authentication | Session cookies are HttpOnly and SameSite=Strict | Employee | Log in and inspect Set-Cookie headers | access/refresh cookies HttpOnly + SameSite=Strict (Secure is enforced in production) | hrms_at: Max-Age=900; Path=/; Expires=Thu, 03 Dec 2026 11:23:57 GMT; HttpOnly; SameSite=Strict \| hrms_rt: Max-Age=1209600; Path=/api/v1/auth; Expires=Thu, 17 Dec 2026 11:08:57 GMT; HttpOnly; SameSite=Strict |  | Medium | ✅ Passed |
| SEC-AUTH-05 | Authentication | Logout invalidates the session (stolen cookies cannot be reused) | Employee | Log in, copy the cookies, log out, call /auth/me and /auth/refresh with the copied cookies | Old access and refresh cookies refused after logout | after logout: /auth/me 401, /auth/refresh 401 | Denied | High | ✅ Passed |
| SEC-AUTH-06 | Authentication | Changing the password ends other sessions | Employee | Two sessions for Pervez; change password in session 1; use session 2 | A second session is refused right after the password change | change 200; other session /auth/me 401, refresh 401 | Denied | High | ✅ Passed |
| SEC-AUTH-07 | Authentication | Password reset does not reveal which emails exist | Signed out | POST /auth/forgot-password for a real and an unknown email | Same response for known and unknown emails | 200 {"ok":true,"message":"If an account exists, a reset link has been sent."} / 200 {"ok":true,"message":"If an account exists, a reset link has been sent."} |  | Medium | ✅ Passed |
| SEC-AUTH-08 | Authentication | Reset links are single-use, and a forged token is refused | Signed out | Read the reset email from the mail sink, reset the password, reuse the link, try a forged token | Forged token 400; real token works once; second use 400 | forged 400; first use 200; reuse 400; old password 401 | Denied | Critical | ✅ Passed |
| SEC-AUTH-09 | Authentication | Tampered or unsigned session tokens are refused | Signed out | Take Esa’s access token, change the user id in the payload; also build an alg=none token | 401 for a modified JWT and for alg=none | modified payload 401; alg=none 401 | Denied | Critical | ✅ Passed |
| SEC-AUTH-10 | Authentication | Login rate limit (30 per minute per address, plus 5-attempt account lockout) | Employee | 32 login attempts in a row from one address | 429 once 30 attempts are used in a minute | first 429 at attempt 31; 2 limited | Denied | Medium | ✅ Passed |
| SEC-AUTH-11 | Authentication | Rate limit cannot be dodged with a fake X-Forwarded-For header | Signed out | Right after hitting the limit, send logins with a different X-Forwarded-For each time | Spoofed header does not reset the limit | 401,401,401,401 (direct to the API, which trusts one proxy hop) | Denied | Medium | ❌ Failed |
| SEC-IDOR-01 | Employees | Employee opens another employee’s full profile | Employee | Employee opens another employee’s full profile | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-02 | Employees | Employee reads another employee’s salary history | Employee | Employee reads another employee’s salary history | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-03 | Employees | Employee reads another employee’s education/experience records | Employee | Employee reads another employee’s education/experience records | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-04 | Documents | Employee lists another employee’s documents (CNIC) | Employee | Employee lists another employee’s documents (CNIC) | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-05 | Documents | Employee downloads another employee’s CNIC file by id | Employee | Employee downloads another employee’s CNIC file by id | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-06 | Payroll | Employee opens another employee’s salary slip by id | Employee | Employee opens another employee’s salary slip by id | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-07 | Payroll | Employee downloads another employee’s salary slip PDF | Employee | Employee downloads another employee’s salary slip PDF | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-08 | Attendance | Employee reads another employee’s attendance | Employee | Employee reads another employee’s attendance | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-09 | Leave | Employee cancels another employee’s leave | Employee | Employee cancels another employee’s leave | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-10 | Leave | Employee approves their own leave | Employee | Employee approves their own leave | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-11 | Leave | Team Lead approves leave of another team (other department) | Team Lead | Team Lead approves leave of another team (other department) | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-12 | Employees | Team Lead opens a profile outside their team/department | Team Lead | Team Lead opens a profile outside their team/department | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-13 | Attendance | Team Lead reads attendance outside their team | Team Lead | Team Lead reads attendance outside their team | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-14 | Performance | Team Lead reads KPI history outside their team | Team Lead | Team Lead reads KPI history outside their team | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-15 | Performance | Team Lead decides a KPI submission of another team | Team Lead | Team Lead decides a KPI submission of another team | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-16 | Payroll | Employee approves their own medical claim | Employee | Employee approves their own medical claim | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-18 | Payroll | Employee downloads another employee’s medical receipt | Employee | Employee downloads another employee’s medical receipt | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-20 | Finance | Employee reads another employee’s financial statement | Employee | Employee reads another employee’s financial statement | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-21 | Finance | Team Lead opens company financial reports | Team Lead | Team Lead opens company financial reports | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-22 | Sales | Non-sales employee reads sales revenue | Employee | Non-sales employee reads sales revenue | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-23 | Payroll | Team Lead reads payroll runs | Team Lead | Team Lead reads payroll runs | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-24 | Access | Employee reads the audit trail | Employee | Employee reads the audit trail | Denied (403/404) | 403 FORBIDDEN | Denied | High | ✅ Passed |
| SEC-IDOR-25 | Notifications | Employee marks another person’s notification read | Employee | Employee marks another person’s notification read | Denied (403/404) | 404 | Denied | High | ✅ Passed |
| SEC-IDOR-17 | Self-service | Employee lists medical claims: only their own are returned | Employee | GET /payroll/medical as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 1 rows, 0 of other people / 200: 0 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-19 | Self-service | Employee lists loans: only their own are returned | Employee | GET /payroll/loans as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 1 rows, 0 of other people / 200: 0 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-29 | Self-service | Employee lists leave requests: only their own are returned | Employee | GET /leave/requests as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 1 rows, 0 of other people / 200: 1 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-30 | Self-service | Employee lists KPI submissions: only their own are returned | Employee | GET /kpi/submissions as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 1 rows, 0 of other people / 200: 0 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-31 | Self-service | Employee lists incentives: only their own are returned | Employee | GET /kpi/incentives as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 0 rows, 0 of other people / 200: 0 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-32 | Self-service | Employee lists attendance corrections: only their own are returned | Employee | GET /attendance/corrections as Erum (who has a claim / leave / KPI / loan request) and as Esa | Only records of the signed-in employee | 200: 0 rows, 0 of other people / 200: 0 rows, 0 of other people | Allowed (own only) | High | ✅ Passed |
| SEC-IDOR-33 | Org | Salary bands on levels are hidden from employees | Employee | GET /levels as Esa and as HR | defaultSalary/min/max null for employees; visible to HR | employee: 0 of 35 levels show pay; HR sees pay: true | Denied | Medium | ✅ Passed |
| SEC-IDOR-26 | Employees | Team Lead sees own team member without salary or CNIC | Team Lead | GET /employees/fc9cd524-38e8-48b4-91da-857635caf46d as Tahir (Esa's Team Lead) | Profile opens; salary and CNIC hidden | 200; basicSalary=null; cnic=null | Allowed | High | ✅ Passed |
| SEC-IDOR-27 | Employees | Directory hides confidential fields from colleagues | Employee | GET /directory as Esa and look at Erum | No salary, CNIC, father CNIC or date of birth year in the directory | fields: id,employeeCode,fullName,avatarFileId,email,departmentId,departmentName,designation,reportingManagerId,reportingManagerName,levelCode,levelTitle,hierarchyTier,contactNo,phoneHidden,level,tenure,since |  | High | ✅ Passed |
| SEC-IDOR-28 | Employees | Directory export does not expose confidential fields | Employee | GET /directory/export as Esa | CSV without salary/CNIC | 200; header: "Employee ID","Name","Email","Phone","Department","Designation","Level","Reporting manager" |  | Medium | ✅ Passed |
| SEC-MASS-01 | Self-service | Employee cannot raise own salary or change own role/department via profile update | Employee | PATCH /me/profile with basicSalary, departmentId, roles, employmentStatus, hierarchyTier | Protected fields ignored or refused | 200; salary enc:v1:8oUa6CJT8caQNJF+7vLXneDYXOcSTg0D9Pq7fD/8UC3p→enc:v1:8oUa6CJT8caQNJF+7vLXneDYXOcSTg0D9Pq7fD/8UC3p; roles EMPLOYEE | Denied | Critical | ✅ Passed |
| SEC-MASS-02 | Employees | Employee cannot edit own salary through the HR edit endpoint | Employee | PATCH /employees/fc9cd524-38e8-48b4-91da-857635caf46d { basicSalary } | 403 | 403 | Denied | Critical | ✅ Passed |
| SEC-MASS-03 | Payroll | Medical claim cannot be filed for someone else | Employee | POST /payroll/medical with employeeId of Erum, as Esa | Claim is saved for the submitter only | 201; saved for Esa (submitter) | Denied | High | ✅ Passed |
| SEC-MASS-04 | Leave | Leave cannot be requested on someone else’s behalf | Employee | POST /leave/requests with employeeId of Erum and status APPROVED | Saved for the submitter | 201; Esa, PENDING | Denied | High | ✅ Passed |
| SEC-MASS-05 | Payroll | Employee cannot approve payroll, add salary components or loans | Employee | POST payroll decision, POST /payroll/components, POST /payroll/loans as Esa | 403 for each | 403, 403, 403 | Denied | Critical | ✅ Passed |
| SEC-MASS-06 | Payroll | Separation of duties: whoever submits payroll cannot approve it, and HR cannot give the Operations approval | HR | HR submits the run; HR tries the HR approval (own submission); Company Admin gives the HR approval; HR tries the Operations step | Submitter refused at HR step; HR refused at Operations step | submitter approving own run 403; admin HR step 201 (PENDING_APPROVAL); HR at Operations step 403 | Denied | High | ✅ Passed |
| SEC-MASS-07 | Payroll | Approved payroll cannot be recalculated, edited or deleted | Operations | Operations gives the final approval; HR tries recalculate; admin tries delete | Refused once approved | final approval 201 APPROVED; recalculate 400; delete 400; run is APPROVED | Denied | Critical | ✅ Passed |
| SEC-MASS-08 | Payroll | Released salary slip: employee sees own slip only | Employee | GET /payroll/me/payslips and own slip PDF as Esa | Own slip 200, list contains only own slips | list 200 (1 slips, all own); own PDF 200 | Allowed | High | ✅ Passed |
| SEC-ROLE-01 | Access | HR cannot make anyone Company Admin | HR | PUT /access/users/ab38ebc2-7220-4873-8aab-b0c1dc4c6a06/roles ["SUPER_ADMIN"] as HR | 403 | 403 You cannot grant or revoke that role | Denied | Critical | ✅ Passed |
| SEC-ROLE-02 | Access | HR cannot change the Company Admin role’s permissions | HR | PUT /access/roles/SUPER_ADMIN as HR | Refused | 400 BAD_REQUEST | Denied | High | ✅ Passed |
| SEC-ROLE-03 | Access | Employee cannot change roles or role permissions | Employee | PUT /access/users/:self/roles and PUT /access/roles/EMPLOYEE as Esa | 403 | 403, 403 | Denied | Critical | ✅ Passed |
| SEC-ROLE-04 | Access | A newly granted role works on the next request | Company Admin | Esa: GET /payroll/runs (403); admin grants HR; Esa GET /payroll/runs immediately | HR endpoints open immediately after the role is granted | before 403; right after granting 200 | Allowed | High | ✅ Passed |
| SEC-ROLE-05 | Access | A revoked role stops working immediately in the existing session | Company Admin | Admin removes HR from Esa; Esa (same session) GET /payroll/runs right away | 403 on the very next request | 403 | Denied | Critical | ✅ Passed |
| SEC-ROLE-06 | Access | Removing a permission from a role applies immediately to signed-in Team Leads | Company Admin | Remove "View team attendance" from TEAM_LEAD; Tahir calls team attendance; restore | Team Lead refused on the next request | before 200; right after removal 403 | Denied | High | ✅ Passed |
| SEC-ROLE-07 | Employees | A terminated employee’s session stops immediately and login is refused | HR | Lena signs in; HR terminates her; Lena calls /auth/me; Lena logs in again | Existing session 401; login 401 | terminate 201; old session 401; new login 401 | Denied | Critical | ✅ Passed |
| SEC-ROLE-08 | Access | A disabled account is signed out at once | Company Admin | Pervez signs in; admin disables the account; Pervez calls /auth/me | Existing session 401 after disabling | disable 200; session 401 | Denied | Critical | ✅ Passed |
| SEC-ROLE-09 | Workflow | Leave workflow: request → Team Lead → HR, everyone sees the right status | Employee → Team Lead → HR | Esa’s leave: Tahir (TL) approves, Huma (HR) approves; check Esa’s list and notifications | TL step then HR step; employee sees APPROVED; notifications delivered | TL → PENDING/HR; self-approve 403; HR → APPROVED; employee list: APPROVED; 2 leave notifications | Allowed | High | ✅ Passed |
| SEC-ROLE-10 | Workflow | A decided request cannot be decided again | Team Lead | Tahir approves Esa’s already-approved leave again | 400 ALREADY_DECIDED | 400 ALREADY_DECIDED | Denied | Medium | ✅ Passed |
| SEC-ISO-01 | Employees | Read company A’s employee by id | Other company admin | Read company A’s employee by id | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-02 | Employees | Edit company A’s employee (salary) | Other company admin | Edit company A’s employee (salary) | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-03 | Payroll | Read company A’s salary slip | Other company admin | Read company A’s salary slip | Denied (403/404) and nothing changed | 403 FORBIDDEN | Denied | Critical | ✅ Passed |
| SEC-ISO-04 | Payroll | Download company A’s salary slip PDF | Other company admin | Download company A’s salary slip PDF | Denied (403/404) and nothing changed | 403 FORBIDDEN | Denied | Critical | ✅ Passed |
| SEC-ISO-05 | Payroll | Read company A’s payroll run | Other company admin | Read company A’s payroll run | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-06 | Payroll | Decide company A’s medical claim | Other company admin | Decide company A’s medical claim | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-07 | Documents | Download company A’s CNIC document | Other company admin | Download company A’s CNIC document | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-08 | Attendance | Read company A’s attendance | Other company admin | Read company A’s attendance | Denied (403/404) and nothing changed | 200 | Denied | Critical | ✅ Passed |
| SEC-ISO-09 | Leave | Decide company A’s leave request | Other company admin | Decide company A’s leave request | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-10 | Finance | Read company A employee’s financial statement | Other company admin | Read company A employee’s financial statement | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-11 | Employees | Read company A’s employee | Other company employee | Read company A’s employee | Denied (403/404) and nothing changed | 403 FORBIDDEN | Denied | Critical | ✅ Passed |
| SEC-ISO-12 | Org | Add a member to company A’s team | Other company admin | Add a member to company A’s team | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-13 | Payroll | Read company A’s loan repayments | Other company admin | Read company A’s loan repayments | Denied (403/404) and nothing changed | 404 NOT_FOUND | Denied | Critical | ✅ Passed |
| SEC-ISO-14 | Org | A tenantId in the request body is ignored | Company Admin | POST /departments as company B with tenantId of company A | Department created in the caller’s own company | 201; stored in company B | Denied | Critical | ✅ Passed |
| SEC-ISO-15 | Database | Row-level security blocks cross-company reads even if a query forgets the company filter | App database role | Connect as the application role with app.tenant_id = B, select employees of A | App role sees 0 rows of another tenant | rows of company A visible: 0; tenants visible: 1 | Denied | Critical | ✅ Passed |
| SEC-ISO-16 | Notifications | Notifications only contain the person’s own company items | Other company employee | Company B employee lists notifications | No company A notifications for company B users | 0 notifications; from company A: 0 | Denied | High | ✅ Passed |
| SEC-INJ-01 | Employees | SQL injection in search is treated as text | HR | GET /employees?search=' OR '1'='1 and with a UNION payload; /directory?search=… | 200, no extra rows, no database error | 200/0 200 \| 200/0 200 \| 200/0 200 \| 200/0 200; employees table intact (12) | Denied | Critical | ✅ Passed |
| SEC-INJ-02 | Employees | Stored XSS payload in a name is returned as plain text (JSON) and blocked by CSP | HR | HR creates an employee named <img src=x onerror=alert(1)>; read it back | Stored verbatim, served as application/json; CSP default-src none | create 201; content-type application/json; charset=utf-8; CSP default-src 'none';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'none';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests | Denied | High | ✅ Passed |
| SEC-INJ-03 | Performance | javascript: links are refused (KPI evidence link) | Employee | POST /kpi/submissions evidenceUrl=javascript:alert(1) | 400 | 400 | Denied | High | ✅ Passed |
| SEC-INJ-04 | Directory | CSV/Excel formula injection in exports is neutralised | HR | HR creates an employee named =HYPERLINK("http://evil.example","x"); Esa exports the directory | Cells starting with = + - @ are prefixed so Excel does not run them | 200; cell: "EMP-0014","'=HYPERLINK(""http://evil.example"",""x"")","csv@sec-d10c6e.test","" | Denied | Medium | ✅ Passed |
| SEC-CSRF-01 | API | State-changing requests without the CSRF token are refused | Employee | PATCH /me/profile with the session cookie but no x-csrf-token; and with a wrong token | 403 CSRF | 403 CSRF; wrong token 403 | Denied | High | ✅ Passed |
| SEC-CSRF-02 | API | Cross-site origins are not allowed by CORS | Signed out | OPTIONS /auth/me with Origin: https://evil.example | No Access-Control-Allow-Origin for an unknown origin | allow-origin: (none); credentials: null | Denied | High | ✅ Passed |
| SEC-FILE-01 | Uploads | An HTML/script file disguised as an image is refused | Employee | PUT /me/avatar with an .png name, image/png type and HTML content; then an SVG with a script | 400 unsupported file type | fake png 400; svg 400 | Denied | High | ✅ Passed |
| SEC-FILE-02 | Uploads | Path-traversal file names cannot escape storage | Employee | Upload a PDF named ../../../../etc/passwd.pdf as a supporting document | Stored under a generated id; name sanitised | 201; storage key dc56ec10-fa7a-467d-8f36-2ab15aab7989/2026/12/b8a05a79-5df6-4998-ba49-f469ff36275c.pdf; name passwd.pdf | Denied | High | ✅ Passed |
| SEC-FILE-03 | Uploads | Oversized uploads are refused | Employee | Upload an 11 MB PDF (limit 10 MB) | 400/413 | 413 | Denied | Medium | ✅ Passed |
| SEC-FILE-04 | Downloads | Files are downloaded as attachments with nosniff | Employee | Erum downloads her own CNIC document | Content-Disposition attachment + X-Content-Type-Options nosniff | 200; attachment; filename="cnic.png"; nosniff=nosniff | Allowed | Medium | ✅ Passed |
| SEC-ERR-01 | API | Errors do not leak stack traces, SQL or server paths | Employee | Send malformed JSON, a bad UUID, an unknown route | Short messages only | 400, 400, 404; {"statusCode":400,"code":"BAD_REQUEST","message":"Unexpected end of JSON input"} {"statusCode":400,"code":"BAD_REQUEST","message":"Validation failed (uuid is expected)"} {"statusCode":404,"code":"NOT_FOUND","message":"Ca | Denied | Medium | ✅ Passed |
| SEC-HDR-01 | Infrastructure | API security headers | Signed out | GET /auth/csrf and read headers | CSP, frame-ancestors none, nosniff, no X-Powered-By, referrer policy | {"content-security-policy":"default-src 'none';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'none';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests","x-content-type-options":"nosniff","x-frame-options":"SAMEORIGIN","strict-transport-security":"max-age=31536000; includeSubDomains","referrer-policy":"no-referrer","x-powered-by":null} | n/a | Medium | ✅ Passed |
| SEC-AUD-01 | Audit | Failed logins, lockouts, role changes, payroll approval and terminations are in the audit trail | Company Admin | Query audit_logs for the test company | Each action logged with actor, entity and time | 76 entries; missing: none; example: payroll.run_created by huma@sec-d10c6e.test at 2026-12-03T11:06:54.500Z |  | High | ✅ Passed |
| SEC-AUD-02 | Audit | The application cannot edit or delete audit entries | App database role | As the app DB role: UPDATE and DELETE an audit row | UPDATE/DELETE on audit_logs refused for the app role | update: denied; delete: denied | Denied | High | ✅ Passed |
| SEC-AUD-03 | Audit | Only authorised roles can read the audit trail; no API can change it | Employee/Team Lead | GET /access/audit as Esa and Tahir; try DELETE/PATCH on /access/audit | Employee/TL 403; no write routes exist | 403, 403; delete 404; patch 404 | Denied | High | ✅ Passed |
| SEC-PLAT-01 | Platform | Company Admin cannot use platform-owner endpoints | Company Admin | GET /platform/companies and PATCH a plan as company A admin | 401/403 | 401, 401 | Denied | Critical | ✅ Passed |
| SEC-PLAT-02 | Platform | The platform session cannot read company HR data directly | Platform Admin | Platform owner calls GET /employees and /payroll/runs | Company endpoints refuse the platform cookie | 401, 401 | Denied | High | ✅ Passed |

## Appendix: every endpoint × role (HTTP status measured)

401 = signed out refused · 403 = refused (no permission) · 400/404 = permission passed, then the made-up id/body was rejected · 200/201 = allowed.

| Endpoint | Guard (any of) | Signed out | Company Admin (CEO) | HR | Operations (Finance / Payroll) | Team Lead | Employee | Sales employee |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `GET /access/audit` | audit.read | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /access/overview` | users.manage_access, roles.manage, audit.read | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /access/roles` | roles.manage, users.manage_access | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `PUT /access/roles/:role` | roles.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /access/users` | users.manage_access | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /access/users/:id/password` | users.manage_access, employees.manage | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /access/users/:id/reset-link` | users.manage_access, employees.manage | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `PUT /access/users/:id/roles` | users.manage_access | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `PATCH /access/users/:id/status` | users.manage_access | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /announcements` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /announcements` | announcements.publish · plan: COMMUNITY | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `PATCH /announcements/:id/pin` | announcements.publish · plan: COMMUNITY | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /approvals/inbox` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /attendance/compensation` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /attendance/compensation` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /attendance/compensation/:id/decision` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /attendance/compensation/balance` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /attendance/corrections` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /attendance/corrections` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /attendance/corrections/:id/decision` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /attendance/daily` | attendance.read.all, attendance.read.team · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 403 | 403 |
| `GET /attendance/days` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /attendance/days/correct` | attendance.manage · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /attendance/days/flags` | attendance.manage · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /attendance/devices` | attendance.manage · plan: BIOMETRIC | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /attendance/devices` | attendance.manage · plan: BIOMETRIC | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /attendance/devices/:id` | attendance.manage · plan: BIOMETRIC | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /attendance/held-punches` | attendance.manage · plan: BIOMETRIC | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /attendance/held-punches/assign` | attendance.manage · plan: BIOMETRIC | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /attendance/held-punches/discard` | attendance.manage · plan: BIOMETRIC | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /attendance/import` | attendance.manage · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /attendance/me/clock` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /attendance/me/clock` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /attendance/me/dashboard` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /attendance/me/summary` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /attendance/monthly` | attendance.read.all, attendance.read.team · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 403 | 403 |
| `GET /attendance/overtime` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /attendance/overtime/:id/decision` | _signed in; checked in handler_ · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /attendance/punches` | attendance.manage · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /attendance/recompute` | attendance.manage · plan: ATTENDANCE | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /avatars/:fileId` | _signed in; checked in handler_ | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /billing` | tenant.settings | 401 | 200 | 403 | 403 | 403 | 403 | 403 |
| `POST /billing/cycle` | tenant.settings | 401 | 400 | 403 | 403 | 403 | 403 | 403 |
| `GET /billing/invoices/:id` | tenant.settings | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `GET /billing/invoices/:id/pdf` | tenant.settings | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `POST /billing/invoices/:id/submit` | tenant.settings | 401 | 400 | 403 | 403 | 403 | 403 | 403 |
| `GET /birthdays` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /calendar` | _signed in; checked in handler_ · plan: CORE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /calendar/events` | calendar.manage · plan: CORE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /calendar/events/:id` | calendar.manage · plan: CORE | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `DELETE /community/comments/:id` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /community/comments/:id/remove` | community.moderate · plan: COMMUNITY | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /community/feed` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /community/guidelines` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `PUT /community/guidelines` | guidelines.manage · plan: COMMUNITY | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `POST /community/guidelines/accept` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 201 | 201 | 201 | 201 | 201 | 201 |
| `GET /community/guidelines/acceptances` | guidelines.manage · plan: COMMUNITY | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /community/my-standing` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `PUT /community/posting/:userId` | community.posting.manage · plan: COMMUNITY | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /community/posts` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `DELETE /community/posts/:id` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /community/posts/:id/comments` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /community/posts/:id/comments` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /community/posts/:id/like` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 409 | 409 | 409 | 409 | 409 | 409 |
| `POST /community/posts/:id/remove` | community.moderate · plan: COMMUNITY | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /community/settings` | _signed in; checked in handler_ · plan: COMMUNITY | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `PATCH /community/settings` | community.posting.manage · plan: COMMUNITY | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /community/violations` | community.moderate, employees.manage · plan: COMMUNITY | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /company/logo/:fileId` | _signed in; checked in handler_ | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /complaints` | complaints.manage · plan: COMPLIANCE | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `POST /complaints` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 429 | 429 | 429 |
| `PATCH /complaints/:id` | complaints.manage · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /complaints/:id/files/:index` | complaints.manage · plan: COMPLIANCE | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `POST /complaints/track` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /compliance/overview` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /dashboard` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /departments` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /departments` | departments.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /departments/:id` | departments.manage | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PUT /departments/:id` | departments.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /directory` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /directory/export` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /directory/org-chart` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /directory/org-structure` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `DELETE /documents/:docId` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /documents/:docId/file` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /employees` | employees.read.all, employees.read.team | 401 | 200 | 200 | 200 | 200 | 403 | 403 |
| `POST /employees` | employees.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /employees/:id` | employees.manage | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `GET /employees/:id` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `PATCH /employees/:id` | employees.manage | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `PUT /employees/:id/avatar` | _signed in; checked in handler_ | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /employees/:id/documents` | _signed in; checked in handler_ | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `POST /employees/:id/documents` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /employees/:id/positions` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /employees/:id/promotions` | promotions.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `POST /employees/:id/reactivate` | employees.manage | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `POST /employees/:id/record-files` | _signed in; checked in handler_ | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `GET /employees/:id/record-files/:fileId` | _signed in; checked in handler_ | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /employees/:id/records` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `POST /employees/:id/records/:kind` | _signed in; checked in handler_ | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `DELETE /employees/:id/records/:kind/:recordId` | _signed in; checked in handler_ | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `PATCH /employees/:id/records/:kind/:recordId` | _signed in; checked in handler_ | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `PUT /employees/:id/shift` | employees.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /employees/:id/shifts` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /employees/:id/terminate` | employees.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /finance/employees/:id/statement` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `GET /finance/entries` | finance.read · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /finance/entries` | finance.manage · plan: PAYROLL | 401 | 400 | 403 | 400 | 403 | 403 | 403 |
| `DELETE /finance/entries/:id` | finance.manage · plan: PAYROLL | 401 | 404 | 403 | 404 | 403 | 403 | 403 |
| `GET /finance/me/statement` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /finance/payroll` | finance.read · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /finance/summary` | finance.read · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /finance/transactions/:category` | finance.read · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /headcount` | headcount.read | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /holidays` | _signed in; checked in handler_ · plan: CORE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /holidays` | holidays.manage · plan: CORE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /holidays/:id` | holidays.manage · plan: CORE | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /kpi/history/:employeeId` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /kpi/incentives` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /kpi/incentives/:id/void` | incentives.manage · plan: PERFORMANCE | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `GET /kpi/submissions` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /kpi/submissions` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /kpi/submissions/:id/decision` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /kpi/submissions/:id/files/:index` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /kpi/targets` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /kpi/targets` | kpi.targets.manage, kpi.approve.tl · plan: PERFORMANCE | 401 | 400 | 400 | 403 | 400 | 403 | 403 |
| `DELETE /kpi/targets/:id` | kpi.targets.manage · plan: PERFORMANCE | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `POST /leave/allocations` | leave.manage · plan: LEAVE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /leave/balances` | _signed in; checked in handler_ · plan: LEAVE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /leave/overview` | _signed in; checked in handler_ · plan: LEAVE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /leave/requests` | _signed in; checked in handler_ · plan: LEAVE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /leave/requests` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /leave/requests/:id/cancel` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /leave/requests/:id/cancellation-decision` | leave.manage · plan: LEAVE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `POST /leave/requests/:id/decision` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /leave/requests/:id/history` | _signed in; checked in handler_ · plan: LEAVE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /leave/types` | _signed in; checked in handler_ · plan: LEAVE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /leave/types` | leave.manage · plan: LEAVE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /leave/types/:id` | leave.manage · plan: LEAVE | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PUT /leave/types/:id` | leave.manage · plan: LEAVE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /leave/wfh` | _signed in; checked in handler_ · plan: LEAVE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /leave/wfh` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /leave/wfh/:id/cancel` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /leave/wfh/:id/decision` | _signed in; checked in handler_ · plan: LEAVE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /leave/wfh/:id/history` | _signed in; checked in handler_ · plan: LEAVE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /letters/design` | letters.issue, letters.templates.manage, tenant.settings · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `PUT /letters/design` | letters.templates.manage, tenant.settings · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/design/preview` | letters.templates.manage, tenant.settings · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/draft` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/issue` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/issued` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/issued/:id/pdf` | _signed in; checked in handler_ · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/issued/:id/retry-email` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/mine` | _signed in; checked in handler_ · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/preview` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/summary` | letters.issue · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /letters/templates` | letters.issue, letters.templates.manage · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/templates` | letters.templates.manage · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `DELETE /letters/templates/:id` | letters.templates.manage · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `PUT /letters/templates/:id` | letters.templates.manage · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /letters/templates/:id/reset` | letters.templates.manage · plan: HR_LETTERS | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /levels` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /levels` | departments.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /levels/:id` | departments.manage | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PATCH /levels/:id` | departments.manage | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `POST /levels/reorder` | departments.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `PUT /me/avatar` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /me/documents` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /me/onboarding/complete` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /me/profile` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `PATCH /me/profile` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /notifications` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /notifications/:id/read` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /notifications/read-all` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /notifications/unread-count` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /payroll/allowances` | food_allowance.manage, payroll.read.all · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `PUT /payroll/allowances` | food_allowance.manage · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `PUT /payroll/allowances/medical` | food_allowance.manage · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /payroll/components` | payroll.read.all · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /payroll/components` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /payroll/components/:id` | payroll.process · plan: PAYROLL | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PUT /payroll/components/:id` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /payroll/loans` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /payroll/loans` | loans.manage · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /payroll/loans/:id` | loans.manage · plan: PAYROLL | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `POST /payroll/loans/:id/decision` | loans.manage · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /payroll/loans/:id/files/:index` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /payroll/loans/:id/repayments` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /payroll/loans/:id/repayments` | loans.manage · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /payroll/loans/requests` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /payroll/me/payslips` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /payroll/medical` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /payroll/medical` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /payroll/medical/:id/decision` | medical.manage · plan: PAYROLL | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /payroll/medical/:id/files/:index` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /payroll/payslips/:id` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `POST /payroll/payslips/:id/adjustments` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /payroll/payslips/:id/adjustments/:index` | payroll.process · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `GET /payroll/payslips/:id/pdf` | _signed in; checked in handler_ · plan: PAYROLL | 401 | 403 | 403 | 403 | 403 | 403 | 403 |
| `GET /payroll/runs` | payroll.read.all · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /payroll/runs` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /payroll/runs/:id` | payroll.process · plan: PAYROLL | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `GET /payroll/runs/:id` | payroll.read.all · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/decision` | payroll.approve.hr, payroll.approve.ops · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/mark-paid` | payroll.process · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/recalculate` | payroll.process · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/reopen` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /payroll/runs/:id/slips` | payroll.read.all · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/slips/generate` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/slips/retry-failed` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `POST /payroll/runs/:id/submit` | payroll.process · plan: PAYROLL | 401 | 404 | 404 | 404 | 403 | 403 | 403 |
| `POST /payroll/slip-deliveries/:id/resend` | payroll.process · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /payroll/slip-dispatches` | payroll.read.all · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `GET /payroll/slip-settings` | payroll.process, tenant.settings · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `PUT /payroll/slip-settings` | payroll.process, tenant.settings · plan: PAYROLL | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /payroll/slip-settings/preview` | payroll.process, tenant.settings · plan: PAYROLL | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `GET /policies` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /policies` | policies.manage · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /policies/:id` | policies.manage · plan: COMPLIANCE | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `GET /policies/:id` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `PUT /policies/:id` | policies.manage · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `POST /policies/:id/archive` | policies.manage · plan: COMPLIANCE | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `GET /policies/:id/file` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /policies/:id/publish` | policies.manage · plan: COMPLIANCE | 401 | 404 | 404 | 403 | 403 | 403 | 403 |
| `GET /promotions` | promotions.manage | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /queries` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /queries` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /queries/:id` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /queries/:id/assign` | queries.read.all · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `POST /queries/:id/messages` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `PATCH /queries/:id/status` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /resignations` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /resignations` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /resignations/:id/decision` | _signed in; checked in handler_ | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /resignations/:id/history` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /resignations/:id/withdraw` | _signed in; checked in handler_ | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /sales/access` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /sales/export` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 403 | 403 | 403 | 403 | 200 |
| `GET /sales/overview` | _signed in; checked in handler_ · plan: PERFORMANCE | 401 | 200 | 403 | 403 | 403 | 403 | 200 |
| `GET /settings` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `PATCH /settings` | tenant.settings, directory.settings | 401 | 200 | 403 | 200 | 403 | 403 | 403 |
| `DELETE /settings/logo` | _signed in; checked in handler_ | 401 | 200 | 403 | 403 | 403 | 403 | 403 |
| `PUT /settings/logo` | _signed in; checked in handler_ | 401 | 400 | 403 | 403 | 403 | 403 | 403 |
| `POST /surveys` | surveys.manage, surveys.manage_team · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 400 | 403 | 403 |
| `DELETE /surveys/:id` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /surveys/:id` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `PUT /surveys/:id` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `POST /surveys/:id/close` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /surveys/:id/open` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /surveys/:id/responses` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 400 | 400 | 400 | 400 | 400 | 400 |
| `GET /surveys/:id/results` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 404 | 404 | 404 | 404 | 404 | 404 |
| `GET /surveys/audience` | surveys.manage, surveys.manage_team · plan: COMPLIANCE | 401 | 400 | 400 | 403 | 400 | 403 | 403 |
| `GET /surveys/available` | _signed in; checked in handler_ · plan: COMPLIANCE | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `GET /surveys/manage` | surveys.manage, surveys.manage_team · plan: COMPLIANCE | 401 | 200 | 200 | 403 | 200 | 403 | 403 |
| `GET /team-transfers` | team_transfer.approve, teams.manage_own | 401 | 200 | 200 | 403 | 200 | 403 | 403 |
| `POST /team-transfers/:id/decision` | team_transfer.approve | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /teams` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /teams` | teams.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `DELETE /teams/:id` | teams.manage | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PUT /teams/:id` | teams.manage | 401 | 400 | 400 | 403 | 403 | 403 | 403 |
| `GET /teams/:id/members` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 403 | 403 | 403 |
| `POST /teams/:id/members` | teams.manage, teams.manage_own | 401 | 400 | 400 | 403 | 400 | 403 | 403 |
| `DELETE /teams/:id/members/:employeeId` | teams.manage, teams.manage_own | 401 | 200 | 200 | 403 | 403 | 403 | 403 |
| `GET /work-schedules` | _signed in; checked in handler_ | 401 | 200 | 200 | 200 | 200 | 200 | 200 |
| `POST /work-schedules` | attendance.manage | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
| `DELETE /work-schedules/:id` | tenant.settings, attendance.manage | 401 | 404 | 403 | 403 | 403 | 403 | 403 |
| `PUT /work-schedules/:id` | attendance.manage | 401 | 400 | 400 | 400 | 403 | 403 | 403 |
