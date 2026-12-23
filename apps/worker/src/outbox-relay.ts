import { OUTBOX_EVENT_TYPES, type SseBroadcastEvent } from '@foodrescue/contracts';
import type { Logger } from 'pino';
import { recordDeadLetterJob, sanitizeErrorText } from './dlq.js';
import {
  SSE_PUBSUB_CHANNEL,
  withTransaction,
  type PoolLike,
  type QueueMap,
  type QueueName,
  type RedisLike,
} from './types.js';

export interface OutboxRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload_json: Record<string, unknown>;
  status: 'pending' | 'processing' | 'dispatched' | 'failed';
  attempts: number;
  max_attempts: number;
  locked_until: Date | null;
  next_attempt_at: Date;
  dispatched_at: Date | null;
  last_error: string | null;
  created_at: Date;
}

export interface OutboxRouteTarget {
  queue: QueueName;
  jobName: string;
  data: Record<string, unknown>;
}

export interface OutboxRoutingPlan {
  targets: OutboxRouteTarget[];
  publishSse: boolean;
}

export const OUTBOX_POLL_INTERVAL_MS = 500;
export const OUTBOX_BATCH_SIZE = 50;
export const OUTBOX_LEASE_MS = 60_000;
export const OUTBOX_MAX_BACKOFF_MS = 60_000;

export function computeOutboxBackoffMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(OUTBOX_MAX_BACKOFF_MS, 1000 * 2 ** exponent);
}

export function shouldPublishOutboxSse(row: Pick<OutboxRow, 'payload_json'>): boolean {
  return row.payload_json?.publishSse === true;
}

/**
 * Maps an `outbox_events` row to deterministic BullMQ queue targets and SSE fanout flag.
 * Redis Pub/Sub SSE is emitted ONLY when `payload_json.publishSse === true` (worker-originated).
 */
