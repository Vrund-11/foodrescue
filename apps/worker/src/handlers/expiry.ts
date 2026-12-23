import {
  OUTBOX_EVENT_TYPES,
  pickMatchingCapacityRow,
  resolveReservationCancelOutcome,
  type FoodUnit,
  type ListingStatus,
  type StorageCondition,
} from '@foodrescue/contracts';
import type { Logger } from 'pino';
import { withTransaction, type PoolLike } from '../types.js';

interface ExpiredListingRow {
  id: string;
  organisation_id: string;
  status: ListingStatus;
  version: number;
  quantity: string;
  unit: FoodUnit;
  storage_condition: StorageCondition;
  zone_id: string | null;
  estimated_meals: number | null;
}

interface ActiveReservationRow {
  id: string;
  recipient_organisation_id: string;
}

interface CapacityDbRow {
  id: string;
  zone_id: string | null;
  storage_condition: StorageCondition | null;
  reserved_quantity: string;
}

interface StaleReservationRow {
  id: string;
  listing_id: string;
  recipient_organisation_id: string;
  listing_organisation_id: string;
  listing_status: ListingStatus;
  listing_expires_at: Date;
  listing_pickup_end_at: Date;
  listing_quantity: string;
  listing_unit: FoodUnit;
  listing_storage_condition: StorageCondition;
  listing_zone_id: string | null;
  listing_estimated_meals: number | null;
}

export interface ExpiryJobData {
  listingId?: string;
  batchSize?: number;
}

export interface ExpirySweepResult {
  expiredListings: number;
  expiredReservations: number;
  impactEventsCreated: number;
}

export const DEFAULT_EXPIRY_BATCH_SIZE = 200;

