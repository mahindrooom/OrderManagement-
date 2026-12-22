// Composition root, separated from index.js so tests can boot a full app on a temp data file.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createStore } from './store/index.js';
import { Engine } from './services/engine.js';
import { Auth } from './services/auth.js';
import { Notifier, Mailer } from './services/notifier.js';
import { buildRouter } from './http/routes.js';
import { attachRealtime } from './realtime.js';
import { seed } from './seed.js';

export async function createApp(cfg, { clock, log = console, fetchJwks, sendPush } = {}) {
  const store = await createStore(cfg);
  await seed(store, { demo: cfg.demoMode });

  const notifier = new Notifier({ store, cfg, log, ...(sendPush ? { sendPush } : {}) });
  const engine = new Engine({ store, notifier, clock, log });
  const mailer = new Mailer(cfg);
  const hasMail = await mailer.init();
  const auth = new Auth({ store, cfg, mailer: hasMail ? mailer : null, engine, log, ...(fetchJwks ? { fetchJwks } : {}) });
  await auth.init();
  await notifier.init();
  await engine.migrate();

  if (cfg.isProd && !cfg.mongoUri) log.warn('[boot] Production without MONGODB_URI: data will be lost when the host restarts its disk.');
  if (cfg.isProd && cfg.otpDevEcho) log.warn('[boot] OTP_DEV_ECHO is on in production — login codes are returned to the browser. Turn it off.');
  if (cfg.demoLogins.length) log.warn(`[boot] Demo logins are ON with no passcode: anyone with the link can enter as ${cfg.demoLogins.join(', ')}. Empty DEMO_LOGINS to turn off.`);
  if (!hasMail) log.info(`[boot] SMTP not configured. ${cfg.otpDevEcho ? 'Login codes are shown on screen (dev mode).' : 'Email-code login is off; sign-in is Google (D-004).'}`);

  const app = express();
  app.disable('x-powered-by');
  // Trust X-Forwarded-For only behind a proxy that rewrites it (Render measured 3 hops, see render.yaml);
  // otherwise a client could fake its IP and bypass the login-code limit (FR-30).
  app.set('trust proxy', cfg.trustProxy);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // Google's recommendation for the Sign In With Google script (T-025)
    res.setHeader('X-Frame-Options', 'DENY'); // no clickjacking of the login page
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    if (cfg.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use('/api', buildRouter({ engine, auth, notifier, store, cfg, emailLogin: hasMail || cfg.otpDevEcho }));

  const dist = path.join(cfg.rootDir, 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, setHeaders: (res, p) => p.endsWith('sw.js') && res.setHeader('Cache-Control', 'no-cache') }));
    app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  const server = http.createServer(app);
  const io = attachRealtime(server, { engine, auth, notifier, corsOrigin: process.env.CORS_ORIGIN || null });

  let interval = null;
  const startScheduler = () => {
    const run = () => engine.tick().catch((e) => log.error('[scheduler]', e));
    run(); // catch up immediately if the server slept through the cut-off
    interval = setInterval(run, cfg.schedulerMs);
  };
  const close = async () => {
    clearInterval(interval);
    io.close();
    await new Promise((r) => server.close(() => r()));
    await store.close();
  };
  return { app, server, io, store, engine, auth, notifier, startScheduler, close };
}
