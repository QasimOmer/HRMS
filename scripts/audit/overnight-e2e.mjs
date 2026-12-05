// Sign-out after midnight. Usage: API_URL=... node --env-file=test.env overnight-e2e.mjs <smoke.mjs> <pg module>
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const { createCompany, expect, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const pg = createRequire(import.meta.url)(process.argv[3]);
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();

const pw = testPassword();
const ws = `ov-${randomBytes(3).toString('hex')}`;
const platform = await platformClient();
const admin = await createCompany(platform, { companyName: 'Overnight Co', workspace: ws, adminName: 'Owais Admin', email: `owais@${ws}.test`, password: pw });
const tId = (await platform.get('/platform/companies')).data.find((c) => c.slug === ws).id;
const tz = (await db.query('select timezone from tenants where id = $1', [tId])).rows[0].timezone;
console.log('company time zone', tz);
const dept = (await admin.get('/departments')).data.find((d) => d.code === 'SALES');
const lv = (await admin.get(`/levels?departmentId=${dept.id}`)).data;
const shift = async (name, s, e, b = 0) => (await admin.post('/work-schedules', { name, startTime: s, endTime: e, breakMinutes: b, workingDays: [0, 1, 2, 3, 4, 5, 6], isDefault: false, isActive: true })).data;
const evening = await shift('Evening 3–9', '15:00', '21:00');
const night = await shift('Night 10–6', '22:00', '06:00', 30);
const mk = async (name, local, workScheduleId) => (await admin.post('/employees', { fullName: name, email: `${local}@${ws}.test`, departmentId: dept.id, levelId: lv[1].id, designation: 'Staff', joiningDate: '2026-10-01', sendInvite: false, password: pw, workScheduleId })).data;
const late = await mk('Laila Late', 'laila', evening.id);
const owl = await mk('Nadir Night', 'nadir', night.id);
const dev = await mk('Dawood Device', 'dawood', evening.id);
const day = async (e, d) => (await db.query('select date::text, status, worked_minutes w, scheduled_minutes s, late_minutes l, check_in, check_out from attendance_days where tenant_id = $1 and employee_id = $2 and date = $3', [tId, e.id, d])).rows[0];
// Instant for a local wall time in the company zone.
const local = (date, time) => {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
  const g = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const shown = new Date(`${g.year}-${g.month}-${g.day}T${g.hour}:${g.minute}:00Z`);
  return new Date(guess.getTime() - (shown.getTime() - guess.getTime()));
};

// 1. HR enters the day: in at 6 pm, out at 12:00 am (the user's example: 6-hour shift 3 pm–9 pm).
const c1 = await admin.post('/attendance/days/correct', { employeeId: late.id, date: '2026-11-25', checkIn: '18:00', checkOut: '00:00', note: 'Came late, signed out at midnight' });
expect(c1.status === 201, 'HR can record a 12:00 am sign-out (it is the next calendar day)', c1.data);
const d1 = await day(late, '2026-11-25');
expect(d1.w === 360 && d1.s === 360 && d1.l === 180 && d1.status === 'LATE', `25 Nov: 6 h worked of 6 h, 180 min late, marked Late (${JSON.stringify({ w: d1.w, s: d1.s, l: d1.l, status: d1.status })})`);
expect(new Date(d1.check_out).getTime() === local('2026-11-26', '00:00').getTime(), 'check-out stored as 12:00 am on the 26th');
const d1b = await day(late, '2026-11-26');
expect(!d1b || d1b.w === 0, `26 Nov gets no stray half-day from that punch (${JSON.stringify(d1b)})`);

// 2. Later sign-out (12:30 am) adds the extra half hour to the same day.
await admin.post('/attendance/days/correct', { employeeId: late.id, date: '2026-11-25', checkOut: '00:30', note: 'Signed out 12:30' });
const d2 = await day(late, '2026-11-25');
expect(d2.w === 390, `out at 12:30 am: 6 h 30 min worked on the 25th (${d2.w})`);

// 3. Device punches (no correction): 6:15 pm and 12:20 am.
const p1 = await admin.post('/attendance/punches', { employeeId: dev.id, at: local('2026-11-27', '18:15').toISOString(), type: 'IN' });
const p2 = await admin.post('/attendance/punches', { employeeId: dev.id, at: local('2026-11-28', '00:20').toISOString(), type: 'OUT' });
expect(p1.status === 201 && p2.status === 201, 'device-style punches recorded');
const d3 = await day(dev, '2026-11-27');
expect(d3.w === 365 && d3.l === 195 && d3.status === 'LATE', `27 Nov from device punches: 6 h 5 min worked, 195 min late (${JSON.stringify({ w: d3.w, l: d3.l, status: d3.status })})`);
const d3b = await day(dev, '2026-11-28');
expect(!d3b || d3b.w === 0, `28 Nov has no stray punch (${JSON.stringify(d3b)})`);

// 4. Night shift 10 pm–6 am with a 30-minute break: in 10 pm, out 6 am.
await admin.post('/attendance/punches', { employeeId: owl.id, at: local('2026-11-20', '22:00').toISOString(), type: 'IN' });
await admin.post('/attendance/punches', { employeeId: owl.id, at: local('2026-11-21', '06:00').toISOString(), type: 'OUT' });
const d4 = await day(owl, '2026-11-20');
expect(d4.w === 480 && d4.s === 450 && d4.l === 0 && d4.status === 'PRESENT', `night shift: full night counted on the 20th (${JSON.stringify({ w: d4.w, s: d4.s, l: d4.l, status: d4.status })})`);
const c4 = await admin.post('/attendance/days/correct', { employeeId: owl.id, date: '2026-11-22', checkIn: '22:00', checkOut: '06:00', note: 'Night shift entered by HR' });
expect(c4.status === 201 && (await day(owl, '2026-11-22')).w === 480, 'HR enters a night shift as 22:00 → 06:00');

// 5. Times that belong to another day's shift are refused with a clear message.
const bad = await admin.post('/attendance/days/correct', { employeeId: late.id, date: '2026-11-29', checkIn: '05:00', checkOut: '09:00', note: 'Wrong day' });
expect(bad.status === 400 && bad.data.code === 'OUTSIDE_SHIFT_DAY', 'a 5 am check-in for a 3 pm shift is refused (it belongs to the day before)', bad.data);

// 6. Payroll: the late-but-complete day is paid in full.
const run = await admin.post('/payroll/runs', { period: '2026-11' });
const slip = (await admin.get(`/payroll/runs/${run.data.id}`)).data.payslips.find((s) => s.employeeId === late.id);
const recorded = (await db.query("select sum(least(worked_minutes, scheduled_minutes))::int p from attendance_days where tenant_id = $1 and employee_id = $2 and date between '2026-11-01' and '2026-11-30'", [tId, late.id])).rows[0].p;
expect(slip.payableMinutes === recorded && recorded >= 360, `payroll counts the 25th in full (${slip.payableMinutes} payable minutes from recorded days)`);

// 7. The app's sign-in/out state uses the current shift day.
const clock = await (async () => { const c = new (await import(pathToFileURL(process.argv[2]).href)).Client(); await c.get('/auth/csrf'); await c.post('/auth/login', { workspace: ws, email: `laila@${ws}.test`, password: pw }); return c.get('/attendance/me/clock'); })();
expect(clock.status === 200 && /^\d{4}-\d{2}-\d{2}$/.test(clock.data.today), `clock state loads for the current shift day (${clock.data.today}, ${clock.data.state})`);

await db.end();
console.log('\novernight e2e done');
