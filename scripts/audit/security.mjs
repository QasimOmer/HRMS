// HRMS security & cross-role workflow audit, on dedicated test companies with dummy data.
// Usage: API_URL=... node --env-file=test.env security.mjs <smoke.mjs> <pg module> <mail dir> <out.json>
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { Client, createCompany, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const pg = createRequire(import.meta.url)(process.argv[3]);
const MAIL = process.argv[4];
const OUT = process.argv[5];
const BASE = process.env.API_URL;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;

/* ---------------- test-case recorder ---------------- */
const cases = [];
let current = null;
async function T(id, module, role, title, expected, fn, severity = 'High') {
  current = { id, module, role, title, expected, severity, steps: [], actual: '', status: 'Blocked' };
  try {
    const r = await fn((s) => current.steps.push(s));
    current.status = r.ok ? 'Passed' : 'Failed';
    current.actual = r.actual;
    current.permission = r.permission ?? null;
  } catch (e) {
    current.status = 'Blocked';
    current.actual = `Test error: ${e.message}`;
  }
  console.log(`${current.status === 'Passed' ? '✓' : current.status === 'Failed' ? '✗' : '!'} ${id} ${title} — ${current.actual}`);
  cases.push(current);
}
const ok = (cond, actual, permission) => ({ ok: !!cond, actual, permission });

/* ---------------- HTTP helpers ---------------- */
const cookieOf = (c) => [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
async function raw(c, method, path, body, extra = {}) {
  const headers = { cookie: c ? cookieOf(c) : '', ...extra.headers };
  if (method !== 'GET' && !extra.noCsrf) headers['x-csrf-token'] = c?.jar.get('hrms_csrf') ?? '';
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: method === 'GET' ? undefined : payload, redirect: 'manual' });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers, text };
}
async function login(ws, email, password, c = new Client()) {
  await c.get('/auth/csrf');
  const r = await c.post('/auth/login', { workspace: ws, email, password });
  if (r.status !== 200) throw new Error(`login ${email} → ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}
const fresh = async () => { const c = new Client(); await c.get('/auth/csrf'); return c; };
const cloneClient = (c) => { const n = new Client(); for (const [k, v] of c.jar) n.jar.set(k, v); return n; };
const mailsTo = (addr) => readdirSync(MAIL).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(MAIL, f), 'utf8'))).filter((m) => m.to.some((t) => t.includes(addr)));
const tokenFrom = (m) => m.raw.replace(/=\r\n/g, '').replace(/=3D/g, '=').match(/token=([A-Za-z0-9_.~-]+)/)?.[1];

/* ---------------- Setup: company A (full plan) and company B ---------------- */
const pw = testPassword();
const ws = `sec-${randomBytes(3).toString('hex')}`;
const wsB = `secb-${randomBytes(3).toString('hex')}`;
const platform = await platformClient();
const A = await createCompany(platform, { companyName: 'Audit Security Co', workspace: ws, adminName: 'Asad Admin', email: `asad@${ws}.test`, password: pw });
const B = await createCompany(platform, { companyName: 'Other Tenant Co', workspace: wsB, adminName: 'Bilal Admin', email: `bilal@${wsB}.test`, password: pw });
const companies = (await platform.get('/platform/companies')).data;
const tA = companies.find((c) => c.slug === ws).id;
const tB = companies.find((c) => c.slug === wsB).id;
const plans = (await platform.get('/platform/plans')).data;
const full = plans.sort((a, b) => b.modules.length - a.modules.length)[0];
for (const t of [tA, tB]) await platform.patch(`/platform/companies/${t}`, { planId: full.id });
await sleep(11_000);

const deptsOf = async (c) => (await c.get('/departments')).data;
const dA = await deptsOf(A);
const sales = dA.find((d) => d.code === 'SALES');
const opsD = dA.find((d) => d.code !== 'SALES' && d.code !== 'HR') ?? dA.find((d) => d.code !== 'SALES');
const hrD = dA.find((d) => d.code === 'HR') ?? opsD;
const lv = async (c, d) => (await c.get(`/levels?departmentId=${d.id}`)).data;
const L = { sales: await lv(A, sales), ops: await lv(A, opsD), hr: await lv(A, hrD) };
const mk = async (c, wsX, name, local, dept, levels, roles, extra = {}) => {
  const r = await c.post('/employees', { fullName: name, email: `${local}@${wsX}.test`, departmentId: dept.id, levelId: levels[1].id, designation: 'Staff', joiningDate: '2025-01-01', roles, sendInvite: false, password: pw, mustChangePassword: false, basicSalary: 90000, ...extra });
  if (r.status !== 201) throw new Error(`create ${name}: ${JSON.stringify(r.data)}`);
  await q('update employees set onboarding_completed_at = now() where id = $1', [r.data.id]);
  return r.data;
};
const P = {
  hr: await mk(A, ws, 'Huma HR', 'huma', hrD, L.hr, ['HR']),
  ops: await mk(A, ws, 'Osama Ops', 'osama', opsD, L.ops, ['OPERATIONS']),
  tl1: await mk(A, ws, 'Tahir Lead', 'tahir', opsD, L.ops, ['TEAM_LEAD']),
  tl2: await mk(A, ws, 'Tania Lead', 'tania', sales, L.sales, ['TEAM_LEAD']),
  e1: await mk(A, ws, 'Esa Employee', 'esa', opsD, L.ops, ['EMPLOYEE'], { cnic: '35202-1234567-1' }),
  e2: await mk(A, ws, 'Erum Employee', 'erum', sales, L.sales, ['EMPLOYEE'], { cnic: '35202-7654321-2' }),
  s1: await mk(A, ws, 'Sana Sales', 'sana', sales, L.sales, ['EMPLOYEE']),
  victim: await mk(A, ws, 'Lock Target', 'lock', opsD, L.ops, ['EMPLOYEE']),
  leaver: await mk(A, ws, 'Lena Leaver', 'lena', opsD, L.ops, ['EMPLOYEE']),
  resetter: await mk(A, ws, 'Rida Reset', 'rida', opsD, L.ops, ['EMPLOYEE']),
  promo: await mk(A, ws, 'Pervez Promo', 'pervez', opsD, L.ops, ['EMPLOYEE']),
};
const t1 = await A.post('/teams', { name: 'Ops Alpha', departmentId: opsD.id, leadEmployeeId: P.tl1.id });
const t2 = await A.post('/teams', { name: 'Sales Beta', departmentId: sales.id, leadEmployeeId: P.tl2.id });
for (const e of [P.e1, P.promo]) await A.post(`/teams/${t1.data.id}/members`, { employeeId: e.id });
for (const e of [P.e2, P.s1]) await A.post(`/teams/${t2.data.id}/members`, { employeeId: e.id });
const dB = await deptsOf(B);
const bSales = dB.find((d) => d.code === 'SALES');
const bEmp = await mk(B, wsB, 'Bano Other', 'bano', bSales, await lv(B, bSales), ['EMPLOYEE']);

const U = {
  admin: A,
  hr: await login(ws, `huma@${ws}.test`, pw),
  ops: await login(ws, `osama@${ws}.test`, pw),
  tl1: await login(ws, `tahir@${ws}.test`, pw),
  tl2: await login(ws, `tania@${ws}.test`, pw),
  e1: await login(ws, `esa@${ws}.test`, pw),
};
await sleep(61_000); // login limit: 10 per minute per address
U.e2 = await login(ws, `erum@${ws}.test`, pw);
U.s1 = await login(ws, `sana@${ws}.test`, pw);
U.bAdmin = B;
U.bEmp = await login(wsB, `bano@${wsB}.test`, pw);
const anon = await fresh();

/* ---------------- Seed records to attack ---------------- */
await A.patch('/settings', { medicalAnnualLimit: 50000 });
for (const e of [P.e1, P.e2]) await A.patch(`/employees/${e.id}`, { medicalEligible: true });
const today = new Date().toISOString().slice(0, 10);
const P0 = '2026-11';
// Attendance, a payroll run with payslips, a leave request, a medical claim, a loan, a KPI submission, a letter.
for (const e of [P.e1, P.e2]) await U.hr.post('/attendance/days/correct', { employeeId: e.id, date: '2026-11-02', checkIn: '09:00', checkOut: '18:00', note: 'Audit seed' });
const lt = (await U.e1.get('/leave/types')).data;
const annual = lt.find((t) => t.isPaid !== false) ?? lt[0];
const leaveE1 = await U.e1.post('/leave/requests', { leaveTypeId: annual.id, startDate: '2026-12-21', endDate: '2026-12-21', reason: 'Family event (audit)' });
const leaveE2 = await U.e2.post('/leave/requests', { leaveTypeId: annual.id, startDate: '2026-12-22', endDate: '2026-12-22', reason: 'Personal work (audit)' });
const docForm = (fields, file, field = 'file') => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, String(v)); if (file) fd.set(field, new Blob([file.bytes], { type: file.type }), file.name); return fd; };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const claimE2 = await raw(U.e2, 'POST', '/payroll/medical', docForm({ amount: 2500, claimDate: '2026-11-10', description: 'Clinic (audit)' }, { bytes: PDF, type: 'application/pdf', name: 'receipt.pdf' }, 'files'));
const docE2 = await raw(U.e2, 'POST', '/me/documents', docForm({ category: 'CNIC_FRONT' }, { bytes: PNG, type: 'image/png', name: 'cnic.png' }));
const run = await U.hr.post('/payroll/runs', { period: P0 });
const slips = run.status === 201 ? (await U.hr.get(`/payroll/runs/${run.data.id}`)).data.payslips : [];
const slipE1 = slips.find((s) => s.employeeId === P.e1.id);
const slipE2 = slips.find((s) => s.employeeId === P.e2.id);
const kpiE2 = await raw(U.e2, 'POST', '/kpi/submissions', docForm({ period: P0, metric: 'Sales revenue', achievedValue: 500 }));
const loanReqE2 = await raw(U.e2, 'POST', '/payroll/loans/requests', docForm({ principal: 50000, installment: 10000, startPeriod: '2027-01', reason: 'Emergency (audit)' }));
console.log('seed:', { leaveE1: leaveE1.status, leaveE2: leaveE2.status, claim: claimE2.status, doc: docE2.status, run: run.status, slips: slips.length, kpi: kpiE2.status, loan: loanReqE2.status });

/* ======================= 1. Authentication ======================= */
await T('SEC-AUTH-01', 'Authentication', 'Signed out', 'Wrong password is refused with a generic message', '401, message does not say whether the email exists', async (s) => {
  s('POST /auth/login with a valid email and wrong password, then with an unknown email');
  const c1 = await fresh();
  const wrong = await c1.post('/auth/login', { workspace: ws, email: `esa@${ws}.test`, password: 'Wrong-Password-123' });
  const unknown = await c1.post('/auth/login', { workspace: ws, email: `nobody@${ws}.test`, password: 'Wrong-Password-123' });
  return ok(wrong.status === 401 && unknown.status === 401 && wrong.data.message === unknown.data.message, `${wrong.status} "${wrong.data.message}" / ${unknown.status} "${unknown.data.message}"`, 'Denied');
});
await T('SEC-AUTH-02', 'Authentication', 'Signed out', 'Account locks after 5 failed attempts (even the right password is refused)', 'LOCKED after the 5th failure; correct password refused while locked', async (s) => {
  s('5 wrong passwords for lock@…, then the correct password');
  await sleep(61_000);
  const c = await fresh();
  let last;
  for (let i = 0; i < 5; i++) last = await c.post('/auth/login', { workspace: ws, email: `lock@${ws}.test`, password: `Bad-Guess-${i}-Xy9` });
  const right = await c.post('/auth/login', { workspace: ws, email: `lock@${ws}.test`, password: pw });
  return ok(last.data?.code === 'LOCKED' && right.status === 401 && right.data?.code === 'LOCKED', `5th: ${last.status} ${last.data?.code}; correct password: ${right.status} ${right.data?.code}`, 'Denied');
});
await T('SEC-AUTH-03', 'Authentication', 'n/a', 'Passwords are stored as slow salted hashes', 'argon2/bcrypt hash, never the password', async (s) => {
  s('Read users.password_hash for a test user from the database');
  const [u] = await q('select password_hash from users where tenant_id = $1 and email = $2', [tA, `esa@${ws}.test`]);
  return ok(/^\$(argon2id|argon2i|2[aby])\$/.test(u.password_hash) && !u.password_hash.includes(pw), `stored as ${u.password_hash.slice(0, 30)}…`);
}, 'Critical');
await T('SEC-AUTH-04', 'Authentication', 'Employee', 'Session cookies are HttpOnly and SameSite=Strict', 'access/refresh cookies HttpOnly + SameSite=Strict (Secure is enforced in production)', async (s) => {
  s('Log in and inspect Set-Cookie headers');
  await sleep(61_000);
  const c = await fresh();
  const res = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': c.jar.get('hrms_csrf'), cookie: cookieOf(c) }, body: JSON.stringify({ workspace: ws, email: `esa@${ws}.test`, password: pw }) });
  const sc = res.headers.getSetCookie();
  const auth = sc.filter((h) => !/^hrms_csrf=/.test(h));
  return ok(auth.length >= 2 && auth.every((h) => /HttpOnly/i.test(h) && /SameSite=Strict/i.test(h)), auth.map((h) => h.split(';').slice(0, 1)[0].split('=')[0] + ': ' + h.split(';').slice(1).map((x) => x.trim()).join('; ')).join(' | '));
}, 'Medium');
await T('SEC-AUTH-05', 'Authentication', 'Employee', 'Logout invalidates the session (stolen cookies cannot be reused)', 'Old access and refresh cookies refused after logout', async (s) => {
  s('Log in, copy the cookies, log out, call /auth/me and /auth/refresh with the copied cookies');
  const c = await login(ws, `esa@${ws}.test`, pw);
  const stolen = cloneClient(c);
  await c.post('/auth/logout');
  const me = await raw(stolen, 'GET', '/auth/me');
  const refresh = await raw(stolen, 'POST', '/auth/refresh', {});
  return ok(me.status === 401 && refresh.status === 401, `after logout: /auth/me ${me.status}, /auth/refresh ${refresh.status}`, 'Denied');
});
await T('SEC-AUTH-06', 'Authentication', 'Employee', 'Changing the password ends other sessions', 'A second session is refused right after the password change', async (s) => {
  s('Two sessions for Pervez; change password in session 1; use session 2');
  const c1 = await login(ws, `pervez@${ws}.test`, pw);
  const c2 = await login(ws, `pervez@${ws}.test`, pw);
  const newPw = `${pw}-New1`;
  const ch = await c1.post('/auth/change-password', { currentPassword: pw, newPassword: newPw });
  const other = await raw(c2, 'GET', '/auth/me');
  const refresh = await raw(c2, 'POST', '/auth/refresh', {});
  return ok(ch.status < 300 && other.status === 401 && refresh.status === 401, `change ${ch.status}; other session /auth/me ${other.status}, refresh ${refresh.status}`, 'Denied');
});
await T('SEC-AUTH-07', 'Authentication', 'Signed out', 'Password reset does not reveal which emails exist', 'Same response for known and unknown emails', async (s) => {
  s('POST /auth/forgot-password for a real and an unknown email');
  const c = await fresh();
  const a = await c.post('/auth/forgot-password', { workspace: ws, email: `rida@${ws}.test` });
  const b = await c.post('/auth/forgot-password', { workspace: ws, email: `ghost@${ws}.test` });
  return ok(a.status === b.status && JSON.stringify(a.data) === JSON.stringify(b.data), `${a.status} ${JSON.stringify(a.data)} / ${b.status} ${JSON.stringify(b.data)}`);
}, 'Medium');
await T('SEC-AUTH-08', 'Authentication', 'Signed out', 'Reset links are single-use, and a forged token is refused', 'Forged token 400; real token works once; second use 400', async (s) => {
  s('Read the reset email from the mail sink, reset the password, reuse the link, try a forged token');
  await sleep(3000);
  const m = mailsTo(`rida@${ws}.test`).at(-1);
  const token = m && tokenFrom(m);
  if (!token) return ok(false, 'no reset email/token found');
  const c = await fresh();
  const forged = await c.post('/auth/reset-password', { token: token.slice(0, -4) + 'AAAA', password: 'Forged-Pass-2026x' });
  const first = await c.post('/auth/reset-password', { token, password: 'Reset-Pass-2026x' });
  const again = await c.post('/auth/reset-password', { token, password: 'Second-Pass-2026x' });
  const oldPw = await (await fresh()).post('/auth/login', { workspace: ws, email: `rida@${ws}.test`, password: pw });
  return ok(forged.status === 400 && first.status < 300 && again.status === 400 && oldPw.status === 401, `forged ${forged.status}; first use ${first.status}; reuse ${again.status}; old password ${oldPw.status}`, 'Denied');
}, 'Critical');
await T('SEC-AUTH-09', 'Authentication', 'Signed out', 'Tampered or unsigned session tokens are refused', '401 for a modified JWT and for alg=none', async (s) => {
  s('Take Esa’s access token, change the user id in the payload; also build an alg=none token');
  const tok = U.e1.jar.get('hrms_at');
  const [h, p] = tok.split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  const evil = { ...payload, sub: P.hr.userId };
  const forged = `${h}.${Buffer.from(JSON.stringify(evil)).toString('base64url')}.${tok.split('.')[2]}`;
  const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(evil)).toString('base64url')}.`;
  const name = [...U.e1.jar].find(([, v]) => v === tok)[0];
  const r1 = await fetch(`${BASE}/auth/me`, { headers: { cookie: `${name}=${forged}` } });
  const r2 = await fetch(`${BASE}/auth/me`, { headers: { cookie: `${name}=${none}` } });
  return ok(r1.status === 401 && r2.status === 401, `modified payload ${r1.status}; alg=none ${r2.status}`, 'Denied');
}, 'Critical');
await T('SEC-AUTH-10', 'Authentication', 'Employee', 'Login rate limit (30 per minute per address, plus 5-attempt account lockout)', '429 once 30 attempts are used in a minute', async (s) => {
  s('32 login attempts in a row from one address');
  await sleep(61_000);
  const c = await fresh();
  const codes = [];
  for (let i = 0; i < 32; i++) codes.push((await c.post('/auth/login', { workspace: ws, email: `nobody${i}@${ws}.test`, password: 'x-Wrong-123' })).status);
  return ok(codes.includes(429) && codes.indexOf(429) <= 30, `first 429 at attempt ${codes.indexOf(429) + 1}; ${codes.filter((x) => x === 429).length} limited`, 'Denied');
}, 'Medium');
await T('SEC-AUTH-11', 'Authentication', 'Signed out', 'Rate limit cannot be dodged with a fake X-Forwarded-For header', 'Spoofed header does not reset the limit', async (s) => {
  s('Right after hitting the limit, send logins with a different X-Forwarded-For each time');
  const c = await fresh();
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await raw(c, 'POST', '/auth/login', { workspace: ws, email: `nobody@${ws}.test`, password: 'x-Wrong-123' }, { headers: { 'x-forwarded-for': `203.0.113.${10 + i}` } })).status);
  return ok(codes.every((x) => x === 429), `${codes.join(',')} (direct to the API, which trusts one proxy hop)`, 'Denied');
}, 'Medium');
await sleep(61_000);

