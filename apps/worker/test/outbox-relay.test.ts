import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  computeOutboxBackoffMs,
  OutboxRelay,
  routeOutboxEvent,
  type OutboxRow,
} from '../src/outbox-relay.js';
import { SSE_PUBSUB_CHANNEL, type PoolClientLike, type PoolLike, type QueueMap, type QueueName } from '../src/types.js';

function makeOutboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'outbox-1',
    aggregate_type: 'food_listing',
    aggregate_id: 'listing-1',
    event_type: 'listing.published',
    payload_json: { organisationId: 'org-1' },
    status: 'processing',
    attempts: 1,
    max_attempts: 5,
    locked_until: new Date('2026-12-22T12:01:00Z'),
    next_attempt_at: new Date('2026-12-22T12:00:00Z'),
    dispatched_at: null,
    last_error: null,
    created_at: new Date('2026-12-22T12:00:00Z'),
    ...overrides,
  };
}

function createFakeQueueMap() {
  const added: Array<{ queue: QueueName; name: string; data: Record<string, unknown>; jobId?: string }> = [];
  const failQueues = new Set<QueueName>();

  const makeProducer = (queue: QueueName) => ({
    async add(name: string, data: Record<string, unknown>, opts?: { jobId?: string }) {
      if (failQueues.has(queue)) {
        throw new Error(`Redis down for ${queue}`);
      }
      added.push({ queue, name, data, jobId: opts?.jobId });
      return { id: opts?.jobId ?? '1' };
    },
  });

  const queues: QueueMap = {
    expiry: makeProducer('expiry'),
    matching: makeProducer('matching'),
    notifications: makeProducer('notifications'),
    pickup: makeProducer('pickup'),
    analytics: makeProducer('analytics'),
    cleanup: makeProducer('cleanup'),
  };

  return { queues, added, failQueues };
}

