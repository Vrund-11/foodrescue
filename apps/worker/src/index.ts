import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { Pool } from 'pg';
import { ensureDeadLetterTable } from './dlq.js';
import { createWorkerLogger } from './logger.js';
import { OutboxRelay } from './outbox-relay.js';
import { createBullQueuesAndWorkers } from './queues.js';
import { QUEUE_NAMES } from './types.js';

export const WORKER_QUEUES = ['outbox-relay', ...QUEUE_NAMES] as const;

export type WorkerQueueName = (typeof WORKER_QUEUES)[number];

export interface WorkerRuntime {
  shutdown: (signal?: string) => Promise<void>;
}

export async function startWorker(): Promise<WorkerRuntime> {
  loadDotEnvFile();
  const env = loadEnv();
  const logger = createWorkerLogger({ level: env.LOG_LEVEL, name: 'foodrescue-worker' });

  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  await ensureDeadLetterTable(pool);

  const redisPub = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const bullConnection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  });

  const isProd = env.NODE_ENV === 'production';
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: isProd && env.SMTP_PORT === 465,
    requireTLS: isProd,
    ignoreTLS: !isProd,
  });

  const runtimeQueues = createBullQueuesAndWorkers({
    connection: bullConnection,
    pool,
    redis: redisPub,
    transporter,
    env,
    logger,
  });

  await runtimeQueues.registerSchedulers();

  const outboxRelay = new OutboxRelay({
    pool,
    queues: runtimeQueues.queues,
    redis: redisPub,
    logger,
  });
  outboxRelay.start();

  logger.info({ queues: WORKER_QUEUES }, 'FoodRescue worker started');

  let shuttingDown = false;
  const shutdown = async (signal = 'SIGTERM'): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    logger.info({ signal }, 'Shutting down FoodRescue worker gracefully');

    await outboxRelay.stop();
    await runtimeQueues.closeAll();
    transporter.close();
    await Promise.allSettled([redisPub.quit(), bullConnection.quit(), pool.end()]);
    logger.info('FoodRescue worker shutdown complete');
  };

  const onSigInt = () => {
    void shutdown('SIGINT').finally(() => process.exit(0));
  };
  const onSigTerm = () => {
    void shutdown('SIGTERM').finally(() => process.exit(0));
  };

  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  return { shutdown };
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
