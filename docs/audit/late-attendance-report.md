# Late attendance management – implementation & test report

_Generated 2026-12-05 10:54 UTC from executed tests. Nothing below is mocked: every result comes from the real API, database, job queue and mail delivery of a local test environment._

## Scope and rules followed
- Tested only in companies created for the test (`lt-8b7e1c` and `ltb-7ef5e9`) with dummy people and figures, on a **local** database. Ecomalign, other companies and the live Hostinger site were not accessed or changed.
- Built on the existing modules: late days are read from the existing attendance records, which already apply each person's shift assignment (and shift history), approved leave, holidays, weekly offs and attendance corrections. No second attendance or leave store was created. New tables only hold what did not exist: warnings/notices (with email delivery status) and proposed deductions.

## Summary
| | Count |
|---|---|
| Late attendance test cases | 30 |
| Passed | 30 |
| Failed | 0 |
| Blocked | 0 |

**Regression after the change:** 10 suites run against the final build: smoke 10/10, workflows 331/331, new features 92/92, finance 94/94, KPI 26/26, HR letters 74/74, shifts 73/73, overnight sign-out 15/15, security 94/95 cases (the one failure is the known forged-header rate-limit test when calling the API directly, mitigated on the live site by Hostinger's proxy), late attendance 30/30. API unit tests 154/154; typecheck clean.

**Email delivery results:** first warnings, repeated-violation notices and HR notices were delivered to the employee only (checked in the mail catcher: one email per warning, none to other employees). A rejected address was logged as FAILED with the server's error; after HR corrected the address a retry delivered exactly one email, and a second retry was refused because it was already sent.

**Payroll verification:** a pending deduction never reaches payroll; after HR approval the exact amount (half a day's basic: 105,000 ÷ 21 working days × 0.5 = 2,500) appears as "Late attendance deduction (1 day, approved by HR)", net pay drops by that amount, the deduction becomes PROCESSED when the run gets its final approval, and the next month's run does not deduct it again.

## How it works
1. **Detection** – after every attendance recalculation (biometric, app sign-in, corrections, leave decisions) the month is re-evaluated. A late day = checked in more than the grace period after the shift start, on a working day, not on approved leave / holiday / weekly off, and the check-in not set by an approved correction. At most one per person per day (one attendance record per day).
2. **First warning** – at the threshold (default 3 separate working days in a month) one warning email goes to that employee only, HR is notified in the portal, the employee gets an in-app notification. No deduction for these days. A database unique index makes a second warning for the same month impossible.
3. **Repeated violations** – every later late day in the month is flagged for HR with a **proposed** deduction (policy: share of a day, fixed amount or pay for the minutes late, or none). With "automatic" mode one repeated-violation notice is emailed per month; HR can issue more official notices (a request key stops double sends).
4. **HR approval** – only people with "Approve late deductions" can approve/reject (and may lower the amount); nobody can decide on their own salary; a decided item cannot be decided again. Only approved deductions are added to payroll and the salary slip; they become PROCESSED when payroll is finally approved.
5. **Corrections** – if a late day is corrected, becomes leave or a holiday, its pending proposal is cancelled automatically.

## Bugs found and fixed while testing
| Bug | Fix | Retest |
|---|---|---|
| A single check-in on a day of approved leave, a holiday or a weekly off was marked Late (and could count as a late day). | Such days keep their status (On leave / Holiday / Weekend) with 0 late minutes. | Unit test + LATE-FUN-10 ✅ |
| The "warned / repeated" filter on the late attendance list returned an error. | Rewritten with a proper SQL condition. | LATE-DASH-02 ✅ |
| Two identical notice requests at the same instant answered 201 and 409. | The second request now returns the notice the first created (one notice, one email). | LATE-FUN-06 ✅ |
| Attendance pushed by biometric devices failed (500) after adding late tracking: the late check looked up the company through the signed-in user, and devices have none. Found by the existing workflow suite. | The company now comes from the request context, which devices have. | Workflow suite 331/331 + new LATE-FUN-12b (device pushes 3 late days → warning emailed) ✅ |
| HR saw Approve/Reject on a deduction against their own salary (the server already refused it). | The row now says another HR approver decides. | Browser check ✅ + LATE-SEC-10 ✅ |

## Role access (enforced on the server; menus and buttons follow the same rules)
| Role | Dashboard & records | Warnings/notices | Issue notice / retry email | Deductions | Approve deductions | Policy & templates |
|---|---|---|---|---|---|---|
| Company Admin (CEO) | All | All | Yes | All | Yes | Edit |
| HR | All | All | Yes | All | Yes (not own salary) | View |
| Operations | All | All | No | View | No | No |
| Team Lead | Own team only | Own team | No | No | No | No |
| Employee | Own late days only (Attendance page) | Own | No | Own | No | No |

New permissions: “Manage late attendance” and “Approve late deductions” (Roles & permissions, Attendance & leave group). HR gets both by default (added to existing companies by the migration).

## Remaining limitations
- Late days are counted per calendar month (the payroll period); the threshold resets each month.
- Emails are plain text with the company name (the existing email system); there is no HTML letterhead.
- Dashboard numbers are for the selected month; there is no multi-month trend chart.
- Tested on the local development build (desktop, tablet and mobile widths in the browser); not on the live server.

## Test cases
| ID | Module | Scenario | Role | Steps | Expected | Actual | Permission | Result |
|---|---|---|---|---|---|---|---|---|
| LATE-SET-01 | Settings | Company Admin sets the late policy (grace 5 min, warning at 3 days, half a day per later late day) | Company Admin | GET /late/settings, PUT with grace 5, threshold 3, DAY_FRACTION 0.5 | Saved; defaults keep the email templates | 200; grace 5, threshold 3, subjects "Warning – Late Attendance (3 Late Days)" / "Notice – Repeated Late Attendance" | Allowed | ✅ Passed |
| LATE-SET-02 | Settings | Invalid policy values are refused | Company Admin | PUT with deductionValue 3 for DAY_FRACTION and a negative grace | 400 | 400, 400 | Denied | ✅ Passed |
| LATE-FUN-01 | Detection | On time (09:00) and within the 5-minute grace (09:04): not late | System | Punch Ehtisham 09:00 on 2 Nov and 09:04 on 3 Nov | No late record; day Present | 0 late records; 3 Nov PRESENT with 4 min measured |  | ✅ Passed |
| LATE-FUN-02 | Detection | Late on day 1 (09:20): recorded with shift, scheduled and actual time | System | Punch Lubna 09:20 on 2 Nov | 1 late day, 20 min, Morning 09:00 | {"n":1,"min":20,"sched":"09:00","actual":"09:20","shift":"Morning 9–5","dept":"Sales","count":1,"w":"NONE"} |  | ✅ Passed |
| LATE-FUN-03 | Detection | Late on day 2: count increases, no warning yet | System | Punch Lubna 09:15 on 3 Nov | 2 late days, no warning | 2 late days; warnings 0 |  | ✅ Passed |
| LATE-FUN-04 | Warning | Late on day 3: one warning email to that employee only, HR notified, no deduction | System | Punch Lubna 09:30 on 4 Nov; wait for the email job | WARNING row, email SENT to Lubna only, HR notification, 0 deductions | warning WARNING (SENT) to lubna@lt-8b7e1c.test; 1 email(s) sent in total; HR notified 1; employee notified 1; deductions 0 |  | ✅ Passed |
| LATE-FUN-05 | Repeat violation | Late again (day 4): violation recorded, repeat notice emailed, HR notified, deduction PENDING | System | Punch Lubna 09:25 on 5 Nov | REPEAT email, deduction pending = half a day | deductions [{"d":"2026-11-05","status":"PENDING","amount":2500,"p":2500}] (expected 2500); repeat emails 1; HR notified 1 |  | ✅ Passed |
| LATE-FUN-06 | Notices | HR issues an additional official notice (double click sends one) | HR | POST /late/notices twice with the same request key | NOTICE row + email; same request key returns the same notice | 201/201; 1 notice; email SENT; delivered 1 |  | ✅ Passed |
| LATE-PAY-01 | Payroll | A pending deduction is not in payroll | HR | HR creates the November payroll run | No late deduction line while pending | run 201; lines: BASIC |  | ✅ Passed |
| LATE-PAY-02 | Payroll | HR approves the deduction: exact amount on the salary slip, processed after final approval, not deducted twice | HR | HR approves; recalculate; HR submits; Company Admin + Operations approve; check slip and status; create December run | Line = approved amount; net reduced; status PROCESSED; next run has no repeat | approve 201; line "Late attendance deduction (1 day, approved by HR)" 2500; net 20000 → 17500; run APPROVED; deduction PROCESSED; employee sees slip true, PDF 200; December run line: false |  | ✅ Passed |
| LATE-FUN-09 | Duplicates | Repeated punches and parallel recalculation never create duplicate warnings, emails or deductions | System | Send the same 5 Nov punch again, recalculate November 5× in parallel | 1 WARNING, 1 REPEAT, 1 deduction per day | WARNING 1, REPEAT 1, deductions 1, warning emails 1 |  | ✅ Passed |
| LATE-FUN-10 | Exclusions | Approved leave, holidays, weekly offs and corrected attendance are not late days | HR / System | Saima: late 2 & 3 Nov (count); late on approved leave 9 Nov, holiday 10 Nov, Saturday 7 Nov, HR-corrected 11 Nov (excluded) | Only the 2 real late days count; no warning | late days 2 (2026-11-03, 2026-11-02); leave APPROVED; excluded: 2026-11-07 WEEKEND; 2026-11-09 ON_LEAVE; 2026-11-10 HOLIDAY; 2026-11-11 LATE corrected |  | ✅ Passed |
| LATE-FUN-11 | Shifts | Late is measured against each day’s assigned shift; a shift change keeps past days as they were | HR | Shifa on Evening (15:00): punch 15:20 on 2 Nov; HR moves her to Morning; recalculate November | Evening 15:20 = 20 min late; after moving to Morning the November record is unchanged | before 20 min vs 15:00 (Evening 3–9); after shift change 20 min vs 15:00 |  | ✅ Passed |
| LATE-FUN-12 | Email | Failed delivery is logged; after fixing the address a retry sends exactly one email | HR | Bilal (address rejected by the mail server) late 3 days; HR fixes the email; retry; retry again | FAILED with error → retry → SENT once; retry of a sent email refused | first: FAILED "Can't send mail - all recipients were rejected: 550 5.1.1 Ma"; retry 201 → SENT to bilal.fixed@lt-8b7e1c.test (2 attempts); retry of a sent email 400; delivered 1 |  | ✅ Passed |
| LATE-FUN-12b | Biometric | Late check-ins pushed by a biometric device are detected and warned like any other | Device (no user signed in) | Register a device; push 3 late check-ins for Danish from the device API (no signed-in user) | Device push accepted; warning created and emailed | device push 200; warning WARNING SENT (3 late days) |  | ✅ Passed |
| LATE-FUN-13 | Settings | Settings of one company do not affect another | Other company admin | GET /late/settings as company B | Company B keeps defaults (grace 0) | B grace 0, threshold 3 | Allowed | ✅ Passed |
| LATE-DASH-01 | Dashboard | Summary cards match the database | HR | GET /late/summary?period=2026-11 and compare with SQL | Each card equals a direct SQL count | dashboard {"lateEmployees":5,"atThreshold":3,"warningsIssued":3,"pendingHrActions":4,"pendingDeductions":0,"approvedDeductions":1} / database {"lateEmployees":5,"atThreshold":3,"warningsIssued":3,"pendingHrActions":4,"pendingDeductions":0,"approvedDeductions":1} |  | ✅ Passed |
| LATE-DASH-02 | Dashboard | Filters, search, sorting and paging return the right rows | HR | Filter by warning status, department, shift, search, date range; sort by minutes; page size 2 | Each filter returns only matching rows | {"threshold":true,"warned":true,"department":true,"shift":true,"search":true,"range":true,"sort":true,"paging":true} |  | ✅ Passed |
| LATE-EMP-01 | Employee view | An employee sees only their own late days, warnings and deductions | Employee | GET /late/me as Lubna, and with employeeId of Saima | Own data only; another employee id in the request is ignored | Lubna: 4 late days, 3 warnings, 1 deduction; with another id: same data; Ehtisham: 0/0 | Allowed (own only) | ✅ Passed |
| LATE-SEC-01 | Security | Employee cannot open the late dashboard, records, warnings or deductions | Employee | Employee cannot open the late dashboard, records, warnings or deductions | As described | 403, 403, 403, 403 | As expected | ✅ Passed |
| LATE-SEC-02 | Security | Employee cannot issue notices, approve deductions, retry emails or change settings | Employee | Employee cannot issue notices, approve deductions, retry emails or change settings | As described | 403, 403, 403, 403 | As expected | ✅ Passed |
| LATE-SEC-03 | Security | Operations can view late records but cannot issue notices, approve deductions or change settings | Operations | Operations can view late records but cannot issue notices, approve deductions or change settings | As described | 200, 200, 403, 403, 403 | As expected | ✅ Passed |
| LATE-SEC-04 | Security | HR cannot change the company late policy (Company Admin only) | HR | HR cannot change the company late policy (Company Admin only) | As described | 403 | As expected | ✅ Passed |
| LATE-SEC-05 | Security | Team Lead sees only their team, cannot approve deductions or issue notices | Team Lead | Team Lead sees only their team, cannot approve deductions or issue notices | As described | 200, 403, 403 | As expected | ✅ Passed |
| LATE-SEC-06 | Security | CEO sees the company summary | CEO (Company Admin) | CEO sees the company summary | As described | 200 | As expected | ✅ Passed |
| LATE-SEC-07 | Security | Signed-out requests are refused | Signed out | Signed-out requests are refused | As described | 401, 401, 401 | As expected | ✅ Passed |
| LATE-SEC-08 | Security | Another company cannot read or act on this company’s late data | Other company admin | Another company cannot read or act on this company’s late data | As described | 200, 200, 400, 400 | As expected | ✅ Passed |
| LATE-SEC-09 | Security | Two HR approvals of the same deduction at once: only one wins | HR | Make Lubna late on 6 Nov (new pending deduction); approve twice in parallel | One success, one ALREADY_DECIDED | 201  / 400 ALREADY_DECIDED |  | ✅ Passed |
| LATE-SEC-10 | Security | HR cannot approve a deduction on their own salary | HR | Make Hira (HR) late 4 days; Hira approves her own deduction | 403 | 403 You cannot decide a deduction on your own salary | Denied | ✅ Passed |
| LATE-SEC-11 | Audit | Audit trail records warnings, notices, deductions, decisions and settings with actor and time | System / HR / Admin | Query audit_logs for the test company | All actions present; system actions labelled | 16 entries; missing none; warning by system; decision by hira@lt-8b7e1c.test |  | ✅ Passed |
