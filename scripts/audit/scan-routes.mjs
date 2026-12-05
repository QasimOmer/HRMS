// Extracts every API route with its guards from the NestJS controllers. Usage: node scan-routes.mjs <apps/api/src> <out.json>
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.argv[2];
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.controller.ts')) files.push(p); } };
walk(root);

// Permission constant name -> value, from the shared catalogue.
const permSrc = readFileSync(join(root, '../../../packages/shared/src/permissions.ts'), 'utf8');
const PERM = Object.fromEntries([...permSrc.matchAll(/^\s+([A-Z_]+): '([a-z_.]+)',/gm)].map((m) => [m[1], m[2]]));
const perms = (s) => [...s.matchAll(/P\.([A-Z_]+)/g)].map((m) => PERM[m[1]] ?? `?${m[1]}`);

const routes = [];
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');
  let cls = null;
  let pending = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const ctrl = l.match(/^@Controller\((?:'([^']*)')?\)/);
    if (ctrl) { cls = { prefix: ctrl[1] ?? '', module: null, perms: [], pub: false }; continue; }
    if (/^export class/.test(l)) {
      for (const d of pending) {
        const m = d.match(/@RequireModule\('([A-Z_]+)'\)/); if (m && cls) cls.module = m[1];
        if (/@RequireAny\(/.test(d) && cls) cls.perms = perms(d);
        if (/@Public\(\)/.test(d) && cls) cls.pub = true;
      }
      pending = [];
      continue;
    }
    if (l.startsWith('@')) {
      // collect multi-line decorator
      let d = l; let depth = (l.match(/\(/g) ?? []).length - (l.match(/\)/g) ?? []).length;
      while (depth > 0 && i + 1 < lines.length) { i++; d += ' ' + lines[i].trim(); depth += (lines[i].match(/\(/g) ?? []).length - (lines[i].match(/\)/g) ?? []).length; }
      pending.push(d);
      continue;
    }
    if (l === '' || l.startsWith('//') || l.startsWith('/*') || l.startsWith('*')) continue;
    // handler line
    const route = pending.find((d) => /^@(Get|Post|Put|Patch|Delete)\(/.test(d));
    if (route && cls) {
      const [, method, path = ''] = route.match(/^@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?/);
      const mod = pending.map((d) => d.match(/@RequireModule\('([A-Z_]+)'\)/)?.[1]).find(Boolean) ?? cls.module;
      const anyD = pending.find((d) => d.startsWith('@RequireAny('));
      const handler = l.match(/(?:async\s+)?([A-Za-z0-9_]+)\s*\(/)?.[1] ?? '?';
      // body of the handler (up to next decorator at class level) to spot in-code permission checks
      let j = i, body = '';
      while (j < lines.length && !(j > i && /^  @/.test(lines[j]))) { body += lines[j] + '\n'; j++; }
      const inCode = [...new Set([...body.matchAll(/(?:permissions\.has|can|assertCan\w*|visibleEmployeeIds|hasAny)\(([^)]*)\)/g)].flatMap((m) => perms(m[1])))];
      routes.push({
        method: method.toUpperCase(),
        path: '/' + [cls.prefix, path].filter(Boolean).join('/'),
        perms: anyD ? perms(anyD) : cls.perms,
        module: mod ?? null,
        public: pending.some((d) => d.startsWith('@Public(')) || cls.pub,
        audit: pending.find((d) => d.startsWith('@Audit('))?.match(/@Audit\('([^']+)'/)?.[1] ?? null,
        inCode,
        handler,
        file: relative(join(root, '..'), file).replaceAll('\\', '/'),
        line: i + 1,
      });
    }
    pending = [];
  }
}
writeFileSync(process.argv[3], JSON.stringify(routes, null, 1));
const s = (f) => routes.filter(f).length;
console.log(`routes ${routes.length}; public ${s((r) => r.public)}; permission-guarded ${s((r) => r.perms.length)}; module-gated ${s((r) => r.module)}; signed-in only ${s((r) => !r.public && !r.perms.length)}`);