export function routeOutboxEvent(row: OutboxRow): OutboxRoutingPlan {
  const payload = row.payload_json ?? {};
  const baseData: Record<string, unknown> = {
    outboxEventId: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    ...payload,
  };
  delete baseData.publishSse;

  const publishSse = shouldPublishOutboxSse(row);
  const targets: OutboxRouteTarget[] = [];

  switch (row.event_type) {
    case OUTBOX_EVENT_TYPES.LISTING_PUBLISHED:
    case OUTBOX_EVENT_TYPES.LISTING_REOPENED:
      targets.push(
        {
          queue: 'matching',
          jobName: 'compute_recipient_matches',
          data: { listingId: row.aggregate_id, targetType: 'organisation', ...baseData },
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.LISTING_EXPIRED:
      targets.push(
        {
          queue: 'notifications',
          jobName: 'listing_expired_alert',
          data: baseData,
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.LISTING_EXPIRING_SOON:
      targets.push({
        queue: 'notifications',
        jobName: 'listing_expiring_soon',
        data: baseData,
      });
      break;

    case OUTBOX_EVENT_TYPES.LISTING_CLOSED:
      targets.push({
        queue: 'analytics',
        jobName: 'record_impact_rollup',
        data: baseData,
      });
      break;

    case OUTBOX_EVENT_TYPES.RESERVATION_CREATED:
      targets.push(
        {
          queue: 'notifications',
          jobName: 'reservation_created',
          data: baseData,
        },
        {
          queue: 'matching',
          jobName: 'compute_volunteer_matches',
          data: { ...baseData, targetType: 'volunteer' },
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.RESERVATION_CANCELLED:
      targets.push(
        {
          queue: 'notifications',
          jobName: 'reservation_cancelled',
          data: baseData,
        },
        {
          queue: 'matching',
          jobName: 'compute_recipient_matches',
          data: { ...baseData, targetType: 'organisation' },
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.RESERVATION_EXPIRED:
      targets.push(
        {
          queue: 'notifications',
          jobName: 'reservation_expired',
          data: baseData,
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_ASSIGNED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_REASSIGNED:
    case 'pickup.assigned':
    case 'task.assigned':
      targets.push({
        queue: 'notifications',
        jobName: 'pickup_assigned',
        data: baseData,
      });
      break;

    case OUTBOX_EVENT_TYPES.PICKUP_REMINDER:
      targets.push({
        queue: 'notifications',
        jobName: 'pickup_reminder',
        data: baseData,
      });
      break;

    case OUTBOX_EVENT_TYPES.PICKUP_MISSED:
    case OUTBOX_EVENT_TYPES.PICKUP_ESCALATED:
    case OUTBOX_EVENT_TYPES.LISTING_PICKUP_FAILED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_FAILED:
    case 'pickup.failed':
    case 'task.failed':
      targets.push(
        {
          queue: 'notifications',
          jobName: 'pickup_escalated',
          data: baseData,
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_ACCEPTED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_COLLECTED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_DELIVERED:
    case 'pickup.accepted':
    case 'task.accepted':
    case 'pickup.collected':
    case 'task.collected':
    case 'pickup.delivered':
    case 'task.delivered':
      targets.push(
        {
          queue: 'notifications',
          jobName: row.event_type.replace('.', '_'),
          data: baseData,
        },
        {
          queue: 'analytics',
          jobName: 'record_impact_rollup',
          data: baseData,
        },
      );
      break;

    case OUTBOX_EVENT_TYPES.ORGANISATION_MEMBER_INVITED:
    case 'organisation_member_invited':
      targets.push({
        queue: 'notifications',
        jobName: 'organisation_member_invited',
        data: baseData,
      });
      break;

    default:
      break;
  }

  return { targets, publishSse };
}

export interface OutboxRelayOptions {
  pool: PoolLike;
  queues: QueueMap;
  redis: RedisLike | null;
  logger: Logger;
  pollIntervalMs?: number;
  batchSize?: number;
  leaseMs?: number;
  now?: () => Date;
}

export class OutboxRelay {
  private readonly pool: PoolLike;
  private readonly queues: QueueMap;
  private readonly redis: RedisLike | null;
  private readonly logger: Logger;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<number> | null = null;
  private stopped = false;

  constructor(options: OutboxRelayOptions) {
    this.pool = options.pool;
    this.queues = options.queues;
    this.redis = options.redis;
    this.logger = options.logger;
    this.pollIntervalMs = options.pollIntervalMs ?? OUTBOX_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? OUTBOX_BATCH_SIZE;
    this.leaseMs = options.leaseMs ?? OUTBOX_LEASE_MS;
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      if (this.stopped || this.inFlight) return;
      this.inFlight = this.pollOnce()
        .catch((err) => {
          this.logger.error({ err }, 'Outbox relay poll cycle failed');
          return 0;
        })
        .finally(() => {
          this.inFlight = null;
        });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
  }

  async claimBatch(): Promise<OutboxRow[]> {
    const currentNow = this.now();
    const lockUntil = new Date(currentNow.getTime() + this.leaseMs);

    return withTransaction(this.pool, async (client) => {
      const result = await client.query<OutboxRow>(
        `WITH claimed AS (
           SELECT id
           FROM outbox_events
           WHERE (
             (status = 'pending' AND next_attempt_at <= $1)
             OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < $1)
           )
           AND attempts < max_attempts
           ORDER BY created_at ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         UPDATE outbox_events oe
         SET status = 'processing',
             locked_until = $3,
             attempts = oe.attempts + 1
         FROM claimed
         WHERE oe.id = claimed.id
         RETURNING oe.*`,
        [currentNow, this.batchSize, lockUntil],
      );
      return result.rows;
    });
  }

  async pollOnce(): Promise<number> {
    const rows = await this.claimBatch();
    for (const row of rows) {
      await this.processRow(row);
    }
    return rows.length;
  }

  async processRow(row: OutboxRow): Promise<'dispatched' | 'retried' | 'failed'> {
    try {
      const plan = routeOutboxEvent(row);

      for (const target of plan.targets) {
        const queue = this.queues[target.queue];
        await queue.add(target.jobName, target.data, { jobId: row.id });
      }

      if (plan.publishSse && this.redis) {
        const cleanPayload: Record<string, unknown> = { ...row.payload_json };
        delete cleanPayload.publishSse;
        const rawSseEventId = cleanPayload.sseEventId;
        delete cleanPayload.sseEventId;

        const sseEventType =
          typeof cleanPayload.sseEventType === 'string'
            ? cleanPayload.sseEventType
            : row.event_type;
        delete cleanPayload.sseEventType;

        const channelOrgId =
          typeof cleanPayload.organisationId === 'string'
            ? cleanPayload.organisationId
            : typeof cleanPayload.recipientOrganisationId === 'string'
              ? cleanPayload.recipientOrganisationId
              : null;
        const channelUserId =
          typeof cleanPayload.volunteerId === 'string' ? cleanPayload.volunteerId : null;
        const platformBroadcast = Boolean(cleanPayload.platformBroadcast);
        delete cleanPayload.platformBroadcast;

        let numericId =
          typeof rawSseEventId === 'number' && Number.isFinite(rawSseEventId)
            ? rawSseEventId
            : null;

        if (numericId === null) {
          const insertedSse = await this.pool.query<{ id: number }>(
            `INSERT INTO sse_events (
               event_type, channel_org_id, channel_user_id, platform_broadcast, payload_json
             ) VALUES ($1, $2, $3, $4, $5::jsonb)
             RETURNING id`,
            [sseEventType, channelOrgId, channelUserId, platformBroadcast, JSON.stringify(cleanPayload)],
          );
          numericId = insertedSse.rows[0]?.id ?? Date.now();
        }

        const sseEnvelope: SseBroadcastEvent = {
          id: numericId,
          eventType: sseEventType,
          channelOrgId,
          channelUserId,
          platformBroadcast,
          payloadJson: cleanPayload,
        };
        await this.redis.publish(SSE_PUBSUB_CHANNEL, JSON.stringify(sseEnvelope));
      }

      await this.pool.query(
        `UPDATE outbox_events
         SET status = 'dispatched',
             dispatched_at = $2,
             locked_until = NULL,
             last_error = NULL
         WHERE id = $1`,
        [row.id, this.now()],
      );

      return 'dispatched';
    } catch (err) {
      const currentNow = this.now();
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = sanitizeErrorText(rawMessage, 500) || 'Unknown outbox error';
      const exhausted = row.attempts >= row.max_attempts;

      if (exhausted) {
        await this.pool.query(
          `UPDATE outbox_events
           SET status = 'failed',
               locked_until = NULL,
               last_error = $2
           WHERE id = $1`,
          [row.id, message],
        );

        await recordDeadLetterJob(this.pool, {
          queueName: 'outbox-relay',
          jobId: row.id,
          jobName: row.event_type,
          payload: row.payload_json,
          error: err,
          attemptsMade: row.attempts,
        });

        this.logger.error({ outboxId: row.id, eventType: row.event_type, err }, 'Outbox event exhausted retries');
        return 'failed';
      }

      const backoffMs = computeOutboxBackoffMs(row.attempts);
      const nextAttemptAt = new Date(currentNow.getTime() + backoffMs);
      await this.pool.query(
        `UPDATE outbox_events
         SET status = 'pending',
             locked_until = NULL,
             next_attempt_at = $2,
             last_error = $3
         WHERE id = $1`,
        [row.id, nextAttemptAt, message],
      );

      this.logger.warn(
        { outboxId: row.id, eventType: row.event_type, attempts: row.attempts, nextAttemptAt },
        'Outbox dispatch failed; scheduled retry',
      );
      return 'retried';
    }
  }
}
