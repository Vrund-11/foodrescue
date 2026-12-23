import type { FoodUnit, SseBroadcastEvent } from '@foodrescue/contracts';
import type { Logger } from 'pino';
import { SSE_PUBSUB_CHANNEL, type PoolLike, type RedisLike } from '../types.js';

export interface UnitRescuedAggregate {
  unit: FoodUnit;
  totalQuantity: number;
  listingCount: number;
}

export interface DailyImpactSummary {
  date: string;
  deliveredListings: number;
  quantityRescuedByUnit: UnitRescuedAggregate[];
  estimatedMeals: {
    donorProvidedTotal: number;
    listingsWithEstimate: number;
    listingsWithoutEstimate: number;
  };
}

interface UnitRollupRow {
  unit: FoodUnit;
  total_quantity: string;
  listing_count: string;
}

interface MealsRollupRow {
  donor_provided_total: string;
  listings_with_estimate: string;
  listings_without_estimate: string;
  delivered_listings: string;
}

export interface AnalyticsJobData {
  date?: string;
  organisationId?: string;
}

export function getUtcDayWindow(dateInput?: Date | string): {
  dateLabel: string;
  start: Date;
  end: Date;
} {
  const base =
    typeof dateInput === 'string'
      ? new Date(`${dateInput.slice(0, 10)}T00:00:00.000Z`)
      : (dateInput ?? new Date());
  const yyyy = base.getUTCFullYear();
  const mm = String(base.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(base.getUTCDate()).padStart(2, '0');
  const dateLabel = `${yyyy}-${mm}-${dd}`;
  const start = new Date(`${dateLabel}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  return { dateLabel, start, end };
}

/**
 * Aggregates daily rescued quantities strictly grouped by `unit` and sums
 * donor-reported `estimated_meals` only where non-null. Never auto-converts units to meals.
 */
export async function aggregateDailyImpact(
  pool: PoolLike,
  params: { date?: Date | string; organisationId?: string } = {},
): Promise<DailyImpactSummary> {
  const { dateLabel, start, end } = getUtcDayWindow(params.date);
  const queryValues: unknown[] = [start, end];
  let orgFilter = '';
  if (params.organisationId) {
    queryValues.push(params.organisationId);
    orgFilter = ` AND (
      fl.organisation_id = $3
      OR EXISTS (
        SELECT 1
        FROM reservations r
        WHERE r.listing_id = fl.id
          AND r.recipient_organisation_id = $3
          AND r.status IN ('active', 'fulfilled')
      )
    )`;
  }

  const unitRes = await pool.query<UnitRollupRow>(
    `SELECT fl.unit,
            SUM(fl.quantity)::text AS total_quantity,
            COUNT(*)::text AS listing_count
     FROM food_listings fl
     WHERE fl.status IN ('delivered', 'closed')
       AND fl.deleted_at IS NULL
       AND fl.updated_at >= $1
       AND fl.updated_at < $2${orgFilter}
     GROUP BY fl.unit
     ORDER BY fl.unit ASC`,
    queryValues,
  );

  const mealsRes = await pool.query<MealsRollupRow>(
    `SELECT COALESCE(SUM(fl.estimated_meals) FILTER (WHERE fl.estimated_meals IS NOT NULL), 0)::text AS donor_provided_total,
            COUNT(*) FILTER (WHERE fl.estimated_meals IS NOT NULL)::text AS listings_with_estimate,
            COUNT(*) FILTER (WHERE fl.estimated_meals IS NULL)::text AS listings_without_estimate,
            COUNT(*)::text AS delivered_listings
     FROM food_listings fl
     WHERE fl.status IN ('delivered', 'closed')
       AND fl.deleted_at IS NULL
       AND fl.updated_at >= $1
       AND fl.updated_at < $2${orgFilter}`,
    queryValues,
  );

  const mealsRow = mealsRes.rows[0];
  return {
    date: dateLabel,
    deliveredListings: Number(mealsRow?.delivered_listings ?? 0),
    quantityRescuedByUnit: unitRes.rows.map((r) => ({
      unit: r.unit,
      totalQuantity: Number(r.total_quantity),
      listingCount: Number(r.listing_count),
    })),
    estimatedMeals: {
      donorProvidedTotal: Number(mealsRow?.donor_provided_total ?? 0),
      listingsWithEstimate: Number(mealsRow?.listings_with_estimate ?? 0),
      listingsWithoutEstimate: Number(mealsRow?.listings_without_estimate ?? 0),
    },
  };
}

export async function runAnalyticsJob(
  pool: PoolLike,
  data: AnalyticsJobData = {},
  options: { redis?: RedisLike | null; now?: Date; logger?: Logger } = {},
): Promise<DailyImpactSummary> {
  const summary = await aggregateDailyImpact(pool, {
    date: data.date ?? options.now,
    organisationId: data.organisationId,
  });

  if (options.redis) {
    const payloadJson = {
      date: summary.date,
      organisationId: data.organisationId ?? null,
    };
    const channelOrgId = data.organisationId ?? null;
    const platformBroadcast = !channelOrgId;

    const inserted = await pool
      .query<{ id: number }>(
        `INSERT INTO sse_events (
           event_type, channel_org_id, channel_user_id, platform_broadcast, payload_json
         ) VALUES ('dashboard.counters_dirty', $1, NULL, $2, $3::jsonb)
         RETURNING id`,
        [channelOrgId, platformBroadcast, JSON.stringify(payloadJson)],
      )
      .catch(() => ({ rows: [] as Array<{ id: number }> }));

    const sseEnvelope: SseBroadcastEvent = {
      id: Number(inserted.rows[0]?.id ?? Date.now()),
      eventType: 'dashboard.counters_dirty',
      channelOrgId,
      channelUserId: null,
      platformBroadcast,
      payloadJson,
    };

    await options.redis.publish(SSE_PUBSUB_CHANNEL, JSON.stringify(sseEnvelope));
  }

  options.logger?.debug({ summary }, 'Daily impact rollup computed');
  return summary;
}