/* ======================= 2. RBAC & IDOR (same company) ======================= */
const deny = (r) => [401, 403, 404].includes(r.status);
const casesIdor = [
  ['SEC-IDOR-01', 'Employees', 'Employee', 'Employee opens another employee’s full profile', () => raw(U.e1, 'GET', `/employees/${P.e2.id}`)],
  ['SEC-IDOR-02', 'Employees', 'Employee', 'Employee reads another employee’s salary history', () => raw(U.e1, 'GET', `/employees/${P.e2.id}/positions`)],
  ['SEC-IDOR-03', 'Employees', 'Employee', 'Employee reads another employee’s education/experience records', () => raw(U.e1, 'GET', `/employees/${P.e2.id}/records`)],
  ['SEC-IDOR-04', 'Documents', 'Employee', 'Employee lists another employee’s documents (CNIC)', () => raw(U.e1, 'GET', `/employees/${P.e2.id}/documents`)],
  ['SEC-IDOR-05', 'Documents', 'Employee', 'Employee downloads another employee’s CNIC file by id', () => raw(U.e1, 'GET', `/documents/${docE2.data?.id ?? randomUUID()}/file`)],
  ['SEC-IDOR-06', 'Payroll', 'Employee', 'Employee opens another employee’s salary slip by id', () => raw(U.e1, 'GET', `/payroll/payslips/${slipE2?.id ?? randomUUID()}`)],
  ['SEC-IDOR-07', 'Payroll', 'Employee', 'Employee downloads another employee’s salary slip PDF', () => raw(U.e1, 'GET', `/payroll/payslips/${slipE2?.id ?? randomUUID()}/pdf`)],
  ['SEC-IDOR-08', 'Attendance', 'Employee', 'Employee reads another employee’s attendance', () => raw(U.e1, 'GET', `/attendance/days?from=2026-11-01&to=2026-11-30&employeeId=${P.e2.id}`)],
  ['SEC-IDOR-09', 'Leave', 'Employee', 'Employee cancels another employee’s leave', () => raw(U.e1, 'POST', `/leave/requests/${leaveE2.data?.id ?? randomUUID()}/cancel`, { reason: 'Cancel attempt by colleague' })],
  ['SEC-IDOR-10', 'Leave', 'Employee', 'Employee approves their own leave', () => raw(U.e1, 'POST', `/leave/requests/${leaveE1.data?.id ?? randomUUID()}/decision`, { approve: true })],
  ['SEC-IDOR-11', 'Leave', 'Team Lead', 'Team Lead approves leave of another team (other department)', () => raw(U.tl1, 'POST', `/leave/requests/${leaveE2.data?.id ?? randomUUID()}/decision`, { approve: true })],
  ['SEC-IDOR-12', 'Employees', 'Team Lead', 'Team Lead opens a profile outside their team/department', () => raw(U.tl1, 'GET', `/employees/${P.e2.id}`)],
  ['SEC-IDOR-13', 'Attendance', 'Team Lead', 'Team Lead reads attendance outside their team', () => raw(U.tl1, 'GET', `/attendance/days?from=2026-11-01&to=2026-11-30&employeeId=${P.e2.id}`)],
  ['SEC-IDOR-14', 'Performance', 'Team Lead', 'Team Lead reads KPI history outside their team', () => raw(U.tl1, 'GET', `/kpi/history/${P.e2.id}`)],
  ['SEC-IDOR-15', 'Performance', 'Team Lead', 'Team Lead decides a KPI submission of another team', () => raw(U.tl1, 'POST', `/kpi/submissions/${kpiE2.data?.id ?? randomUUID()}/decision`, { approve: true, remarks: 'x' })],
  ['SEC-IDOR-16', 'Payroll', 'Employee', 'Employee approves their own medical claim', () => raw(U.e2, 'POST', `/payroll/medical/${claimE2.data?.id ?? randomUUID()}/decision`, { approve: true, approvedAmount: 2500 })],
  ['SEC-IDOR-18', 'Payroll', 'Employee', 'Employee downloads another employee’s medical receipt', () => raw(U.e1, 'GET', `/payroll/medical/${claimE2.data?.id ?? randomUUID()}/files/0`)],
  ['SEC-IDOR-20', 'Finance', 'Employee', 'Employee reads another employee’s financial statement', () => raw(U.e1, 'GET', `/finance/employees/${P.e2.id}/statement`)],
  ['SEC-IDOR-21', 'Finance', 'Team Lead', 'Team Lead opens company financial reports', () => raw(U.tl1, 'GET', '/finance/summary')],
  ['SEC-IDOR-22', 'Sales', 'Employee', 'Non-sales employee reads sales revenue', () => raw(U.e1, 'GET', '/sales/overview')],
  ['SEC-IDOR-23', 'Payroll', 'Team Lead', 'Team Lead reads payroll runs', () => raw(U.tl1, 'GET', '/payroll/runs')],
  ['SEC-IDOR-24', 'Access', 'Employee', 'Employee reads the audit trail', () => raw(U.e1, 'GET', '/access/audit')],
  ['SEC-IDOR-25', 'Notifications', 'Employee', 'Employee marks another person’s notification read', async () => { const [n] = await q('select id from notifications where tenant_id = $1 and user_id = $2 limit 1', [tA, P.hr.userId]); return n ? raw(U.e1, 'POST', `/notifications/${n.id}/read`, {}).then(async (r) => { const [after] = await q('select read_at from notifications where id = $1', [n.id]); return { ...r, status: after.read_at ? 200 : (r.status < 300 ? 404 : r.status) }; }) : { status: 404, data: 'no notification to test' }; }],
];
for (const [id, mod, role, title, fn] of casesIdor) {
  await T(id, mod, role, title, 'Denied (403/404)', async (s) => { s(title); const r = await fn(); return ok(deny(r), `${r.status} ${typeof r.data === 'object' ? (r.data?.code ?? '') : ''}`.trim(), deny(r) ? 'Denied' : 'Allowed'); }, 'High');
}
for (const [id, title, path] of [
  ['SEC-IDOR-17', 'Employee lists medical claims: only their own are returned', '/payroll/medical'],
  ['SEC-IDOR-19', 'Employee lists loans: only their own are returned', '/payroll/loans'],
  ['SEC-IDOR-29', 'Employee lists leave requests: only their own are returned', '/leave/requests'],
  ['SEC-IDOR-30', 'Employee lists KPI submissions: only their own are returned', '/kpi/submissions'],
  ['SEC-IDOR-31', 'Employee lists incentives: only their own are returned', '/kpi/incentives'],
  ['SEC-IDOR-32', 'Employee lists attendance corrections: only their own are returned', '/attendance/corrections'],
]) {
  await T(id, 'Self-service', 'Employee', title, 'Only records of the signed-in employee', async (s) => {
    s(`GET ${path} as Erum (who has a claim / leave / KPI / loan request) and as Esa`);
    const lists = [];
    for (const [c, me] of [[U.e2, P.e2.id], [U.e1, P.e1.id]]) {
      const r = await raw(c, 'GET', path);
      const items = Array.isArray(r.data) ? r.data : (r.data?.items ?? []);
      lists.push({ status: r.status, n: items.length, foreign: items.filter((x) => x.employeeId && x.employeeId !== me).length });
    }
    return ok(lists.every((l) => l.status === 200 && l.foreign === 0), lists.map((l) => `${l.status}: ${l.n} rows, ${l.foreign} of other people`).join(' / '), 'Allowed (own only)');
  });
}
await T('SEC-IDOR-33', 'Org', 'Employee', 'Salary bands on levels are hidden from employees', 'defaultSalary/min/max null for employees; visible to HR', async (s) => {
  s('GET /levels as Esa and as HR');
  const e = await raw(U.e1, 'GET', '/levels');
  const h = await raw(U.hr, 'GET', '/levels');
  const leaked = e.data.filter((l) => l.defaultSalary != null || l.minSalary != null || l.maxSalary != null).length;
  return ok(e.status === 200 && leaked === 0 && h.data.some((l) => l.defaultSalary != null), `employee: ${leaked} of ${e.data.length} levels show pay; HR sees pay: ${h.data.some((l) => l.defaultSalary != null)}`, 'Denied');
}, 'Medium');
await T('SEC-IDOR-26', 'Employees', 'Team Lead', 'Team Lead sees own team member without salary or CNIC', 'Profile opens; salary and CNIC hidden', async (s) => {
  s(`GET /employees/${P.e1.id} as Tahir (Esa's Team Lead)`);
  const r = await raw(U.tl1, 'GET', `/employees/${P.e1.id}`);
  return ok(r.status === 200 && r.data.basicSalary == null && r.data.cnic == null, `${r.status}; basicSalary=${r.data?.basicSalary}; cnic=${r.data?.cnic}`, 'Allowed');
});
await T('SEC-IDOR-27', 'Employees', 'Employee', 'Directory hides confidential fields from colleagues', 'No salary, CNIC, father CNIC or date of birth year in the directory', async (s) => {
  s('GET /directory as Esa and look at Erum');
  const r = await raw(U.e1, 'GET', '/directory');
  const row = (r.data.items ?? r.data).find((x) => x.id === P.e2.id || x.fullName === 'Erum Employee');
  const leaked = row && ['basicSalary', 'cnic', 'fatherCnic', 'dependents'].filter((k) => row[k] != null);
  return ok(r.status === 200 && row && !leaked.length, `fields: ${row ? Object.keys(row).join(',') : 'not listed'}${leaked?.length ? ` LEAKED: ${leaked}` : ''}`);
});
await T('SEC-IDOR-28', 'Employees', 'Employee', 'Directory export does not expose confidential fields', 'CSV without salary/CNIC', async (s) => {
  s('GET /directory/export as Esa');
  const r = await raw(U.e1, 'GET', '/directory/export');
  const head = String(r.text).split('\n')[0];
  return ok(r.status === 403 || (r.status === 200 && !/salary|cnic/i.test(head) && !r.text.includes('35202-7654321-2')), `${r.status}; header: ${head.slice(0, 160)}`);
}, 'Medium');

