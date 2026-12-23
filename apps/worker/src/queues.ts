import type { AppEnv } from '@foodrescue/config';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Transporter } from 'nodemailer';
import type { Logger } from 'pino';
import { recordDeadLetterJob } from './dlq.js';
import { runAnalyticsJob, type AnalyticsJobData } from './handlers/analytics.js';
import { runCleanupSweep } from './handlers/cleanup.js';
import { runExpirySweep, type ExpiryJobData } from './handlers/expiry.js';
import { runMatchingJob, type MatchingJobData } from './handlers/matching.js';
import { runNotificationJob, type NotificationJobData } from './handlers/notifications.js';
import { runPickupEscalationSweep, type PickupJobData } from './handlers/pickup.js';
import {
  DLQ_QUEUE_NAMES,
  QUEUE_NAMES,
  type PoolLike,
  type QueueMap,
  type QueueName,
  type RedisLike,
} from './types.js';

export interface WorkerRuntimeQueues {
  queues: QueueMap;
  bullQueues: Record<QueueName, Queue>;
  dlqQueues: Record<QueueName, Queue>;
  workers: Worker[];
  registerSchedulers: () => Promise<void>;
  closeAll: () => Promise<void>;
}

const DEFAULT_ATTEMPTS: Record<QueueName, number> = {
  expiry: 5,
  matching: 3,
  notifications: 5,
  pickup: 5,
  analytics: 3,
  cleanup: 3,
};

export function createBullQueuesAndWorkers(params: {
  connection: ConnectionOptions;
  pool: PoolLike;
  redis: RedisLike;
  transporter: Pick<Transporter, 'sendMail'>;
  env: AppEnv;
  logger: Logger;
}): WorkerRuntimeQueues {
  const { connection, pool, redis, transporter, env, logger } = params;

  const bullQueues = {} as Record<QueueName, Queue>;
  const dlqQueues = {} as Record<QueueName, Queue>;

  for (const name of QUEUE_NAMES) {
    bullQueues[name] = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: DEFAULT_ATTEMPTS[name],
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 500 },
      },
    });

    dlqQueues[name] = new Queue(DLQ_QUEUE_NAMES[name], {
      connection,
      defaultJobOptions: {
        removeOnComplete: false,
        removeOnFail: false,
      },
    });
  }

  const workers: Worker[] = [
    new Worker(
      'expiry',
      async (job: Job<ExpiryJobData>) =>
        runExpirySweep(pool, job.data, { logger }),
      { connection, concurrency: 2 },
    ),
    new Worker(
      'matching',
      async (job: Job<MatchingJobData>) => {
        const targetType =
          job.data.targetType ??
          (job.name === 'compute_volunteer_matches' ? 'volunteer' : 'organisation');
        return runMatchingJob(pool, { ...job.data, targetType }, {
          minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
          logger,
        });
      },
      { connection, concurrency: 4 },
    ),
    new Worker(
      'notifications',
      async (job: Job<NotificationJobData>) =>
        runNotificationJob(pool, transporter, job.data, {
          smtpFrom: env.SMTP_FROM,
          logger,
        }),
      { connection, concurrency: 4 },
    ),
    new Worker(
      'pickup',
      async (job: Job<PickupJobData>) =>
        runPickupEscalationSweep(pool, job.data, { logger }),
      { connection, concurrency: 2 },
    ),
    new Worker(
      'analytics',
      async (job: Job<AnalyticsJobData>) =>
        runAnalyticsJob(pool, job.data, { redis, logger }),
      { connection, concurrency: 2 },
    ),
    new Worker(
      'cleanup',
      async () => runCleanupSweep(pool, { logger, s3Env: env }),
      { connection, concurrency: 1 },
    ),
  ];

  for (let i = 0; i < QUEUE_NAMES.length; i++) {
    const queueName = QUEUE_NAMES[i]!;
    const worker = workers[i]!;
    const dlqQueue = dlqQueues[queueName];

    worker.on('failed', async (job, err) => {
      if (!job) {
        logger.error({ queueName, err }, 'Worker job failed without job context');
        return;
      }

      const maxAttempts = job.opts.attempts ?? DEFAULT_ATTEMPTS[queueName];
      if (job.attemptsMade >= maxAttempts) {
        try {
          await recordDeadLetterJob(pool, {
            queueName,
            jobId: job.id ?? null,
            jobName: job.name,
            payload: job.data,
            error: err,
            attemptsMade: job.attemptsMade,
            dlqQueue,
          });
          logger.error(
            { queueName, jobId: job.id, jobName: job.name, attemptsMade: job.attemptsMade },
            'Job exhausted retries and moved to DLQ',
          );
        } catch (dlqErr) {
          logger.error({ queueName, jobId: job.id, dlqErr }, 'Failed to persist DLQ record');
        }
      } else {
        logger.warn(
          { queueName, jobId: job.id, jobName: job.name, attemptsMade: job.attemptsMade, err },
          'Job failed; retrying',
        );
      }
    });

    worker.on('error', (err) => {
      logger.error({ queueName, err }, 'BullMQ worker error');
    });
  }

  async function registerSchedulers(): Promise<void> {
    await bullQueues.expiry.upsertJobScheduler(
      'expiry-sweep-1m',
      { every: 60_000 },
      { name: 'sweep_expired_listings', data: {} },
    );

    await bullQueues.pickup.upsertJobScheduler(
      'pickup-escalation-2m',
      { every: 120_000 },
      { name: 'escalate_missed_pickups', data: {} },
    );

    await bullQueues.analytics.upsertJobScheduler(
      'analytics-rollup-5m',
      { every: 300_000 },
      { name: 'record_impact_rollup', data: {} },
    );

    await bullQueues.cleanup.upsertJobScheduler(
      'cleanup-sweep-1h',
      { every: 3_600_000 },
      { name: 'prune_expired_records', data: {} },
    );
  }

  async function closeAll(): Promise<void> {
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled([
      ...Object.values(bullQueues).map((q) => q.close()),
      ...Object.values(dlqQueues).map((q) => q.close()),
    ]);
  }

  return {
    queues: bullQueues,
    bullQueues,
    dlqQueues,
    workers,
    registerSchedulers,
    closeAll,
  };
}
