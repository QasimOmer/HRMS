// Late attendance management: functional, payroll, email and security tests on dedicated test companies.
// Usage: API_URL=... node --env-file=test.env late-e2e.mjs <smoke.mjs> <pg module> <mail dir> <out.json>
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { Client, createCompany, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const pg = createRequire(import.meta.url)(process.argv[3]);
const MAIL = process.argv[4];
const OUT = process.argv[5];
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cases = [];
async function T(id, module, role, title, expected, fn) {
  const c = { id, module, role, title, expected, steps: [], actual: '', status: 'Blocked', permission: null };
  try {
    const r = await fn((s) => c.steps.push(s));
    c.status = r.ok ? 'Passed' : 'Failed';
    c.actual = r.actual;
    c.permission = r.permission ?? null;
  } catch (e) {
    c.actual = `Test error: ${e.message}`;
  }
  console.log(`${c.status === 'Passed' ? '✓' : c.status === 'Failed' ? '✗' : '!'} ${id} ${title} — ${c.actual}`);
  cases.push(c);
}
const ok = (cond, actual, permission) => ({ ok: !!cond, actual, permission });
async function login(ws, email, password) {
  const c = new Client();
  await c.get('/auth/csrf');
  const r = await c.post('/auth/login', { workspace: ws, email, password });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return c;
}
// Decoded emails: MIME encoded-word subjects (=?UTF-8?Q?…?= / ?B?) and quoted-printable bodies become plain text.
// Decoded emails: MIME encoded-word subjects and quoted-printable bodies become plain text (bytes first, UTF-8 once).
const qBytes = (t) => t.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const decodeMail = (raw) =>
  Buffer.from(
    qBytes(
      raw
        .replace(/\?=\r?\n[ \t]+=\?UTF-8\?[QB]\?/gi, '')
        .replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_, enc, txt) => (enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64').toString('latin1') : qBytes(txt.replace(/_/g, ' ')))),
    ),
    'latin1',
  ).toString('utf8');
const mails = (pred) => readdirSync(MAIL).filter((f) => f.endsWith('.json')).map((f) => { const m = JSON.parse(readFileSync(join(MAIL, f), 'utf8')); const raw = decodeMail(m.raw); return { ...m, raw, flat: raw.replace(/\s+/g, '') }; }).filter(pred);
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(500); } return v; };

/* ---------------- Setup ---------------- */
const pw = testPassword();
const ws = `lt-${randomBytes(3).toString('hex')}`;
const wsB = `ltb-${randomBytes(3).toString('hex')}`;
const platform = await platformClient();
const A = await createCompany(platform, { companyName: 'Late Audit Co', workspace: ws, adminName: 'Aamir Admin', email: `aamir@${ws}.test`, password: pw });
const B = await createCompany(platform, { companyName: 'Other Late Co', workspace: wsB, adminName: 'Basit Admin', email: `basit@${wsB}.test`, password: pw });
const companies = (await platform.get('/platform/companies')).data;
const tA = companies.find((c) => c.slug === ws).id;
const tB = companies.find((c) => c.slug === wsB).id;
const plans = (await platform.get('/platform/plans')).data;
const full = plans.sort((a, b) => b.modules.length - a.modules.length)[0];
for (const t of [tA, tB]) await platform.patch(`/platform/companies/${t}`, { planId: full.id });
await sleep(11_000);
const tz = (await q('select timezone from tenants where id = $1', [tA]))[0].timezone;
const local = (date, time) => {
  const guess = new Date(`${date}T${time}:00Z`);
  const g = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess).map((p) => [p.type, p.value]));
  return new Date(guess.getTime() - (new Date(`${g.year}-${g.month}-${g.day}T${g.hour}:${g.minute}:00Z`).getTime() - guess.getTime()));
};

const depts = (await A.get('/departments')).data;
const sales = depts.find((d) => d.code === 'SALES');
const hrD = depts.find((d) => d.code === 'HR') ?? depts.find((d) => d.code !== 'SALES');
const lv = async (d) => (await A.get(`/levels?departmentId=${d.id}`)).data;
const L = { s: await lv(sales), h: await lv(hrD) };
const allDays = [0, 1, 2, 3, 4, 5, 6];
const mkShift = async (name, s, e) => (await A.post('/work-schedules', { name, startTime: s, endTime: e, breakMinutes: 60, workingDays: [1, 2, 3, 4, 5], isDefault: false, isActive: true })).data;
const morning = await mkShift('Morning 9–5', '09:00', '17:00');
const evening = (await A.post('/work-schedules', { name: 'Evening 3–9', startTime: '15:00', endTime: '21:00', breakMinutes: 0, workingDays: allDays, isDefault: false, isActive: true })).data;
const mk = async (name, local, dept, levels, roles, extra = {}) => {
  const r = await A.post('/employees', { fullName: name, email: `${local}@${ws}.test`, departmentId: dept.id, levelId: levels[1].id, designation: 'Staff', joiningDate: '2026-10-01', roles, sendInvite: false, password: pw, mustChangePassword: false, basicSalary: 105000, workScheduleId: morning.id, ...extra });
  if (r.status !== 201) throw new Error(`create ${name}: ${JSON.stringify(r.data)}`);
  await q('update employees set onboarding_completed_at = now() where id = $1', [r.data.id]);
  return r.data;
};
const P = {
  hr: await mk('Hira HR', 'hira', hrD, L.h, ['HR']),
  ops: await mk('Osman Ops', 'osman', hrD, L.h, ['OPERATIONS']),
  ceo: await mk('Chaudhry CEO', 'chaudhry', hrD, L.h, ['SUPER_ADMIN'], { hierarchyTier: 'CEO' }),
  tl: await mk('Talat Lead', 'talat', sales, L.s, ['TEAM_LEAD']),
  late: await mk('Lubna Late', 'lubna', sales, L.s, ['EMPLOYEE']),
  ontime: await mk('Ehtisham OnTime', 'ehtisham', sales, L.s, ['EMPLOYEE']),
  bounce: await mk('Bilal Bounce', 'bounce.bilal', sales, L.s, ['EMPLOYEE']),
  excl: await mk('Saima Exclusions', 'saima', hrD, L.h, ['EMPLOYEE']),
  shift: await mk('Shifa Shift', 'shifa', sales, L.s, ['EMPLOYEE'], { workScheduleId: evening.id }),
};
const team = await A.post('/teams', { name: 'Sales Floor', departmentId: sales.id, leadEmployeeId: P.tl.id });
for (const e of [P.late, P.ontime, P.bounce]) await A.post(`/teams/${team.data.id}/members`, { employeeId: e.id });