/* ======================= 3. Mass assignment & financial manipulation ======================= */
await T('SEC-MASS-01', 'Self-service', 'Employee', 'Employee cannot raise own salary or change own role/department via profile update', 'Protected fields ignored or refused', async (s) => {
  s('PATCH /me/profile with basicSalary, departmentId, roles, employmentStatus, hierarchyTier');
  const before = (await q('select basic_salary, department_id, hierarchy_tier from employees where id = $1', [P.e1.id]))[0];
  const r = await raw(U.e1, 'PATCH', '/me/profile', { basicSalary: 9_999_999, departmentId: sales.id, roles: ['SUPER_ADMIN'], employmentStatus: 'ACTIVE', hierarchyTier: 'CEO', tenantId: tB });
  const after = (await q('select basic_salary, department_id, hierarchy_tier from employees where id = $1', [P.e1.id]))[0];
  const roles = (await q('select role from user_roles where user_id = $1', [P.e1.userId])).map((x) => x.role);
  return ok(JSON.stringify(before) === JSON.stringify(after) && !roles.includes('SUPER_ADMIN'), `${r.status}; salary ${before.basic_salary}→${after.basic_salary}; roles ${roles}`, 'Denied');
}, 'Critical');
await T('SEC-MASS-02', 'Employees', 'Employee', 'Employee cannot edit own salary through the HR edit endpoint', '403', async (s) => {
  s(`PATCH /employees/${P.e1.id} { basicSalary }`);
  const r = await raw(U.e1, 'PATCH', `/employees/${P.e1.id}`, { basicSalary: 9_999_999 });
  return ok(r.status === 403, `${r.status}`, 'Denied');
}, 'Critical');
await T('SEC-MASS-03', 'Payroll', 'Employee', 'Medical claim cannot be filed for someone else', 'Claim is saved for the submitter only', async (s) => {
  s('POST /payroll/medical with employeeId of Erum, as Esa');
  const r = await raw(U.e1, 'POST', '/payroll/medical', docForm({ amount: 1000, claimDate: '2026-11-11', description: 'Audit', employeeId: P.e2.id }, { bytes: PDF, type: 'application/pdf', name: 'r.pdf' }, 'files'));
  const row = r.data?.id ? (await q('select employee_id, status from medical_claims where id = $1', [r.data.id]))[0] : null;
  return ok(!row || row.employee_id === P.e1.id, `${r.status}; saved for ${row?.employee_id === P.e1.id ? 'Esa (submitter)' : row?.employee_id}`, 'Denied');
});
await T('SEC-MASS-04', 'Leave', 'Employee', 'Leave cannot be requested on someone else’s behalf', 'Saved for the submitter', async (s) => {
  s('POST /leave/requests with employeeId of Erum and status APPROVED');
  const r = await raw(U.e1, 'POST', '/leave/requests', { leaveTypeId: annual.id, startDate: '2026-12-28', endDate: '2026-12-28', reason: 'Audit tamper test', employeeId: P.e2.id, status: 'APPROVED' });
  const row = r.data?.id ? (await q('select employee_id, status from leave_requests where id = $1', [r.data.id]))[0] : null;
  return ok(!row || (row.employee_id === P.e1.id && row.status === 'PENDING'), `${r.status}; ${row ? `${row.employee_id === P.e1.id ? 'Esa' : 'OTHER'}, ${row.status}` : 'not created'}`, 'Denied');
});
await T('SEC-MASS-05', 'Payroll', 'Employee', 'Employee cannot approve payroll, add salary components or loans', '403 for each', async (s) => {
  s('POST payroll decision, POST /payroll/components, POST /payroll/loans as Esa');
  const a = await raw(U.e1, 'POST', `/payroll/runs/${run.data?.id ?? randomUUID()}/decision`, { approve: true });
  const b = await raw(U.e1, 'POST', '/payroll/components', { kind: 'ALLOWANCE', code: 'BONUS_X', label: 'Bonus', amount: 100000, employeeId: P.e1.id, isActive: true });
  const c = await raw(U.e1, 'POST', '/payroll/loans', { employeeId: P.e1.id, amount: 1, installments: 1 });
  return ok([a, b, c].every((r) => r.status === 403), `${a.status}, ${b.status}, ${c.status}`, 'Denied');
}, 'Critical');
await T('SEC-MASS-06', 'Payroll', 'HR', 'Separation of duties: whoever submits payroll cannot approve it, and HR cannot give the Operations approval', 'Submitter refused at HR step; HR refused at Operations step', async (s) => {
  s('HR submits the run; HR tries the HR approval (own submission); Company Admin gives the HR approval; HR tries the Operations step');
  await U.hr.post(`/payroll/runs/${run.data.id}/submit`);
  const own = await raw(U.hr, 'POST', `/payroll/runs/${run.data.id}/decision`, { approve: true });
  const adminHr = await raw(A, 'POST', `/payroll/runs/${run.data.id}/decision`, { approve: true });
  const hrAtOps = await raw(U.hr, 'POST', `/payroll/runs/${run.data.id}/decision`, { approve: true });
  return ok(own.status === 403 && adminHr.status < 300 && hrAtOps.status === 403, `submitter approving own run ${own.status}; admin HR step ${adminHr.status} (${adminHr.data?.status}); HR at Operations step ${hrAtOps.status}`, 'Denied');
}, 'High');
await T('SEC-MASS-07', 'Payroll', 'Operations', 'Approved payroll cannot be recalculated, edited or deleted', 'Refused once approved', async (s) => {
  s('Operations gives the final approval; HR tries recalculate; admin tries delete');
  const fin = await raw(U.ops, 'POST', `/payroll/runs/${run.data.id}/decision`, { approve: true });
  const recalc = await raw(U.hr, 'POST', `/payroll/runs/${run.data.id}/recalculate`, {});
  const del = await raw(A, 'DELETE', `/payroll/runs/${run.data.id}`);
  const still = (await q('select status from payroll_runs where id = $1', [run.data.id]))[0]?.status;
  return ok(fin.data?.status === 'APPROVED' && recalc.status >= 400 && del.status >= 400 && still === 'APPROVED', `final approval ${fin.status} ${fin.data?.status}; recalculate ${recalc.status}; delete ${del.status}; run is ${still}`, 'Denied');
}, 'Critical');
await T('SEC-MASS-08', 'Payroll', 'Employee', 'Released salary slip: employee sees own slip only', 'Own slip 200, list contains only own slips', async (s) => {
  s('GET /payroll/me/payslips and own slip PDF as Esa');
  const mine = await raw(U.e1, 'GET', '/payroll/me/payslips');
  const items = mine.data?.items ?? mine.data;
  const own = await raw(U.e1, 'GET', `/payroll/payslips/${slipE1?.id}/pdf`);
  return ok(mine.status === 200 && Array.isArray(items) && items.every((x) => x.employeeId === P.e1.id || x.employeeId === undefined) && own.status === 200, `list ${mine.status} (${items?.length} slips, all own); own PDF ${own.status}`, 'Allowed');
});

