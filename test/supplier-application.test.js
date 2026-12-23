// FR-32 (D-007): unknown supplier applies after Google sign-in; Sourcing/Admin approve or reject.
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
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...google.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const idToken = (claims) =>
  jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, email_verified: true, ...claims }, google.privateKey, { algorithm: 'RS256', keyid: 'k1', expiresIn: '1h' });
const FORM = { name: 'Kisan Agro', contact_person: 'Ravi', phone: '+91 98200 12345', cities: ['Mumbai'], supplies: 'Onion, potato, garlic', notes: 'Vashi APMC', vendor_form_submitted: true };

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', sourcingEmails: ['desk@pluckk.in'], demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: CLIENT_ID, otpIpLimit: 1000 };
  const ctx = await createApp(cfg, { log: quietLog, fetchJwks: async () => ({ keys: [jwk], maxAge: 3600 }) });
  t.after(() => ctx.close().catch(() => {}));
  await new Promise((r) => ctx.server.listen(0, r));
  const base = `http://127.0.0.1:${ctx.server.address().port}/api`;
  const call = async (method, url, body, token) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const google = (email, sub) => call('POST', '/auth/google', { credential: idToken({ email, sub }) });
  return { ctx, call, google };
}

test('FR-32 AC1-AC5: apply, pending, reject with reason, re-apply, approve, then sign in as supplier', async (t) => {
  const { call, google, ctx } = await boot(t);
  const staffToken = (await call('POST', '/auth/google', { credential: idToken({ email: 'desk@pluckk.in', sub: 'g-staff', hd: 'pluckk.in' }) })).body.token;
  await call('PUT', '/me/cities', { cities: ['Mumbai'] }, staffToken); // FR-40

  // AC1: unknown Google account -> no session, apply pass
  const first = await google('kisan@gmail.com', 'g-k');
  assert.equal(first.status, 403);
  assert.equal(first.body.token, undefined);
  assert.equal(first.body.application.status, 'NONE');
  const pass = first.body.application.apply_token;

  // AC2: submit with the pass; second submit while pending refused; staff alerted (audit)
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: FORM })).status, 200);
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: FORM })).status, 409);
  // AC3: pending -> "being reviewed", still no session
  const pending = await google('kisan@gmail.com', 'g-k');
  assert.deepEqual([pending.status, pending.body.application.status, pending.body.token], [403, 'PENDING', undefined]);

  // AC4: staff list + reject needs a reason; supplier-side cannot review
  const list = (await call('GET', '/staff/applications', null, staffToken)).body.applications;
  assert.equal(list.length, 1);
  assert.equal(list[0].google_sub, undefined, 'Google id is not exposed');
  const id = list[0].id;
  assert.equal((await call('POST', `/staff/applications/${id}/review`, { action: 'REJECT' }, staffToken)).status, 400);
  assert.equal((await call('POST', `/staff/applications/${id}/review`, { action: 'REJECT', note: 'Need GST certificate' }, staffToken)).status, 200);
  const rejected = await google('kisan@gmail.com', 'g-k');
  assert.deepEqual([rejected.body.application.status, rejected.body.application.previous.reason], ['NONE', 'Need GST certificate']);

  // AC3: re-apply after rejection, then AC4 approve
  assert.equal((await call('POST', '/auth/apply', { apply_token: rejected.body.application.apply_token, form: { ...FORM, notes: 'GST attached' } })).status, 200);
  const id2 = (await call('GET', '/staff/applications', null, staffToken)).body.applications.find((a) => a.status === 'PENDING').id;
  const ok = await call('POST', `/staff/applications/${id2}/review`, { action: 'APPROVE' }, staffToken);
  assert.equal(ok.body.status, 'APPROVED');
  const vendor = ctx.engine.vendor(ok.body.vendor_id);
  assert.deepEqual([vendor.name, vendor.phone, vendor.cities, vendor.active], ['Kisan Agro', '+91 98200 12345', ['Mumbai'], true]);

  // AC5: the same Google sign-in now creates a supplier session
  const inside = await google('kisan@gmail.com', 'g-k');
  assert.deepEqual([inside.status, inside.body.user.role], [200, 'VENDOR']);
  // AC4: a supplier cannot review applications
  assert.equal((await call('GET', '/staff/applications', null, inside.body.token)).status, 403);
  const audit = ctx.store.recentAudit.map((a) => a.type);
  for (const type of ['APPLICATION_SUBMITTED', 'APPLICATION_REJECTED', 'APPLICATION_APPROVED']) assert.ok(audit.includes(type), type);
});

