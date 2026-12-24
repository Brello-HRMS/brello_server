/**
 * Brello load test: virtual users act as different roles across every module.
 *
 *   node test/load/auth.mjs tokens && k6 run test/load/brello.k6.js
 *
 * Setup asks the server which pages each role may open (anything that does not
 * answer 2xx is left out for that role), so every role only does what it could
 * do in the app. Writes happen only inside throwaway Work projects that setup
 * creates and teardown deletes.
 *
 * Environment overrides:
 *   VUS=1000 RAMP=2m HOLD=2m DOWN=1m      load shape
 *   WRITE_RATIO=0.25                      share of sessions that also write
 *   ROLE_WEIGHTS="Employee=55,HR=10,..."  role mix (default below)
 *   LT_PROJECTS=4                         throwaway Work projects to write into
 */
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Trend, Counter, Rate } from 'k6/metrics';
import exec from 'k6/execution';

const T = JSON.parse(open('./.secrets/tokens.json'));
const BASE = T.base;
const ROLES = Object.keys(T.roles);

const VUS = Number(__ENV.VUS ?? 1000);
const WRITE_RATIO = Number(__ENV.WRITE_RATIO ?? 0.25);
const LT_PROJECTS = Number(__ENV.LT_PROJECTS ?? 4);

// ── What a user opens, grouped by module ──────────────────────────────────
const CATALOG = {
  core: [
    '/menu',
    '/menu/permissions',
    '/auth/apps',
    '/organization/setup-status',
    '/employees/me',
    '/employees/me/dashboard-stats',
    '/hierarchy/me',
  ],
  notifications: ['/notifications', '/notifications/unread-count'],
  search: ['/search?q=a', '/search/recent'],
  attendance: [
    '/attendance/me/today',
    '/attendance/me/week',
    '/attendance/me/history',
    '/attendance/me/team/today',
    '/attendance/me/correction-requests',
    '/attendance/rules',
    '/attendance/shifts',
    '/attendance/weekly-offs',
  ],
  leave: [
    '/leave-balances/me',
    '/leave-requests/me',
    '/leave-requests',
    '/leave-requests/pending-approval',
    '/leave-balances',
    '/leave-configs/current',
    '/employee/holidays',
    '/holidays/calendars',
  ],
  people: [
    '/employees',
    '/employees/stats',
    '/employees/birthdays',
    '/employees/new-hires',
    '/hierarchy/tree',
    '/departments',
    '/designations',
    '/users/list',
  ],
  announcements: ['/employee/announcements', '/announcements'],
  policies: ['/policies/grouped', '/policy-types'],
  letters: [
    '/letter-management/me',
    '/letter-management/issued-letters',
    '/letter-management/templates',
    '/letter-management/categories',
  ],
  offers: [
    '/offer-management/candidates',
    '/offer-management/offers',
    '/offer-management/analytics',
    '/offer-management/offers/approvals/pending',
  ],
  payroll: [
    '/payroll/me/payslips',
    '/payroll/me/salary',
    '/payroll/runs',
    '/payroll/employees',
    '/payroll/salary-templates',
    '/payroll/component-master',
    '/payroll/configurations',
  ],
  reimbursement: ['/reimbursements/me'],
  timesheet: [
    '/timesheet/dashboard',
    '/timesheet/projects',
    '/timesheet/calendar',
  ],
  projects: ['/projects', '/projects/my-projects', '/clients'],
  work: ['/work/projects', '/work/my-focus', '/work/client-projects'],
  feedback: ['/feedback-tickets'],
  access: ['/roles', '/user-role-maps', '/audit-logs', '/audit-logs/stats'],
  billing: ['/billing/overview', '/billing/invoices', '/billing/plans'],
};
const MODULES = Object.keys(CATALOG).concat(['work_board', 'work_write']);

// One latency trend per module so the summary shows which module is slow.
const modLatency = {};
const modCount = {};
for (const m of MODULES) {
  modLatency[m] = new Trend(`mod_${m}`, true);
  modCount[m] = new Counter(`modn_${m}`);
}
const modErrors = {};
for (const m of MODULES) modErrors[m] = new Counter(`moderr_${m}`);
const writes = new Counter('writes_ok');
const writeFail = new Rate('write_failed');
const forbidden = new Counter('unexpected_4xx');