const U = { admin: A, hr: await login(ws, `hira@${ws}.test`, pw), ops: await login(ws, `osman@${ws}.test`, pw), ceo: await login(ws, `chaudhry@${ws}.test`, pw), tl: await login(ws, `talat@${ws}.test`, pw), late: await login(ws, `lubna@${ws}.test`, pw) };
await sleep(61_000);
U.ontime = await login(ws, `ehtisham@${ws}.test`, pw);
U.bAdmin = B;
const anon = new Client();
await anon.get('/auth/csrf');

const punch = (e, date, time) => A.post('/attendance/punches', { employeeId: e.id, at: local(date, time).toISOString(), type: 'IN' });
const out = (e, date, time) => A.post('/attendance/punches', { employeeId: e.id, at: local(date, time).toISOString(), type: 'OUT' });
const PERIOD = '2026-11';
const lateRows = async (empId) => (await U.hr.get(`/late/records?employeeId=${empId}&period=${PERIOD}&pageSize=100`)).data;
const warns = (empId) => q('select kind, email_status, email_to, late_days, late_dates, issued_by_user_id from late_warnings where tenant_id = $1 and employee_id = $2 order by created_at', [tA, empId]);
const deds = (empId) => q('select late_date::text d, status, amount::float, proposed_amount::float p from late_deductions where tenant_id = $1 and employee_id = $2 order by late_date', [tA, empId]);

/* ---------------- Settings ---------------- */
await T('LATE-SET-01', 'Settings', 'Company Admin', 'Company Admin sets the late policy (grace 5 min, warning at 3 days, half a day per later late day)', 'Saved; defaults keep the email templates', async (s) => {
  s('GET /late/settings, PUT with grace 5, threshold 3, DAY_FRACTION 0.5');
  const cur = (await A.get('/late/settings')).data;
  const r = await A.put('/late/settings', { ...cur, graceMinutes: 5, warningThreshold: 3, deductionType: 'DAY_FRACTION', deductionValue: 0.5, repeatNotice: 'AUTO', autoProposeDeductions: true });
  return ok(r.status === 200 && r.data.graceMinutes === 5 && r.data.warningSubject === 'Warning – Late Attendance (3 Late Days)' && r.data.repeatSubject === 'Notice – Repeated Late Attendance', `${r.status}; grace ${r.data.graceMinutes}, threshold ${r.data.warningThreshold}, subjects "${r.data.warningSubject}" / "${r.data.repeatSubject}"`, 'Allowed');
});
await T('LATE-SET-02', 'Settings', 'Company Admin', 'Invalid policy values are refused', '400', async (s) => {
  s('PUT with deductionValue 3 for DAY_FRACTION and a negative grace');
  const cur = (await A.get('/late/settings')).data;
  const a = await A.put('/late/settings', { ...cur, deductionValue: 3 });
  const b = await A.put('/late/settings', { ...cur, graceMinutes: -1 });
  return ok(a.status === 400 && b.status === 400, `${a.status}, ${b.status}`, 'Denied');
});

