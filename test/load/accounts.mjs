#!/usr/bin/env node
/**
 * Creates one test account per role on the target server and signs each in,
 * reading the emailed sign-in codes from your mailbox over IMAP.
 *
 *   node test/load/accounts.mjs mail              once: save mailbox sign-in (you type the password)
 *   node test/load/accounts.mjs neworg            new test organisation via real signup + accounts per role
 *   node test/load/accounts.mjs setup [--admin a@b] create + sign in one account per role
 *   node test/load/accounts.mjs list              show the test accounts
 *   node test/load/accounts.mjs remove            delete the test accounts after testing
 *
 * Test accounts use plus-addresses of the mailbox (name+lt-hr@domain), so every
 * code lands in the same inbox. Only messages to those addresses that arrived
 * after the code was requested are opened.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const BASE = (
  process.env.BRELLO_API ?? 'http://13.205.254.152:8000/api/v1'
).replace(/\/$/, '');
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.secrets');
const MAIL = path.join(DIR, 'mail.json');
const SESSIONS = path.join(DIR, 'sessions.json');
const ACCOUNTS = path.join(DIR, 'accounts.json');

const readJson = (f, d) =>
  fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d;
const writeJson = (f, data) => {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(f, JSON.stringify(data, null, 2), { mode: 0o600 });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unwrap = (j) => (j && typeof j === 'object' && 'data' in j ? j.data : j);
const list = (d) =>
  Array.isArray(d) ? d : (d?.items ?? d?.data ?? d?.results ?? d?.rows ?? []);

// ── HTTP ────────────────────────────────────────────────────────────────
async function call(method, url, { token, cookie, body } = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = new Error(
      `${method} ${url} → ${res.status} ${JSON.stringify(json?.message ?? text.slice(0, 200))}`,
    );
    err.status = res.status;
    throw err;
  }
  return { res, data: unwrap(json) };
}

function refreshCookie(res) {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq).trim();
    if (/refresh/i.test(name)) return { name, value: pair.slice(eq + 1) };
  }
  return null;
}

// ── Mailbox ─────────────────────────────────────────────────────────────
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.includes(question)) rl.output.write(s);
      };
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(a.trim());
    });
  });
}

async function saveMail() {
  const user = await ask(
    'Mailbox address (the inbox that gets Brello codes): ',
  );
  const host =
    (await ask('IMAP server [imap.hostinger.com]: ')) || 'imap.hostinger.com';
  const pass = await ask('Mailbox password (not shown): ', { hidden: true });
  const cfg = { host, port: 993, secure: true, user, pass };
  const client = new ImapFlow({
    host,
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });
  try {
    await client.connect();
    await client.logout();
  } catch (e) {
    console.log(`✗ Could not sign in to the mailbox: ${e.message}`);
    process.exit(1);
  }
  writeJson(MAIL, cfg);
  console.log(
    '✓ Mailbox works and is saved (test/load/.secrets/mail.json, gitignored).',
  );
}

// Codes already used: a newer request must not pick up an older email.
const usedUids = new Set();

/** Wait for the sign-in code sent to `to` after `since`. */
async function readCode(to, since, timeoutMs = 120_000) {
  const cfg = readJson(MAIL, null);
  if (!cfg)
    throw new Error('No mailbox saved. Run: node test/load/accounts.mjs mail');
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
  });
  await client.connect();
  try {
    const boxes = (await client.list())
      .filter((b) => b.path === 'INBOX' || b.specialUse === '\\Junk')
      .map((b) => b.path);
    const deadline = Date.now() + timeoutMs;
    const day = new Date(since.getTime() - 86_400_000);
    while (Date.now() < deadline) {
      for (const box of boxes) {
        const lock = await client.getMailboxLock(box);
        try {
          const uids = await client.search({ to, since: day }, { uid: true });
          for (const uid of [...(uids || [])].reverse().slice(0, 5)) {
            const msg = await client.fetchOne(
              uid,
              { source: true, internalDate: true },
              { uid: true },
            );
            const key = `${box}:${uid}`;
            if (usedUids.has(key)) continue;
            if (!msg || msg.internalDate < new Date(since.getTime() - 5_000))
              continue;
            const mail = await simpleParser(msg.source);
            const text = `${mail.subject ?? ''}\n${mail.text ?? ''}\n${mail.html || ''}`;
            // Only the code line counts: invite and welcome emails carry numbers too.
            const m = text.match(/Brello OTP:?\s*(\d{6})/i);
            if (m) {
              usedUids.add(key);
              return m[1];
            }
          }
        } finally {
          lock.release();
        }
      }
      await sleep(4000);
    }
    throw new Error(`no code arrived for ${to} within ${timeoutMs / 1000}s`);
  } finally {
    await client.logout().catch(() => {});
  }
}