// ── Role mix ─────────────────────────────────────────────────────────────
const DEFAULT_WEIGHTS = {
  employee: 55,
  manager: 10,
  pm: 10,
  hr: 10,
  accountant: 5,
  owner: 5,
};
function weights() {
  const custom = {};
  for (const part of (__ENV.ROLE_WEIGHTS ?? '').split(',')) {
    const [k, v] = part.split('=');
    if (k && v) custom[k.trim().toLowerCase()] = Number(v);
  }
  return ROLES.map((r) => {
    const key = r.toLowerCase();
    return custom[key] ?? DEFAULT_WEIGHTS[key] ?? 5;
  });
}
const W = weights();
const W_TOTAL = W.reduce((a, b) => a + b, 0);
/** VUs are assigned to roles by weight, spread evenly over the ramp. */
function roleForVu(vu) {
  // Low-discrepancy spread so the mix holds at every point of the ramp.
  let x = ((vu * 0.6180339887) % 1) * W_TOTAL;
  for (let i = 0; i < ROLES.length; i++) {
    if ((x -= W[i]) < 0) return ROLES[i];
  }
  return ROLES[ROLES.length - 1];
}

export const options = {
  setupTimeout: '5m',
  teardownTimeout: '2m',
  scenarios: {
    users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: __ENV.RAMP ?? '2m', target: VUS },
        { duration: __ENV.HOLD ?? '2m', target: VUS },
        { duration: __ENV.DOWN ?? '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    // Scoped to the users scenario: setup probes expect 403s for some roles.
    'http_req_failed{scenario:users}': ['rate<0.01'],
    'http_req_duration{scenario:users}': ['p(95)<1500'],
    write_failed: ['rate<0.02'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const auth = (token) => ({
  headers: {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  },
});
const body = (res) => {
  try {
    const j = res.json();
    return j && j.data !== undefined ? j.data : j;
  } catch {
    return null;
  }
};

// ── Setup: discover what each role may open, create throwaway projects ───
export function setup() {
  const access = {}; // role -> [{ module, path, token }]
  const workToken = {}; // role -> token that can read Work
  for (const role of ROLES) {
    access[role] = [];
    const apps = T.roles[role].apps;
    for (const [module, paths] of Object.entries(CATALOG)) {
      for (const p of paths) {
        for (const token of Object.values(apps)) {
          const res = http.get(`${BASE}${p}`, {
            ...auth(token),
            tags: { name: 'setup_probe' },
            responseCallback: http.expectedStatuses({ min: 200, max: 499 }),
          });
          if (res.status >= 200 && res.status < 300) {
            access[role].push({ module, path: p, token });
            if (p === '/work/projects') workToken[role] = token;
            break;
          }
        }
      }
    }
  }

  // A role that can create Work projects makes the throwaway projects.
  const projects = [];
  const creator = ROLES.find((r) => workToken[r]);
  if (creator) {
    const stamp = Date.now().toString(36).toUpperCase().slice(-5);
    for (let i = 0; i < LT_PROJECTS; i++) {
      const res = http.post(
        `${BASE}/work/projects`,
        JSON.stringify({
          name: `Load test ${stamp}-${i + 1}`,
          key_prefix: `LT${stamp}${i}`.slice(0, 10),
          description: 'Created by test/load/brello.k6.js. Safe to delete.',
        }),
        { ...auth(workToken[creator]), tags: { name: 'setup_project' } },
      );
      const p = body(res);
      if (res.status >= 300 || !p?.id) {
        console.warn(`Could not create a test project: ${res.status} ${res.body}`);
        break;
      }
      const board = body(
        http.get(`${BASE}/work/projects/${p.id}/board`, auth(workToken[creator])),
      );
      projects.push({
        id: p.id,
        statuses: (board?.statuses ?? []).map((s) => s.id),
      });
    }
  }

  // Which roles may write in those projects: try one task each.
  const writers = {};
  if (projects.length) {
    for (const role of ROLES) {
      const token = workToken[role];
      if (!token) continue;
      const res = http.post(
        `${BASE}/work/projects/${projects[0].id}/tasks`,
        JSON.stringify({ title: `Setup check (${role})` }),
        { ...auth(token), tags: { name: 'setup_probe' } },
      );
      if (res.status < 300) writers[role] = token;
    }
  }

  const report = ROLES.map((r) => {
    const mods = [...new Set(access[r].map((a) => a.module))];
    return `  ${r.padEnd(12)} ${String(access[r].length).padStart(3)} pages  ${
      writers[r] ? 'writes' : 'read-only'
    }  [${mods.join(', ')}]`;
  });
  console.log(`\nRole access found on ${BASE}:\n${report.join('\n')}\n`);
  console.log(`Throwaway Work projects: ${projects.length}`);
  return { access, workToken, writers, projects, creator };
}

// ── One VU = one person using the app ────────────────────────────────────
function hit(module, path, token) {
  const res = http.get(`${BASE}${path}`, {
    ...auth(token),
    tags: { name: path.split('?')[0], module },
  });
  modLatency[module].add(res.timings.duration);
  modCount[module].add(1);
  if (res.status >= 400 || res.status === 0) modErrors[module].add(1);
  if (res.status >= 400 && res.status < 500) forbidden.add(1, { path });
  check(res, { 'status 2xx': (r) => r.status >= 200 && r.status < 300 });
  return res;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const think = () => sleep(1 + Math.random() * 3);

export default function (data) {
  const role = roleForVu(exec.vu.idInTest);
  const pages = data.access[role];
  if (!pages || !pages.length) {
    sleep(5);
    return;
  }

  group(role, () => {
    // Land on the app: menu, notifications badge, own profile.
    for (const p of pages.filter((x) => x.module === 'core').slice(0, 3)) {
      hit(p.module, p.path, p.token);
    }
    think();

    // Browse 4–7 pages this role can open.
    const n = 4 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const p = pick(pages);
      hit(p.module, p.path, p.token);
      think();
    }

    // Open a Work board (heaviest read in Work).
    const wt = data.workToken[role];
    if (wt && data.projects.length) {
      const proj = pick(data.projects);
      hit('work_board', `/work/projects/${proj.id}/board`, wt);
      think();
    }

    // Some sessions also write: create a task, comment, move it.
    const token = data.writers[role];
    if (token && data.projects.length && Math.random() < WRITE_RATIO) {
      const proj = pick(data.projects);
      const created = http.post(
        `${BASE}/work/projects/${proj.id}/tasks`,
        JSON.stringify({
          title: `Load ${role} VU${exec.vu.idInTest} #${exec.vu.iterationInScenario}`,
          priority: pick(['LOW', 'MEDIUM', 'HIGH']),
        }),
        { ...auth(token), tags: { name: '/work/projects/:id/tasks', module: 'work_write' } },
      );
      modLatency.work_write.add(created.timings.duration);
      modCount.work_write.add(1);
      const ok = created.status < 300;
      writeFail.add(!ok);
      const task = ok ? body(created) : null;
      if (task?.id) {
        writes.add(1);
        think();
        const c = http.post(
          `${BASE}/work/tasks/${task.id}/comments`,
          JSON.stringify({ body: 'Load test comment' }),
          { ...auth(token), tags: { name: '/work/tasks/:id/comments', module: 'work_write' } },
        );
        modLatency.work_write.add(c.timings.duration);
      modCount.work_write.add(1);
        writeFail.add(c.status >= 300);
        if (proj.statuses.length > 1) {
          const u = http.patch(
            `${BASE}/work/tasks/${task.id}`,
            JSON.stringify({ status_id: pick(proj.statuses.slice(1)) }),
            { ...auth(token), tags: { name: '/work/tasks/:id', module: 'work_write' } },
          );
          modLatency.work_write.add(u.timings.duration);
      modCount.work_write.add(1);
          writeFail.add(u.status >= 300);
        }
      }
    }
  });
  think();
}

// ── Teardown: remove the throwaway projects ─────────────────────────────
export function teardown(data) {
  const token = data.workToken[data.creator];
  for (const p of data.projects) {
    const res = http.del(`${BASE}/work/projects/${p.id}`, null, auth(token));
    console.log(`Removed test project ${p.id}: ${res.status}`);
  }
}

// ── Summary: per-module latency table plus the raw k6 JSON ───────────────
export function handleSummary(data) {
  const m = data.metrics;
  const fmt = (v) => (v === undefined ? '-' : `${Math.round(v)}ms`);
  const rows = MODULES.filter((k) => m[`modn_${k}`]?.values?.count)
    .map((k) => {
      const v = m[`mod_${k}`].values;
      const n = m[`modn_${k}`].values.count;
      const e = m[`moderr_${k}`]?.values?.count ?? 0;
      return `  ${k.padEnd(15)} ${String(n).padStart(8)}  ${fmt(v.med).padStart(7)}  ${fmt(v['p(95)']).padStart(7)}  ${fmt(v['p(99)']).padStart(7)}  ${fmt(v.max).padStart(8)}  ${String(e).padStart(6)}`;
    })
    .join('\n');
  const reqs = m.http_reqs?.values ?? {};
  const failed = m['http_req_failed{scenario:users}']?.values?.rate ?? 0;
  const text = [
    '',
    `Brello load test — ${VUS} users, roles: ${ROLES.join(', ')}`,
    `Requests: ${reqs.count ?? 0} (${(reqs.rate ?? 0).toFixed(1)}/s)   failed: ${(failed * 100).toFixed(2)}%   writes: ${m.writes_ok?.values?.count ?? 0}`,
    '',
    '  module             reqs   median      p95      p99       max  errors',
    rows,
    '',
  ].join('\n');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    stdout: text,
    [`test/load/results/summary-${stamp}.json`]: JSON.stringify(data, null, 2),
    [`test/load/results/summary-${stamp}.txt`]: text,
  };
}
