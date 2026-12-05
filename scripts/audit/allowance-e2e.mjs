// Food & travel allowance details on salary slips (web data, PDF, payroll history). Test companies only.
// Usage: API_URL=... node --env-file=.env scripts/audit/allowance-e2e.mjs scripts/smoke.mjs node_modules/pg <out.json>
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const { Client, createCompany, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const pg = createRequire(import.meta.url)(process.argv[3]);
const OUT = process.argv[4];
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cases = [];
async function T(id, role, title, expected, fn) {
  const c = { id, module: 'Payroll – salary slip allowances', role, title, expected, steps: [], actual: '', status: 'Blocked' };
  try { const r = await fn((s) => c.steps.push(s)); c.status = r.ok ? 'Passed' : 'Failed'; c.actual = r.actual; } catch (e) { c.actual = `Test error: ${e.message}`; }
  console.log(`${c.status === 'Passed' ? '✓' : c.status === 'Failed' ? '✗' : '!'} ${id} ${title} — ${c.actual}`);
  cases.push(c);
}
const ok = (cond, actual) => ({ ok: !!cond, actual });
async function login(ws, email, password) {
  const c = new Client(); await c.get('/auth/csrf');
  const r = await c.post('/auth/login', { workspace: ws, email, password });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return c;
}
/** Text drawn in a PDF (pdfkit writes compressed streams with hex-encoded strings). */
function pdfText(buf) {
  const raw = buf.toString('latin1');
  let out = '';
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content;
    try { content = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { continue; }
    for (const t of content.matchAll(/<([0-9a-fA-F]+)>|\(((?:\\.|[^\\)])*)\)/g)) out += t[1] ? Buffer.from(t[1], 'hex').toString('latin1') : t[2];
    out += '\n';
  }
  return out;
}
const pdfOf = async (c, id) => Buffer.from(await (await fetch(`${process.env.API_URL}/payroll/payslips/${id}/pdf`, { headers: { cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } })).arrayBuffer());

const pw = testPassword();
const platform = await platformClient();
const plans = (await platform.get('/platform/plans')).data;
const full = plans.sort((a, b) => b.modules.length - a.modules.length)[0];
async function company(name, slug) {
  const admin = await createCompany(platform, { companyName: name, workspace: slug, adminName: 'Adeel Admin', email: `adeel@${slug}.test`, password: pw });
  const id = (await platform.get('/platform/companies')).data.find((c) => c.slug === slug).id;
  await platform.patch(`/platform/companies/${id}`, { planId: full.id });
  return { admin, id, slug };
}
const A = await company('Allowance Co', `al-${randomBytes(3).toString('hex')}`);
const B = await company('Food Only Co', `alb-${randomBytes(3).toString('hex')}`);
await sleep(11_000);

