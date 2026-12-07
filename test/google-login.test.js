// FR-03 (revised, D-004): Sign in with Google. A locally generated RSA key plays Google's signing key.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { execFileSync } from 'node:child_process';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const impostor = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...google.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

const idToken = (claims = {}, { key = google.privateKey, kid = 'k1' } = {}) =>
  jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'g-111', email: 'ramesh@gmail.com', email_verified: true, ...claims }, key, {
    algorithm: 'RS256',
    keyid: kid,
    ...(claims.exp ? {} : { expiresIn: '1h' }),
  });

async function boot(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: CLIENT_ID, otpIpLimit: 1000, ...extra };
  const ctx = await createApp(cfg, { log: quietLog, fetchJwks: async () => ({ keys: [jwk], maxAge: 3600 }) });
  t.after(() => ctx.close().catch(() => {}));
  await new Promise((r) => ctx.server.listen(0, r));
  const base = `http://127.0.0.1:${ctx.server.address().port}/api`;
  const login = async (credential) => {
    const res = await fetch(`${base}/auth/google`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential }) });
    return { status: res.status, body: await res.json() };
  };
  return { ctx, base, login };
}

test('FR-03 AC1: verified Google token gives the role derived from the email', async (t) => {
  const { ctx, base, login } = await boot(t);
  await ctx.engine.onboardVendor({ id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' }, { name: 'Ramesh', email: 'ramesh@gmail.com' });
  const v = await login(idToken());
  assert.equal(v.status, 200);
  assert.equal(v.body.user.role, 'VENDOR');
  const me = await fetch(`${base}/vendor/board`, { headers: { authorization: `Bearer ${v.body.token}` } });
  assert.equal(me.status, 200, 'the session token works');
  assert.equal((await login(idToken({ sub: 'g-2', email: 'desk@pluckk.in', hd: 'pluckk.in' }))).body.user.role, 'SOURCING');
  assert.equal((await login(idToken({ sub: 'g-3', email: 'om.mahindroo@pluckk.co.in', hd: 'pluckk.co.in' }))).body.user.role, 'ADMIN');
});

test('FR-03 AC2: bad signature, wrong aud, wrong iss, expired, unverified email are refused', async (t) => {
  const { login } = await boot(t);
  const cases = {
    'bad signature': idToken({}, { key: impostor.privateKey }),
    'unknown key id': idToken({}, { kid: 'nope' }),
    'wrong aud': idToken({ aud: 'someone-else.apps.googleusercontent.com' }),
    'wrong iss': idToken({ iss: 'https://evil.example.com' }),
    expired: idToken({ exp: Math.floor(Date.now() / 1000) - 60 }),
    'email not verified': idToken({ email_verified: false }),
    'not a token': 'abc',
  };
  for (const [name, token] of Object.entries(cases)) assert.equal((await login(token)).status, 401, name);
});

test('FR-03 AC3: a verified Google account that is not staff or an onboarded supplier is refused', async (t) => {
  const { login } = await boot(t);
  const r = await login(idToken({ email: 'stranger@gmail.com' }));
  assert.equal(r.status, 403);
  assert.equal(r.body.application.status, 'NONE', 'refused, and offered the application form (FR-32 AC1)');
  assert.equal(r.body.token, undefined, 'no session');
});

test('FR-03 AC3: an onboarded but deactivated supplier is refused', async (t) => {
  const { ctx, login } = await boot(t);
  const admin = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' };
  const v = await ctx.engine.onboardVendor(admin, { name: 'Ramesh', email: 'ramesh@gmail.com' });
  await ctx.engine.updateVendor(admin, v.id, { active: false });
  assert.equal((await login(idToken())).status, 403);
});

test('FR-03 AC4: email-code login is offered only when codes can be delivered', async (t) => {
  const off = await boot(t);
  assert.deepEqual(await (await fetch(`${off.base}/auth/config`)).json(), { google_client_id: CLIENT_ID, email_login: false, demo_logins: [], cities: ['Mumbai'] });
  const dev = await boot(t, { otpDevEcho: true });
  assert.equal((await (await fetch(`${dev.base}/auth/config`)).json()).email_login, true);
  const smtp = await boot(t, { smtp: { url: 'smtps://x%40y.z:p@smtp.example.com:465' } });
  assert.equal((await (await fetch(`${smtp.base}/auth/config`)).json()).email_login, true);
});

test('FR-03 AC5: the same email from a different Google account is refused after first sign-in', async (t) => {
  const { login } = await boot(t);
  const desk = { email: 'desk@pluckk.in', hd: 'pluckk.in' };
  assert.equal((await login(idToken({ ...desk, sub: 'g-A' }))).status, 200);
  assert.equal((await login(idToken({ ...desk, sub: 'g-B' }))).status, 403);
  assert.equal((await login(idToken({ ...desk, sub: 'g-A' }))).status, 200);
});

test('FR-01 (D-005): a named Gmail in SOURCING_EMAILS gets Sourcing without a Workspace hd claim', async (t) => {
  const { login } = await boot(t, { sourcingEmails: ['om.mahindroo16@gmail.com'] });
  const r = await login(idToken({ email: 'om.mahindroo16@gmail.com', sub: 'g-s' }));
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'SOURCING');
  assert.equal((await login(idToken({ email: 'someone.else@gmail.com', sub: 'g-x' }))).status, 403, 'other Gmail stays a non-onboarded supplier');
});

test('FR-31 AC1/AC2/AC3: demo accounts need the shared passcode; off without one', async (t) => {
  const demo = { demoLogins: ['om.mahindroo@pluckk.co.in', 'om.mahindroo16@gmail.com', 'mahindrooom@gmail.com'], sourcingEmails: ['om.mahindroo16@gmail.com'], demoPassword: 'mandi-2026' };
  const { ctx, base } = await boot(t, demo);
  await ctx.engine.onboardVendor({ id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' }, { name: 'Om Test Supplier', email: 'mahindrooom@gmail.com' });
  const post = async (body) => {
    const r = await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const cfg = await (await fetch(`${base}/auth/config`)).json();
  assert.deepEqual(cfg.demo_logins.map((d) => d.role), ['ADMIN', 'SOURCING', 'VENDOR']);
  for (const [email, role] of [['om.mahindroo@pluckk.co.in', 'ADMIN'], ['om.mahindroo16@gmail.com', 'SOURCING'], ['mahindrooom@gmail.com', 'VENDOR']])
    assert.equal((await post({ email, password: 'mandi-2026' })).body.user.role, role, `AC1 ${email}`);
  assert.equal((await post({ email: 'om.mahindroo@pluckk.co.in', password: 'guess' })).status, 401, 'AC2 wrong passcode');
  assert.equal((await post({ email: 'desk@pluckk.in', password: 'mandi-2026' })).status, 401, 'AC2 email not in the demo list');
  const off = await boot(t, { ...demo, demoPassword: '' });
  assert.deepEqual((await (await fetch(`${off.base}/auth/config`)).json()).demo_logins, [], 'AC3 no buttons');
  const r = await fetch(`${off.base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'om.mahindroo@pluckk.co.in', password: '' }) });
  assert.equal(r.status, 403, 'AC3 refused');
});

test('FR-31 AC3: a blank or short DEMO_PASSWORD keeps demo logins off; a non-onboarded supplier is refused', async (t) => {
  const run = (env) => execFileSync(process.execPath, ['-e', "import('./server/config.js').then((m) => process.stdout.write(JSON.stringify(m.config.demoPassword)))"], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(run({ DEMO_PASSWORD: '   ' }), '""');
  assert.equal(run({ DEMO_PASSWORD: 'short7!' }), '""');
  assert.equal(run({ DEMO_PASSWORD: '  mandi-2026  ' }), '"mandi-2026"');
  const { base } = await boot(t, { demoLogins: ['mahindrooom@gmail.com'], demoPassword: 'mandi-2026' });
  const r = await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'mahindrooom@gmail.com', password: 'mandi-2026' }) });
  assert.equal(r.status, 403, 'supplier demo account not onboarded yet');
});

test('FR-31 AC2: wrong demo passcodes count toward the per-IP limit', async (t) => {
  const { base } = await boot(t, { demoLogins: ['om.mahindroo@pluckk.co.in'], demoPassword: 'mandi-2026', otpIpLimit: 3 });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'om.mahindroo@pluckk.co.in', password: `x${i}` }) })).status);
  assert.deepEqual(codes, [401, 401, 401, 429]);
});

test('FR-03 AC6: a staff email is accepted only from that domain\'s Google Workspace (hd)', async (t) => {
  const { login } = await boot(t);
  assert.equal((await login(idToken({ email: 'desk@pluckk.in' }))).status, 403, 'personal Google account using a @pluckk address');
  assert.equal((await login(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.co.in' }))).status, 403, 'other domain');
  assert.equal((await login(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.in' }))).status, 200);
});

test('FR-03: a Google key rotated in after the cache was filled is fetched once more', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const fresh = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  let calls = 0;
  const fetchJwks = async () => {
    calls++;
    return { keys: calls === 1 ? [jwk] : [jwk, { ...fresh.publicKey.export({ format: 'jwk' }), kid: 'k2', alg: 'RS256' }], maxAge: 3600 };
  };
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: CLIENT_ID };
  const ctx = await createApp(cfg, { log: quietLog, fetchJwks });
  t.after(() => ctx.close().catch(() => {}));
  await ctx.auth.loginWithGoogle(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.in' }));
  const r = await ctx.auth.loginWithGoogle(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.in' }, { key: fresh.privateKey, kid: 'k2' }));
  assert.equal(r.user.role, 'SOURCING');
  assert.equal(calls, 2);
});
