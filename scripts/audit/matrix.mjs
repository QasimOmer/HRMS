// Role × endpoint authorization matrix on a dedicated test company.
// Every company route is called as each role (and signed out) with made-up ids and an empty body, so nothing real is
// touched: an allowed role gets past the permission check (then 400/404), a denied role must get 403 FORBIDDEN.
// Usage: API_URL=... node --env-file=test.env matrix.mjs <smoke.mjs> <routes.json> <shared dist index> <out.json>
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { Client, createCompany, expect, platformClient, testPassword } = await import(pathToFileURL(process.argv[2]).href);
const routes = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const shared = await import(pathToFileURL(process.argv[4]).href);
const OUT = process.argv[5];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = process.env.API_URL;

async function login(ws, email, password) {
  const c = new Client();
  await c.get('/auth/csrf');
  const r = await c.post('/auth/login', { workspace: ws, email, password });
  expect(r.status === 200, `login ${email}`, r);
  return c;
}
const call = async (c, method, path, body) => {
  const headers = { cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (method !== 'GET') { headers['x-csrf-token'] = c.jar.get('hrms_csrf') ?? ''; headers['content-type'] = 'application/json'; }
  const res = await fetch(BASE + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  let code = null;
  try { code = (await res.json())?.code ?? null; } catch { /* pdf, csv… */ }
  return { status: res.status, code };
};

const pw = testPassword();
const ws = `audit-${randomBytes(3).toString('hex')}`;
const platform = await platformClient();
const admin = await createCompany(platform, { companyName: 'Audit Matrix Co', workspace: ws, adminName: 'Ayaan Admin', email: `ayaan@${ws}.test`, password: pw });
const companies = (await platform.get('/platform/companies')).data;
const tenantId = companies.find((c) => c.slug === ws).id;
const plans = (await platform.get('/platform/plans')).data;
const fullPlan = plans.find((p) => shared.MODULES.every((m) => p.modules.includes(m))) ?? plans.sort((a, b) => b.modules.length - a.modules.length)[0];
await platform.patch(`/platform/companies/${tenantId}`, { planId: fullPlan.id });
const depts = (await admin.get('/departments')).data;
const sales = depts.find((d) => d.code === 'SALES');
const ops = depts.find((d) => d.code !== 'SALES') ;
const lvl = async (d) => (await admin.get(`/levels?departmentId=${d.id}`)).data;
const sl = await lvl(sales);
const ol = await lvl(ops);
const mk = async (name, local, dept, levels, roles) => {
  const r = await admin.post('/employees', { fullName: name, email: `${local}@${ws}.test`, departmentId: dept.id, levelId: levels[1].id, designation: 'Staff', joiningDate: '2025-01-01', roles, sendInvite: false, password: pw, mustChangePassword: false });
  expect(r.status === 201, `create ${name} (${roles.join(',')})`, r);
  return r.data;
};
const people = {
  HR: await mk('Hamza HR', 'hamza', ops, ol, ['HR']),
  OPERATIONS: await mk('Omer Ops', 'omer', ops, ol, ['OPERATIONS']),
  TEAM_LEAD: await mk('Talha Lead', 'talha', ops, ol, ['TEAM_LEAD']),
  EMPLOYEE: await mk('Eman Employee', 'eman', ops, ol, ['EMPLOYEE']),
  SALES_EMPLOYEE: await mk('Saad Sales', 'saad', sales, sl, ['EMPLOYEE']),
};
const team = await admin.post('/teams', { name: 'Audit Team', departmentId: ops.id, leadEmployeeId: people.TEAM_LEAD.id });
await admin.post(`/teams/${team.data.id}/members`, { employeeId: people.EMPLOYEE.id });

// Effective permissions per role, as the company stores them (must equal the defaults for a new company).
const roleRows = (await admin.get('/access/roles')).data;
const permsOf = {};
for (const role of shared.ROLES) {
  const row = roleRows.roles.find((r) => r.role === role);
  permsOf[role] = new Set(role === 'SUPER_ADMIN' ? shared.ALL_PERMISSIONS.filter((p) => shared.permissionAllowed(p, fullPlan.modules)) : row?.permissions ?? []);
}
const defaultsMatch = shared.ROLES.every((r) => [...permsOf[r]].sort().join() === [...shared.DEFAULT_ROLE_PERMISSIONS[r]].filter((p) => shared.permissionAllowed(p, fullPlan.modules)).sort().join());
console.log(defaultsMatch ? '✓ a new company starts with the default role permissions' : `! stored role permissions differ from defaults: ${JSON.stringify(roleRows).slice(0, 400)}`);
permsOf.SALES_EMPLOYEE = permsOf.EMPLOYEE;

const clients = {
  SIGNED_OUT: await (async () => { const c = new Client(); await c.get('/auth/csrf'); return c; })(),
  COMPANY_ADMIN: admin,
  HR: await login(ws, `hamza@${ws}.test`, pw),
  OPERATIONS: await login(ws, `omer@${ws}.test`, pw),
  TEAM_LEAD: await login(ws, `talha@${ws}.test`, pw),
  EMPLOYEE: await login(ws, `eman@${ws}.test`, pw),
  SALES_EMPLOYEE: await login(ws, `saad@${ws}.test`, pw),
};
const roleKey = { COMPANY_ADMIN: 'SUPER_ADMIN', HR: 'HR', OPERATIONS: 'OPERATIONS', TEAM_LEAD: 'TEAM_LEAD', EMPLOYEE: 'EMPLOYEE', SALES_EMPLOYEE: 'SALES_EMPLOYEE' };
const fill = (p) => p
  .replace(':role', 'EMPLOYEE').replace(':kind', 'education').replace(':index', '0').replace(':category', 'PAYROLL').replace(':slug', 'no-such-workspace').replace(':key', 'nokey')
  .replace(/:[A-Za-z]+/g, () => randomUUID());

const skip = (r) => r.public || r.path.startsWith('/auth') || r.path.startsWith('/platform') || r.path.startsWith('/public');
const results = [];
const tested = routes.filter((r) => !skip(r));
console.log(`testing ${tested.length} company routes × ${Object.keys(clients).length} callers`);
for (const r of tested) {
  for (const [who, c] of Object.entries(clients)) {
    await sleep(215); // stay under 300 requests/min
    const res = await call(c, r.method, fill(r.path), {});
    let expected, verdict;
    if (who === 'SIGNED_OUT') {
      expected = 'DENY';
      verdict = res.status === 401 ? 'PASS' : 'FAIL';
    } else if (r.perms.length) {
      const has = r.perms.some((p) => permsOf[roleKey[who]].has(p));
      expected = has ? 'ALLOW' : 'DENY';
      const forbidden = res.status === 403 && res.code === 'FORBIDDEN';
      verdict = has ? (forbidden || res.status === 401 ? 'FAIL' : 'PASS') : forbidden ? 'PASS' : res.status === 403 ? 'PASS' : 'FAIL';
    } else {
      expected = 'IN_HANDLER'; // any signed-in user reaches the handler; it checks scope/ownership itself
      verdict = res.status === 401 ? 'FAIL' : 'INFO';
    }
    results.push({ method: r.method, path: r.path, perms: r.perms, module: r.module, who, status: res.status, code: res.code, expected, verdict, file: r.file, line: r.line });
  }
}
writeFileSync(OUT, JSON.stringify({ ws, tenantId, plan: fullPlan.modules, defaultsMatch, permsOf: Object.fromEntries(Object.entries(permsOf).map(([k, v]) => [k, [...v]])), results }, null, 1));
const fails = results.filter((x) => x.verdict === 'FAIL');
console.log(`checks ${results.length}; pass ${results.filter((x) => x.verdict === 'PASS').length}; fail ${fails.length}; in-handler ${results.filter((x) => x.verdict === 'INFO').length}`);
for (const f of fails.slice(0, 60)) console.log('✗', f.who, f.method, f.path, f.status, f.code, 'expected', f.expected);