export async function runExpirySweep(
  pool: PoolLike,
  data: ExpiryJobData = {},
  options: { now?: Date; logger?: Logger } = {},
): Promise<ExpirySweepResult> {
  const now = options.now ?? new Date();
  const batchSize = data.batchSize ?? DEFAULT_EXPIRY_BATCH_SIZE;

  return withTransaction(pool, async (client) => {
    let expiredListings = 0;
    let expiredReservations = 0;
    let impactEventsCreated = 0;

    // 1. Expire food listings whose expires_at <= now() using FOR UPDATE SKIP LOCKED
    const listingParams: unknown[] = [now, batchSize];
    let listingFilterSql = '';
    if (data.listingId) {
      listingParams.push(data.listingId);
      listingFilterSql = ` AND id = $3`;
    }

    const candidates = await client.query<ExpiredListingRow>(
      `SELECT id, organisation_id, status, version, quantity, unit, storage_condition, zone_id, estimated_meals
       FROM food_listings
       WHERE status IN ('published', 'reserved', 'pickup_failed')
         AND expires_at <= $1
         AND deleted_at IS NULL${listingFilterSql}
       ORDER BY expires_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      listingParams,
    );

    for (const listing of candidates.rows) {
      const updated = await client.query<{ id: string }>(
        `UPDATE food_listings
         SET status = 'expired',
             version = version + 1,
             updated_at = $1
         WHERE id = $2
           AND status IN ('published', 'reserved', 'pickup_failed')
         RETURNING id`,
        [now, listing.id],
      );

      if ((updated.rowCount ?? updated.rows.length) === 0) {
        continue;
      }

      const activeRes = await client.query<ActiveReservationRow>(
        `SELECT id, recipient_organisation_id
         FROM reservations
         WHERE listing_id = $1
           AND status = 'active'
         FOR UPDATE`,
        [listing.id],
      );

      const activeReservation = activeRes.rows[0] ?? null;
      let recipientOrgId: string | null = null;

      if (activeReservation) {
        recipientOrgId = activeReservation.recipient_organisation_id;

        await client.query(
          `UPDATE reservations
           SET status = 'expired',
               updated_at = $1
           WHERE id = $2
             AND status = 'active'`,
          [now, activeReservation.id],
        );

        await client.query(
          `UPDATE pickup_tasks
           SET status = 'cancelled',
               cancelled_at = $1,
               version = version + 1,
               updated_at = $1
           WHERE reservation_id = $2
             AND status IN ('assigned', 'accepted', 'arrived')`,
          [now, activeReservation.id],
        );

        const capRows = await client.query<CapacityDbRow>(
          `SELECT id, zone_id, storage_condition, reserved_quantity
           FROM recipient_capacities
           WHERE organisation_id = $1
             AND unit = $2
           FOR UPDATE`,
          [recipientOrgId, listing.unit],
        );
        const matchingCap = pickMatchingCapacityRow(
          capRows.rows.map((r) => ({
            ...r,
            zoneId: r.zone_id,
            storageCondition: r.storage_condition,
          })),
          {
            storageCondition: listing.storage_condition,
            zoneId: listing.zone_id,
          },
        );
        if (matchingCap) {
          await client.query(
            `UPDATE recipient_capacities
             SET reserved_quantity = GREATEST(0, reserved_quantity - $2::numeric),
                 updated_at = $1
             WHERE id = $3`,
            [now, listing.quantity, matchingCap.id],
          );
        }
      }

      const eventKey = `expire:${listing.id}`;
      const impactInsert = await client.query<{ id: string }>(
        `INSERT INTO impact_events (
           event_key, listing_id, organisation_id, recipient_organisation_id,
           event_type, previous_status, next_status, reason,
           quantity, unit, estimated_meals, metadata_json
         ) VALUES ($1, $2, $3, $4, 'listing.expired', $5, 'expired', 'listing_ttl_elapsed', $6, $7, $8, $9::jsonb)
         ON CONFLICT (event_key) DO NOTHING
         RETURNING id`,
        [
          eventKey,
          listing.id,
          listing.organisation_id,
          recipientOrgId,
          listing.status,
          listing.quantity,
          listing.unit,
          listing.estimated_meals,
          JSON.stringify({ source: 'worker:expiry' }),
        ],
      );

      if ((impactInsert.rowCount ?? impactInsert.rows.length) > 0) {
        impactEventsCreated += 1;

        const sseInsert = await client.query<{ id: number }>(
          `INSERT INTO sse_events (
             event_type, channel_org_id, platform_broadcast, payload_json
           ) VALUES ('listing.updated', $1, true, $2::jsonb)
           RETURNING id`,
          [
            listing.organisation_id,
            JSON.stringify({
              listingId: listing.id,
              status: 'expired',
            }),
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, payload_json
           ) VALUES ('food_listing', $1, $2, $3::jsonb)`,
          [
            listing.id,
            OUTBOX_EVENT_TYPES.LISTING_EXPIRED,
            JSON.stringify({
              listingId: listing.id,
              organisationId: listing.organisation_id,
              recipientOrganisationId: recipientOrgId,
              previousStatus: listing.status,
              nextStatus: 'expired',
              sseEventId: sseInsert.rows[0]?.id ?? null,
              sseEventType: OUTBOX_EVENT_TYPES.LISTING_UPDATED,
              platformBroadcast: true,
              publishSse: true,
            }),
          ],
        );
      }

      expiredListings += 1;
    }

    // 2. Expire stale unconfirmed reservations whose hold window elapsed before pickup confirmation
    if (!data.listingId) {
      const staleReservations = await client.query<StaleReservationRow>(
        `SELECT r.id,
                r.listing_id,
                r.recipient_organisation_id,
                fl.organisation_id AS listing_organisation_id,
                fl.status AS listing_status,
                fl.expires_at AS listing_expires_at,
                fl.pickup_end_at AS listing_pickup_end_at,
                fl.quantity AS listing_quantity,
                fl.unit AS listing_unit,
                fl.storage_condition AS listing_storage_condition,
                fl.zone_id AS listing_zone_id,
                fl.estimated_meals AS listing_estimated_meals
         FROM reservations r
         JOIN food_listings fl ON fl.id = r.listing_id
         WHERE r.status = 'active'
           AND r.expires_at <= $1
           AND fl.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1
             FROM pickup_tasks pt
             WHERE pt.reservation_id = r.id
               AND pt.status IN ('accepted', 'arrived', 'collected', 'delivered')
           )
         ORDER BY r.expires_at ASC
         LIMIT $2
         FOR UPDATE OF fl SKIP LOCKED`,
        [now, batchSize],
      );

      for (const res of staleReservations.rows) {
        const lockedRes = await client.query<{ id: string }>(
          `SELECT id
           FROM reservations
           WHERE id = $1
             AND status = 'active'
           FOR UPDATE`,
          [res.id],
        );
        if ((lockedRes.rowCount ?? lockedRes.rows.length) === 0) {
          continue;
        }

        const updatedRes = await client.query<{ id: string }>(
          `UPDATE reservations
           SET status = 'expired',
               updated_at = $1
           WHERE id = $2
             AND status = 'active'
           RETURNING id`,
          [now, res.id],
        );

        if ((updatedRes.rowCount ?? updatedRes.rows.length) === 0) {
          continue;
        }

        await client.query(
          `UPDATE pickup_tasks
           SET status = 'cancelled',
               cancelled_at = $1,
               version = version + 1,
               updated_at = $1
           WHERE reservation_id = $2
             AND status = 'assigned'`,
          [now, res.id],
        );

        const capRows = await client.query<CapacityDbRow>(
          `SELECT id, zone_id, storage_condition, reserved_quantity
           FROM recipient_capacities
           WHERE organisation_id = $1
             AND unit = $2
           FOR UPDATE`,
          [res.recipient_organisation_id, res.listing_unit],
        );
        const matchingCap = pickMatchingCapacityRow(
          capRows.rows.map((r) => ({
            ...r,
            zoneId: r.zone_id,
            storageCondition: r.storage_condition,
          })),
          {
            storageCondition: res.listing_storage_condition,
            zoneId: res.listing_zone_id,
          },
        );
        if (matchingCap) {
          await client.query(
            `UPDATE recipient_capacities
             SET reserved_quantity = GREATEST(0, reserved_quantity - $2::numeric),
                 updated_at = $1
             WHERE id = $3`,
            [now, res.listing_quantity, matchingCap.id],
          );
        }

        const nextListingStatus = resolveReservationCancelOutcome({
          expiresAt: new Date(res.listing_expires_at),
          pickupEndAt: new Date(res.listing_pickup_end_at),
          now,
        });

        await client.query(
          `UPDATE food_listings
           SET status = $2,
               version = version + 1,
               updated_at = $1
           WHERE id = $3
             AND status IN ('reserved', 'pickup_assigned')`,
          [now, nextListingStatus, res.listing_id],
        );

        const eventKey = `reservation-expire:${res.id}`;
        const impactInsert = await client.query<{ id: string }>(
          `INSERT INTO impact_events (
             event_key, listing_id, organisation_id, recipient_organisation_id,
             event_type, previous_status, next_status, reason,
             quantity, unit, estimated_meals, metadata_json
           ) VALUES ($1, $2, $3, $4, 'reservation.expired', $5, $6, 'unconfirmed_reservation_expired', $7, $8, $9, $10::jsonb)
           ON CONFLICT (event_key) DO NOTHING
           RETURNING id`,
          [
            eventKey,
            res.listing_id,
            res.listing_organisation_id,
            res.recipient_organisation_id,
            res.listing_status,
            nextListingStatus,
            res.listing_quantity,
            res.listing_unit,
            res.listing_estimated_meals,
            JSON.stringify({ reservationId: res.id, source: 'worker:expiry' }),
          ],
        );

        if ((impactInsert.rowCount ?? impactInsert.rows.length) > 0) {
          impactEventsCreated += 1;

          const sseInsert = await client.query<{ id: number }>(
            `INSERT INTO sse_events (
               event_type, channel_org_id, platform_broadcast, payload_json
             ) VALUES ('listing.updated', $1, true, $2::jsonb)
             RETURNING id`,
            [
              res.recipient_organisation_id,
              JSON.stringify({
                listingId: res.listing_id,
                status: nextListingStatus,
              }),
            ],
          );

          await client.query(
            `INSERT INTO outbox_events (
               aggregate_type, aggregate_id, event_type, payload_json
             ) VALUES ('reservation', $1, $2, $3::jsonb)`,
            [
              res.id,
              OUTBOX_EVENT_TYPES.RESERVATION_EXPIRED,
              JSON.stringify({
                reservationId: res.id,
                listingId: res.listing_id,
                organisationId: res.listing_organisation_id,
                recipientOrganisationId: res.recipient_organisation_id,
                nextListingStatus,
                sseEventId: sseInsert.rows[0]?.id ?? null,
                sseEventType: OUTBOX_EVENT_TYPES.LISTING_UPDATED,
                platformBroadcast: true,
                publishSse: true,
              }),
            ],
          );
        }

        expiredReservations += 1;
      }
    }

    options.logger?.debug(
      { expiredListings, expiredReservations, impactEventsCreated },
      'Expiry sweep complete',
    );

    return {
      expiredListings,
      expiredReservations,
      impactEventsCreated,
    };
  });
}
