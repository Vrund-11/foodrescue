import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger, loadDotEnvFile, loadEnv } from '@foodrescue/config';

export const WORKER_QUEUES = [
  'outbox-relay',
  'expiry',
  'matching',
  'notifications',
  'pickup',
  'analytics',
  'cleanup',
] as const;

export type WorkerQueueName = (typeof WORKER_QUEUES)[number];

export async function startWorker(): Promise<void> {
  loadDotEnvFile();
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, name: 'foodrescue-worker' });
  logger.info({ queues: WORKER_QUEUES }, 'FoodRescue worker stub initialized');
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]!) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  startWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
