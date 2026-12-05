# Audit test suites

Run against a local API and a **test database only** (never production). Each suite creates its own test companies.

```
# 1. list every API route and its guards
node scripts/audit/scan-routes.mjs apps/api/src routes.json
# 2. role × endpoint authorization matrix (made-up ids, empty bodies: changes nothing real)
API_URL=http://localhost:4000/api/v1 node --env-file=.env scripts/audit/matrix.mjs scripts/smoke.mjs routes.json packages/shared/dist/index.js matrix-out.json
# 3. security & cross-role workflows (needs a mail catcher writing JSON files to <mail dir>)
API_URL=... node --env-file=.env scripts/audit/security.mjs scripts/smoke.mjs node_modules/pg <mail dir> sec-out.json
# 4. shift assignment scenarios
API_URL=... node --env-file=.env scripts/audit/shift-e2e.mjs scripts/smoke.mjs node_modules/pg
```

Login is limited to 30 attempts per minute per address; the suites wait where needed. Results: `docs/audit/HRMS-audit-report.md`.

```
# 5. sign-out after midnight (evening/night shifts)
API_URL=... node --env-file=.env scripts/audit/overnight-e2e.mjs scripts/smoke.mjs node_modules/pg
# 6. late attendance: warnings, emails, deductions, payroll, roles (needs the mail catcher directory)
API_URL=... node --env-file=.env scripts/audit/late-e2e.mjs scripts/smoke.mjs node_modules/pg <mail dir> late-out.json
```
