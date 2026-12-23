// T-031 load test: the app as a separate process, so the driver can kill it (kill -9) and start it again
// mid-night. Its clock runs CLOCK_OFFSET_MS ahead of real time, so a 05:00 IST cut-off arrives in minutes.
// Env: PORT, MONGODB_URI, CLOCK_OFFSET_MS, SEED (JSON {cities, perCity, lines, catalogue}), DEMO_EMAILS (comma list).
import { config } from '../../server/config.js';
import { createApp } from '../../server/app.js';
import { validateIndentRows } from '../../server/domain/indentParse.js';

const ADMIN = { id: 'load-admin', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Load test' };
const offset = Number(process.env.CLOCK_OFFSET_MS || 0);
const cfg = {
  ...config,
  mongoUri: process.env.MONGODB_URI,
  mongoDb: 'pluckk_load',
  demoMode: false,
  otpDevEcho: false,
  smtp: { url: '' },
  demoLogins: (process.env.DEMO_EMAILS || '').split(',').filter(Boolean),
  sourcingEmails: (process.env.DEMO_EMAILS || '').split(',').filter((e) => e.endsWith('@pluckk.in')),
  port: Number(process.env.PORT),
  schedulerMs: 10_000, // production default
};
const log = { info() {}, warn() {}, error: (...a) => console.error('[server]', ...a), log() {} };
const ctx = await createApp(cfg, { clock: () => Date.now() + offset, log, sendPush: async () => ({ statusCode: 201 }) });

if (process.env.SEED) {
  const { cities, perCity, lines, catalogue } = JSON.parse(process.env.SEED);
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: cities.map((c) => ({ name: c.name, close_time_ist: c.close, arrival_cutoff_ist: '08:30', delivery_hub: `${c.name} hub`, rules: [] })) });
  const skus = Array.from({ length: lines }, (_, i) => ({ sku_code: `LOAD-${String(i).padStart(4, '0')}`, item_name: `Load product ${i}`, unit: i % 3 ? 'kg' : 'ea' }));
  await engine.importSkus(ADMIN, skus);
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (const c of cities) {
    for (let v = 0; v < perCity; v++) {
      const email = `${c.name.toLowerCase()}.s${v}@load.test`;
      const vendor = await engine.onboardVendor(ADMIN, { name: `${c.name} supplier ${v}`, email, phone: `+9198${String(c.name.length * 1000 + v).padStart(8, '0')}`, cities: [c.name] });
      const pick = new Set();
      while (pick.size < catalogue) pick.add(skus[Math.floor(rand() * lines)].sku_code);
      await engine.setCatalog(ADMIN, vendor.id, [...pick]);
    }
    const rows = validateIndentRows(skus.map((s) => ({ sku_code: s.sku_code, item_name: s.item_name, unit: s.unit, required_qty: 100 })), engine.skuMap()).rows;
    await engine.createIndent(ADMIN, { rows, city: c.name });
  }
}
ctx.startScheduler();
ctx.server.listen(cfg.port, '127.0.0.1', () => console.log('READY'));
