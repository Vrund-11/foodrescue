import type { JobsOptions } from 'bullmq';
import type { QueryResult, QueryResultRow } from 'pg';

export interface SqlExecutor {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

export interface PoolClientLike extends SqlExecutor {
  release(err?: Error | boolean): void;
}

export interface PoolLike extends SqlExecutor {
  connect(): Promise<PoolClientLike>;
  end(): Promise<void>;
}

export interface RedisLike {
  publish(channel: string, message: string): Promise<number>;
  quit(): Promise<unknown>;
  disconnect(): void;
}

export interface QueueProducer {
  add(name: string, data: Record<string, unknown>, opts?: JobsOptions): Promise<unknown>;
}

export const QUEUE_NAMES = [
  'expiry',
  'matching',
  'notifications',
  'pickup',
  'analytics',
  'cleanup',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

export const DLQ_QUEUE_NAMES: Record<QueueName, `${QueueName}-dlq`> = {
  expiry: 'expiry-dlq',
  matching: 'matching-dlq',
  notifications: 'notifications-dlq',
  pickup: 'pickup-dlq',
  analytics: 'analytics-dlq',
  cleanup: 'cleanup-dlq',
};

export type QueueMap = Record<QueueName, QueueProducer>;

export const SSE_PUBSUB_CHANNEL = 'foodrescue:sse' as const;

export async function withTransaction<T>(
  pool: PoolLike,
  fn: (client: PoolClientLike) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve original error if rollback fails
    }
    throw err;
  } finally {
    client.release();
  }
}
