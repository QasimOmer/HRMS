// Employee shift assignment: the 9 mandatory scenarios. Usage: API_URL=... node --env-file=test.env shift-e2e.mjs <smoke.mjs> <pg module path>
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const { Client, createCompany, expect, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const pg = createRequire(import.meta.url)(process.argv[3]);
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(ws, email, password) {
  const c = new Client();
  await c.get('/auth/csrf');
  const r = await c.post('/auth/login', { workspace: ws, email, password });
  expect(r.status === 200, `login ${email}`, r);
  return c;
}
const section = (t) => console.log(`\n=== ${t} ===`);

const pw = testPassword();
const ws = `sh-${randomBytes(3).toString('hex')}`;
const platform = await platformClient();
const admin = await createCompany(platform, { companyName: 'Shift Co', workspace: ws, adminName: 'Sara Admin', email: `sara@${ws}.test`, password: pw });
const companies = (await platform.get('/platform/companies')).data;
const tenantId = companies.find((c) => c.slug === ws).id;
const plans = (await platform.get('/platform/plans')).data;
const full = plans.find((p) => p.modules.includes('PAYROLL') && p.modules.includes('ATTENDANCE'));
await platform.patch(`/platform/companies/${tenantId}`, { planId: full.id });
const depts = (await admin.get('/departments')).data;
const sales = depts.find((d) => d.code === 'SALES');
const hrDept = depts.find((d) => d.code === 'HR');
const lv = async (d) => (await admin.get(`/levels?departmentId=${d.id}`)).data;
const sl = await lv(sales);
const hl = await lv(hrDept);

/* ---------- Company shifts (Settings → Working hours) ---------- */
const existing = (await admin.get('/work-schedules')).data;
const mkShift = async (b) => {
  const r = await admin.post('/work-schedules', { breakMinutes: 60, isDefault: false, isActive: true, ...b });
  expect(r.status === 201, `shift ${b.name} created`, r);
  return r.data;
};
const morning = await mkShift({ name: 'Morning', startTime: '09:00', endTime: '17:00', breakMinutes: 60, workingDays: [1, 2, 3, 4, 5] }); // 7h net
const evening = await mkShift({ name: 'Evening', startTime: '14:00', endTime: '22:00', breakMinutes: 30, workingDays: [1, 2, 3, 4, 5, 6] }); // 7.5h net, Mon–Sat
const retired = await mkShift({ name: 'Retired split', startTime: '10:00', endTime: '16:00', workingDays: [1, 2, 3] });
expect((await admin.put(`/work-schedules/${retired.id}`, { ...retired, isActive: false, startTime: '10:00', endTime: '16:00' })).status === 200, 'a shift can be marked inactive');
expect((await admin.post('/work-schedules', { name: 'Bad', startTime: '09:00', endTime: '17:00', breakMinutes: 60, workingDays: [1], isDefault: true, isActive: false })).status === 400, 'the default shift cannot be inactive');

section('1. All active shifts appear in the dropdown');
const list = (await admin.get('/work-schedules')).data;
const active = list.filter((s) => s.isActive).map((s) => s.name);
expect(['Morning', 'Evening', ...existing.map((s) => s.name)].every((n) => active.includes(n)), `active shifts listed from company settings: ${active.join(', ')}`);
expect(list.every((s) => typeof s.isActive === 'boolean'), 'every shift says whether it is active (the dropdown shows active ones only)');

section('2. Inactive shifts are not available');
expect(!active.includes('Retired split') && list.some((s) => s.name === 'Retired split' && !s.isActive), 'the inactive shift is flagged inactive, so it is not offered');
const base = (name, local, extra = {}) => ({ fullName: name, email: `${local}@${ws}.test`, departmentId: sales.id, levelId: sl[2].id, designation: 'Staff', joiningDate: '2026-10-01', roles: ['EMPLOYEE'], sendInvite: false, ...extra });
const inactiveCreate = await admin.post('/employees', base('Ivan Inactive', 'ivan', { workScheduleId: retired.id }));
expect(inactiveCreate.status === 400 && inactiveCreate.data.code === 'SHIFT_INACTIVE', 'creating an employee on an inactive shift is refused', inactiveCreate.data);

section('3. Create employees with Morning and Evening shifts');
const mk = async (name, local, extra) => {
  const r = await admin.post('/employees', base(name, local, extra));
  expect(r.status === 201, `create ${name}`, r);
  await admin.post(`/access/users/${r.data.userId}/password`, { password: pw, mustChange: false });
  return r.data;
};
const mo = await mk('Maha Morning', 'maha', { workScheduleId: morning.id });
const ev = await mk('Ehsan Evening', 'ehsan', { workScheduleId: evening.id });
const sam = await mk('Sami Switch', 'sami', { workScheduleId: morning.id });
const hr = await mk('Hira HR', 'hira', { workScheduleId: morning.id, departmentId: hrDept.id, levelId: hl[2].id, roles: ['HR'] });
const tlead = await mk('Tariq Lead', 'tariq', { workScheduleId: morning.id, roles: ['TEAM_LEAD'] });
const moGet = (await admin.get(`/employees/${mo.id}`)).data;
const evGet = (await admin.get(`/employees/${ev.id}`)).data;
expect(moGet.workScheduleId === morning.id && moGet.shift?.name === 'Morning', 'Maha is saved on the Morning shift');
expect(evGet.workScheduleId === evening.id && evGet.shift?.name === 'Evening', 'Ehsan is saved on the Evening shift');
const listRows = (await admin.get(`/employees?search=${encodeURIComponent('Ehsan')}`)).data.items;
expect(listRows[0]?.shiftName === 'Evening', 'the employee list shows the shift');
const evHist = (await admin.get(`/employees/${ev.id}/shifts`)).data;
expect(evHist.length === 1 && evHist[0].shiftName === 'Evening' && evHist[0].effectiveFrom === '2026-10-01' && evHist[0].assignedBy === 'Sara Admin', 'history starts with the Evening shift from the joining date, assigned by the admin', evHist);

/* ---------- November attendance (before any shift change) ---------- */
const HR = await login(ws, `hira@${ws}.test`, pw);
const P = '2026-11';
const days = Array.from({ length: 30 }, (_, i) => `${P}-${String(i + 1).padStart(2, '0')}`);
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const monFri = days.filter((d) => dow(d) >= 1 && dow(d) <= 5);
const monSat = days.filter((d) => dow(d) >= 1 && dow(d) <= 6);
const att = async (e, d, inT, outT) => {
  const r = await HR.post('/attendance/days/correct', { employeeId: e.id, date: d, checkIn: inT, checkOut: outT, note: 'Shift test attendance' });
  if (r.status !== 201) expect(false, `attendance ${e.fullName} ${d}`, r);
  return r.data.day;
};
for (const d of monFri) {
  if (d !== monFri[0]) await att(mo, d, '09:00', '17:00');
  if (d !== monFri[1]) await att(sam, d, '09:00', '17:00');
}
const missedSat = monSat.filter((d) => dow(d) === 6).at(-1); // Ehsan misses his last Saturday
for (const d of monSat) if (d !== monFri[0] && d !== missedSat) await att(ev, d, '14:00', '22:00');
// Late arrivals measured against each person's own shift start.
const moLate = await att(mo, monFri[0], '09:20', '17:00');
const evLate = await att(ev, monFri[0], '14:10', '22:00');
const samLate = await att(sam, monFri[1], '09:15', '17:00');

section('5. Attendance uses the assigned shift');
expect(moLate.lateMinutes === 20 && moLate.scheduledMinutes === 420, `Morning: 09:20 check-in is 20 min late against 09:00, 7h scheduled (got ${moLate.lateMinutes} late, ${moLate.scheduledMinutes} scheduled)`);
expect(evLate.lateMinutes === 10 && evLate.scheduledMinutes === 450, `Evening: 14:10 check-in is 10 min late against 14:00, 7.5h scheduled (got ${evLate.lateMinutes}, ${evLate.scheduledMinutes})`);
const sat = days.find((d) => dow(d) === 6);
const evSat = (await q('select status, scheduled_minutes from attendance_days where tenant_id = $1 and employee_id = $2 and date = $3', [tenantId, ev.id, sat]))[0];
const moSat = (await q('select status from attendance_days where tenant_id = $1 and employee_id = $2 and date = $3', [tenantId, mo.id, sat]))[0];
expect(evSat?.status === 'PRESENT' && evSat.scheduled_minutes === 450, `Saturday is a working day on the Evening shift (${JSON.stringify(evSat)})`);
expect(!moSat || moSat.status === 'WEEKEND', `Saturday is a weekend on the Morning shift (${JSON.stringify(moSat)})`);
const E = await login(ws, `ehsan@${ws}.test`, pw);
const evDash = (await E.get(`/attendance/me/dashboard?month=${P}`)).data;
expect(evDash.shift?.start === '14:00' && evDash.shift?.end === '22:00', 'Ehsan’s own attendance page shows the Evening shift (check-in reference)', evDash.shift);

section('7. Previous attendance unchanged after a shift change');
const snap = async (e) => q('select date::text, status, scheduled_minutes, late_minutes, worked_minutes, overtime_minutes from attendance_days where tenant_id = $1 and employee_id = $2 and date between $3 and $4 order by date', [tenantId, e.id, `${P}-01`, `${P}-30`]);
const samBefore = await snap(sam);

section('4. Edit an employee’s shift and verify the update');
const edit = await admin.patch(`/employees/${sam.id}`, { workScheduleId: evening.id });
expect(edit.status === 200 && edit.data.workScheduleId === evening.id, 'Sami moved from Morning to Evening in the edit form', edit.data);
const samGet = (await admin.get(`/employees/${sam.id}`)).data;
expect(samGet.shift?.name === 'Evening', 'the profile shows the new shift');
const samHist = (await admin.get(`/employees/${sam.id}/shifts`)).data;
const today = (await q(`select (now() at time zone coalesce((select timezone from tenants where id = $1), 'UTC'))::date::text d`, [tenantId]))[0].d;
expect(samHist.length === 2 && samHist[0].shiftName === 'Evening' && samHist[0].effectiveFrom === today && samHist[1].shiftName === 'Morning' && samHist[1].effectiveFrom === '2026-10-01', `history keeps Morning (from 1 Oct) and adds Evening from today (${today})`, samHist);
const viaPut = await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: evening.id });
expect(viaPut.status === 200 && viaPut.data.changed === true && viaPut.data.effectiveFrom === today, 'the Shift assignment page changes a shift too', viaPut.data);
const back = await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: morning.id });
const moHist = (await admin.get(`/employees/${mo.id}/shifts`)).data;
expect(back.status === 200 && moHist.length === 2 && moHist[0].shiftName === 'Morning' && moHist[0].effectiveFrom === today, 'changing twice on the same day keeps one entry for today (the last choice)', moHist);
expect((await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: morning.id })).data.changed === false, 'assigning the same shift again changes nothing');

