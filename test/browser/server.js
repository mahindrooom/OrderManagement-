// T-022: the real app (built client + server) on a throwaway JSON store, with a clock the browser test moves.
// Started by playwright.config.js; never used in production.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../../server/config.js';
import { createApp } from '../../server/app.js';
import jwt from 'jsonwebtoken';

export const ADMIN = 'om.mahindroo@pluckk.co.in';
export const SOURCING = 'night.desk@pluckk.in';
export const SUPPLIERS = ['v1@supplier.test', 'v2@supplier.test', 'v3@supplier.test'];
export const PUNE_SOURCING = 'pune.desk@pluckk.in';
export const PUNE_SUPPLIER = 'v4@supplier.test';
const GOOGLE_CLIENT = 'browser-test.apps.googleusercontent.com';

// Stands in for Google's sign-in script: its button asks the test server for a token signed like Google's
// (for the email in window.__googleEmail) and hands it to the page's callback. Tests never call real Google.
const GOOGLE_STUB = `window.google = { accounts: { id: {
  initialize(o) { window.__googleCallback = o.callback; },
  renderButton(el) { const b = document.createElement('button'); b.textContent = 'Sign in with Google (test)';
    b.onclick = async () => window.__googleCallback({ credential: (await (await fetch('/__test/google-token?email=' + encodeURIComponent(window.__googleEmail), { method: 'POST' })).json()).token });
    el.appendChild(b); },
  prompt() {} } } };`;

/** A new browser window (own login) whose Google sign-in script is the stub above. */
export async function openPage(browser, device = {}) {
  const ctx = await browser.newContext(device);
  await ctx.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: GOOGLE_STUB }));
  return ctx.newPage();
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-browser-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: GOOGLE_CLIENT, sourcingEmails: [SOURCING, PUNE_SOURCING], demoLogins: [ADMIN, SOURCING, ...SUPPLIERS, PUNE_SOURCING, PUNE_SUPPLIER], port: Number(process.env.PORT || 4173) };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST, 1 Dec 2026
  const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); // plays Google's signing key
  const jwk = { ...google.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const ctx = await createApp(cfg, { clock: () => now, log: { info() {}, warn() {}, error: console.error, log() {} }, fetchJwks: async () => ({ keys: [jwk], maxAge: 3600 }), sendPush: async () => ({ statusCode: 201 }) }); // never a real push service

  // Night setup the browser test does not exercise: three Mumbai potato/onion suppliers and one Pune potato supplier (Sourcing picks its city on screen).
  const admin = { id: 'setup', email: ADMIN, role: 'ADMIN' };
  for (const [i, email] of SUPPLIERS.entries()) {
    await ctx.engine.onboardVendor(admin, { name: `Vendor V${i + 1}`, email, phone: '+919800000000', cities: ['Mumbai'], supplied_skus: ['PLK-VEG-POT-01', 'PLK-VEG-ONI-02'] });
  }
  await ctx.engine.onboardVendor(admin, { name: 'Vendor V4', email: PUNE_SUPPLIER, phone: '+919800000000', cities: ['Pune'], supplied_skus: ['PLK-VEG-POT-01'] });

  // Test-only hook: move the clock and run the scheduler's cut-off check, as the real scheduler does every 10 s.
  ctx.app.post('/__test/clock', async (req, res) => {
    now = Date.parse(req.query.to);
    await ctx.engine.tick();
    res.json({ now: new Date(now).toISOString() });
  });

  // Test-only hook: a Google-style ID token for any email (used by GOOGLE_STUB). POST, because GETs fall to the app's page route.
  ctx.app.post('/__test/google-token', (req, res) => {
    const email = String(req.query.email);
    res.json({ token: jwt.sign({ iss: 'https://accounts.google.com', aud: GOOGLE_CLIENT, sub: `g-${email}`, email, email_verified: true }, google.privateKey, { algorithm: 'RS256', keyid: 'k1', expiresIn: '1h' }) });
  });

  ctx.server.listen(cfg.port, '127.0.0.1', () => console.log(`[browser-test] app on http://127.0.0.1:${cfg.port} (data ${dir})`));
}
