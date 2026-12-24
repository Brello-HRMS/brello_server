#!/usr/bin/env node
/**
 * Sign-in helper for the load test.
 *
 *   node test/load/auth.mjs login    one-time: sign in as each role (email + OTP)
 *   node test/load/auth.mjs tokens   before each run: fresh access tokens per role and app
 *
 * Refresh tokens and access tokens are written to test/load/.secrets/ (gitignored,
 * file mode 600). They are never printed.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const BASE = (
  process.env.BRELLO_API ?? 'http://13.205.254.152:8000/api/v1'
).replace(/\/$/, '');
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.secrets');
const SESSIONS = path.join(DIR, 'sessions.json');
const TOKENS = path.join(DIR, 'tokens.json');

const readJson = (file, fallback) =>
  fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
const writeJson = (file, data) => {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
};

/** Pull the refresh-token cookie out of a response, if it set one. */
function refreshCookie(res) {
  const cookies = res.headers.getSetCookie?.() ?? [];
  for (const c of cookies) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq).trim();
    if (/refresh/i.test(name)) return { name, value: pair.slice(eq + 1) };
  }
  return null;
}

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
    const msg = json?.message ?? text.slice(0, 200);
    throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(msg)}`);
  }
  return { res, data: json && 'data' in json ? json.data : json };
}

async function login() {
  const sessions = readJson(SESSIONS, {});
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  console.log(`Signing in to ${BASE}`);
  console.log(
    'Use one test account per role, e.g. Owner, HR, Employee, PM, Accountant, Manager.',
  );
  console.log('Leave the role empty to finish.\n');
  for (;;) {
    const role = (await rl.question('Role label: ')).trim();
    if (!role) break;
    const email = (await rl.question(`  ${role} email: `)).trim();
    try {
      await call('POST', '/auth/login/send-otp', { body: { email } });
      const otp = (await rl.question('  Code from the email: ')).trim();
      const { res } = await call('POST', '/auth/login/verify-otp', {
        body: { email, otp },
      });
      const cookie = refreshCookie(res);
      if (!cookie) throw new Error('no refresh cookie in the sign-in response');
      sessions[role] = { email, cookieName: cookie.name, refresh: cookie.value };
      writeJson(SESSIONS, sessions);
      console.log(`  ✓ ${role} saved\n`);
    } catch (e) {
      console.log(`  ✗ ${role}: ${e.message}\n`);
    }
  }
  rl.close();
  console.log(`Roles saved: ${Object.keys(sessions).join(', ') || 'none'}`);
}

async function tokens() {
  const sessions = readJson(SESSIONS, {});
  const roles = Object.keys(sessions);
  if (!roles.length) {
    console.error('No roles saved yet. Run: node test/load/auth.mjs login');
    process.exit(1);
  }
  const out = { base: BASE, created_at: new Date().toISOString(), roles: {} };
  for (const role of roles) {
    const s = sessions[role];
    try {
      const { res, data } = await call('POST', '/auth/refresh', {
        cookie: `${s.cookieName}=${s.refresh}`,
      });
      // The refresh token rotates on every use: keep the new one.
      const next = refreshCookie(res);
      if (next) s.refresh = next.value;
      writeJson(SESSIONS, sessions);

      const base = data.access_token;
      const { data: appsRaw } = await call('GET', '/auth/apps', { token: base });
      const apps = Array.isArray(appsRaw) ? appsRaw : (appsRaw?.apps ?? []);
      const perApp = {};
      for (const app of apps) {
        const { data: sw } = await call('POST', '/auth/switch-app', {
          token: base,
          body: { appId: app.id },
        });
        perApp[app.name] = sw.access_token;
      }
      if (!apps.length) perApp.default = base;
      out.roles[role] = { email: s.email, apps: perApp };
      console.log(`✓ ${role}: ${Object.keys(perApp).join(', ')}`);
    } catch (e) {
      console.log(`✗ ${role}: ${e.message} (sign in again with "login")`);
    }
  }
  writeJson(TOKENS, out);
  console.log('Access tokens are valid for about 15 minutes. Start k6 now.');
}

const cmd = process.argv[2];
if (cmd === 'login') await login();
else if (cmd === 'tokens') await tokens();
else {
  console.log('Usage: node test/load/auth.mjs <login|tokens>');
  process.exit(1);
}