/* ---------------- 1–5: detection, warning, repeat ---------------- */
await T('LATE-FUN-01', 'Detection', 'System', 'On time (09:00) and within the 5-minute grace (09:04): not late', 'No late record; day Present', async (s) => {
  s('Punch Ehtisham 09:00 on 2 Nov and 09:04 on 3 Nov');
  await punch(P.ontime, '2026-11-02', '09:00'); await out(P.ontime, '2026-11-02', '17:30');
  await punch(P.ontime, '2026-11-03', '09:04'); await out(P.ontime, '2026-11-03', '17:30');
  const r = await lateRows(P.ontime.id);
  const st = (await q("select status, late_minutes from attendance_days where employee_id = $1 and date = '2026-11-03'", [P.ontime.id]))[0];
  return ok(r.total === 0 && st.status === 'PRESENT' && st.late_minutes === 4, `${r.total} late records; 3 Nov ${st.status} with ${st.late_minutes} min measured`);
});
await T('LATE-FUN-02', 'Detection', 'System', 'Late on day 1 (09:20): recorded with shift, scheduled and actual time', '1 late day, 20 min, Morning 09:00', async (s) => {
  s('Punch Lubna 09:20 on 2 Nov');
  await punch(P.late, '2026-11-02', '09:20'); await out(P.late, '2026-11-02', '17:30');
  const r = (await lateRows(P.late.id)).items;
  const x = r[0];
  return ok(r.length === 1 && x.lateMinutes === 20 && x.scheduledStart === '09:00' && x.checkInTime === '09:20' && x.shiftName === 'Morning 9–5' && x.departmentName === sales.name && x.employeeCode && x.monthLateDays === 1 && x.warningStatus === 'NONE', JSON.stringify({ n: r.length, min: x?.lateMinutes, sched: x?.scheduledStart, actual: x?.checkInTime, shift: x?.shiftName, dept: x?.departmentName, count: x?.monthLateDays, w: x?.warningStatus }));
});
await T('LATE-FUN-03', 'Detection', 'System', 'Late on day 2: count increases, no warning yet', '2 late days, no warning', async (s) => {
  s('Punch Lubna 09:15 on 3 Nov');
  await punch(P.late, '2026-11-03', '09:15'); await out(P.late, '2026-11-03', '17:30');
  const r = await lateRows(P.late.id);
  return ok(r.total === 2 && r.items[0].monthLateDays === 2 && (await warns(P.late.id)).length === 0, `${r.total} late days; warnings ${(await warns(P.late.id)).length}`);
});
await T('LATE-FUN-04', 'Warning', 'System', 'Late on day 3: one warning email to that employee only, HR notified, no deduction', 'WARNING row, email SENT to Lubna only, HR notification, 0 deductions', async (s) => {
  s('Punch Lubna 09:30 on 4 Nov; wait for the email job');
  const before = mails((m) => m.to.some((t) => t.includes(`@${ws}.test`))).length;
  await punch(P.late, '2026-11-04', '09:30'); await out(P.late, '2026-11-04', '17:30');
  const w = await until(async () => { const r = await warns(P.late.id); return r[0]?.email_status === 'SENT' && r; });
  const sent = mails((m) => m.flat.includes('Warning–LateAttendance(3LateDays)') && m.to.some((t) => t.includes(`@${ws}.test`)));
  const newMails = mails((m) => m.to.some((t) => t.includes(`@${ws}.test`))).length - before;
  const hrNote = await q("select title from notifications where tenant_id = $1 and type = 'late.warning' and user_id = $2", [tA, P.hr.userId]);
  const empNote = await q("select title from notifications where tenant_id = $1 and type = 'late.warning' and user_id = $2", [tA, P.late.userId]);
  const raw = sent.at(-1)?.raw ?? '';
  return ok(w && w.length === 1 && w[0].kind === 'WARNING' && w[0].late_days === 3 && sent.length === 1 && sent[0].to.every((t) => t.includes(`lubna@${ws}`)) && newMails === 1 && hrNote.length === 1 && empNote.length === 1 && (await deds(P.late.id)).length === 0 && /Lubna Late/.test(raw) && /4 November 2026/.test(raw) && /salary deductions/.test(raw),
    `warning ${w?.[0]?.kind} (${w?.[0]?.email_status}) to ${w?.[0]?.email_to}; ${newMails} email(s) sent in total; HR notified ${hrNote.length}; employee notified ${empNote.length}; deductions ${(await deds(P.late.id)).length}`);
});
let dedId;
await T('LATE-FUN-05', 'Repeat violation', 'System', 'Late again (day 4): violation recorded, repeat notice emailed, HR notified, deduction PENDING', 'REPEAT email, deduction pending = half a day', async (s) => {
  s('Punch Lubna 09:25 on 5 Nov');
  await punch(P.late, '2026-11-05', '09:25'); await out(P.late, '2026-11-05', '17:30');
  const w = await until(async () => { const r = await warns(P.late.id); return r.find((x) => x.kind === 'REPEAT' && x.email_status === 'SENT') && r; });
  const d = await deds(P.late.id);
  const working = 21; // Mon–Fri in November 2026
  const expected = Math.round((105000 / working) * 0.5 * 100) / 100;
  const hrNote = await q("select title from notifications where tenant_id = $1 and type = 'late.violation' and user_id = $2", [tA, P.hr.userId]);
  dedId = (await q('select id from late_deductions where employee_id = $1', [P.late.id]))[0]?.id;
  const repeatMail = mails((m) => m.flat.includes('Notice–RepeatedLateAttendance') && m.to.some((t) => t.includes(`lubna@${ws}`)));
  return ok(w && d.length === 1 && d[0].d === '2026-11-05' && d[0].status === 'PENDING' && d[0].amount === expected && hrNote.length === 1 && repeatMail.length === 1, `deductions ${JSON.stringify(d)} (expected ${expected}); repeat emails ${repeatMail.length}; HR notified ${hrNote.length}`);
});
await T('LATE-FUN-06', 'Notices', 'HR', 'HR issues an additional official notice (double click sends one)', 'NOTICE row + email; same request key returns the same notice', async (s) => {
  s('POST /late/notices twice with the same request key');
  const key = randomBytes(12).toString('hex');
  const body = { employeeId: P.late.id, period: PERIOD, subject: 'Official notice – attendance', body: 'Dear [Employee Name], you were late on [Late Days] days in [Month]:\n[Late Dates]\nPlease meet HR.', requestKey: key };
  const [a, b] = await Promise.all([U.hr.post('/late/notices', body), U.hr.post('/late/notices', body)]);
  const rows = (await warns(P.late.id)).filter((x) => x.kind === 'NOTICE');
  const sent = await until(async () => (await warns(P.late.id)).find((x) => x.kind === 'NOTICE' && x.email_status === 'SENT'));
  const m = mails((x) => x.raw.includes('Official notice') && x.to.some((t) => t.includes(`lubna@${ws}`)));
  return ok(a.status < 300 && b.status < 300 && rows.length === 1 && sent && m.length === 1 && rows[0].issued_by_user_id === P.hr.userId, `${a.status}/${b.status}; ${rows.length} notice; email ${sent?.email_status}; delivered ${m.length}`);
});

