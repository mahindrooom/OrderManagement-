// FR-03 (revised, D-004): Sign in with Google. A locally generated RSA key plays Google's signing key.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
// Stands in for the browser push service: tests never send to a real one (a real one answered "unknown phone"
// and deleted the subscription mid-test on fast CI networks). Records each push's endpoint.
const pushed = [];
const pushOpts = [];
let refusePush = false;
const sendPush = async (sub, _payload, opts) => { if (refusePush) throw Object.assign(new Error('refused'), { statusCode: 403 }); pushed.push(sub.endpoint); pushOpts.push(opts); return { statusCode: 201 }; };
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
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: CLIENT_ID, otpIpLimit: 1000, sourcingEmails: ['desk@pluckk.in'], ...extra };
  const ctx = await createApp(cfg, { log: quietLog, fetchJwks: async () => ({ keys: [jwk], maxAge: 3600 }), sendPush: (sub, ...rest) => sendPush(sub, ...rest) });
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

test('FR-03 AC3 + FR-39 AC3: a verified Google account that is not staff or an onboarded supplier is refused and offered the application', async (t) => {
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
  assert.deepEqual(await (await fetch(`${off.base}/auth/config`)).json(), { google_client_id: CLIENT_ID, vendor_form_url: config.vendorFormUrl, email_login: false, demo_logins: [], cities: ['Mumbai', 'Pune', 'Bangalore'] });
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

test('FR-43 AC4 / FR-03 AC1: only people an Admin added get Sourcing; other Pluckk accounts are told to ask an Admin; earlier Sourcing people keep access', async (t) => {
  const { ctx, login } = await boot(t);
  const admin = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' };
  const buyer = (extra) => idToken({ email: 'new.buyer@pluckk.in', hd: 'pluckk.in', sub: 'g-n', ...extra });
  const refused = await login(buyer());
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /Ask an Admin/);
  assert.equal(refused.body.application, undefined, 'no supplier application form');
  await ctx.engine.addStaff(admin, { email: 'new.buyer@pluckk.in', name: 'New', cities: ['Mumbai'] });
  assert.equal((await login(buyer({ hd: undefined }))).status, 403, 'FR-03 AC6 still needs the company account');
  assert.equal((await login(buyer())).body.user.role, 'SOURCING');

  // before D-020: Sourcing by domain alone, and a Gmail from SOURCING_EMAILS
  const old = { role: 'SOURCING', vendor_id: null, cities: ['Pune'] };
  await ctx.store.put('users', { ...old, id: 'u-old', email: 'old.buyer@pluckk.co.in' });
  await ctx.store.put('users', { ...old, id: 'u-env', email: 'env.buyer@gmail.com' });
  await ctx.store.put('users', { ...old, id: 'u-off', email: 'left.buyer@pluckk.in', active: false });
  await ctx.store.put('users', { ...old, id: 'u-adm', email: 'past.admin@pluckk.co.in', role: 'ADMIN', cities: [] });
  const open = ctx.auth.issue(ctx.store.get('users', 'u-old'));
  await ctx.store.remove('meta', 'sourcing_by_admin'); // first start with this rule
  await ctx.auth.init();
  assert.equal(ctx.auth.userFromToken(open)?.role, 'SOURCING', 'stays signed in');
  assert.equal(ctx.store.get('users', 'u-off').active, false, 'switched off stays off');
  const r = await login(idToken({ email: 'old.buyer@pluckk.co.in', hd: 'pluckk.co.in', sub: 'g-o' }));
  assert.equal(r.body.user.role, 'SOURCING', 'keeps access');
  assert.deepEqual(ctx.store.get('users', 'u-old').cities, ['Pune'], 'keeps the city');
  assert.equal(ctx.auth.roleOf('env.buyer@gmail.com'), 'VENDOR', 'a listed Gmail loses access once it leaves the list');
  await ctx.store.put('users', { ...old, id: 'u-late', email: 'late.buyer@pluckk.in' });
  await ctx.auth.init();
  assert.equal(ctx.auth.roleOf('late.buyer@pluckk.in'), 'VENDOR', 'later restarts give nobody access');

  // AC1: people with an old login but no access can be added, a former Admin included
  assert.equal(ctx.auth.roleOf('past.admin@pluckk.co.in'), 'VENDOR', 'a former Admin is not Sourcing by itself');
  for (const [email, id] of [['past.admin@pluckk.co.in', 'u-adm'], ['env.buyer@gmail.com', 'u-env']]) {
    assert.deepEqual(await ctx.engine.addStaff(admin, { email, cities: ['Mumbai'] }), { id }, 'keeps the same login');
    assert.equal(ctx.auth.roleOf(email), 'SOURCING');
    assert.deepEqual(ctx.engine.staffUsers().find((u) => u.id === id).cities, ['Mumbai']);
  }
  await assert.rejects(ctx.auth.requestOtp('nobody@pluckk.in'), /Ask an Admin/, 'email codes say the same');
  assert.equal((await login(idToken({ email: 'nobody@pluckk.in', sub: 'g-z' }))).status, 403);
  assert.match((await login(idToken({ email: 'nobody@pluckk.in', sub: 'g-z' }))).body.error, /Workspace/, 'FR-03 AC6 also for people not added');
});

test('FR-31 AC1/AC2/AC3: demo accounts enter with one tap (no passcode); only listed emails; off when the list is empty', async (t) => {
  const demo = { demoLogins: ['om.mahindroo@pluckk.co.in', 'om.mahindroo16@gmail.com', 'mahindrooom@gmail.com'], sourcingEmails: ['om.mahindroo16@gmail.com'] };
  const { ctx, base } = await boot(t, demo);
  await ctx.engine.onboardVendor({ id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' }, { name: 'Om Test Supplier', email: 'mahindrooom@gmail.com' });
  const post = async (b, body) => {
    const r = await fetch(`${b}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const cfg = await (await fetch(`${base}/auth/config`)).json();
  assert.deepEqual(cfg.demo_logins.map((d) => d.role), ['ADMIN', 'SOURCING', 'VENDOR']);
  for (const [email, role] of [['om.mahindroo@pluckk.co.in', 'ADMIN'], ['om.mahindroo16@gmail.com', 'SOURCING'], ['mahindrooom@gmail.com', 'VENDOR']])
    assert.equal((await post(base, { email })).body.user.role, role, `AC1 ${email}`);
  assert.equal((await post(base, { email: 'desk@pluckk.in' })).status, 401, 'AC2 email not in the demo list');
  const off = await boot(t, { ...demo, demoLogins: [] });
  assert.deepEqual((await (await fetch(`${off.base}/auth/config`)).json()).demo_logins, [], 'AC3 no buttons');
  assert.equal((await post(off.base, { email: 'om.mahindroo@pluckk.co.in' })).status, 403, 'AC3 refused');
});

test('FR-31: a demo supplier account that is not onboarded is refused', async (t) => {
  const { base } = await boot(t, { demoLogins: ['mahindrooom@gmail.com'] });
  const r = await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'mahindrooom@gmail.com' }) });
  assert.equal(r.status, 403, 'supplier demo account not onboarded yet');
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
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: CLIENT_ID, sourcingEmails: ['desk@pluckk.in'] };
  const ctx = await createApp(cfg, { log: quietLog, fetchJwks });
  t.after(() => ctx.close().catch(() => {}));
  await ctx.auth.loginWithGoogle(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.in' }));
  const r = await ctx.auth.loginWithGoogle(idToken({ email: 'desk@pluckk.in', hd: 'pluckk.in' }, { key: fresh.privateKey, kid: 'k2' }));
  assert.equal(r.user.role, 'SOURCING');
  assert.equal(calls, 2);
});

test('FR-36 AC1/AC2: test alert goes to the caller registered phone; a shared phone follows the current login', async (t) => {
  pushed.length = 0; // pushes from earlier tests in this file don't count
  pushOpts.length = 0;
  const { base } = await boot(t, { demoLogins: ['om.mahindroo@pluckk.co.in', 'om.mahindroo16@gmail.com'], sourcingEmails: ['om.mahindroo16@gmail.com'] });
  const login = async (email) => (await (await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const post = async (url, token, body) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-phone-1', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const admin = await login('om.mahindroo@pluckk.co.in');
  const sourcing = await login('om.mahindroo16@gmail.com');
  assert.equal((await post('/push/test', admin)).status, 409, 'no phone registered yet');
  assert.equal((await post('/push/subscribe', admin, { subscription: { ...subscription, endpoint: 'https://169.254.169.254/x' } })).status, 500, 'non push-service hosts are refused');
  await post('/push/subscribe', admin, { subscription });
  assert.deepEqual((await post('/push/test', admin)).body, { sent: 1, failed: 0 }, 'AC1');
  await post('/push/subscribe', sourcing, { subscription }); // same phone, next login re-links it
  assert.equal((await post('/push/test', admin)).status, 409, 'AC2 old login no longer gets this phone');
  assert.deepEqual((await post('/push/test', sourcing)).body, { sent: 1, failed: 0 }, 'AC2 current login does');
  refusePush = true;
  assert.deepEqual((await post('/push/test', sourcing)).body, { sent: 0, failed: 1 }, 'AC4 a refused alert is not reported as sent');
  refusePush = false;
  assert.deepEqual(pushed, [subscription.endpoint, subscription.endpoint], 'FR-21 both test alerts went to the registered phone by Web Push');
  assert.deepEqual(pushOpts.map((o) => o.urgency), ['high', 'high'], 'FR-36 AC3 every push is sent with urgency high');
});


test('FR-46 AC3: each app open renews a 30-day login; switching the supplier off ends it for good', async (t) => {
  const { ctx, base, login } = await boot(t);
  const admin = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' };
  const v = await ctx.engine.onboardVendor(admin, { name: 'Ramesh', email: 'ramesh@gmail.com' });
  const first = (await login(idToken())).body.token;
  const me = async (token) => fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } });
  const r = await me(first);
  assert.equal(r.status, 200);
  const renewed = (await r.json()).token;
  const days = (jwt.decode(renewed).exp - Date.now() / 1000) / 86400;
  assert.ok(days > 29.9 && days <= 30, `renewed for ${days} days`);
  assert.equal((await me(renewed)).status, 200, 'renewed token works');
  await ctx.engine.updateVendor(admin, v.id, { active: false });
  assert.equal((await me(renewed)).status, 401, 'switched off -> signed out');
  await ctx.engine.updateVendor(admin, v.id, { active: true });
  assert.equal((await me(renewed)).status, 401, 'switched back on -> old login stays ended');
  assert.equal((await login(idToken())).status, 200, 'a fresh sign-in works');
});

test('FR-03 (T-025 prep): pages send the Referrer-Policy Google recommends for the sign-in button, and no Cross-Origin-Opener-Policy that would blank its popup', async (t) => {
  const { base } = await boot(t);
  for (const url of [`${base}/health`, base.replace(/\/api$/, '/')]) {
    const res = await fetch(url);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', url);
    assert.equal(res.headers.get('cross-origin-opener-policy'), null, url);
  }
});