async function people(C) {
  const dept = (await C.admin.get('/departments')).data.find((d) => d.code === 'SALES');
  const hrD = (await C.admin.get('/departments')).data.find((d) => d.code === 'HR') ?? dept;
  const lv = (await C.admin.get(`/levels?departmentId=${dept.id}`)).data;
  const hl = (await C.admin.get(`/levels?departmentId=${hrD.id}`)).data;
  const mk = async (name, local, extra = {}, d = dept, l = lv, roles = ['EMPLOYEE']) => {
    const r = await C.admin.post('/employees', { fullName: name, email: `${local}@${C.slug}.test`, departmentId: d.id, levelId: l[1].id, designation: 'Staff', joiningDate: '2026-10-01', roles, sendInvite: false, password: pw, mustChangePassword: false, basicSalary: 90000, ...extra });
    if (r.status !== 201) throw new Error(`create ${name}: ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return { mk, hr: await mk('Huda HR', 'huda', {}, hrD, hl, ['HR']), ops: await mk('Omar Ops', 'omar', {}, hrD, hl, ['OPERATIONS']) };
}
const pa = await people(A);
const pb = await people(B);
const E = {
  both: await pa.mk('Basma Both', 'basma'),
  travel: await pa.mk('Tariq Travel', 'tariq'),
  neither: await pa.mk('Nadia Remote', 'nadia', { workArrangement: 'REMOTE' }),
  food: await pb.mk('Farah Food', 'farah'),
};
const HRa = await login(A.slug, `huda@${A.slug}.test`, pw);
const HRb = await login(B.slug, `huda@${B.slug}.test`, pw);
const OPSa = await login(A.slug, `omar@${A.slug}.test`, pw);
const basma = await login(A.slug, `basma@${A.slug}.test`, pw);

const att = (hr, e, d, i, o) => hr.post('/attendance/days/correct', { employeeId: e.id, date: d, checkIn: i, checkOut: o, note: 'Allowance test attendance' });
const rules = (food, travel) => ({ food: { enabled: food, dailyAmount: 300, minWorkedMinutes: 480, excludeEarlyLeave: false }, travel: { enabled: travel, dailyAmount: 200, minWorkedMinutes: 240, excludeEarlyLeave: false } });

await T('ALW-00', 'HR', 'Company allowance settings (existing Allowances page/API)', 'A: food 300/day (8 h), travel 200/day (4 h); B: food only', async (s) => {
  s('PUT /payroll/allowances in both companies');
  const a = await HRa.put('/payroll/allowances', rules(true, true));
  const b = await HRb.put('/payroll/allowances', rules(true, false));
  return ok(a.status === 200 && b.status === 200, `${a.status}, ${b.status}`);
});

// Attendance (November 2026): Basma 4 full office days + 1 short day + 1 work-from-home day; Tariq 3 short days;
// Nadia (remote) 3 full days; Farah 3 full days.
for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']) await att(HRa, E.both, d, '09:00', '18:00');
await att(HRa, E.both, '2026-11-06', '09:00', '14:00');
await att(HRa, E.both, '2026-11-09', '09:00', '18:00');
await HRa.post('/attendance/days/flags', { employeeId: E.both.id, date: '2026-11-09', workFromHome: true });
for (const d of ['2026-11-02', '2026-11-03', '2026-11-04']) { await att(HRa, E.travel, d, '09:00', '14:00'); await att(HRa, E.neither, d, '09:00', '18:00'); await att(HRb, E.food, d, '09:00', '18:00'); }

const runA = await HRa.post('/payroll/runs', { period: '2026-11' });
const runB = await HRb.post('/payroll/runs', { period: '2026-11' });
const slipsA = (await HRa.get(`/payroll/runs/${runA.data.id}`)).data.payslips;
const slipsB = (await HRb.get(`/payroll/runs/${runB.data.id}`)).data.payslips;
const slip = (list, e) => list.find((p) => p.employeeId === e.id);
const line = (s, code) => s.lines.filter((l) => l.code === code);
const sumEarn = (s) => Math.round(s.lines.filter((l) => l.kind !== 'DEDUCTION').reduce((a, l) => a + l.amount, 0) * 100) / 100;

const expectSlip = async (id, who, e, list, hr, exp) => T(id, 'HR (payroll)', `${who}: details, earnings, totals and PDF`, exp.text, async (s) => {
  s(`Read ${who}'s November slip (web data) and its PDF`);
  const p = slip(list, e);
  const det = Object.fromEntries((p.snapshot.allowances ?? []).map((a) => [a.code, a]));
  const pdf = pdfText(await pdfOf(hr, p.id));
  const fmt = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const checks = {
    details: JSON.stringify(Object.keys(det).sort()) === JSON.stringify(Object.keys(exp.det).sort()) && Object.entries(exp.det).every(([k, v]) => det[k] && det[k].officeDays === v.office && det[k].payableDays === v.days && det[k].amount === v.amount && det[k].dailyRate === v.rate),
    lines: ['FOOD', 'TRAVEL'].every((c) => (exp.det[c] ? line(p, c).length === 1 && line(p, c)[0].amount === exp.det[c].amount : line(p, c).length === 0)),
    gross: Math.abs(sumEarn(p) - p.gross) < 0.01 && Math.abs(p.gross - p.totalDeductions - p.net) < 0.01,
    pdf: Object.keys(exp.det).length ? pdf.includes('Food & travel allowances') && Object.values(exp.det).every((v) => pdf.includes(fmt(v.amount))) : !pdf.includes('Food & travel allowances'),
  };
  return ok(Object.values(checks).every(Boolean), `${JSON.stringify(checks)}; ${Object.values(det).map((a) => `${a.code} ${a.payableDays}/${a.officeDays} days × ${a.dailyRate} = ${a.amount}`).join(', ') || 'no allowances'}; gross ${p.gross}`);
});
await expectSlip('ALW-01', 'Both allowances (Basma)', E.both, slipsA, HRa, { text: 'Food 4 of 5 office days × 300 = 1,200; travel 5 × 200 = 1,000; WFH day excluded; in gross once; in PDF', det: { FOOD: { office: 5, days: 4, rate: 300, amount: 1200 }, TRAVEL: { office: 5, days: 5, rate: 200, amount: 1000 } } });
await expectSlip('ALW-02', 'Only travel (Tariq, short days)', E.travel, slipsA, HRa, { text: 'Travel 3 × 200 = 600; no food row or line (no 8-hour day)', det: { TRAVEL: { office: 3, days: 3, rate: 200, amount: 600 } } });
await expectSlip('ALW-03', 'Only food (Farah, company without travel)', E.food, slipsB, HRb, { text: 'Food 3 × 300 = 900; no travel row or line', det: { FOOD: { office: 3, days: 3, rate: 300, amount: 900 } } });
await expectSlip('ALW-04', 'Neither (Nadia, remote)', E.neither, slipsA, HRa, { text: 'No allowance section, no lines, nothing in the PDF', det: {} });

await T('ALW-05', 'HR → Operations → Employee', 'Payroll history: the employee sees the same details on their released slip and PDF', 'Same allowance details and amounts as in the payroll run', async (s) => {
  s('Submit and approve the run (HR, Company Admin, Operations); Basma opens My salary slips and the PDF');
  await HRa.post(`/payroll/runs/${runA.data.id}/submit`);
  await A.admin.post(`/payroll/runs/${runA.data.id}/decision`, { approve: true });
  const fin = await OPSa.post(`/payroll/runs/${runA.data.id}/decision`, { approve: true });
  const mine = (await basma.get('/payroll/me/payslips')).data;
  const p = (mine.items ?? mine).find((x) => x.period === '2026-11');
  const full = (await basma.get(`/payroll/payslips/${p.id}`)).data;
  const det = full.snapshot.allowances ?? [];
  const pdf = pdfText(await pdfOf(basma, p.id));
  return ok(fin.data?.status === 'APPROVED' && det.length === 2 && det.find((a) => a.code === 'FOOD')?.amount === 1200 && pdf.includes('Food & travel allowances') && pdf.includes('1,200.00') && pdf.includes('1,000.00'), `run ${fin.data?.status}; employee sees ${det.map((a) => `${a.code} ${a.amount}`).join(', ')}; PDF has section: ${pdf.includes('Food & travel allowances')}`);
});
await T('ALW-06', 'HR', 'Turning travel off and recalculating removes it (company settings drive eligibility)', 'Draft recalculated without travel; food unchanged', async (s) => {
  s('Create December run draft? No: recalculate company B November draft after enabling travel, then disabling it again');
  await HRb.put('/payroll/allowances', rules(true, true));
  await HRb.post(`/payroll/runs/${runB.data.id}/recalculate`);
  const on = slip((await HRb.get(`/payroll/runs/${runB.data.id}`)).data.payslips, E.food);
  await HRb.put('/payroll/allowances', rules(true, false));
  await HRb.post(`/payroll/runs/${runB.data.id}/recalculate`);
  const off = slip((await HRb.get(`/payroll/runs/${runB.data.id}`)).data.payslips, E.food);
  const codes = (p) => (p.snapshot.allowances ?? []).map((a) => `${a.code}:${a.amount}`).join(',');
  return ok(codes(on) === 'FOOD:900,TRAVEL:600' && codes(off) === 'FOOD:900' && off.gross === on.gross - 600, `travel on: ${codes(on)} (gross ${on.gross}); off: ${codes(off)} (gross ${off.gross})`);
});
await T('ALW-07', 'Employee', 'Another employee’s slip with allowance details stays private', '403 for a colleague’s slip and PDF', async (s) => {
  s('Basma opens Tariq’s slip and PDF');
  const t = slip(slipsA, E.travel);
  const a = await basma.get(`/payroll/payslips/${t.id}`);
  const b = await fetch(`${process.env.API_URL}/payroll/payslips/${t.id}/pdf`, { headers: { cookie: [...basma.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  return ok(a.status === 403 && b.status === 403, `${a.status}, ${b.status}`);
});

writeFileSync(OUT, JSON.stringify({ wsA: A.slug, wsB: B.slug, cases }, null, 1));
const c = (s) => cases.filter((k) => k.status === s).length;
console.log(`\n${cases.length} cases: ${c('Passed')} passed, ${c('Failed')} failed, ${c('Blocked')} blocked`);
await db.end();