/* ---------------- Approvals workflow (existing engine, inbox and notifications) ---------------- */
await T('LATE-APR-01', 'Approvals', 'HR', 'The repeated violation’s deduction appears in HR’s existing Approvals inbox', 'Inbox item LATE_DEDUCTION at the HR step; approver notification; workflow submission recorded', async (s) => {
  s('GET /approvals/inbox as Hira (HR); check notifications and approval_actions');
  const inbox = (await U.hr.get('/approvals/inbox')).data;
  const item = inbox.find((i) => i.workflow === 'LATE_DEDUCTION' && i.id === dedId);
  const note = await q("select title from notifications where tenant_id = $1 and user_id = $2 and type = 'approval.late_deduction'", [tA, P.hr.userId]);
  const sub = await q("select action, step, actor_user_id from approval_actions where tenant_id = $1 and entity_id = $2 order by created_at", [tA, dedId]);
  return ok(item && item.employeeId === P.late.id && item.step === 'HR' && item.link.includes('/late-attendance') && note.length >= 1 && sub[0]?.action === 'SUBMIT' && sub[0].step === 'HR', `inbox: ${item ? `${item.label} for ${item.employeeName} at ${item.step}` : 'missing'}; approver notifications ${note.length}; workflow ${sub.map((x) => `${x.action}/${x.step}/${x.actor_user_id ? 'user' : 'system'}`).join(', ')}`, 'Allowed');
});
await T('LATE-APR-02', 'Approvals', 'Operations / Team Lead / Employee', 'Only deduction approvers see it in their Approvals inbox', 'Not in the inbox of Operations, the Team Lead or the employee', async (s) => {
  s('GET /approvals/inbox as Osman (Operations), Talat (Team Lead) and Lubna (employee)');
  const has = async (c) => (await c.get('/approvals/inbox')).data.some((i) => i.workflow === 'LATE_DEDUCTION');
  const r = [await has(U.ops), await has(U.tl), await has(U.late)];
  return ok(r.every((x) => !x), `Operations ${r[0]}, Team Lead ${r[1]}, employee ${r[2]}`, 'Denied');
});
await T('LATE-APR-03', 'Approvals', 'HR', 'HR can lower but not raise the policy amount', 'Raising refused (400 AMOUNT_TOO_HIGH); nothing changes', async (s) => {
  s('Approve with an amount above the proposal');
  const r = await U.hr.post(`/late/deductions/${dedId}/decision`, { approve: true, amount: 999999 });
  const st = (await deds(P.late.id))[0];
  return ok(r.status === 400 && r.data.code === 'AMOUNT_TOO_HIGH' && st.status === 'PENDING', `${r.status} ${r.data.code}; still ${st.status}`, 'Denied');
});

