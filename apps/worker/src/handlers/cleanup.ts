import type { Logger } from 'pino';
import type { PoolLike } from '../types.js';

export const RETENTION_HOURS = {
  pendingProofs: 24,
  idempotencyKeys: 48,
  outboxDispatchedDays: 7,
  refreshSessionsDays: 30,
  sseEvents: 24,
} as const;

export interface CleanupResult {
  deletedPendingProofs: number;
  deletedIdempotencyKeys: number;
  deletedOutboxEvents: number;
  deletedRefreshSessions: number;
  deletedSseEvents: number;
}

export async function runCleanupSweep(
  pool: PoolLike,
  options: { now?: Date; logger?: Logger } = {},
): Promise<CleanupResult> {
  const now = options.now ?? new Date();
  const proofsCutoff = new Date(now.getTime() - RETENTION_HOURS.pendingProofs * 3_600_000);
  const idempCutoff = new Date(now.getTime() - RETENTION_HOURS.idempotencyKeys * 3_600_000);
  const outboxCutoff = new Date(now.getTime() - RETENTION_HOURS.outboxDispatchedDays * 86_400_000);
  const refreshCutoff = new Date(now.getTime() - RETENTION_HOURS.refreshSessionsDays * 86_400_000);
  const sseCutoff = new Date(now.getTime() - RETENTION_HOURS.sseEvents * 3_600_000);

  const proofsRes = await pool.query(
    `DELETE FROM handoff_proofs
     WHERE confirmed_at IS NULL
       AND created_at < $1`,
    [proofsCutoff],
  );

  const idempRes = await pool.query(
    `DELETE FROM idempotency_keys
     WHERE expires_at < $1`,
    [idempCutoff],
  );

  const outboxRes = await pool.query(
    `DELETE FROM outbox_events
     WHERE status = 'dispatched'
       AND created_at < $1`,
    [outboxCutoff],
  );

  const refreshRes = await pool.query(
    `DELETE FROM refresh_sessions
     WHERE expires_at < $1
        OR (revoked_at IS NOT NULL AND revoked_at < $1)`,
    [refreshCutoff],
  );

  const sseRes = await pool.query(
    `DELETE FROM sse_events
     WHERE created_at < $1`,
    [sseCutoff],
  );

  const result: CleanupResult = {
    deletedPendingProofs: proofsRes.rowCount ?? 0,
    deletedIdempotencyKeys: idempRes.rowCount ?? 0,
    deletedOutboxEvents: outboxRes.rowCount ?? 0,
    deletedRefreshSessions: refreshRes.rowCount ?? 0,
    deletedSseEvents: sseRes.rowCount ?? 0,
  };

  options.logger?.info(result, 'Cleanup sweep complete');
  return result;
}