// Sign-in endpoints allow 5 calls a minute per IP: keep a gap between sign-ins.
let lastLogin = 0;
async function signIn(email) {
  const wait = lastLogin + 13_000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastLogin = Date.now();
  const since = new Date();
  await call('POST', '/auth/login/send-otp', { body: { email } });
  const otp = await readCode(email, since);
  const { res, data } = await call('POST', '/auth/login/verify-otp', {
    body: { email, otp },
  });
  return {
    token: data.access_token,
    user: data.user,
    cookie: refreshCookie(res),
  };
}

function saveSession(role, email, cookie) {
  const sessions = readJson(SESSIONS, {});
  sessions[role] = { email, cookieName: cookie.name, refresh: cookie.value };
  writeJson(SESSIONS, sessions);
}

/** A token for the admin that can manage employees (tries each app). */
async function adminToken(base) {
  const { data } = await call('GET', '/auth/apps', { token: base });
  const apps = list(data);
  for (const t of [base]) {
    try {
      await call('GET', '/roles', { token: t });
      return t;
    } catch {
      /* try the apps */
    }
  }
  for (const app of apps) {
    const { data: sw } = await call('POST', '/auth/switch-app', {
      token: base,
      body: { appId: app.id },
    });
    try {
      await call('GET', '/roles', { token: sw.access_token });
      return sw.access_token;
    } catch {
      /* next app */
    }
  }
  throw new Error('this admin cannot list roles in any app');
}