describe('outbox relay & routing', () => {
  it('routes canonical domain events to expected queues with publishSse=false by default', () => {
    const published = routeOutboxEvent(makeOutboxRow({ event_type: 'listing.published' }));
    expect(published.publishSse).toBe(false);
    expect(published.targets.map((t) => t.queue)).toEqual(['matching', 'analytics']);

    const taskAssigned = routeOutboxEvent(
      makeOutboxRow({ aggregate_type: 'pickup_task', event_type: 'pickup_task.assigned' }),
    );
    expect(taskAssigned.targets.map((t) => t.queue)).toEqual(['notifications']);

    const taskDelivered = routeOutboxEvent(
      makeOutboxRow({ aggregate_type: 'pickup_task', event_type: 'pickup_task.delivered' }),
    );
    expect(taskDelivered.targets.map((t) => t.queue)).toEqual(['notifications', 'analytics']);

    const reserved = routeOutboxEvent(
      makeOutboxRow({
        aggregate_type: 'reservation',
        event_type: 'reservation.created',
      }),
    );
    expect(reserved.targets.map((t) => t.queue)).toEqual([
      'notifications',
      'matching',
      'analytics',
    ]);
    expect(reserved.targets.find((t) => t.queue === 'matching')?.data.targetType).toBe('volunteer');

    const expiredWorker = routeOutboxEvent(
      makeOutboxRow({
        event_type: 'listing.expired',
        payload_json: { listingId: 'listing-1', publishSse: true },
      }),
    );
    expect(expiredWorker.publishSse).toBe(true);
    expect(expiredWorker.targets.map((t) => t.queue)).toEqual(['notifications', 'analytics']);
  });

  it('claims pending and stale processing rows using FOR UPDATE SKIP LOCKED batch=50 and 60s lease', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const client: PoolClientLike = {
      async query(sql: string, values?: readonly unknown[]) {
        queries.push({ sql, values });
        if (sql.includes('UPDATE outbox_events')) {
          return { rows: [makeOutboxRow()], rowCount: 1 } as never;
        }
        return { rows: [], rowCount: 0 } as never;
      },
      release() {},
    };
    const pool: PoolLike = {
      async connect() {
        return client;
      },
      async query(sql: string, values?: readonly unknown[]) {
        return client.query(sql, values);
      },
      async end() {},
    };

    const { queues } = createFakeQueueMap();
    const now = new Date('2026-12-22T12:00:00Z');
    const relay = new OutboxRelay({
      pool,
      queues,
      redis: null,
      logger: pino({ level: 'silent' }),
      now: () => now,
    });

    const rows = await relay.claimBatch();
    expect(rows).toHaveLength(1);
    const claimSql = queries.find((q) => q.sql.includes('FOR UPDATE SKIP LOCKED'));
    expect(claimSql).toBeDefined();
    expect(claimSql?.sql).toContain("status = 'processing' AND locked_until IS NOT NULL AND locked_until < $1");
    expect(claimSql?.values?.[1]).toBe(50);
    expect(claimSql?.values?.[2]).toEqual(new Date('2026-12-22T12:01:00Z'));
  });

  it('publishes to Redis Pub/Sub SSE ONLY when publishSse is true and uses stable jobId=row.id', async () => {
    const updates: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const pool: PoolLike = {
      async connect() {
        throw new Error('unused');
      },
      async query(sql: string, values?: readonly unknown[]) {
        updates.push({ sql, values });
        return { rows: [], rowCount: 1 } as never;
      },
      async end() {},
    };

    const { queues, added } = createFakeQueueMap();
    const publish = vi.fn().mockResolvedValue(1);
    const relay = new OutboxRelay({
      pool,
      queues,
      redis: { publish, quit: vi.fn(), disconnect: vi.fn() },
      logger: pino({ level: 'silent' }),
    });

    // API-originated event (publishSse omitted) -> NO Redis SSE publish
    await relay.processRow(makeOutboxRow({ id: 'outbox-api-1', event_type: 'listing.published' }));
    expect(publish).not.toHaveBeenCalled();
    expect(added[0]?.jobId).toBe('outbox-api-1');

    // Worker-originated event (publishSse: true) -> publishes to SSE_PUBSUB_CHANNEL
    await relay.processRow(
      makeOutboxRow({
        id: 'outbox-worker-2',
        event_type: 'listing.expired',
        payload_json: { listingId: 'listing-1', publishSse: true },
      }),
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(SSE_PUBSUB_CHANNEL, expect.stringContaining('"eventType":"listing.expired"'));
    expect(updates.filter((u) => u.sql.includes("status = 'dispatched'"))).toHaveLength(2);
  });

  it('applies exponential backoff on transient relay error and persists to DLQ when max_attempts reached', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const pool: PoolLike = {
      async connect() {
        throw new Error('unused');
      },
      async query(sql: string, values?: readonly unknown[]) {
        queries.push({ sql, values });
        return { rows: [{ id: 'dlq-1' }], rowCount: 1 } as never;
      },
      async end() {},
    };

    const { queues, failQueues } = createFakeQueueMap();
    failQueues.add('matching');
    const now = new Date('2026-12-22T12:00:00Z');
    const relay = new OutboxRelay({
      pool,
      queues,
      redis: null,
      logger: pino({ level: 'silent' }),
      now: () => now,
    });

    // Transient failure (attempts=2 < max_attempts=5) -> retry scheduled
    const retryStatus = await relay.processRow(makeOutboxRow({ attempts: 2, max_attempts: 5 }));
    expect(retryStatus).toBe('retried');
    expect(computeOutboxBackoffMs(2)).toBe(2000);
    const retryUpdate = queries.find((q) => q.sql.includes("SET status = 'pending'"));
    expect(retryUpdate?.values?.[1]).toEqual(new Date('2026-12-22T12:00:02Z'));

    // Exhausted failure (attempts=5 >= max_attempts=5) -> status='failed' + dead_letter_jobs insert
    const failedStatus = await relay.processRow(
      makeOutboxRow({
        attempts: 5,
        max_attempts: 5,
        payload_json: { password: 'secret', listingId: 'listing-1' },
      }),
    );
    expect(failedStatus).toBe('failed');
    expect(queries.some((q) => q.sql.includes("SET status = 'failed'"))).toBe(true);
    const dlqInsert = queries.find((q) => q.sql.includes('INSERT INTO dead_letter_jobs'));
    expect(dlqInsert).toBeDefined();
    expect(String(dlqInsert?.values?.[3])).toContain('[REDACTED]');
  });
});