/* ---------------- 7–8: payroll ---------------- */
let run;
await T('LATE-PAY-01', 'Payroll', 'HR', 'A pending deduction is not in payroll', 'No late deduction line while pending', async (s) => {
  s('HR creates the November payroll run');
  run = await U.hr.post('/payroll/runs', { period: PERIOD });
  const slip = (await U.hr.get(`/payroll/runs/${run.data.id}`)).data.payslips.find((p) => p.employeeId === P.late.id);
  return ok(run.status === 201 && !slip.lines.some((l) => l.code === 'LATE_ATTENDANCE'), `run ${run.status}; lines: ${slip.lines.map((l) => l.code).join(',')}`);
});
await T('LATE-PAY-02', 'Payroll', 'HR', 'HR approves the deduction: exact amount on the salary slip, processed after final approval, not deducted twice', 'Line = approved amount; net reduced; status PROCESSED; next run has no repeat', async (s) => {
  s('HR approves; recalculate; HR submits; Company Admin + Operations approve; check slip and status; create December run');
  const dec = await U.hr.post(`/late/deductions/${dedId}/decision`, { approve: true, note: 'Policy applied' });
  const before = (await U.hr.get(`/payroll/runs/${run.data.id}`)).data.payslips.find((p) => p.employeeId === P.late.id);
  await U.hr.post(`/payroll/runs/${run.data.id}/recalculate`);
  const after = (await U.hr.get(`/payroll/runs/${run.data.id}`)).data.payslips.find((p) => p.employeeId === P.late.id);
  const line = after.lines.find((l) => l.code === 'LATE_ATTENDANCE');
  await U.hr.post(`/payroll/runs/${run.data.id}/submit`);
  await A.post(`/payroll/runs/${run.data.id}/decision`, { approve: true });
  const fin = await U.ops.post(`/payroll/runs/${run.data.id}/decision`, { approve: true });
  const st = (await deds(P.late.id))[0];
  const mine = (await U.late.get('/payroll/me/payslips')).data;
  const slipMine = (mine.items ?? mine).find((p) => p.period === PERIOD);
  const pdf = await fetch(`${process.env.API_URL}/payroll/payslips/${after.id}/pdf`, { headers: { cookie: [...U.late.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const dec2 = await U.hr.post('/payroll/runs', { period: '2026-12' });
  const decSlip = (await U.hr.get(`/payroll/runs/${dec2.data.id}`)).data.payslips.find((p) => p.employeeId === P.late.id);
  return ok(dec.status < 300 && line && line.amount === st.amount && Math.abs(before.net - after.net - st.amount) < 0.01 && fin.data?.status === 'APPROVED' && st.status === 'PROCESSED' && slipMine && pdf.status === 200 && !decSlip.lines.some((l) => l.code === 'LATE_ATTENDANCE'),
    `approve ${dec.status}; line "${line?.label}" ${line?.amount}; net ${before.net} → ${after.net}; run ${fin.data?.status}; deduction ${st.status}; employee sees slip ${!!slipMine}, PDF ${pdf.status}; December run line: ${decSlip.lines.some((l) => l.code === 'LATE_ATTENDANCE')}`);
});

await T('LATE-APR-04', 'Approvals', 'HR', 'After HR approves, the item leaves the inbox and the decision is in the workflow history', 'Not in inbox; APPROVE action by Hira; employee notified', async (s) => {
  s('GET /approvals/inbox as HR; read approval_actions and the employee’s notifications');
  const inbox = (await U.hr.get('/approvals/inbox')).data;
  const acts = await q('select action, actor_user_id from approval_actions where tenant_id = $1 and entity_id = $2 order by created_at', [tA, dedId]);
  const emp = await q("select title from notifications where tenant_id = $1 and user_id = $2 and type = 'decision.late_deduction'", [tA, P.late.userId]);
  return ok(!inbox.some((i) => i.id === dedId) && acts.some((a) => a.action === 'APPROVE' && a.actor_user_id === P.hr.userId) && emp.length === 1, `in inbox: ${inbox.some((i) => i.id === dedId)}; history ${acts.map((a) => a.action).join(' → ')}; employee notified ${emp.length}`, 'Allowed');
});

/* ---------------- 9: duplicates ---------------- */
await T('LATE-FUN-09', 'Duplicates', 'System', 'Repeated punches and parallel recalculation never create duplicate warnings, emails or deductions', '1 WARNING, 1 REPEAT, 1 deduction per day', async (s) => {
  s('Send the same 5 Nov punch again, recalculate November 5× in parallel');
  await punch(P.late, '2026-11-05', '09:25');
  await Promise.all(Array.from({ length: 5 }, () => U.hr.post('/attendance/recompute', { employeeId: P.late.id, from: '2026-11-01', to: '2026-11-30' })));
  await sleep(1500);
  const w = await warns(P.late.id);
  const d = await deds(P.late.id);
  const m = mails((x) => x.to.some((t) => t.includes(`lubna@${ws}`)) && x.flat.includes('LateAttendance(3LateDays)'));
  return ok(w.filter((x) => x.kind === 'WARNING').length === 1 && w.filter((x) => x.kind === 'REPEAT').length === 1 && d.length === 1 && m.length === 1, `WARNING ${w.filter((x) => x.kind === 'WARNING').length}, REPEAT ${w.filter((x) => x.kind === 'REPEAT').length}, deductions ${d.length}, warning emails ${m.length}`);
});

/* ---------------- 10: exclusions ---------------- */
await T('LATE-FUN-10', 'Exclusions', 'HR / System', 'Approved leave, holidays, weekly offs and corrected attendance are not late days', 'Only the 2 real late days count; no warning', async (s) => {
  s('Saima: late 2 & 3 Nov (count); late on approved leave 9 Nov, holiday 10 Nov, Saturday 7 Nov, HR-corrected 11 Nov (excluded)');
  await punch(P.excl, '2026-11-02', '09:30'); await out(P.excl, '2026-11-02', '17:30');
  await punch(P.excl, '2026-11-03', '09:30'); await out(P.excl, '2026-11-03', '17:30');
  await punch(P.excl, '2026-11-07', '10:00'); await out(P.excl, '2026-11-07', '14:00');
  await U.hr.post('/holidays', { name: 'Audit holiday', date: '2026-11-10', type: 'COMPANY' });
  await punch(P.excl, '2026-11-10', '10:00'); await out(P.excl, '2026-11-10', '14:00');
  const E = await login(ws, `saima@${ws}.test`, pw);
  const lt = (await E.get('/leave/types')).data[0];
  const lr = await E.post('/leave/requests', { leaveTypeId: lt.id, startDate: '2026-11-09', endDate: '2026-11-09', reason: 'Approved leave (audit)' });
  await A.post(`/leave/requests/${lr.data.id}/decision`, { approve: true });
  const fin = await U.hr.post(`/leave/requests/${lr.data.id}/decision`, { approve: true });
  const leaveStatus = (await q('select status from leave_requests where id = $1', [lr.data.id]))[0]?.status;
  await punch(P.excl, '2026-11-09', '10:00');
  await U.hr.post('/attendance/days/correct', { employeeId: P.excl.id, date: '2026-11-11', checkIn: '09:45', checkOut: '17:30', note: 'Approved: traffic accident' });
  const r = await lateRows(P.excl.id);
  const st = await q("select date::text, status, check_in_corrected c from attendance_days where employee_id = $1 and date in ('2026-11-07','2026-11-09','2026-11-10','2026-11-11') order by date", [P.excl.id]);
  return ok(r.total === 2 && (await warns(P.excl.id)).length === 0, `late days ${r.total} (${r.items.map((x) => x.date).join(', ')}); leave ${leaveStatus}; excluded: ${st.map((x) => `${x.date} ${x.status}${x.c ? ' corrected' : ''}`).join('; ')}`);
});

/* ---------------- 11: shifts ---------------- */
await T('LATE-FUN-11', 'Shifts', 'HR', 'Late is measured against each day’s assigned shift; a shift change keeps past days as they were', 'Evening 15:20 = 20 min late; after moving to Morning the November record is unchanged', async (s) => {
  s('Shifa on Evening (15:00): punch 15:20 on 2 Nov; HR moves her to Morning; recalculate November');
  await punch(P.shift, '2026-11-02', '15:20'); await out(P.shift, '2026-11-02', '21:00');
  const before = (await lateRows(P.shift.id)).items[0];
  await U.hr.put(`/employees/${P.shift.id}/shift`, { workScheduleId: morning.id });
  await U.hr.post('/attendance/recompute', { employeeId: P.shift.id, from: '2026-11-01', to: '2026-11-30' });
  const after = (await lateRows(P.shift.id)).items[0];
  return ok(before?.lateMinutes === 20 && before.scheduledStart === '15:00' && before.shiftName === 'Evening 3–9' && after?.lateMinutes === 20 && after.scheduledStart === '15:00', `before ${before?.lateMinutes} min vs ${before?.scheduledStart} (${before?.shiftName}); after shift change ${after?.lateMinutes} min vs ${after?.scheduledStart}`);
});

/* ---------------- 12: failed email + safe retry ---------------- */
await T('LATE-FUN-12', 'Email', 'HR', 'Failed delivery is logged; after fixing the address a retry sends exactly one email', 'FAILED with error → retry → SENT once; retry of a sent email refused', async (s) => {
  s('Bilal (address rejected by the mail server) late 3 days; HR fixes the email; retry; retry again');
  for (const d of ['2026-11-02', '2026-11-03', '2026-11-04']) { await punch(P.bounce, d, '09:40'); await out(P.bounce, d, '17:30'); }
  const failed = await until(async () => (await q("select id, email_status, email_error, email_attempts from late_warnings where employee_id = $1 and kind = 'WARNING'", [P.bounce.id]))[0]?.email_status === 'FAILED' && (await q("select id, email_status, email_error, email_attempts from late_warnings where employee_id = $1 and kind = 'WARNING'", [P.bounce.id]))[0]);
  await U.hr.patch(`/employees/${P.bounce.id}`, { email: `bilal.fixed@${ws}.test` });
  const r1 = await U.hr.post(`/late/warnings/${failed.id}/retry`);
  const sent = await until(async () => (await q('select email_status, email_to from late_warnings where id = $1', [failed.id]))[0].email_status === 'SENT');
  await sleep(35_000); // let the automatic retry (30 s backoff) run too
  const r2 = await U.hr.post(`/late/warnings/${failed.id}/retry`);
  const delivered = mails((m) => m.to.some((t) => t.includes(`bilal.fixed@${ws}`)) && m.flat.includes('LateAttendance(3LateDays)'));
  const row = (await q('select email_status, email_to, email_attempts from late_warnings where id = $1', [failed.id]))[0];
  return ok(failed && /550|reject|bounce|Recipient/i.test(failed.email_error ?? '') && r1.status < 300 && sent && r2.status === 400 && delivered.length === 1 && row.email_to.includes('bilal.fixed'), `first: ${failed?.email_status} "${(failed?.email_error ?? '').slice(0, 60)}"; retry ${r1.status} → ${row.email_status} to ${row.email_to} (${row.email_attempts} attempts); retry of a sent email ${r2.status}; delivered ${delivered.length}`);
});

await T('LATE-FUN-12b', 'Biometric', 'Device (no user signed in)', 'Late check-ins pushed by a biometric device are detected and warned like any other', 'Device push accepted; warning created and emailed', async (s) => {
  s('Register a device; push 3 late check-ins for Danish from the device API (no signed-in user)');
  const dn = await mk('Danish Device', 'danish', sales, L.s, ['EMPLOYEE']);
  const dev = await A.post('/attendance/devices', { name: 'Front door (audit)' });
  const at = (d, t) => local(d, t).toISOString();
  const res = await fetch(`${process.env.API_URL}/attendance/device/punches`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.data.apiKey }, body: JSON.stringify({ punches: ['2026-11-16', '2026-11-17', '2026-11-18'].flatMap((d) => [{ employeeCode: dn.employeeCode, at: at(d, '09:35') }, { employeeCode: dn.employeeCode, at: at(d, '17:40') }]) }) });
  const w = await until(async () => (await warns(dn.id)).find((x) => x.kind === 'WARNING' && x.email_status === 'SENT'));
  return ok(res.status < 300 && w && w.late_days === 3, `device push ${res.status}; warning ${w?.kind} ${w?.email_status} (${w?.late_days} late days)`);
});

/* ---------------- 13: company isolation of settings ---------------- */
await T('LATE-FUN-13', 'Settings', 'Other company admin', 'Settings of one company do not affect another', 'Company B keeps defaults (grace 0)', async (s) => {
  s('GET /late/settings as company B');
  const r = await U.bAdmin.get('/late/settings');
  return ok(r.data.graceMinutes === 0 && r.data.warningThreshold === 3, `B grace ${r.data.graceMinutes}, threshold ${r.data.warningThreshold}`, 'Allowed');
});

/* ---------------- 14: dashboard ---------------- */
await T('LATE-DASH-01', 'Dashboard', 'HR', 'Summary cards match the database', 'Each card equals a direct SQL count', async (s) => {
  s('GET /late/summary?period=2026-11 and compare with SQL');
  const sm = (await U.hr.get(`/late/summary?period=${PERIOD}`)).data;
  const per = await q(`select employee_id, count(*)::int n from attendance_days where tenant_id = $1 and date between '2026-11-01' and '2026-11-30' and check_in is not null and not check_in_corrected and late_minutes > 5 and status not in ('ON_LEAVE','HALF_DAY','HOLIDAY','WEEKEND','ABSENT') group by employee_id`, [tA]);
  const w = (await q(`select count(*) filter (where kind='WARNING')::int w, count(*) filter (where hr_status='OPEN')::int o, count(*) filter (where email_status='FAILED')::int f from late_warnings where tenant_id = $1 and period = $2`, [tA, PERIOD]))[0];
  const d = (await q(`select count(*) filter (where status='PENDING')::int p, count(*) filter (where status in ('APPROVED','PROCESSED'))::int a from late_deductions where tenant_id = $1 and period = $2`, [tA, PERIOD]))[0];
  const exp = { lateEmployees: per.length, atThreshold: per.filter((r) => r.n >= 3).length, warningsIssued: w.w, pendingHrActions: w.o + w.f, pendingDeductions: d.p, approvedDeductions: d.a };
  const got = Object.fromEntries(Object.keys(exp).map((k) => [k, sm[k]]));
  return ok(JSON.stringify(got) === JSON.stringify(exp), `dashboard ${JSON.stringify(got)} / database ${JSON.stringify(exp)}`);
});
await T('LATE-DASH-02', 'Dashboard', 'HR', 'Filters, search, sorting and paging return the right rows', 'Each filter returns only matching rows', async (s) => {
  s('Filter by warning status, department, shift, search, date range; sort by minutes; page size 2');
  const g = async (qs) => (await U.hr.get(`/late/records?period=${PERIOD}&pageSize=100&${qs}`)).data;
  const thr = await g('warning=THRESHOLD');
  const warned = await g('warning=WARNED');
  const dep = await g(`departmentId=${hrD.id}`);
  const sh = await g(`shiftId=${evening.id}`);
  const se = await g('search=lubna');
  const rng = await g('from=2026-11-03&to=2026-11-03');
  const sorted = await g('sort=minutes_desc');
  const p1 = (await U.hr.get(`/late/records?period=${PERIOD}&pageSize=2&page=1`)).data; const p2 = (await U.hr.get(`/late/records?period=${PERIOD}&pageSize=2&page=2`)).data;
  const warnedIds = (await q("select employee_id from late_warnings where tenant_id = $1 and period = $2 and kind = 'WARNING'", [tA, PERIOD])).map((r) => r.employee_id);
  const checks = {
    threshold: thr.items.every((r) => r.monthLateDays >= 3) && thr.items.some((r) => r.employeeId === P.late.id) && !thr.items.some((r) => r.employeeId === P.excl.id),
    warned: warned.items.length > 0 && warned.items.every((r) => warnedIds.includes(r.employeeId)),
    department: dep.items.length > 0 && dep.items.every((r) => r.departmentName === hrD.name),
    shift: sh.items.length === 1 && sh.items[0].employeeId === P.shift.id,
    search: se.items.length > 0 && se.items.every((r) => r.fullName === 'Lubna Late'),
    range: rng.items.every((r) => r.date === '2026-11-03') && rng.items.length >= 3,
    sort: sorted.items.every((r, i, a) => i === 0 || a[i - 1].lateMinutes >= r.lateMinutes),
    paging: p1.items.length === 2 && p2.items.length === 2 && p1.items[0].id !== p2.items[0].id && p1.total === sorted.total,
  };
  return ok(Object.values(checks).every(Boolean), JSON.stringify(checks));
});

/* ---------------- 15: employee view ---------------- */
await T('LATE-EMP-01', 'Employee view', 'Employee', 'An employee sees only their own late days, warnings and deductions', 'Own data only; another employee id in the request is ignored', async (s) => {
  s('GET /late/me as Lubna, and with employeeId of Saima');
  const me = (await U.late.get(`/late/me?period=${PERIOD}`)).data;
  const tamper = (await U.late.get(`/late/me?period=${PERIOD}&employeeId=${P.excl.id}`)).data;
  const other = (await U.ontime.get(`/late/me?period=${PERIOD}`)).data;
  return ok(me.lateDays.length === 4 && me.warnings.length === 3 && me.deductions.length === 1 && JSON.stringify(tamper.lateDays) === JSON.stringify(me.lateDays) && other.lateDays.length === 0 && other.warnings.length === 0, `Lubna: ${me.lateDays.length} late days, ${me.warnings.length} warnings, ${me.deductions.length} deduction; with another id: same data; Ehtisham: ${other.lateDays.length}/${other.warnings.length}`, 'Allowed (own only)');
});

/* ---------------- Roles & security ---------------- */
const st = (r) => r.status;
const rolesMatrix = [
  ['LATE-SEC-01', 'Employee', 'Employee cannot open the late dashboard, records, warnings or deductions', async () => [await U.late.get('/late/summary'), await U.late.get('/late/records'), await U.late.get('/late/warnings'), await U.late.get('/late/deductions')], (rs) => rs.every((r) => r.status === 403)],
  ['LATE-SEC-02', 'Employee', 'Employee cannot issue notices, approve deductions, retry emails or change settings', async () => [await U.late.post('/late/notices', { employeeId: P.ontime.id, period: PERIOD, subject: 'Fake notice', body: 'Fake notice body text', requestKey: randomBytes(8).toString('hex') }), await U.late.post(`/late/deductions/${dedId}/decision`, { approve: false }), await U.late.post(`/late/warnings/${randomUUID()}/retry`), await U.late.put('/late/settings', {})], (rs) => rs.every((r) => r.status === 403)],
  ['LATE-SEC-03', 'Operations', 'Operations can view late records but cannot issue notices, approve deductions or change settings', async () => [await U.ops.get(`/late/summary?period=${PERIOD}`), await U.ops.get(`/late/records?period=${PERIOD}`), await U.ops.post('/late/notices', { employeeId: P.late.id, period: PERIOD, subject: 'Ops notice', body: 'Ops notice body text', requestKey: randomBytes(8).toString('hex') }), await U.ops.post(`/late/deductions/${dedId}/decision`, { approve: true }), await U.ops.put('/late/settings', {})], (rs) => rs[0].status === 200 && rs[1].status === 200 && rs.slice(2).every((r) => r.status === 403)],
  ['LATE-SEC-04', 'HR', 'HR cannot change the company late policy (Company Admin only)', async () => [await U.hr.put('/late/settings', { ...(await U.hr.get('/late/settings')).data, graceMinutes: 30 })], (rs) => rs[0].status === 403],
  ['LATE-SEC-05', 'Team Lead', 'Team Lead sees only their team, cannot approve deductions or issue notices', async () => { const r = await U.tl.get(`/late/records?period=${PERIOD}&pageSize=100`); return [r, await U.tl.post(`/late/deductions/${dedId}/decision`, { approve: true }), await U.tl.post('/late/notices', { employeeId: P.late.id, period: PERIOD, subject: 'TL notice', body: 'TL notice body text', requestKey: randomBytes(8).toString('hex') })]; }, (rs) => rs[0].status === 200 && rs[0].data.items.length > 0 && rs[0].data.items.every((x) => [P.late.id, P.ontime.id, P.bounce.id].includes(x.employeeId)) && rs[1].status === 403 && rs[2].status === 403],
  ['LATE-SEC-06', 'CEO (Company Admin)', 'CEO sees the company summary', async () => [await U.ceo.get(`/late/summary?period=${PERIOD}`)], (rs) => rs[0].status === 200 && rs[0].data.lateEmployees >= 4],
  ['LATE-SEC-07', 'Signed out', 'Signed-out requests are refused', async () => [await anon.get('/late/summary'), await anon.get('/late/me'), await anon.post(`/late/deductions/${dedId}/decision`, { approve: true })], (rs) => rs.every((r) => r.status === 401)],
  ['LATE-SEC-08', 'Other company admin', 'Another company cannot read or act on this company’s late data', async () => [await U.bAdmin.get(`/late/records?period=${PERIOD}&pageSize=100`), await U.bAdmin.get(`/late/warnings?period=${PERIOD}`), await U.bAdmin.post(`/late/deductions/${dedId}/decision`, { approve: false }), await U.bAdmin.post('/late/notices', { employeeId: P.late.id, period: PERIOD, subject: 'Cross notice', body: 'Cross company notice body', requestKey: randomBytes(8).toString('hex') })], (rs) => rs[0].data.items.length === 0 && rs[1].data.items.length === 0 && rs[2].status >= 400 && rs[3].status >= 400],
];
for (const [id, role, title, call, check] of rolesMatrix) {
  await T(id, 'Security', role, title, 'As described', async (s) => { s(title); const rs = await call(); return ok(check(rs), rs.map(st).join(', '), check(rs) ? 'As expected' : 'UNEXPECTED'); });
}
await T('LATE-SEC-09', 'Security', 'HR', 'Two HR approvals of the same deduction at once: only one wins', 'One success, one ALREADY_DECIDED', async (s) => {
  s('Make Lubna late on 6 Nov (new pending deduction); approve twice in parallel');
  await punch(P.late, '2026-11-06', '09:50'); await out(P.late, '2026-11-06', '17:30');
  const id = (await q("select id from late_deductions where employee_id = $1 and late_date = '2026-11-06'", [P.late.id]))[0].id;
  const [a, b] = await Promise.all([U.hr.post(`/late/deductions/${id}/decision`, { approve: true }), U.hr.post(`/late/deductions/${id}/decision`, { approve: true })]);
  const codes = [a.status, b.status].sort();
  return ok(codes[0] < 300 && codes[1] === 400, `${a.status} ${a.data?.code ?? ''} / ${b.status} ${b.data?.code ?? ''}`);
});
await T('LATE-SEC-10', 'Security', 'HR', 'HR cannot approve a deduction on their own salary', '403', async (s) => {
  s('Make Hira (HR) late 4 days; Hira approves her own deduction');
  for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']) { await punch(P.hr, d, '09:45'); await out(P.hr, d, '17:30'); }
  const id = (await q("select id from late_deductions where employee_id = $1", [P.hr.id]))[0]?.id;
  const r = await U.hr.post(`/late/deductions/${id}/decision`, { approve: true });
  return ok(id && r.status === 403, `${r.status} ${r.data?.message ?? ''}`, 'Denied');
});
await T('LATE-SEC-11', 'Audit', 'System / HR / Admin', 'Audit trail records warnings, notices, deductions, decisions and settings with actor and time', 'All actions present; system actions labelled', async (s) => {
  s('Query audit_logs for the test company');
  const rows = await q("select action, actor_label, actor_user_id, entity_id, created_at from audit_logs where tenant_id = $1 and action like 'late.%'", [tA]);
  const need = ['late.warning_issued', 'late.repeat_notice_issued', 'late.notice_issued', 'late.deduction_proposed', 'late.deduction_decided', 'late.settings_updated', 'late.email_retried'];
  const missing = need.filter((a) => !rows.some((r) => r.action === a));
  const sys = rows.find((r) => r.action === 'late.warning_issued');
  const hrDec = rows.find((r) => r.action === 'late.deduction_decided');
  return ok(!missing.length && sys?.actor_label === 'system' && hrDec?.actor_user_id === P.hr.userId, `${rows.length} entries; missing ${missing.join(',') || 'none'}; warning by ${sys?.actor_label}; decision by ${hrDec?.actor_label}`);
});

writeFileSync(OUT, JSON.stringify({ ws, wsB, cases }, null, 1));
writeFileSync(new URL('./late-ctx.local.json', import.meta.url), JSON.stringify({ ws, pw }));
const c = (x) => cases.filter((k) => k.status === x).length;
console.log(`\n${cases.length} cases: ${c('Passed')} passed, ${c('Failed')} failed, ${c('Blocked')} blocked`);
await db.end();
