// T-031 load and timing test (NFR Latency, NFR Time, NFR Persistence). Run: npm run test:load
// Plays every city's Sourcing desk plus 2x the expected suppliers quoting at once, against the real server
// process on MongoDB, then proves:
//   NFR Latency      a quote reaches the city's staff screen and the supplier's own screen in under 2 s
//   NFR Persistence  a hard kill (kill -9) mid-night loses no accepted quote
//   NFR Time         the 05:00 cut-off awards within 2 minutes, also when the server was down at 05:00
// Assumption (no figure in the specs): 50 suppliers per city expected; change EXPECTED_PER_CITY below.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { io as ioClient } from 'socket.io-client';

const EXPECTED_PER_CITY = Number(process.env.LOAD_EXPECTED_PER_CITY || 50);
const PER_CITY = EXPECTED_PER_CITY * 2;
const LINES = 160; // a real city indent has ~163 lines
const CATALOGUE = 30; // lines each supplier carries and quotes
const QUOTE_GAP_MS = Number(process.env.LOAD_QUOTE_GAP_MS || 2000); // each supplier taps "submit" every 2 s
const CITIES = [
  { name: 'Mumbai', close: '05:00' },
  { name: 'Pune', close: '05:00' },
  { name: 'Bangalore', close: '05:02' }, // the server is down at this cut-off (phase 4)
];
const PORT = 4291; // not on fetch's blocked-port list (4190 is)
const BASE = `http://127.0.0.1:${PORT}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const IST = (hhmm) => Date.UTC(2027, 0, 5, Number(hhmm.slice(0, 2)) - 5, Number(hhmm.slice(3)) - 30); // 6 Jan 2027 IST
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);

const desk = (c) => `${c.name.toLowerCase()}.desk@pluckk.in`;
const supplierEmails = CITIES.flatMap((c) => Array.from({ length: PER_CITY }, (_, v) => `${c.name.toLowerCase()}.s${v}@load.test`));
const DEMO_EMAILS = [...CITIES.map(desk), 'om.mahindroo@pluckk.co.in', ...supplierEmails].join(',');

let mongod;
let child = null;
let offset = 0;
const serverNow = () => Date.now() + offset;
const fmt = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(11, 19) + ' IST';

function startServer(extraEnv = {}) {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
      env: { ...process.env, PORT: String(PORT), MONGODB_URI: mongod.getUri(), CLOCK_OFFSET_MS: String(offset), DEMO_EMAILS, ...extraEnv },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const t = setTimeout(() => reject(new Error('server did not start in 180 s')), 180_000);
    child.stdout.on('data', (d) => String(d).includes('READY') && (clearTimeout(t), resolve()));
    child.on('exit', (code) => code && reject(new Error(`server exited ${code}`)));
  });
}
const killServer = (signal) =>
  new Promise((r) => {
    if (child.exitCode !== null || child.signalCode) return r();
    child.removeAllListeners('exit');
    child.once('exit', r);
    child.kill(signal);
  });

async function api(method, url, token, body) {
  const res = await fetch(BASE + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (email) => (await (await fetch(`${BASE}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json());

