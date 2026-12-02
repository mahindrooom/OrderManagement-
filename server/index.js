import { config } from './config.js';
import { createApp } from './app.js';

const ctx = await createApp(config);
ctx.server.listen(config.port, () => {
  console.log(`[boot] Pluckk procurement engine on http://localhost:${config.port} · store: ${ctx.store.kind}`);
});
ctx.startScheduler();

const shutdown = async (sig) => {
  console.log(`[boot] ${sig} received, flushing data and shutting down`);
  await ctx.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