// Past days recalculated after the change (e.g. a late correction) still use the shift they were worked on.
await att(sam, monFri[2], '09:00', '17:00');
await att(sam, monFri[3], '09:05', '17:00');
await att(sam, monFri[3], '09:00', '17:00');
const samAfter = await snap(sam);
expect(JSON.stringify(samAfter) === JSON.stringify(samBefore), `all ${samBefore.length} of Sami's November attendance records are identical after the shift change and re-calculation`);
expect(samAfter.find((d) => d.date === monFri[1])?.late_minutes === 15 && samAfter.find((d) => d.date === monFri[1])?.scheduled_minutes === 420, 'his 15 min late day still counts against the Morning 09:00 start, 7h scheduled');
const S = await login(ws, `sami@${ws}.test`, pw);
const samDash = (await S.get(`/attendance/me/dashboard?month=${today.slice(0, 7)}`)).data;
expect(samDash.shift?.start === '14:00', 'from today Sami checks in against the Evening shift', samDash.shift);

section('6. Payroll uses the correct shift attendance');
const OPS = admin; // Company Admin approves as the final step
const run = await HR.post('/payroll/runs', { period: P });
expect(run.status === 201, 'November payroll run created', run.data);
const slips = (await HR.get(`/payroll/runs/${run.data.id}`)).data.payslips;
const slip = (e) => slips.find((p) => p.employeeId === e.id);
const n = (s) => ({ days: s.snapshot.workingDays, sched: s.scheduledMinutes, pay: s.payableMinutes });
writeFileSync(new URL('./shift-slip.json', import.meta.url), JSON.stringify(slip(ev), null, 2));
const m = n(slip(mo)), e = n(slip(ev)), x = n(slip(sam));
expect(m.days === monFri.length && m.sched === monFri.length * 420, `Maha: ${monFri.length} Morning working days (Mon-Fri) x 7h = ${monFri.length * 420} min (${JSON.stringify(m)})`);
expect(e.days === monSat.length && e.sched === monSat.length * 450, `Ehsan: ${monSat.length} Evening working days (Mon-Sat) x 7.5h = ${monSat.length * 450} min (${JSON.stringify(e)})`);
expect(m.pay === monFri.length * 420, 'Maha: paid for every Morning day she attended (her late day still met 7h)');
expect(e.pay === (monSat.length - 1) * 450 && slip(ev).earnedBasic < slip(ev).basicSalary, `Ehsan: the missed Evening Saturday is unpaid: ${(monSat.length - 1) * 450} payable min, earned basic ${slip(ev).earnedBasic} of ${slip(ev).basicSalary}`);
expect(x.days === monFri.length && x.sched === monFri.length * 420 && x.pay === monFri.length * 420, `Sami: November is still paid on his Morning shift after moving to Evening (${JSON.stringify(x)})`);
expect((await HR.post(`/payroll/runs/${run.data.id}/recalculate`)).status < 300, 'payroll recalculated after the change');
const x2 = n((await HR.get(`/payroll/runs/${run.data.id}`)).data.payslips.find((p) => p.employeeId === sam.id));
expect(JSON.stringify(x2) === JSON.stringify(x), 'recalculating does not move Sami onto the new shift for November');

