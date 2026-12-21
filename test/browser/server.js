// T-022: the real app (built client + server) on a throwaway JSON store, with a clock the browser test moves.
// Started by playwright.config.js; never used in production.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../../server/config.js';
import { createApp } from '../../server/app.js';

export const ADMIN = 'om.mahindroo@pluckk.co.in';
export const SOURCING = 'night.desk@pluckk.in';
export const SUPPLIERS = ['v1@supplier.test', 'v2@supplier.test', 'v3@supplier.test'];
export const PUNE_SOURCING = 'pune.desk@pluckk.in';
export const PUNE_SUPPLIER = 'v4@supplier.test';

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-browser-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, googleClientId: '', demoLogins: [ADMIN, SOURCING, ...SUPPLIERS, PUNE_SOURCING, PUNE_SUPPLIER], port: Number(process.env.PORT || 4173) };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST, 1 Dec 2026
  const ctx = await createApp(cfg, { clock: () => now, log: { info() {}, warn() {}, error: console.error, log() {} } });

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

  ctx.server.listen(cfg.port, '127.0.0.1', () => console.log(`[browser-test] app on http://127.0.0.1:${cfg.port} (data ${dir})`));
}