test('FR-32 AC2: a forged or expired apply pass is refused; bad form fields are rejected', async (t) => {
  const { call, google } = await boot(t);
  const forged = jwt.sign({ purpose: 'apply', email: 'someone@gmail.com', sub: 'x' }, 'not-the-server-secret');
  assert.equal((await call('POST', '/auth/apply', { apply_token: forged, form: FORM })).status, 401);
  assert.equal((await call('POST', '/auth/apply', { apply_token: idToken({ email: 'a@gmail.com' }), form: FORM })).status, 401, 'a Google token is not an apply pass');
  const pass = (await google('new@gmail.com', 'g-n')).body.application.apply_token;
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: { ...FORM, phone: 'abc' } })).status, 400);
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: { ...FORM, name: '' } })).status, 400);
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: { ...FORM, name: { x: 1 } } })).status, 400, 'non-text name');
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: { ...FORM, cities: [] } })).status, 400, 'no city');
});

test('FR-32 AC2/AC4: expired pass refused; pass is not a session; approval links a supplier onboarded meanwhile', async (t) => {
  const { ctx, call, google } = await boot(t);
  const expired = jwt.sign({ purpose: 'apply', email: 'late@gmail.com', sub: 'g-l', exp: Math.floor(Date.now() / 1000) - 5 }, ctx.auth.secret);
  assert.equal((await call('POST', '/auth/apply', { apply_token: expired, form: FORM })).status, 401, 'expired pass');
  const pass = (await google('late@gmail.com', 'g-l')).body.application.apply_token;
  assert.equal((await call('GET', '/vendor/board', null, pass)).status, 401, 'apply pass is not a session');
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: FORM })).status, 200);
  const admin = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN' };
  const v = await ctx.engine.onboardVendor(admin, { name: 'Late Traders', email: 'late@gmail.com' });
  const appId = ctx.store.all('applications')[0].id;
  const r = await ctx.engine.reviewApplication(admin, appId, { action: 'APPROVE' });
  assert.deepEqual([r.status, r.vendor_id], ['APPROVED', v.id]);
  assert.equal(ctx.engine.vendor(v.id).application_profile.supplies, FORM.supplies, 'form data kept on the supplier');
});

test('FR-34 AC1/AC2: login config offers the vendor onboarding form; applying needs the form ticked as submitted', async (t) => {
  const { call, google } = await boot(t);
  const cfg = (await call('GET', '/auth/config')).body;
  assert.match(cfg.vendor_form_url, /^https:\/\/forms\.zohopublic\.in\//, 'AC1 form link');
  const pass = (await google('zoho@gmail.com', 'g-z')).body.application.apply_token;
  const r = await call('POST', '/auth/apply', { apply_token: pass, form: { ...FORM, vendor_form_submitted: false } });
  assert.equal(r.status, 400, 'AC2 not ticked');
  assert.match(r.body.error, /onboarding form/);
  assert.equal((await call('POST', '/auth/apply', { apply_token: pass, form: FORM })).status, 200, 'AC2 ticked');
  const pending = (await google('zoho@gmail.com', 'g-z')).body.application;
  assert.equal(pending.status, 'PENDING', 'pending after applying (screen: screens.spec.js)');
  assert.equal(pending.email, 'zoho@gmail.com', 'FR-34 AC3 the pending reply carries the verified email for the form link');
});
