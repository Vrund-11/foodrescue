import { describe, expect, it } from 'vitest';
import { runExpirySweep } from '../src/handlers/expiry.js';
import type { PoolClientLike, PoolLike } from '../src/types.js';

interface RecordedQuery {
  sql: string;
  values: readonly unknown[] | undefined;
}

function createFakeExpiryPool(options: {
  duplicateImpactInsert?: boolean;
  staleReservationListingUnexpired?: boolean;
} = {}) {
  const queries: RecordedQuery[] = [];
  const now = new Date('2026-12-22T12:00:00.000Z');
  let impactCalls = 0;

  const client: PoolClientLike = {
    async query(sql: string, values?: readonly unknown[]) {
      queries.push({ sql, values });

      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 } as never;
      }

      if (sql.includes('FROM food_listings') && sql.includes('FOR UPDATE SKIP LOCKED')) {
        if (options.staleReservationListingUnexpired) {
          return { rows: [], rowCount: 0 } as never;
        }
        return {
          rows: [
            {
              id: 'listing-1',
              organisation_id: 'org-donor',
              status: 'reserved',
              version: 2,
              quantity: '10.000',
              unit: 'kg',
              estimated_meals: 25,
            },
          ],
          rowCount: 1,
        } as never;
      }

      if (sql.includes('UPDATE food_listings') && sql.includes("SET status = 'expired'")) {
        return { rows: [{ id: 'listing-1' }], rowCount: 1 } as never;
      }

      if (sql.includes('FROM reservations') && sql.includes("status = 'active'") && !sql.includes('SKIP LOCKED')) {
        return {
          rows: [{ id: 'res-1', recipient_organisation_id: 'org-ngo' }],
          rowCount: 1,
        } as never;
      }

      if (sql.includes('FROM reservations r') && sql.includes('FOR UPDATE OF fl SKIP LOCKED')) {
        if (!options.staleReservationListingUnexpired) {
          return { rows: [], rowCount: 0 } as never;
        }
        return {
          rows: [
            {
              id: 'res-stale-1',
              listing_id: 'listing-2',
              recipient_organisation_id: 'org-ngo',
              listing_organisation_id: 'org-donor',
              listing_status: 'reserved',
              listing_expires_at: new Date(now.getTime() + 120 * 60_000),
              listing_pickup_end_at: new Date(now.getTime() + 90 * 60_000),
              listing_quantity: '5.000',
              listing_unit: 'trays',
              listing_storage_condition: 'hot_held',
              listing_zone_id: null,
              listing_estimated_meals: null,
            },
          ],
          rowCount: 1,
        } as never;
      }

      if (sql.includes('FROM recipient_capacities') && sql.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              id: 'cap-1',
              zone_id: null,
              storage_condition: 'hot_held',
              reserved_quantity: '10.000',
            },
          ],
          rowCount: 1,
        } as never;
      }

      if (sql.includes('INSERT INTO sse_events')) {
        return { rows: [{ id: 700 }], rowCount: 1 } as never;
      }

      if (sql.includes('UPDATE reservations') && sql.includes('RETURNING id')) {
        return { rows: [{ id: 'res-stale-1' }], rowCount: 1 } as never;
      }

      if (sql.includes('INSERT INTO impact_events')) {
        impactCalls += 1;
        if (options.duplicateImpactInsert) {
          return { rows: [], rowCount: 0 } as never;
        }
        return { rows: [{ id: `impact-${impactCalls}` }], rowCount: 1 } as never;
      }

      return { rows: [], rowCount: 1 } as never;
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

  return { pool, queries, now };
}

describe('expiry handler', () => {
  it('expires overdue listings atomically using FOR UPDATE SKIP LOCKED and emits impact, outbox, and sse events', async () => {
    const { pool, queries, now } = createFakeExpiryPool();

    const result = await runExpirySweep(pool, {}, { now });

    expect(result).toEqual({
      expiredListings: 1,
      expiredReservations: 0,
      impactEventsCreated: 1,
    });

    const selectListings = queries.find((q) => q.sql.includes('FROM food_listings'));
    expect(selectListings?.sql).toContain('FOR UPDATE SKIP LOCKED');

    const capRelease = queries.find((q) => q.sql.includes('UPDATE recipient_capacities'));
    expect(capRelease?.values).toEqual([now, '10.000', 'cap-1']);

    const outboxInsert = queries.find((q) => q.sql.includes('INSERT INTO outbox_events'));
    expect(outboxInsert).toBeDefined();
    expect(outboxInsert?.values?.[1]).toBe('listing.expired');
    expect(String(outboxInsert?.values?.[2])).toContain('"publishSse":true');

    const sseInsert = queries.find((q) => q.sql.includes('INSERT INTO sse_events'));
    expect(sseInsert).toBeDefined();
  });

  it('produces zero duplicate outbox or sse events when impact_events conflict returns 0 rows (idempotent rerun)', async () => {
    const { pool, queries, now } = createFakeExpiryPool({ duplicateImpactInsert: true });

    const result = await runExpirySweep(pool, {}, { now });

    expect(result.expiredListings).toBe(1);
    expect(result.impactEventsCreated).toBe(0);
    expect(queries.filter((q) => q.sql.includes('INSERT INTO outbox_events'))).toHaveLength(0);
    expect(queries.filter((q) => q.sql.includes('INSERT INTO sse_events'))).toHaveLength(0);
  });

  it('expires stale unconfirmed reservations and re-opens listing to published when listing is still valid', async () => {
    const { pool, queries, now } = createFakeExpiryPool({
      staleReservationListingUnexpired: true,
    });

    const result = await runExpirySweep(pool, {}, { now });

    expect(result).toEqual({
      expiredListings: 0,
      expiredReservations: 1,
      impactEventsCreated: 1,
    });

    const listingReopen = queries.find(
      (q) => q.sql.includes('UPDATE food_listings') && q.sql.includes('SET status = $2'),
    );
    expect(listingReopen?.values?.[1]).toBe('published');
  });
});