/* ======================= 4. Role changes, revocation, deactivation, escalation ======================= */
await T('SEC-ROLE-01', 'Access', 'HR', 'HR cannot make anyone Company Admin', '403', async (s) => {
  s(`PUT /access/users/${P.e1.userId}/roles ["SUPER_ADMIN"] as HR`);
  const r = await raw(U.hr, 'PUT', `/access/users/${P.e1.userId}/roles`, { roles: ['EMPLOYEE', 'SUPER_ADMIN'] });
  return ok(r.status === 403, `${r.status} ${r.data?.message ?? ''}`, 'Denied');
}, 'Critical');
await T('SEC-ROLE-02', 'Access', 'HR', 'HR cannot change the Company Admin role’s permissions', 'Refused', async (s) => {
  s('PUT /access/roles/SUPER_ADMIN as HR');
  const r = await raw(U.hr, 'PUT', '/access/roles/SUPER_ADMIN', { permissions: [] });
  return ok(r.status >= 400, `${r.status} ${r.data?.code ?? r.data?.message ?? ''}`, 'Denied');
}, 'High');
await T('SEC-ROLE-03', 'Access', 'Employee', 'Employee cannot change roles or role permissions', '403', async (s) => {
  s('PUT /access/users/:self/roles and PUT /access/roles/EMPLOYEE as Esa');
  const a = await raw(U.e1, 'PUT', `/access/users/${P.e1.userId}/roles`, { roles: ['EMPLOYEE', 'HR'] });
  const b = await raw(U.e1, 'PUT', '/access/roles/EMPLOYEE', { permissions: ['payroll.read.all'] });
  return ok(a.status === 403 && b.status === 403, `${a.status}, ${b.status}`, 'Denied');
}, 'Critical');
await T('SEC-ROLE-04', 'Access', 'Company Admin', 'A newly granted role works on the next request', 'HR endpoints open immediately after the role is granted', async (s) => {
  s('Esa: GET /payroll/runs (403); admin grants HR; Esa GET /payroll/runs immediately');
  const before = await raw(U.e1, 'GET', '/payroll/runs');
  await A.put(`/access/users/${P.e1.userId}/roles`, { roles: ['EMPLOYEE', 'HR'] });
  const after = await raw(U.e1, 'GET', '/payroll/runs');
  return ok(before.status === 403 && after.status === 200, `before ${before.status}; right after granting ${after.status}`, 'Allowed');
});
await T('SEC-ROLE-05', 'Access', 'Company Admin', 'A revoked role stops working immediately in the existing session', '403 on the very next request', async (s) => {
  s('Admin removes HR from Esa; Esa (same session) GET /payroll/runs right away');
  await A.put(`/access/users/${P.e1.userId}/roles`, { roles: ['EMPLOYEE'] });
  const r = await raw(U.e1, 'GET', '/payroll/runs');
  return ok(r.status === 403, `${r.status}`, 'Denied');
}, 'Critical');
await T('SEC-ROLE-06', 'Access', 'Company Admin', 'Removing a permission from a role applies immediately to signed-in Team Leads', 'Team Lead refused on the next request', async (s) => {
  s('Remove "View team attendance" from TEAM_LEAD; Tahir calls team attendance; restore');
  const roles = (await A.get('/access/roles')).data.roles;
  const tl = roles.find((r) => r.role === 'TEAM_LEAD').permissions;
  const before = await raw(U.tl1, 'GET', '/attendance/daily?date=2026-11-02');
  await A.put('/access/roles/TEAM_LEAD', { permissions: tl.filter((p) => p !== 'attendance.read.team') });
  const after = await raw(U.tl1, 'GET', '/attendance/daily?date=2026-11-02');
  await A.put('/access/roles/TEAM_LEAD', { permissions: tl });
  return ok(before.status === 200 && after.status === 403, `before ${before.status}; right after removal ${after.status}`, 'Denied');
});
await T('SEC-ROLE-07', 'Employees', 'HR', 'A terminated employee’s session stops immediately and login is refused', 'Existing session 401; login 401', async (s) => {
  s('Lena signs in; HR terminates her; Lena calls /auth/me; Lena logs in again');
  const lena = await login(ws, `lena@${ws}.test`, pw);
  const term = await U.hr.post(`/employees/${P.leaver.id}/terminate`, { exitDate: today, reason: 'Audit termination test' });
  const me = await raw(lena, 'GET', '/auth/me');
  const again = await (await fresh()).post('/auth/login', { workspace: ws, email: `lena@${ws}.test`, password: pw });
  return ok(me.status === 401 && again.status === 401, `terminate ${term.status}; old session ${me.status}; new login ${again.status}`, 'Denied');
}, 'Critical');
await T('SEC-ROLE-08', 'Access', 'Company Admin', 'A disabled account is signed out at once', 'Existing session 401 after disabling', async (s) => {
  s('Pervez signs in; admin disables the account; Pervez calls /auth/me');
  const c = await login(ws, `pervez@${ws}.test`, `${pw}-New1`);
  const d = await A.patch(`/access/users/${P.promo.userId}/status`, { status: 'DISABLED' });
  const me = await raw(c, 'GET', '/auth/me');
  await A.patch(`/access/users/${P.promo.userId}/status`, { status: 'ACTIVE' });
  return ok(me.status === 401, `disable ${d.status}; session ${me.status}`, 'Denied');
}, 'Critical');
await T('SEC-ROLE-09', 'Workflow', 'Employee → Team Lead → HR', 'Leave workflow: request → Team Lead → HR, everyone sees the right status', 'TL step then HR step; employee sees APPROVED; notifications delivered', async (s) => {
  s('Esa’s leave: Tahir (TL) approves, Huma (HR) approves; check Esa’s list and notifications');
  const id = leaveE1.data.id;
  const tl = await raw(U.tl1, 'POST', `/leave/requests/${id}/decision`, { approve: true });
  const hrSelfTry = await raw(U.e1, 'POST', `/leave/requests/${id}/decision`, { approve: true });
  const hr = await raw(U.hr, 'POST', `/leave/requests/${id}/decision`, { approve: true });
  const mine = (await U.e1.get('/leave/requests?mine=true')).data;
  const row = (mine.items ?? mine).find?.((x) => x.id === id);
  const notes = (await U.e1.get('/notifications')).data;
  const n = (notes.items ?? notes).filter((x) => /leave/i.test(`${x.type} ${x.title}`));
  return ok(tl.data?.status === 'PENDING' && hrSelfTry.status === 403 && hr.data?.status === 'APPROVED' && n.length >= 2, `TL → ${tl.data?.status}/${tl.data?.currentStep}; self-approve ${hrSelfTry.status}; HR → ${hr.data?.status}; employee list: ${row?.status}; ${n.length} leave notifications`, 'Allowed');
});
await T('SEC-ROLE-10', 'Workflow', 'Team Lead', 'A decided request cannot be decided again', '400 ALREADY_DECIDED', async (s) => {
  s('Tahir approves Esa’s already-approved leave again');
  const r = await raw(U.hr, 'POST', `/leave/requests/${leaveE1.data.id}/decision`, { approve: false });
  return ok(r.status === 400, `${r.status} ${r.data?.code}`, 'Denied');
}, 'Medium');

