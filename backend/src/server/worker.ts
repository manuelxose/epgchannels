/**
 * Background worker entry point: the scheduled jobs (guide refresh, source
 * verification…) without an HTTP port.
 *
 * Production runs exactly one worker (`streaming-worker.service`) and the API
 * with `JOBS_ENABLED=false`, so restarting or scaling the API never runs a job
 * twice. `JOBS_ENABLED` is ignored here: starting the worker is the intent.
 */
import { loadConfig } from '../config/config.js';
import { initCliEnvironment } from '../scripts/cli-env.js';
import { ensureIndexes } from '../infrastructure/schema.js';
import { createContext } from './bootstrap.js';
import { startJobs, stopJobs } from '../jobs/scheduler.js';

async function main(): Promise<void> {
  initCliEnvironment();
  const config = { ...loadConfig(), JOBS_ENABLED: true };
  const context = await createContext(config);
  await ensureIndexes(context.database.db);
  startJobs(config, context);
  context.logger.info({ cache: context.cache.enabled ? 'redis' : 'disabled' }, 'tdt-worker started');

  const shutdown = async (signal: string): Promise<void> => {
    context.logger.info({ signal }, 'worker shutting down');
    stopJobs();
    await context.cache.close();
    await context.database.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error(JSON.stringify({ level: 'fatal', message: 'tdt-worker failed to start', error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
});
