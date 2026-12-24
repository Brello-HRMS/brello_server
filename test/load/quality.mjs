#!/usr/bin/env node
/**
 * Product quality check, one real user per role (no load).
 *
 *   node test/load/auth.mjs tokens && node test/load/quality.mjs
 *
 * 1. Every page:  each role opens every GET page of the API it is allowed to.
 *                 Records speed, size, errors and response shape.
 * 2. Robustness:  sends broken input on purpose and checks the server answers
 *                 with a clear 4xx (never a 5xx, never a leaked stack trace):
 *                 no / bad sign-in, malformed and unknown ids, unknown fields.
 *                 These calls cannot change data: writes are only sent where
 *                 the body is a validated DTO and contains a field the server
 *                 must reject before the handler runs; deletes only target
 *                 random ids that do not exist.
 *
 * Writes a Markdown report to test/load/results/quality-<time>.md
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadRoutes } from './routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = JSON.parse(fs.readFileSync(path.join(HERE, '.secrets/tokens.json'), 'utf8'));
const BASE = T.base;
const ROLES = Object.keys(T.roles);

const SLOW_MS = 800; // one user, no load: slower than this feels sluggish
const OK_MS = 300;
const HEAVY_BYTES = 300_000;

// GETs that start flows elsewhere or stream files: not pages.
const SKIP_GET = /callback|webhook|oauth|auth-url|download|export|pdf|preview|vapid|platform|\/plans$|industry-types/;
// Sign-in routes are rate limited and covered separately.
const SKIP_ANY = /^\/auth\/|inbound-email|webhook|callback/;

const LEAK =
  /QueryFailedError|EntityNotFound|TypeORM|duplicate key|violates|relation "|column "|syntax error at|\bSELECT\b.+\bFROM\b|at [\w.<>]+ \(.*:\d+:\d+\)|node_modules|ECONNREFUSED|Cannot read propert/i;

const routes = loadRoutes();
const results = { pages: [], probes: [] };

async function req(method, url, { token, body, raw } = {}) {
  const t0 = performance.now();
  let res, text;
  try {
    res = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(raw ?? {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    text = await res.text();
  } catch (e) {
    return { status: 0, ms: performance.now() - t0, bytes: 0, json: null, text: String(e) };
  }
  const ms = performance.now() - t0;
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, ms, bytes: text.length, json, text };
}

const uuid = () => crypto.randomUUID();
const fill = (p, v) => p.replace(/:\w+/g, v);

// ── 1. Every page, every role ───────────────────────────────────────────
async function pages() {
  const gets = routes.filter(
    (r) => r.method === 'GET' && !r.params && !SKIP_GET.test(r.path) && !SKIP_ANY.test(r.path),
  );
  for (const role of ROLES) {
    const apps = T.roles[role].apps;
    process.stdout.write(`  ${role}: `);
    let n = 0;
    for (const r of gets) {
      let best = null;
      for (const [app, token] of Object.entries(apps)) {
        const res = await req('GET', r.path, { token });
        if (!best || (best.status === 403 && res.status !== 403)) best = { ...res, app };
        if (res.status !== 403) break;
      }
      if (best.status === 403) continue; // not this role's page
      n++;
      const data = best.json && 'data' in best.json ? best.json.data : best.json;
      const items = Array.isArray(data)
        ? data.length
        : Array.isArray(data?.items)
          ? data.items.length
          : null;
      results.pages.push({
        role,
        app: best.app,
        path: r.path,
        file: r.file,
        status: best.status,
        ms: Math.round(best.ms),
        bytes: best.bytes,
        items,
        envelope: !!best.json && 'success' in best.json,
        leak: best.status >= 400 && LEAK.test(best.text),
        message: best.status >= 400 ? (best.json?.message ?? best.text.slice(0, 160)) : '',
      });
    }
    console.log(`${n} pages`);
  }
}

// ── 2. Robustness: broken input must get a clear 4xx ─────────────────────
async function probes() {
  // Use the role that can open the most pages: it reaches the most handlers.
  const reach = {};
  for (const p of results.pages) reach[p.role] = (reach[p.role] ?? 0) + 1;
  const strongest = Object.entries(reach).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ROLES[0];
  const tokens = Object.values(T.roles[strongest].apps);
  const token = tokens[0];

  const record = (kind, r, url, res, expect) => {
    const ok = expect(res.status) && !(res.status >= 400 && LEAK.test(res.text));
    results.probes.push({
      kind,
      method: r.method,
      path: url,
      route: r.path,
      file: r.file,
      status: res.status,
      ok,
      leak: LEAK.test(res.text),
      message: res.json?.message ?? res.text.slice(0, 160),
    });
  };

  const guarded = routes.filter((r) => !r.isPublic && !SKIP_ANY.test(r.path));

  // a) No sign-in, and a forged token: must be 401 everywhere.
  const sample = guarded.filter((r) => r.method === 'GET' && !r.params);
  for (const r of sample) {
    record('no sign-in', r, r.path, await req('GET', r.path), (s) => s === 401);
    record(
      'forged token',
      r,
      r.path,
      await req('GET', r.path, { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad' }),
      (s) => s === 401,
    );
  }

  // b) Ids that are malformed or do not exist: 400 / 404, never 5xx or a fake 200.
  for (const r of guarded.filter((x) => x.method === 'GET' && x.params)) {
    const bad = fill(r.path, 'not-a-real-id');
    record('malformed id', r, bad, await req('GET', bad, { token }), (s) => s >= 400 && s < 500);
    const missing = fill(r.path, uuid());
    const res = await req('GET', missing, { token });
    const emptyOk =
      res.status === 200 && (res.json?.data === null || res.json?.data === undefined);
    record('unknown id', r, missing, res, (s) => s >= 400 && s < 500);
    if (emptyOk) results.probes.at(-1).note = 'answers 200 with no data instead of 404';
  }
  for (const r of guarded.filter((x) => x.method === 'DELETE' && x.params)) {
    const missing = fill(r.path, uuid());
    record('delete unknown id', r, missing, await req('DELETE', missing, { token }), (s) => s >= 400 && s < 500);
  }

  // c) Unknown field in a validated body: must be rejected with 400.
  for (const r of guarded.filter(
    (x) => ['POST', 'PATCH', 'PUT'].includes(x.method) && x.validatedBody,
  )) {
    const url = fill(r.path, uuid());
    const res = await req(r.method, url, { token, body: { __quality_probe__: 1 } });
    record('unknown field', r, url, res, (s) => s >= 400 && s < 500);
  }
  return strongest;
}

// ── Report ───────────────────────────────────────────────────────────────
function pct(a, b) {
  return b ? `${Math.round((a / b) * 100)}%` : '-';
}
function table(rows, cols) {
  if (!rows.length) return '_None._\n';
  const head = `| ${cols.map((c) => c[0]).join(' | ')} |\n|${cols.map(() => '---').join('|')}|\n`;
  return (
    head +
    rows
      .map((r) => `| ${cols.map((c) => String(c[1](r) ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`)
      .join('\n') +
    '\n'
  );
}

function report(strongest) {
  const P = results.pages;
  const Q = results.probes;
  const errors5 = P.filter((p) => p.status >= 500 || p.status === 0); // 0 = no answer
  const errors4 = P.filter((p) => p.status >= 400 && p.status < 500);
  const slow = P.filter((p) => p.ms >= SLOW_MS).sort((a, b) => b.ms - a.ms);
  const heavy = P.filter((p) => p.bytes >= HEAVY_BYTES).sort((a, b) => b.bytes - a.bytes);
  const noEnvelope = P.filter((p) => p.status < 400 && !p.envelope);
  const fast = P.filter((p) => p.status < 400 && p.ms < OK_MS);
  const failed = Q.filter((q) => !q.ok);
  const by = (arr, key) =>
    Object.entries(
      arr.reduce((m, x) => ((m[x[key]] = (m[x[key]] ?? 0) + 1), m), {}),
    ).sort((a, b) => b[1] - a[1]);

  const perRole = ROLES.map((role) => {
    const rp = P.filter((p) => p.role === role);
    const ms = rp.map((p) => p.ms).sort((a, b) => a - b);
    return {
      role,
      pages: rp.length,
      errors: rp.filter((p) => p.status >= 400).length,
      median: ms[Math.floor(ms.length / 2)] ?? '-',
      p95: ms[Math.floor(ms.length * 0.95)] ?? '-',
      slow: rp.filter((p) => p.ms >= SLOW_MS).length,
    };
  });

  const md = `# Brello quality check

Server: ${BASE}
Run: ${new Date().toISOString()}
Roles: ${ROLES.join(', ')}
API size: ${routes.length} routes in ${new Set(routes.map((r) => r.file)).size} controllers

## Summary

| Measure | Result |
|---|---|
| Pages opened (all roles) | ${P.length} |
| Pages that failed (5xx or no answer) | ${errors5.length} |
| Pages a role may open that answered 4xx | ${errors4.length} |
| Pages under ${OK_MS} ms (one user) | ${pct(fast.length, P.length)} |
| Pages slower than ${SLOW_MS} ms (one user) | ${slow.length} |
| Responses over ${Math.round(HEAVY_BYTES / 1000)} KB | ${heavy.length} |
| Responses without the standard { success, data } shape | ${noEnvelope.length} |
| Broken-input checks | ${Q.length - failed.length} of ${Q.length} handled cleanly (${pct(Q.length - failed.length, Q.length)}) |
| Errors that leak internals (SQL, stack traces) | ${P.filter((p) => p.leak).length + Q.filter((q) => q.leak).length} |

Broken-input checks were run as **${strongest}** (the role that reaches the most pages).

## Per role (one user, no load)

${table(perRole, [
  ['Role', (r) => r.role],
  ['Pages', (r) => r.pages],
  ['Errors', (r) => r.errors],
  ['Median', (r) => `${r.median} ms`],
  ['p95', (r) => `${r.p95} ms`],
  [`Slower than ${SLOW_MS} ms`, (r) => r.slow],
])}
## Server errors (5xx) on pages

${table(errors5, [
  ['Role', (p) => p.role],
  ['Page', (p) => p.path],
  ['Status', (p) => p.status],
  ['Message', (p) => p.message],
  ['Code', (p) => p.file],
])}
## Pages that answered 4xx for a role that may open them

${table(errors4, [
  ['Role', (p) => p.role],
  ['Page', (p) => p.path],
  ['Status', (p) => p.status],
  ['Message', (p) => p.message],
])}
## Slow pages (one user)

${table(slow.slice(0, 40), [
  ['Page', (p) => p.path],
  ['Role', (p) => p.role],
  ['Time', (p) => `${p.ms} ms`],
  ['Size', (p) => `${Math.round(p.bytes / 1000)} KB`],
  ['Rows', (p) => p.items ?? ''],
])}
## Heavy responses

${table(heavy.slice(0, 20), [
  ['Page', (p) => p.path],
  ['Role', (p) => p.role],
  ['Size', (p) => `${Math.round(p.bytes / 1000)} KB`],
  ['Rows', (p) => p.items ?? ''],
])}
## Responses without the standard shape

${table(noEnvelope, [
  ['Page', (p) => p.path],
  ['Role', (p) => p.role],
])}
## Broken input not handled cleanly

By kind: ${by(failed, 'kind').map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}

${table(failed.slice(0, 120), [
  ['Check', (q) => q.kind],
  ['Request', (q) => `${q.method} ${q.path}`],
  ['Status', (q) => q.status],
  ['Answer', (q) => (q.leak ? '⚠ leaks internals: ' : '') + (q.note ?? q.message)],
  ['Code', (q) => q.file],
])}
${failed.length > 120 ? `_…and ${failed.length - 120} more in the JSON file._\n` : ''}`;

  const dir = path.join(HERE, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(dir, `quality-${stamp}.md`), md);
  fs.writeFileSync(path.join(dir, `quality-${stamp}.json`), JSON.stringify(results, null, 2));
  return path.join(dir, `quality-${stamp}.md`);
}

console.log(`Quality check on ${BASE}`);
console.log('1/2 Opening every page as each role…');
await pages();
console.log('2/2 Sending broken input…');
const strongest = await probes();
const file = report(strongest);
const failed = results.probes.filter((p) => !p.ok).length;
console.log(
  `Done. ${results.pages.length} pages, ${results.pages.filter((p) => p.status >= 500).length} server errors, ` +
    `${failed} of ${results.probes.length} broken-input checks not handled cleanly.`,
);
console.log(`Report: ${file}`);