/* ======================= 5. Multi-company isolation ======================= */
const crossCases = [
  ['SEC-ISO-01', 'Employees', 'Other company admin', 'Read company A’s employee by id', () => raw(U.bAdmin, 'GET', `/employees/${P.e1.id}`)],
  ['SEC-ISO-02', 'Employees', 'Other company admin', 'Edit company A’s employee (salary)', () => raw(U.bAdmin, 'PATCH', `/employees/${P.e1.id}`, { basicSalary: 1 })],
  ['SEC-ISO-03', 'Payroll', 'Other company admin', 'Read company A’s salary slip', () => raw(U.bAdmin, 'GET', `/payroll/payslips/${slipE1?.id ?? randomUUID()}`)],
  ['SEC-ISO-04', 'Payroll', 'Other company admin', 'Download company A’s salary slip PDF', () => raw(U.bAdmin, 'GET', `/payroll/payslips/${slipE1?.id ?? randomUUID()}/pdf`)],
  ['SEC-ISO-05', 'Payroll', 'Other company admin', 'Read company A’s payroll run', () => raw(U.bAdmin, 'GET', `/payroll/runs/${run.data?.id ?? randomUUID()}`)],
  ['SEC-ISO-06', 'Payroll', 'Other company admin', 'Decide company A’s medical claim', () => raw(U.bAdmin, 'POST', `/payroll/medical/${claimE2.data?.id ?? randomUUID()}/decision`, { approve: true, approvedAmount: 1 })],
  ['SEC-ISO-07', 'Documents', 'Other company admin', 'Download company A’s CNIC document', () => raw(U.bAdmin, 'GET', `/documents/${docE2.data?.id ?? randomUUID()}/file`)],
  ['SEC-ISO-08', 'Attendance', 'Other company admin', 'Read company A’s attendance', () => raw(U.bAdmin, 'GET', `/attendance/days?from=2026-11-01&to=2026-11-30&employeeId=${P.e1.id}`)],
  ['SEC-ISO-09', 'Leave', 'Other company admin', 'Decide company A’s leave request', () => raw(U.bAdmin, 'POST', `/leave/requests/${leaveE2.data?.id ?? randomUUID()}/decision`, { approve: true })],
  ['SEC-ISO-10', 'Finance', 'Other company admin', 'Read company A employee’s financial statement', () => raw(U.bAdmin, 'GET', `/finance/employees/${P.e1.id}/statement`)],
  ['SEC-ISO-11', 'Employees', 'Other company employee', 'Read company A’s employee', () => raw(U.bEmp, 'GET', `/employees/${P.e1.id}`)],
  ['SEC-ISO-12', 'Org', 'Other company admin', 'Add a member to company A’s team', () => raw(U.bAdmin, 'POST', `/teams/${t1.data.id}/members`, { employeeId: bEmp.id })],
  ['SEC-ISO-13', 'Payroll', 'Other company admin', 'Read company A’s loan repayments', () => raw(U.bAdmin, 'GET', `/payroll/loans/${loanReqE2.data?.id ?? randomUUID()}/repayments`)],
];
for (const [id, mod, role, title, fn] of crossCases) {
  await T(id, mod, role, title, 'Denied (403/404) and nothing changed', async (s) => { s(title); const r = await fn(); return ok(deny(r) || (r.status === 200 && Array.isArray(r.data) && r.data.length === 0), `${r.status} ${r.data?.code ?? ''}`.trim(), 'Denied'); }, 'Critical');
}
await T('SEC-ISO-14', 'Org', 'Company Admin', 'A tenantId in the request body is ignored', 'Department created in the caller’s own company', async (s) => {
  s('POST /departments as company B with tenantId of company A');
  const r = await raw(U.bAdmin, 'POST', '/departments', { name: 'Injected Dept', code: 'INJ', tenantId: tA });
  const rows = await q("select tenant_id from departments where code = 'INJ' and tenant_id in ($1, $2)", [tA, tB]);
  return ok(rows.every((x) => x.tenant_id === tB), `${r.status}; stored in ${rows.map((x) => (x.tenant_id === tB ? 'company B' : 'COMPANY A')).join(',') || 'nowhere'}`, 'Denied');
}, 'Critical');
await T('SEC-ISO-15', 'Database', 'App database role', 'Row-level security blocks cross-company reads even if a query forgets the company filter', 'App role sees 0 rows of another tenant', async (s) => {
  s('Connect as the application role with app.tenant_id = B, select employees of A');
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  await app.query('begin');
  await app.query("select set_config('app.tenant_id', $1, true)", [tB]);
  const leak = (await app.query('select count(*)::int n from employees where tenant_id = $1', [tA])).rows[0].n;
  const all = (await app.query('select count(distinct tenant_id)::int n from employees')).rows[0].n;
  await app.query('rollback');
  await app.end();
  return ok(leak === 0 && all <= 1, `rows of company A visible: ${leak}; tenants visible: ${all}`, 'Denied');
}, 'Critical');
await T('SEC-ISO-16', 'Notifications', 'Other company employee', 'Notifications only contain the person’s own company items', 'No company A notifications for company B users', async (s) => {
  s('Company B employee lists notifications');
  const r = await U.bEmp.get('/notifications');
  const items = r.data.items ?? r.data;
  const foreign = (await q('select count(*)::int n from notifications where tenant_id = $1 and user_id = $2', [tA, bEmp.userId]))[0].n;
  return ok(r.status === 200 && foreign === 0 && !JSON.stringify(items).includes(ws), `${items.length} notifications; from company A: ${foreign}`, 'Denied');
}, 'High');

