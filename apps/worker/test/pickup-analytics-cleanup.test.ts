import { describe, expect, it } from 'vitest';
import { aggregateDailyImpact } from '../src/handlers/analytics.js';
import { runCleanupSweep } from '../src/handlers/cleanup.js';
import { runPickupEscalationSweep } from '../src/handlers/pickup.js';
import type { PoolClientLike, PoolLike } from '../src/types.js';

describe('pickup escalation, analytics aggregation, and cleanup handlers', () => {
  it('escalates missed pickup windows and unaccepted deadline tasks with idempotent impact keys', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const client: PoolClientLike = {
      async query(sql: string, values?: readonly unknown[]) {
        queries.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return { rows: [], rowCount: 0 } as never;
        }
        if (sql.includes('pt.pickup_window_end < $1')) {
          return {
            rows: [
              {
                id: 'task-missed-1',
                listing_id: 'listing-1',
                reservation_id: 'res-1',
                recipient_organisation_id: 'org-ngo',
                volunteer_id: 'vol-1',
                listing_organisation_id: 'org-donor',
                listing_status: 'pickup_assigned',
                quantity: '15.000',
                unit: 'kg',
                estimated_meals: null,
              },
            ],
            rowCount: 1,
          } as never;
        }
        if (sql.includes('pt.accept_deadline_at < $1')) {
          return {
            rows: [
              {
                id: 'task-unaccepted-1',
                listing_id: 'listing-2',
                recipient_organisation_id: 'org-ngo',
                volunteer_id: 'vol-2',
                listing_organisation_id: 'org-donor',
              },
            ],
            rowCount: 1,
          } as never;
        }
        return { rows: [{ id: 'row-1' }], rowCount: 1 } as never;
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

    const res = await runPickupEscalationSweep(pool, {}, { now: new Date('2026-12-22T12:00:00Z') });
    expect(res).toEqual({
      missedPickupsEscalated: 1,
      unacceptedTasksEscalated: 1,
    });
    expect(queries.some((q) => q.sql.includes("SET status = 'pickup_failed'"))).toBe(true);
    expect(queries.filter((q) => q.sql.includes('INSERT INTO outbox_events'))).toHaveLength(2);
  });

  it('aggregates daily rescued quantities by unit and donor-reported meals without auto-conversion', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const pool: PoolLike = {
      async connect() {
        throw new Error('unused');
      },
      async query(sql: string, values?: readonly unknown[]) {
        queries.push({ sql, values });
        if (sql.includes('GROUP BY fl.unit')) {
          return {
            rows: [
              { unit: 'kg', total_quantity: '42.500', listing_count: '3' },
              { unit: 'trays', total_quantity: '18.000', listing_count: '2' },
            ],
            rowCount: 2,
          } as never;
        }
        return {
          rows: [
            {
              donor_provided_total: '120',
              listings_with_estimate: '3',
              listings_without_estimate: '2',
              delivered_listings: '5',
            },
          ],
          rowCount: 1,
        } as never;
      },
      async end() {},
    };

    const summary = await aggregateDailyImpact(pool, {
      date: '2026-12-22',
      organisationId: 'org-ngo-1',
    });
    expect(queries[0]?.sql).toContain('r.recipient_organisation_id = $3');
    expect(summary).toEqual({
      date: '2026-12-22',
      deliveredListings: 5,
      quantityRescuedByUnit: [
        { unit: 'kg', totalQuantity: 42.5, listingCount: 3 },
        { unit: 'trays', totalQuantity: 18, listingCount: 2 },
      ],
      estimatedMeals: {
        donorProvidedTotal: 120,
        listingsWithEstimate: 3,
        listingsWithoutEstimate: 2,
      },
    });
  });

  it('runs cleanup deletes with 24h proofs/sse, 48h idempotency_keys, 7d outbox_events, and 30d refresh_sessions cutoffs', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const pool: PoolLike = {
      async connect() {
        throw new Error('unused');
      },
      async query(sql: string, values?: readonly unknown[]) {
        queries.push({ sql, values });
        return { rows: [], rowCount: queries.length } as never;
      },
      async end() {},
    };

    const now = new Date('2026-12-22T12:00:00.000Z');
    const result = await runCleanupSweep(pool, { now });

    expect(result).toEqual({
      deletedPendingProofs: 1,
      deletedIdempotencyKeys: 2,
      deletedOutboxEvents: 3,
      deletedRefreshSessions: 4,
      deletedSseEvents: 5,
    });

    expect(queries[0]?.values?.[0]).toEqual(new Date('2026-12-21T12:00:00.000Z')); // 24h
    expect(queries[1]?.values?.[0]).toEqual(new Date('2026-12-20T12:00:00.000Z')); // 48h
    expect(queries[2]?.values?.[0]).toEqual(new Date('2026-12-15T12:00:00.000Z')); // 7d
    expect(queries[3]?.values?.[0]).toEqual(new Date('2026-11-22T12:00:00.000Z')); // 30d
    expect(queries[4]?.values?.[0]).toEqual(new Date('2026-12-21T12:00:00.000Z')); // 24h
  });
});
