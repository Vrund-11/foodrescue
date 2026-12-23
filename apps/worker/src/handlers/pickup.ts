import { OUTBOX_EVENT_TYPES } from '@foodrescue/contracts';
import type { Logger } from 'pino';
import { withTransaction, type PoolLike } from '../types.js';

interface MissedPickupRow {
  id: string;
  listing_id: string;
  reservation_id: string;
  recipient_organisation_id: string;
  volunteer_id: string;
  listing_organisation_id: string;
  listing_status: string;
  quantity: string;
  unit: string;
  estimated_meals: number | null;
}

interface UnacceptedPickupRow {
  id: string;
  listing_id: string;
  recipient_organisation_id: string;
  volunteer_id: string;
  listing_organisation_id: string;
}

export interface PickupJobData {
  taskId?: string;
  batchSize?: number;
}

export interface PickupEscalationResult {
  missedPickupsEscalated: number;
  unacceptedTasksEscalated: number;
}

export const DEFAULT_PICKUP_BATCH_SIZE = 100;

export async function runPickupEscalationSweep(
  pool: PoolLike,
  data: PickupJobData = {},
  options: { now?: Date; logger?: Logger } = {},
): Promise<PickupEscalationResult> {
  const now = options.now ?? new Date();
  const batchSize = data.batchSize ?? DEFAULT_PICKUP_BATCH_SIZE;

  return withTransaction(pool, async (client) => {
    let missedPickupsEscalated = 0;
    let unacceptedTasksEscalated = 0;

    // 1. Escalate missed pickup windows (pickup_window_end < now())
    const params: unknown[] = [now, batchSize];
    let taskFilterSql = '';
    if (data.taskId) {
      params.push(data.taskId);
      taskFilterSql = ' AND pt.id = $3';
    }

    const missedRows = await client.query<MissedPickupRow>(
      `SELECT pt.id,
              pt.listing_id,
              pt.reservation_id,
              pt.recipient_organisation_id,
              pt.volunteer_id,
              fl.organisation_id AS listing_organisation_id,
              fl.status AS listing_status,
              fl.quantity,
              fl.unit,
              fl.estimated_meals
       FROM pickup_tasks pt
       JOIN food_listings fl ON fl.id = pt.listing_id
       WHERE pt.status IN ('assigned', 'accepted', 'arrived')
         AND pt.pickup_window_end < $1
         AND fl.deleted_at IS NULL${taskFilterSql}
       ORDER BY pt.pickup_window_end ASC
       LIMIT $2`,
      params,
    );

    for (const task of missedRows.rows) {
      // Canonical lock order: food_listings -> pickup_tasks
      const lockedListing = await client.query<{ id: string }>(
        `SELECT id
         FROM food_listings
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE SKIP LOCKED`,
        [task.listing_id],
      );
      if ((lockedListing.rowCount ?? lockedListing.rows.length) === 0) {
        continue;
      }

      const updated = await client.query<{ id: string }>(
        `UPDATE pickup_tasks
         SET status = 'failed',
             failed_at = $1,
             failure_reason = 'Missed pickup window',
             version = version + 1,
             updated_at = $1
         WHERE id = $2
           AND status IN ('assigned', 'accepted', 'arrived')
         RETURNING id`,
        [now, task.id],
      );

      if ((updated.rowCount ?? updated.rows.length) === 0) {
        continue;
      }

      await client.query(
        `UPDATE food_listings
         SET status = 'pickup_failed',
             version = version + 1,
             updated_at = $1
         WHERE id = $2
           AND status IN ('pickup_assigned', 'reserved')`,
        [now, task.listing_id],
      );

      const impactInsert = await client.query<{ id: string }>(
        `INSERT INTO impact_events (
           event_key, listing_id, organisation_id, recipient_organisation_id,
           event_type, previous_status, next_status, reason,
           quantity, unit, estimated_meals, metadata_json
         ) VALUES ($1, $2, $3, $4, 'pickup.missed', $5, 'pickup_failed', 'missed_pickup_window', $6, $7, $8, $9::jsonb)
         ON CONFLICT (event_key) DO NOTHING
         RETURNING id`,
        [
          `pickup-missed:${task.id}`,
          task.listing_id,
          task.listing_organisation_id,
          task.recipient_organisation_id,
          task.listing_status,
          task.quantity,
          task.unit,
          task.estimated_meals,
          JSON.stringify({ pickupTaskId: task.id, source: 'worker:pickup' }),
        ],
      );

      if ((impactInsert.rowCount ?? impactInsert.rows.length) > 0) {
        const sseInsert = await client.query<{ id: number }>(
          `INSERT INTO sse_events (
             event_type, channel_org_id, payload_json
           ) VALUES ('task.status_changed', $1, $2::jsonb)
           RETURNING id`,
          [
            task.recipient_organisation_id,
            JSON.stringify({
              taskId: task.id,
              listingId: task.listing_id,
              status: 'failed',
              reason: 'missed_pickup_window',
            }),
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, payload_json
           ) VALUES ('pickup_task', $1, $2, $3::jsonb)`,
          [
            task.id,
            OUTBOX_EVENT_TYPES.PICKUP_MISSED,
            JSON.stringify({
              pickupTaskId: task.id,
              listingId: task.listing_id,
              organisationId: task.listing_organisation_id,
              recipientOrganisationId: task.recipient_organisation_id,
              volunteerId: task.volunteer_id,
              sseEventId: sseInsert.rows[0]?.id ?? null,
              sseEventType: 'task.status_changed',
              publishSse: true,
            }),
          ],
        );
      }

      missedPickupsEscalated += 1;
    }

    // 2. Alert coordinators on unaccepted tasks past accept_deadline_at (window still open)
    const unacceptedRows = await client.query<UnacceptedPickupRow>(
      `SELECT pt.id,
              pt.listing_id,
              pt.recipient_organisation_id,
              pt.volunteer_id,
              fl.organisation_id AS listing_organisation_id
       FROM pickup_tasks pt
       JOIN food_listings fl ON fl.id = pt.listing_id
       WHERE pt.status = 'assigned'
         AND pt.accept_deadline_at < $1
         AND pt.pickup_window_end >= $1
         AND fl.deleted_at IS NULL${taskFilterSql}
       ORDER BY pt.accept_deadline_at ASC
       LIMIT $2`,
      params,
    );

    for (const task of unacceptedRows.rows) {
      const impactInsert = await client.query<{ id: string }>(
        `INSERT INTO impact_events (
           event_key, listing_id, organisation_id, recipient_organisation_id,
           event_type, previous_status, next_status, reason, metadata_json
         ) VALUES ($1, $2, $3, $4, 'pickup.escalated', 'assigned', 'assigned', 'accept_deadline_elapsed', $5::jsonb)
         ON CONFLICT (event_key) DO NOTHING
         RETURNING id`,
        [
          `pickup-unaccepted:${task.id}`,
          task.listing_id,
          task.listing_organisation_id,
          task.recipient_organisation_id,
          JSON.stringify({ pickupTaskId: task.id, source: 'worker:pickup' }),
        ],
      );

      if ((impactInsert.rowCount ?? impactInsert.rows.length) > 0) {
        const sseInsert = await client.query<{ id: number }>(
          `INSERT INTO sse_events (
             event_type, channel_org_id, payload_json
           ) VALUES ('task.status_changed', $1, $2::jsonb)
           RETURNING id`,
          [
            task.recipient_organisation_id,
            JSON.stringify({
              taskId: task.id,
              listingId: task.listing_id,
              status: 'assigned',
              escalated: true,
            }),
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, payload_json
           ) VALUES ('pickup_task', $1, $2, $3::jsonb)`,
          [
            task.id,
            OUTBOX_EVENT_TYPES.PICKUP_ESCALATED,
            JSON.stringify({
              pickupTaskId: task.id,
              listingId: task.listing_id,
              organisationId: task.listing_organisation_id,
              recipientOrganisationId: task.recipient_organisation_id,
              volunteerId: task.volunteer_id,
              sseEventId: sseInsert.rows[0]?.id ?? null,
              sseEventType: 'task.status_changed',
              publishSse: true,
            }),
          ],
        );

        unacceptedTasksEscalated += 1;
      }
    }

    options.logger?.debug(
      { missedPickupsEscalated, unacceptedTasksEscalated },
      'Pickup escalation sweep complete',
    );

    return {
      missedPickupsEscalated,
      unacceptedTasksEscalated,
    };
  });
}