try {
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });

  // Phase 0: seed (server clock at 00:30 IST, when the indent is uploaded).
  offset = IST('00:30') - Date.now();
  let t0 = Date.now();
  await startServer({ SEED: JSON.stringify({ cities: CITIES, perCity: PER_CITY, lines: LINES, catalogue: CATALOGUE }) });
  console.log(`seeded ${CITIES.length} cities x ${PER_CITY} suppliers, ${LINES} lines each, in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await killServer('SIGTERM');

  // Phase 1: the night. Server clock now 04:57:00 IST; 300 suppliers and 3 desks connect and quote at once.
  offset = IST('04:56') - Date.now();
  await startServer();
  const staff = {};
  for (const c of CITIES) {
    const { token } = await login(desk(c));
    await api('PUT', '/api/me/cities', token, { cities: [c.name] });
    staff[c.name] = { token };
  }
  const { token: admin } = await login('om.mahindroo@pluckk.co.in');
  const indents = {};
  for (const c of CITIES) indents[c.name] = (await api('GET', `/api/staff/board?city=${c.name}`, staff[c.name].token)).json.indent.id;
  const suppliers = [];
  for (const email of supplierEmails) {
    const r = await login(email);
    suppliers.push({ email, token: r.token, vendor_id: r.user.vendor_id, city: CITIES.find((c) => email.startsWith(c.name.toLowerCase())).name });
  }
  const pending = new Map(); // vendor|sku -> { t0, rate, qty, staffMs, ownMs }
  const sockets = [];
  const bytes = { staff: [], supplier: [] };
  const watchers = new Set(); // (supplier, board, arrivalMs) for the award and release timings
  const connect = (token, city, onBoard) =>
    new Promise((resolve) => {
      const s = ioClient(BASE, { auth: { token, city }, transports: ['websocket'], reconnection: true });
      sockets.push(s);
      s.on('board', onBoard);
      s.once('board', () => resolve(s));
    });
  for (const c of CITIES)
    await connect(staff[c.name].token, c.name, (b) => {
      const now = Date.now();
      if (c.name === 'Mumbai') bytes.staff.push(JSON.stringify(b).length);
      for (const item of b.items || [])
        for (const q of item.quotes || []) {
          const p = pending.get(`${q.vendor_id}|${item.sku_code}`);
          if (p && p.staffMs === undefined && q.rate === p.rate && q.qty === p.qty) p.staffMs = now - p.t0;
        }
      staff[c.name].last = b;
      for (const w of watchers) w(null, b, now, c.name);
    });
  await Promise.all(
    suppliers.map((s, i) =>
      connect(s.token, s.city, (b) => {
        const now = Date.now();
        if (i === 0) bytes.supplier.push(JSON.stringify(b).length);
        for (const item of b.items || []) {
          const p = item.my_quote && pending.get(`${s.vendor_id}|${item.sku_code}`);
          if (p && p.ownMs === undefined && item.my_quote.rate === p.rate && item.my_quote.qty === p.qty) p.ownMs = now - p.t0;
        }
        s.board = b;
        for (const w of watchers) w(s, b, now);
      }),
    ),
  );
  console.log(`${sockets.length} live screens connected at ${fmt(serverNow())}`);

  // Each supplier's catalogue lines (from its own board), then the burst.
  const mine = await Promise.all(suppliers.map(async (s) => (await api('GET', `/api/vendor/board?city=${s.city}`, s.token)).json.items.filter((i) => i.in_catalogue).map((i) => i.sku_code)));
  const accepted = [];
  const refused = [];
  let rnd = 11;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  t0 = Date.now();
  await Promise.all(
    suppliers.map(async (s, i) => {
      await sleep(rand() * QUOTE_GAP_MS); // suppliers do not all tap in the same millisecond
      for (const sku of mine[i]) {
        const rate = Math.round((18 + rand() * 12) * 100) / 100;
        const qty = 10 + Math.floor(rand() * 60);
        const key = `${s.vendor_id}|${sku}`;
        const p = { t0: Date.now(), rate, qty };
        pending.set(key, p);
        const r = await api('POST', '/api/vendor/quotes', s.token, { indent_id: indents[s.city], sku_code: sku, rate, qty });
        p.httpMs = Date.now() - p.t0;
        p.ok = r.status === 200;
        (r.status === 200 ? accepted : refused).push({ ...s, sku, rate, qty, status: r.status, error: r.json?.error });
        await sleep(QUOTE_GAP_MS);
      }
    }),
  );
  const burstS = (Date.now() - t0) / 1000;
  await sleep(3000); // let the last pushes arrive
  const all = [...pending.values()];
  const http = all.map((p) => p.httpMs);
  const ok = all.filter((p) => p.ok); // screens can only show quotes the server accepted
  const staffLat = ok.map((p) => p.staffMs ?? Infinity);
  const ownLat = ok.map((p) => p.ownMs ?? Infinity);
  console.log(`burst: ${all.length} quotes from ${suppliers.length} suppliers in ${burstS.toFixed(0)} s (${(all.length / burstS).toFixed(0)}/s), ending ${fmt(serverNow())}`);
  console.log(`  submit reply  p50 ${pct(http, 50)} ms  p95 ${pct(http, 95)} ms  max ${Math.max(...http)} ms`);
  console.log(`  staff screen  p50 ${pct(staffLat, 50)} ms  p95 ${pct(staffLat, 95)} ms  max ${Math.max(...staffLat)} ms`);
  console.log(`  own screen    p50 ${pct(ownLat, 50)} ms  p95 ${pct(ownLat, 95)} ms  max ${Math.max(...ownLat)} ms`);
  console.log(`  board size: staff ${(pct(bytes.staff, 50) / 1024).toFixed(0)} KB (${bytes.staff.length} pushes), supplier ${(pct(bytes.supplier, 50) / 1024).toFixed(0)} KB (${bytes.supplier.length} pushes)`);
  check('T-031 accepted every quote', refused.length === 0, `${accepted.length} accepted, ${refused.length} refused ${refused.slice(0, 3).map((r) => `${r.status} ${r.error}`).join('; ')}`);
  check('NFR Latency: quote on the city staff screen < 2 s (every quote)', Math.max(...staffLat) < 2000, `max ${Math.max(...staffLat)} ms, p95 ${pct(staffLat, 95)} ms`);
  check("NFR Latency: quote on the supplier's own screen < 2 s (every quote)", Math.max(...ownLat) < 2000, `max ${Math.max(...ownLat)} ms, p95 ${pct(ownLat, 95)} ms`);
  check('T-031 burst finished before the 05:00 cut-off', serverNow() < IST('05:00') - 20_000, `ended ${fmt(serverNow())}`);

  // Phase 2: hard kill mid-night, start again, every accepted quote still there.
  await killServer('SIGKILL');
  t0 = Date.now();
  await startServer();
  const restartS = ((Date.now() - t0) / 1000).toFixed(1);
  let missing = 0;
  for (const c of CITIES) {
    const b = (await api('GET', `/api/staff/board?city=${c.name}`, staff[c.name].token)).json;
    const have = new Set(b.items.flatMap((it) => it.quotes.map((q) => `${q.vendor_id}|${it.sku_code}|${q.rate}|${q.qty}`)));
    missing += accepted.filter((a) => a.city === c.name && !have.has(`${a.vendor_id}|${a.sku}|${a.rate}|${a.qty}`)).length;
  }
  check('NFR Persistence: kill -9 mid-night loses no accepted quote', missing === 0, `${accepted.length - missing}/${accepted.length} present after restart (back up in ${restartS} s)`);

  // Phase 2b (QA T-031): kill -9 in the middle of a burst, with writes in flight. Every quote the server answered
  // 200 to must be there after the restart; a quote cut off without a reply may or may not be.
  const mumbai = suppliers.filter((s) => s.city === 'Mumbai');
  const answered = [];
  let killed = false;
  const burst = Promise.all(
    mumbai.map(async (s) => {
      const i = suppliers.indexOf(s);
      for (const sku of mine[i]) {
        if (killed) return;
        const rate = Math.round((31 + rand() * 5) * 100) / 100;
        const r = await api('POST', '/api/vendor/quotes', s.token, { indent_id: indents.Mumbai, sku_code: sku, rate, qty: 15 }).catch(() => null);
        if (r?.status === 200) answered.push({ vendor_id: s.vendor_id, sku, rate });
        await sleep(rand() * 300);
      }
    }),
  );
  await sleep(2000);
  killed = true;
  await killServer('SIGKILL');
  await burst;
  await startServer();
  {
    const b = (await api('GET', '/api/staff/board?city=Mumbai', staff.Mumbai.token)).json;
    const have = new Set(b.items.flatMap((it) => it.quotes.map((q) => `${q.vendor_id}|${it.sku_code}|${q.rate}`)));
    const lost = answered.filter((a) => !have.has(`${a.vendor_id}|${a.sku}|${a.rate}`));
    check('NFR Persistence: kill -9 during a burst loses no answered quote', answered.length > 50 && lost.length === 0, `${answered.length - lost.length}/${answered.length} answered quotes present after restart`);
  }

  // Phase 3: cut-off with the server running (Mumbai, Pune 05:00).
  const lockedAt = async (city) => {
    const b = (await api('GET', `/api/staff/board?city=${city}`, admin)).json;
    return b.items.every((i) => i.locked_at) ? b : null;
  };
  const waitLocked = async (city, deadline) => {
    for (;;) {
      const b = await lockedAt(city);
      if (b) return { at: serverNow(), board: b };
      if (serverNow() > deadline) return null;
      await sleep(1000);
    }
  };
  // NFR Latency (award): each supplier screen's arrival time of its awarded board, measured from the lock.
  const fiveAm = suppliers.filter((s) => CITIES.find((c) => c.name === s.city).close === '05:00');
  watchers.add((s, b, now) => {
    if (!s || s.awardMs !== undefined || !b.items?.length || !b.items.every((i) => i.locked_at)) return;
    s.awardMs = now + offset - Math.max(...b.items.map((i) => Date.parse(i.locked_at)));
  });
  for (let i = 0; i < 60 && !sockets.every((x) => x.connected); i++) await sleep(1000); // socket.io retries with back-off
  check('T-031 every screen reconnected after the kill -9', sockets.every((x) => x.connected), `${sockets.filter((x) => x.connected).length}/${sockets.length} connected at ${fmt(serverNow())}`);
  while (serverNow() < IST('05:00')) await sleep(500);
  for (const c of CITIES.filter((x) => x.close === '05:00')) {
    const r = await waitLocked(c.name, IST('05:00') + 150_000);
    const lag = r ? (r.at - IST('05:00')) / 1000 : Infinity;
    const awarded = r ? r.board.items.every((i) => {
      const offered = i.quotes.filter((q) => q.status === 'ACTIVE').reduce((s, q) => s + q.qty, 0);
      const got = i.quotes.reduce((s, q) => s + (q.awarded_qty || 0), 0);
      return Math.abs(got - Math.min(i.required_qty, offered)) < 1e-6;
    }) : false;
    check(`NFR Time: ${c.name} 05:00 cut-off awarded within 2 min (server running)`, lag <= 120 && awarded, `all ${LINES} lines locked ${lag.toFixed(0)} s after 05:00; awards = min(required, offered) on every line: ${awarded}`);
  }
  await sleep(3000);
  const awardLat = fiveAm.map((s) => s.awardMs ?? Infinity);
  check('NFR Latency: award reaches every open supplier screen < 2 s', Math.max(...awardLat) < 2000, `${awardLat.filter(Number.isFinite).length}/${fiveAm.length} screens, max ${Math.max(...awardLat)} ms after the lock, p95 ${pct(awardLat, 95)} ms`);

  // NFR Latency (release): a supplier releases a fully covered line; the staff screen, the releaser and every other
  // supplier who sees that line must show it (the gap reopens for Round 2) in under 2 s.
  const mum = (await api('GET', '/api/staff/board?city=Mumbai', admin)).json;
  const line = mum.items.find((i) => i.remaining_qty === 0 && i.awards.length >= 2);
  const award = line.awards[0];
  const releaser = suppliers.find((s) => s.vendor_id === award.vendor_id);
  const others = suppliers.filter((s) => s !== releaser && s.city === 'Mumbai' && s.board?.items.some((i) => i.sku_code === line.sku_code));
  const seen = new Map();
  const tRel = Date.now();
  watchers.add((s, b, now, staffCity) => {
    const key = s ? s.email : `staff:${staffCity}`;
    if (seen.has(key) || (staffCity && staffCity !== 'Mumbai')) return;
    const it = b.items?.find((i) => i.sku_code === line.sku_code);
    if (!it) return;
    const shows = !s ? it.awards.some((a) => a.id === award.id && a.released_qty > 0) : s === releaser ? it.my_awards.some((a) => a.id === award.id && a.released_qty > 0) : it.remaining_qty > 0;
    if (shows) seen.set(key, now - tRel);
  });
  const rel = await api('POST', '/api/vendor/release', releaser.token, { award_id: award.id, reason: 'Load test release' });
  await sleep(3000);
  const want = ['staff:Mumbai', releaser.email, ...others.map((s) => s.email)];
  const relLat = want.map((k) => seen.get(k) ?? Infinity);
  check('NFR Latency: release reaches the staff screen and every supplier screen showing the line < 2 s', rel.status === 200 && Math.max(...relLat) < 2000, `release ${rel.status}; ${relLat.filter(Number.isFinite).length}/${want.length} screens, max ${Math.max(...relLat)} ms`);

  // Phase 4: server down across Bangalore's 05:02 cut-off; it awards on start-up.
  while (serverNow() < IST('05:01') + 30_000) await sleep(500);
  const awardsOf = async () => {
    const out = [];
    for (const city of ['Mumbai', 'Pune']) for (const it of (await api('GET', `/api/staff/board?city=${city}`, admin)).json.items) for (const a of it.awards) out.push(`${a.id}|${a.qty}|${a.released_qty}`);
    return out.sort().join(',');
  };
  const awardsBefore = await awardsOf();
  await killServer('SIGKILL');
  while (serverNow() < IST('05:02') + 20_000) await sleep(500); // down at the cut-off
  await startServer();
  const r = await waitLocked('Bangalore', IST('05:02') + 150_000);
  const lag = r ? (r.at - IST('05:02')) / 1000 : Infinity;
  check('NFR Persistence: Mumbai and Pune awards unchanged after a kill -9 and restart', awardsBefore.length > 0 && (await awardsOf()) === awardsBefore, `${awardsBefore.split(',').length} awards compared`);
  check('NFR Time: Bangalore 05:02 cut-off awarded within 2 min although the server was down at 05:02', lag <= 120, `locked ${lag.toFixed(0)} s after 05:02 (server back ${((serverNow() - IST('05:02')) / 1000).toFixed(0)} s after it)`);

  for (const s of sockets) s.close();
} catch (e) {
  check('T-031 run completed', false, `${e.stack || e}${e.cause ? `\n  cause: ${e.cause.stack || e.cause}` : ''}`);
} finally {
  if (child) await killServer('SIGKILL').catch(() => {});
  await mongod?.stop().catch(() => {});
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed (${EXPECTED_PER_CITY} expected suppliers per city, tested with ${PER_CITY}; ${CITIES.length} cities; ${LINES} lines; ${CATALOGUE} quotes each)`);
process.exit(failed.length ? 1 : 0);