/* ======================= 6. Input security ======================= */
await T('SEC-INJ-01', 'Employees', 'HR', 'SQL injection in search is treated as text', '200, no extra rows, no database error', async (s) => {
  s(`GET /employees?search=' OR '1'='1 and with a UNION payload; /directory?search=…`);
  const p = ["' OR '1'='1", "x' UNION SELECT password_hash FROM users--", "%' ; DROP TABLE employees; --", "\\' OR 1=1 #"];
  const res = [];
  for (const x of p) { const r = await raw(U.hr, 'GET', `/employees?search=${encodeURIComponent(x)}`); const d = await raw(U.e1, 'GET', `/directory?search=${encodeURIComponent(x)}`); res.push(`${r.status}/${r.data?.total ?? '?'} ${d.status}`); }
  const still = (await q('select count(*)::int n from employees where tenant_id = $1', [tA]))[0].n;
  return ok(res.every((x) => /^200\/0 200$/.test(x)) && still > 5, `${res.join(' | ')}; employees table intact (${still})`, 'Denied');
}, 'Critical');
await T('SEC-INJ-02', 'Employees', 'HR', 'Stored XSS payload in a name is returned as plain text (JSON) and blocked by CSP', 'Stored verbatim, served as application/json; CSP default-src none', async (s) => {
  s('HR creates an employee named <img src=x onerror=alert(1)>; read it back');
  const name = '<img src=x onerror=alert(1)> Xss';
  const r = await raw(U.hr, 'POST', '/employees', { fullName: name, email: `xss@${ws}.test`, departmentId: opsD.id, levelId: L.ops[1].id, designation: '<script>alert(2)</script>', joiningDate: '2025-01-01', sendInvite: false, password: pw });
  const g = r.data?.id ? await raw(U.hr, 'GET', `/employees/${r.data.id}`) : r;
  const ct = g.headers.get('content-type');
  const csp = g.headers.get('content-security-policy');
  return ok((r.status === 201 || r.status === 400) && /json/.test(ct) && /default-src 'none'/.test(csp ?? ''), `create ${r.status}${r.status === 400 ? ` (rejected: ${r.data?.message})` : ''}; content-type ${ct}; CSP ${csp}`, 'Denied');
}, 'High');
await T('SEC-INJ-03', 'Performance', 'Employee', 'javascript: links are refused (KPI evidence link)', '400', async (s) => {
  s('POST /kpi/submissions evidenceUrl=javascript:alert(1)');
  const r = await raw(U.e1, 'POST', '/kpi/submissions', docForm({ period: '2026-10', metric: 'Calls', achievedValue: 1, evidenceUrl: 'javascript:alert(document.cookie)' }));
  return ok(r.status === 400, `${r.status}`, 'Denied');
}, 'High');
await T('SEC-INJ-04', 'Directory', 'HR', 'CSV/Excel formula injection in exports is neutralised', 'Cells starting with = + - @ are prefixed so Excel does not run them', async (s) => {
  s('HR creates an employee named =HYPERLINK("http://evil.example","x"); Esa exports the directory');
  await raw(U.hr, 'POST', '/employees', { fullName: '=HYPERLINK("http://evil.example","x")', email: `csv@${ws}.test`, departmentId: opsD.id, levelId: L.ops[1].id, designation: 'Staff', joiningDate: '2025-01-01', sendInvite: false, password: pw });
  const r = await raw(U.e1, 'GET', '/directory/export');
  const line = String(r.text).split('\n').find((l) => l.includes('HYPERLINK'));
  return ok(r.status === 200 && line && line.includes(`"'=HYPERLINK`), `${r.status}; cell: ${line?.slice(0, 80)}`, 'Denied');
}, 'Medium');
await T('SEC-CSRF-01', 'API', 'Employee', 'State-changing requests without the CSRF token are refused', '403 CSRF', async (s) => {
  s('PATCH /me/profile with the session cookie but no x-csrf-token; and with a wrong token');
  const a = await raw(U.e1, 'PATCH', '/me/profile', { contactNo: '+923001234567' }, { noCsrf: true });
  const b = await raw(U.e1, 'PATCH', '/me/profile', { contactNo: '+923001234567' }, { noCsrf: true, headers: { 'x-csrf-token': 'forged-token-123' } });
  return ok(a.status === 403 && a.data?.code === 'CSRF' && b.status === 403, `${a.status} ${a.data?.code}; wrong token ${b.status}`, 'Denied');
}, 'High');
await T('SEC-CSRF-02', 'API', 'Signed out', 'Cross-site origins are not allowed by CORS', 'No Access-Control-Allow-Origin for an unknown origin', async (s) => {
  s('OPTIONS /auth/me with Origin: https://evil.example');
  const r = await fetch(`${BASE}/auth/me`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
  const acao = r.headers.get('access-control-allow-origin');
  return ok(!acao || (acao !== '*' && acao !== 'https://evil.example'), `allow-origin: ${acao ?? '(none)'}; credentials: ${r.headers.get('access-control-allow-credentials')}`, 'Denied');
}, 'High');
await T('SEC-FILE-01', 'Uploads', 'Employee', 'An HTML/script file disguised as an image is refused', '400 unsupported file type', async (s) => {
  s('PUT /me/avatar with an .png name, image/png type and HTML content; then an SVG with a script');
  const html = await raw(U.e1, 'PUT', '/me/avatar', docForm({}, { bytes: Buffer.from('<html><script>alert(1)</script></html>'), type: 'image/png', name: 'photo.png' }));
  const svg = await raw(U.e1, 'PUT', '/me/avatar', docForm({}, { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), type: 'image/svg+xml', name: 'a.svg' }));
  return ok(html.status === 400 && svg.status === 400, `fake png ${html.status}; svg ${svg.status}`, 'Denied');
}, 'High');
await T('SEC-FILE-02', 'Uploads', 'Employee', 'Path-traversal file names cannot escape storage', 'Stored under a generated id; name sanitised', async (s) => {
  s('Upload a PDF named ../../../../etc/passwd.pdf as a supporting document');
  const r = await raw(U.e1, 'POST', '/me/documents', docForm({ category: 'OTHER_ONBOARDING' }, { bytes: PDF, type: 'application/pdf', name: '../../../../etc/passwd.pdf' }));
  const [f] = r.data?.fileId ? await q('select * from files where id = $1', [r.data.fileId]) : [];
  const stored = f ? JSON.stringify(f) : '';
  return ok(r.status === 201 && f && /^[0-9a-f-]{36}\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.\w+$/.test(f.storage_key) && !/[\\/]|\.\./.test(f.original_name ?? ''), `${r.status}; storage key ${f?.storage_key}; name ${f?.original_name ?? f?.name}`, 'Denied');
}, 'High');
await T('SEC-FILE-03', 'Uploads', 'Employee', 'Oversized uploads are refused', '400/413', async (s) => {
  s('Upload an 11 MB PDF (limit 10 MB)');
  const big = Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024, 0x20)]);
  const r = await raw(U.e1, 'POST', '/me/documents', docForm({ category: 'OTHER_ONBOARDING' }, { bytes: big, type: 'application/pdf', name: 'big.pdf' }));
  return ok([400, 413].includes(r.status), `${r.status}`, 'Denied');
}, 'Medium');
await T('SEC-FILE-04', 'Downloads', 'Employee', 'Files are downloaded as attachments with nosniff', 'Content-Disposition attachment + X-Content-Type-Options nosniff', async (s) => {
  s('Erum downloads her own CNIC document');
  const r = await raw(U.e2, 'GET', `/documents/${docE2.data?.id}/file`);
  return ok(r.status === 200 && /attachment/.test(r.headers.get('content-disposition') ?? '') && r.headers.get('x-content-type-options') === 'nosniff', `${r.status}; ${r.headers.get('content-disposition')}; nosniff=${r.headers.get('x-content-type-options')}`, 'Allowed');
}, 'Medium');
await T('SEC-ERR-01', 'API', 'Employee', 'Errors do not leak stack traces, SQL or server paths', 'Short messages only', async (s) => {
  s('Send malformed JSON, a bad UUID, an unknown route');
  const a = await raw(U.e1, 'PATCH', '/me/profile', '{"contactNo": ');
  const b = await raw(U.e1, 'GET', '/employees/not-a-uuid');
  const c = await raw(U.e1, 'GET', '/definitely/not/here');
  const all = [a, b, c].map((r) => r.text).join(' ');
  const leak = /at \w+ \(|node_modules|[A-Z]:\\|\/home\/|select |postgres|stack/i.test(all);
  return ok(!leak && [a, b, c].every((r) => r.status >= 400 && r.status < 500), `${a.status}, ${b.status}, ${c.status}; ${all.slice(0, 220)}`, 'Denied');
}, 'Medium');
await T('SEC-HDR-01', 'Infrastructure', 'Signed out', 'API security headers', 'CSP, frame-ancestors none, nosniff, no X-Powered-By, referrer policy', async (s) => {
  s('GET /auth/csrf and read headers');
  const r = await fetch(`${BASE}/auth/csrf`);
  const h = Object.fromEntries(['content-security-policy', 'x-content-type-options', 'x-frame-options', 'strict-transport-security', 'referrer-policy', 'x-powered-by'].map((k) => [k, r.headers.get(k)]));
  return ok(h['content-security-policy'] && h['x-content-type-options'] === 'nosniff' && !h['x-powered-by'], JSON.stringify(h), 'n/a');
}, 'Medium');

/* ======================= 7. Audit logs ======================= */
await T('SEC-AUD-01', 'Audit', 'Company Admin', 'Failed logins, lockouts, role changes, payroll approval and terminations are in the audit trail', 'Each action logged with actor, entity and time', async (s) => {
  s('Query audit_logs for the test company');
  const rows = await q('select action, actor_user_id, actor_label, entity_id, created_at from audit_logs where tenant_id = $1', [tA]);
  const has = (a) => rows.some((r) => r.action === a || r.action.startsWith(a));
  const need = ['auth.login_failed', 'auth.login_locked', 'auth.logout', 'auth.password_reset', 'employee.created', 'employee.terminated', 'payroll', 'access.'];
  const missing = need.filter((a) => !has(a));
  const sample = rows.find((r) => r.action.startsWith('payroll'));
  return ok(!missing.length && sample?.actor_user_id && sample?.created_at, `${rows.length} entries; missing: ${missing.join(',') || 'none'}; example: ${sample?.action} by ${sample?.actor_label ?? sample?.actor_user_id} at ${sample?.created_at?.toISOString?.()}`);
}, 'High');
await T('SEC-AUD-02', 'Audit', 'App database role', 'The application cannot edit or delete audit entries', 'UPDATE/DELETE on audit_logs refused for the app role', async (s) => {
  s('As the app DB role: UPDATE and DELETE an audit row');
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  const out = [];
  for (const sql of ['update audit_logs set action = $2 where tenant_id = $1', 'delete from audit_logs where tenant_id = $1']) {
    await app.query('begin');
    await app.query("select set_config('app.tenant_id', $1, true)", [tA]);
    try { await app.query(sql, sql.includes('$2') ? [tA, 'tampered'] : [tA]); out.push('ALLOWED'); } catch (e) { out.push(e.code === '42501' ? 'denied' : e.message); }
    await app.query('rollback');
  }
  await app.end();
  return ok(out.every((x) => x === 'denied'), `update: ${out[0]}; delete: ${out[1]}`, 'Denied');
}, 'High');
await T('SEC-AUD-03', 'Audit', 'Employee/Team Lead', 'Only authorised roles can read the audit trail; no API can change it', 'Employee/TL 403; no write routes exist', async (s) => {
  s('GET /access/audit as Esa and Tahir; try DELETE/PATCH on /access/audit');
  const a = await raw(U.e1, 'GET', '/access/audit');
  const b = await raw(U.tl1, 'GET', '/access/audit');
  const c = await raw(A, 'DELETE', '/access/audit');
  const d = await raw(A, 'PATCH', '/access/audit', {});
  return ok(a.status === 403 && b.status === 403 && c.status === 404 && d.status === 404, `${a.status}, ${b.status}; delete ${c.status}; patch ${d.status}`, 'Denied');
}, 'High');

/* ======================= 8. Platform admin boundary ======================= */
await T('SEC-PLAT-01', 'Platform', 'Company Admin', 'Company Admin cannot use platform-owner endpoints', '401/403', async (s) => {
  s('GET /platform/companies and PATCH a plan as company A admin');
  const a = await raw(A, 'GET', '/platform/companies');
  const b = await raw(A, 'PATCH', `/platform/companies/${tB}`, { planId: full.id });
  return ok(deny(a) && deny(b), `${a.status}, ${b.status}`, 'Denied');
}, 'Critical');
await T('SEC-PLAT-02', 'Platform', 'Platform Admin', 'The platform session cannot read company HR data directly', 'Company endpoints refuse the platform cookie', async (s) => {
  s('Platform owner calls GET /employees and /payroll/runs');
  const a = await raw(platform, 'GET', '/employees');
  const b = await raw(platform, 'GET', `/employees/${P.e1.id}`);
  return ok(a.status === 401 && b.status === 401, `${a.status}, ${b.status}`, 'Denied');
}, 'High');

writeFileSync(OUT, JSON.stringify({ ws, wsB, tA, tB, cases }, null, 1));
const c = (st) => cases.filter((x) => x.status === st).length;
console.log(`\n${cases.length} cases: ${c('Passed')} passed, ${c('Failed')} failed, ${c('Blocked')} blocked`);
await db.end();