section('8. Required-field validation and unauthorized access');
const noShift = await admin.put(`/employees/${mo.id}/shift`, {});
expect(noShift.status === 400, 'assigning without choosing a shift is refused', noShift.data);
const nullPatch = await admin.patch(`/employees/${mo.id}`, { workScheduleId: null });
expect(nullPatch.status === 400 && nullPatch.data.code === 'SHIFT_REQUIRED', 'clearing the shift in the edit form is refused', nullPatch.data);
expect((await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: 'not-a-uuid' })).status === 400, 'an invalid shift id is refused');
const unknown = await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: '11111111-1111-4111-8111-111111111111' });
expect(unknown.status === 400 && unknown.data.code === 'SHIFT_NOT_FOUND', 'a shift that does not exist is refused', unknown.data);
const inactivePut = await admin.put(`/employees/${mo.id}/shift`, { workScheduleId: retired.id });
expect(inactivePut.status === 400 && inactivePut.data.code === 'SHIFT_INACTIVE', 'an inactive shift cannot be assigned', inactivePut.data);
const inactivePatch = await admin.patch(`/employees/${mo.id}`, { workScheduleId: retired.id });
expect(inactivePatch.status === 400 && inactivePatch.data.code === 'SHIFT_INACTIVE', '...not through the edit form either', inactivePatch.data);
const deact = await admin.put(`/work-schedules/${evening.id}`, { ...evening, startTime: '14:00', endTime: '22:00', isActive: false });
expect(deact.status === 409 && deact.data.code === 'SHIFT_IN_USE', 'a shift people are working cannot be deactivated', deact.data);
expect((await E.put(`/employees/${mo.id}/shift`, { workScheduleId: evening.id })).status === 403, 'an employee cannot change shifts');
expect((await E.put(`/employees/${ev.id}/shift`, { workScheduleId: morning.id })).status === 403, '...not even their own');
expect((await E.patch(`/employees/${ev.id}`, { workScheduleId: morning.id })).status === 403, '...or through the edit form');
expect((await E.post('/work-schedules', { name: 'Hack', startTime: '01:00', endTime: '02:00', breakMinutes: 0, workingDays: [1] })).status === 403, 'an employee cannot create shifts');
const TL = await login(ws, `tariq@${ws}.test`, pw);
expect((await TL.put(`/employees/${mo.id}/shift`, { workScheduleId: evening.id })).status === 403, 'a Team Lead cannot change shifts');
expect((await E.get(`/employees/${mo.id}/shifts`)).status === 403, "an employee cannot read a colleague's shift history");
expect((await E.get(`/employees/${ev.id}/shifts`)).status === 200, 'an employee can see their own shift history');
const anon = new Client();
await anon.get('/auth/csrf');
expect((await anon.put(`/employees/${mo.id}/shift`, { workScheduleId: evening.id })).status === 401, 'signed-out requests are refused');
// Another company cannot touch this company's employees or shifts.
const ws2 = `sh2-${randomBytes(3).toString('hex')}`;
const other = await createCompany(platform, { companyName: 'Other Co', workspace: ws2, adminName: 'Omar Other', email: `omar@${ws2}.test`, password: pw });
expect((await other.put(`/employees/${mo.id}/shift`, { workScheduleId: evening.id })).status === 404, "another company's admin cannot change this company's employee");
const oDept = (await other.get('/departments')).data.find((d) => d.code === 'SALES');
const oLv = (await other.get(`/levels?departmentId=${oDept.id}`)).data;
const foreign = await other.post('/employees', { fullName: 'Fay Foreign', email: `fay@${ws2}.test`, departmentId: oDept.id, levelId: oLv[2].id, designation: 'Staff', joiningDate: '2026-10-01', sendInvite: false, password: pw, workScheduleId: evening.id });
expect(foreign.status === 400 && foreign.data.code === 'SHIFT_NOT_FOUND', "another company cannot use this company's shift", foreign.data);
expect(!(await other.get('/work-schedules')).data.some((s) => s.id === evening.id), "this company's shifts are not listed for another company");
const plain = await other.post('/employees', { fullName: 'Dina Default', email: `dina@${ws2}.test`, departmentId: oDept.id, levelId: oLv[2].id, designation: 'Staff', joiningDate: '2026-10-01', sendInvite: false, password: pw });
const oDefault = (await other.get('/work-schedules')).data.find((s) => s.isDefault);
expect(plain.status === 201 && plain.data.workScheduleId === (oDefault?.id ?? null), 'API clients that send no shift get the company default shift', plain.data);

section('9. Assignments persist after logout, login and refresh');
expect((await admin.post('/auth/logout')).status < 300, 'admin logs out');
expect((await admin.get(`/employees/${ev.id}`)).status === 401, 'signed out');
const admin2 = await login(ws, `sara@${ws}.test`, pw);
const again = await Promise.all([mo, ev, sam].map(async (e) => (await admin2.get(`/employees/${e.id}`)).data.shift?.name));
expect(JSON.stringify(again) === JSON.stringify(['Morning', 'Evening', 'Evening']), `after logging in again: ${again.join(', ')}`);
const reread = (await admin2.get(`/employees/${sam.id}/shifts`)).data;
expect(reread.length === 2, 'the shift history is still there');
const dbRow = (await q('select work_schedule_id from employees where tenant_id = $1 and id = $2', [tenantId, ev.id]))[0];
expect(dbRow.work_schedule_id === evening.id, 'stored in the database');

writeFileSync(new URL('./shift-ctx.json', import.meta.url), JSON.stringify({ ws, tenantId, mo: mo.id, ev: ev.id, sam: sam.id, morning: morning.id, evening: evening.id, retired: retired.id, pw }));
await db.end();
console.log('\nshift e2e done');