// Unique, valid-looking Indian mobile number for test accounts.
const testPhone = () =>
  `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 20);

async function setup(adminOverride) {
  const cfg = readJson(MAIL, null);
  if (!cfg)
    throw new Error('No mailbox saved. Run: node test/load/accounts.mjs mail');
  const i = process.argv.indexOf('--admin');
  const adminEmail =
    adminOverride ??
    (i > 0
      ? process.argv[i + 1]
      : (readJson(ACCOUNTS, {})._org?.owner ?? cfg.user));
  const [local, domain] = cfg.user.split('@');
  const accounts = readJson(ACCOUNTS, {});

  console.log(`Target: ${BASE}`);
  console.log('Signing in as the admin (reading the code from the mailbox)…');
  const admin = await signIn(adminEmail);
  saveSession(adminOverride ? 'Owner' : 'Admin', adminEmail, admin.cookie);
  const orgId = admin.user?.organization_id;
  const token = await adminToken(admin.token);
  console.log(`✓ Admin signed in`);

  // In the test organisation we create the roles ourselves; elsewhere we use
  // the organisation's existing roles.
  let targets;
  if (adminOverride) {
    targets = await ensureTestRoles(token);
  } else {
    const { data: rolesRaw } = await call('GET', '/roles', { token });
    targets = list(rolesRaw)
      .filter((r) => (r.status ?? 'ACTIVE') === 'ACTIVE' && r.id && r.name)
      .map((r) => ({ label: r.name, role: r }));
  }
  console.log(`Accounts to prepare: ${targets.map((t) => t.label).join(', ')}`);

  for (const { label, role } of targets) {
    const email = `${local}+lt-${slug(label)}@${domain}`;
    try {
      let acc = accounts[label];
      if (!acc) {
        const { data: emp } = await call('POST', '/employees', {
          token,
          body: { firstName: 'Loadtest', lastName: label, email },
        });
        const id = emp?.id ?? emp?.user?.id ?? emp?.user_id;
        if (!id) throw new Error('employee created but no id came back');
        acc = { id, email, role_id: role?.id ?? null };
        accounts[label] = acc;
        writeJson(ACCOUNTS, accounts);
        await call('POST', `/employees/${id}/onboard`, { token });
        await call('POST', `/employees/${id}/activate`, { token });
      }
      if (role && !acc.role_mapped) {
        await call('POST', '/user-role-maps', {
          token,
          body: { user_id: acc.id, role_id: role.id, organization_id: orgId },
        }).catch((e) => {
          if (e.status !== 409) throw e; // already has this role
        });
        acc.role_mapped = true;
        writeJson(ACCOUNTS, accounts);
      }
      const s = await signIn(email);
      saveSession(label, email, s.cookie);
      console.log(`✓ ${label}: account ready and signed in`);
    } catch (e) {
      console.log(`✗ ${label}: ${e.message}`);
    }
  }
  console.log(
    '\nNext: test/load/run.sh  (trial first: VUS=50 RAMP=30s HOLD=30s DOWN=10s test/load/run.sh)',
  );
}

// What each test role may do, by permission category (as the role editor shows
// them). ALL = every action; otherwise the listed actions. Every role also gets
// the whole Employee app (self-service), like any staff member.
const ALL = ['*'];
const VIEW = ['VIEW', 'EXPORT'];
const ROLE_PLANS = {
  // A new organisation has no Employee role, so new hires cannot sign in until
  // one exists: create a self-service one.
  Employee: {
    'My Attendance': ALL,
    Profile: ['VIEW', 'EDIT', 'UPDATE'],
    Holiday: VIEW,
    Policy: VIEW,
    Directory: VIEW,
    Announcements: VIEW,
  },
  HR: Object.fromEntries(
    [
      'Employee',
      'Directory',
      'Department',
      'Designation',
      'Company Structure',
      'Attendance & Leave',
      'Attendance Setup',
      'Daily Attendance',
      'Leave Balance',
      'Leave Requests',
      'Leave Setup',
      'Holiday',
      'HR Letters',
      'Issued Letters',
      'Letter Template',
      'Candidates',
      'Offer Management',
      'Offer Setup',
      'Announcements',
      'Policy',
      'Dashboard',
      'Report',
      'Analytics',
      'User',
      'Approve',
    ].map((c) => [c, ALL]),
  ),
  Accountant: {
    Payroll: ALL,
    'Payment History': ALL,
    Invoice: VIEW,
    Billing: VIEW,
    Report: VIEW,
    Dashboard: VIEW,
    Directory: VIEW,
    Employee: VIEW,
  },
  'Project Manager': {
    Project: ALL,
    Client: ALL,
    Timesheet: ALL,
    Dashboard: VIEW,
    Directory: VIEW,
    Report: VIEW,
  },
  Manager: {
    Dashboard: VIEW,
    Directory: VIEW,
    'Leave Requests': ['VIEW', 'APPROVE'],
    'Daily Attendance': ['VIEW', 'APPROVE'],
    Timesheet: ['VIEW', 'APPROVE'],
    Approve: ALL,
  },
};

/**
 * In the test organisation: create HR, Accountant, Project Manager and Manager
 * roles with the permissions above (as an owner would in the role editor).
 * Returns the roles to make accounts for; "Employee" is a plain employee.
 */
async function ensureTestRoles(token) {
  const { data: appsRaw } = await call('GET', '/auth/apps', { token });
  const apps = list(appsRaw);
  const adminApp = apps.find((a) => /admin/i.test(a.name)) ?? apps[0];
  const appName = Object.fromEntries(apps.map((a) => [a.id, a.name]));
  const { data: rolesRaw } = await call('GET', '/roles', { token });
  const existing = list(rolesRaw);
  const owner = existing.find((r) => r.code === 'OWNER');
  const { data: catalog } = await call(
    'GET',
    `/module-access/role/${owner.id}/permissions-list`,
    { token },
  );

  const out = [];
  for (const [name, plan] of Object.entries(ROLE_PLANS)) {
    let role = existing.find((r) => r.name === name);
    if (!role) {
      ({ data: role } = await call('POST', '/roles', {
        token,
        body: {
          name,
          code: name.toUpperCase().replace(/[^A-Z]+/g, '_'),
          description: 'Load-test role',
          app_id: adminApp.id,
          app_ids: apps.map((a) => a.id),
        },
      }));
    }
    const permissions = list(catalog).map((p) => {
      const action = p.name.split(' - ').pop();
      const allowed =
        /employee/i.test(appName[p.appId] ?? '') ||
        (plan[p.category] &&
          (plan[p.category][0] === '*' || plan[p.category].includes(action)));
      return {
        module_id: p.moduleId,
        action_id: p.actionId,
        checked: !!allowed,
      };
    });
    await call('PUT', `/module-access/role/${role.id}/permissions-list`, {
      token,
      body: { permissions },
    });
    out.push({ label: name, role });
    console.log(
      `✓ Role ${name}: ${permissions.filter((p) => p.checked).length} permissions`,
    );
  }
  return out;
}

/**
 * A brand-new test organisation through the real signup flow:
 * register as a customer → email code → owner signs in → company setup.
 * Then one account per role inside it.
 */
async function newOrg() {
  const cfg = readJson(MAIL, null);
  if (!cfg)
    throw new Error('No mailbox saved. Run: node test/load/accounts.mjs mail');
  const accounts = readJson(ACCOUNTS, {});
  if (accounts._org) {
    console.log(
      `Test organisation already exists: ${accounts._org.name}. Reusing it.`,
    );
    return setup(accounts._org.owner);
  }
  const [local, domain] = cfg.user.split('@');
  // Resume a signup that stopped after the owner was created.
  const pending = accounts._pending;
  const stamp = pending?.stamp ?? Date.now().toString(36).slice(-5);
  const owner = `${local}+lt-owner-${stamp}@${domain}`;

  const { data: plansRaw } = await call('GET', '/plans');
  const plans = list(plansRaw).filter(
    (p) => (p.status ?? 'ACTIVE') === 'ACTIVE',
  );
  const plan = plans.sort((a, b) => (b.tier_rank ?? 0) - (a.tier_rank ?? 0))[0];
  if (!plan) throw new Error('no active plan to sign up with');
  console.log(
    `Target: ${BASE}\nSigning up a new customer on the ${plan.name} plan…`,
  );

  let userId = pending?.userId;
  if (!pending) {
    const since = new Date();
    await call('POST', '/leads/register', {
      body: {
        email: owner,
        first_name: 'Loadtest',
        last_name: 'Owner',
        phone: testPhone(),
        source: 'website',
        plan_id: plan.id,
      },
    });
    const otp = await readCode(owner, since);
    const { data: created } = await call('POST', '/leads/verify-otp', {
      body: { email: owner, otp },
    });
    userId = created?.id ?? created?.user?.id ?? created?.user_id;
    if (!userId) throw new Error('signup verified but no user id came back');
    accounts._pending = { stamp, userId };
    writeJson(ACCOUNTS, accounts);
    console.log('✓ Signed up and verified');
  }

  const first = await signIn(owner);
  userId ??= first.user?.id;
  // Company setup needs the owner's phone (signup lets it be left out).
  await call('PATCH', '/employees/me/personal', {
    token: first.token,
    body: { phone: testPhone() },
  }).catch((e) => console.log(`  (could not set phone: ${e.message})`));
  const name = `Brello Load Test ${stamp}`;
  await call('POST', '/organizations/setup', {
    token: first.token,
    body: {
      name,
      subdomain: `loadtest-${stamp}`,
      user_id: userId,
      plan_id: plan.id,
    },
  });
  accounts._org = {
    name,
    owner,
    plan: plan.name,
    created_at: new Date().toISOString(),
  };
  delete accounts._pending;
  writeJson(ACCOUNTS, accounts);
  console.log(`✓ Organisation "${name}" set up`);

  // Sign in again so the token carries the new organisation.
  return setup(owner);
}

async function removeAccounts() {
  const accounts = readJson(ACCOUNTS, {});
  const cfg = readJson(MAIL, null);
  const admin = await signIn(accounts._org?.owner ?? cfg.user);
  const token = await adminToken(admin.token);
  for (const [label, acc] of Object.entries(accounts)) {
    if (label.startsWith('_')) continue;
    try {
      // Only accounts this script created (listed in accounts.json) are removed.
      await call('DELETE', `/employees/${acc.id}`, { token });
      delete accounts[label];
      writeJson(ACCOUNTS, accounts);
      console.log(`✓ ${label} removed`);
    } catch (e) {
      console.log(`✗ ${label}: ${e.message}`);
    }
  }
}

const cmd = process.argv[2];
try {
  if (cmd === 'mail') await saveMail();
  else if (cmd === 'setup') await setup();
  else if (cmd === 'neworg') await newOrg();
  else if (cmd === 'list')
    console.table(
      Object.entries(readJson(ACCOUNTS, {}))
        .filter(([k]) => !k.startsWith('_'))
        .map(([role, a]) => ({ role, email: a.email })),
    );
  else if (cmd === 'remove') await removeAccounts();
  else {
    console.log(
      'Usage: node test/load/accounts.mjs <mail|neworg|setup|list|remove>',
    );
    process.exit(1);
  }
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
