import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  FOOD_SAFETY_DISCLAIMER,
  LISTING_STATUS_ENUM,
  createPaginatedResponseSchema,
  dashboardDonationsDtoSchema,
  dashboardImpactDtoSchema,
  errorEnvelopeSchema,
  isoDateTimeSchema,
  notificationDtoSchema,
  notificationsQuerySchema,
  uuidSchema,
  type FoodUnit,
  type ListingStatus,
} from '@foodrescue/contracts';
import { and, desc, eq, exists, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import {
  foodListings,
  notifications,
  pickupTasks,
  reservations,
} from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { createAuthGuards } from '../../plugins/auth.js';

const impactQuerySchema = z.object({
  from: isoDateTimeSchema.optional(),
  to: isoDateTimeSchema.optional(),
});

const notificationParamsSchema = z.object({
  id: uuidSchema,
});

interface NotificationCursor {
  createdAt: string;
  id: string;
}

function encodeNotifCursor(c: NotificationCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeNotifCursor(raw: string): NotificationCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as NotificationCursor).createdAt === 'string' &&
      typeof (parsed as NotificationCursor).id === 'string'
    ) {
      const d = new Date((parsed as NotificationCursor).createdAt);
      if (!Number.isNaN(d.getTime())) {
        return parsed as NotificationCursor;
      }
    }
  } catch {
    // fall through
  }
  throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Invalid pagination cursor.');
}

function buildOrgListingScope(
  db: DbClient,
  activeOrganisationId: string,
  isPlatformAdmin: boolean,
): SQL | undefined {
  if (isPlatformAdmin) return undefined;
  return or(
    eq(foodListings.organisationId, activeOrganisationId),
    exists(
      db
        .select({ id: reservations.id })
        .from(reservations)
        .where(
          and(
            eq(reservations.listingId, foodListings.id),
            eq(reservations.recipientOrganisationId, activeOrganisationId),
            inArray(reservations.status, ['active', 'fulfilled']),
          ),
        ),
    ),
  );
}

export async function registerDashboardRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate } = createAuthGuards(db, env);

  typedApp.get(
    '/dashboard/donations',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['dashboard'],
        response: {
          200: dashboardDonationsDtoSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const orgScope = buildOrgListingScope(db, auth.activeOrganisationId, isPlatformAdmin);
      const baseWhere = orgScope
        ? and(isNull(foodListings.deletedAt), orgScope)
        : isNull(foodListings.deletedAt);

      const statusRows = await db
        .select({
          status: foodListings.status,
          count: sql<number>`count(*)::int`,
        })
        .from(foodListings)
        .where(baseWhere)
        .groupBy(foodListings.status);

      const countsByStatus = Object.fromEntries(
        LISTING_STATUS_ENUM.map((s) => [s, 0]),
      ) as Record<ListingStatus, number>;
      for (const r of statusRows) {
        countsByStatus[r.status] = r.count;
      }

      const now = new Date();
      const soonCutoff = new Date(now.getTime() + 60 * 60_000);
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60_000);

      const [expSoonRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(foodListings)
        .where(
          and(
            baseWhere,
            inArray(foodListings.status, ['published', 'reserved', 'pickup_assigned']),
            sql`${foodListings.expiresAt} > ${now}`,
            lte(foodListings.expiresAt, soonCutoff),
          ),
        );

      const [recentFailRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(foodListings)
        .where(
          and(
            baseWhere,
            inArray(foodListings.status, ['pickup_failed', 'delivery_failed']),
            gte(foodListings.updatedAt, sevenDaysAgo),
          ),
        );

      return reply.status(200).send({
        countsByStatus,
        expiringSoonCount: expSoonRow?.count ?? 0,
        recentFailureCount: recentFailRow?.count ?? 0,
      });
    },
  );

  typedApp.get(
    '/dashboard/impact',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['dashboard'],
        querystring: impactQuerySchema,
        response: {
          200: dashboardImpactDtoSchema,
          400: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const now = new Date();
      const from = request.query.from
        ? new Date(request.query.from)
        : new Date(now.getTime() - 30 * 24 * 60 * 60_000);
      const to = request.query.to ? new Date(request.query.to) : now;

      if (from.getTime() > to.getTime()) {
        throw new AppError(400, ERROR_CODES.BAD_REQUEST, '`from` must precede `to`.');
      }

      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const orgScope = buildOrgListingScope(db, auth.activeOrganisationId, isPlatformAdmin);
      const baseWhere = and(
        isNull(foodListings.deletedAt),
        gte(foodListings.updatedAt, from),
        lte(foodListings.updatedAt, to),
        ...(orgScope ? [orgScope] : []),
      );

      const deliveredListingsRows = await db
        .select({
          id: foodListings.id,
          unit: foodListings.unit,
          quantity: foodListings.quantity,
          estimatedMeals: foodListings.estimatedMeals,
          publishedAt: foodListings.publishedAt,
        })
        .from(foodListings)
        .where(and(baseWhere, inArray(foodListings.status, ['delivered', 'closed'])));

      const [expiredRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(foodListings)
        .where(and(baseWhere, eq(foodListings.status, 'expired')));

      const [failedRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(foodListings)
        .where(and(baseWhere, inArray(foodListings.status, ['pickup_failed', 'delivery_failed'])));

      // Separate unit aggregation — NEVER convert weight/units into meals
      const byUnitMap = new Map<FoodUnit, { total: number; listingCount: number }>();
      let donorProvidedTotal = 0;
      let listingsWithEstimate = 0;
      let listingsWithoutEstimate = 0;

      for (const row of deliveredListingsRows) {
        const current = byUnitMap.get(row.unit) ?? { total: 0, listingCount: 0 };
        current.total = Math.round((current.total + Number(row.quantity)) * 1000) / 1000;
        current.listingCount += 1;
        byUnitMap.set(row.unit, current);

        if (row.estimatedMeals !== null) {
          donorProvidedTotal += row.estimatedMeals;
          listingsWithEstimate += 1;
        } else {
          listingsWithoutEstimate += 1;
        }
      }

      const deliveredIds = deliveredListingsRows.map((r) => r.id);
      let avgDeliveryMinutes: number | null = null;
      if (deliveredIds.length > 0) {
        const taskRows = await db
          .select({
            listingId: pickupTasks.listingId,
            deliveredAt: pickupTasks.deliveredAt,
            assignedAt: pickupTasks.assignedAt,
          })
          .from(pickupTasks)
          .where(
            and(
              inArray(pickupTasks.listingId, deliveredIds),
              eq(pickupTasks.status, 'delivered'),
              isNotNull(pickupTasks.deliveredAt),
            ),
          );

        const pubMap = new Map(
          deliveredListingsRows.map((r) => [r.id, r.publishedAt]),
        );
        let sumMinutes = 0;
        let countMinutes = 0;
        for (const t of taskRows) {
          const start = pubMap.get(t.listingId) ?? t.assignedAt;
          if (t.deliveredAt && start) {
            const diffMin = Math.max(
              0,
              (t.deliveredAt.getTime() - start.getTime()) / 60_000,
            );
            sumMinutes += diffMin;
            countMinutes += 1;
          }
        }
        if (countMinutes > 0) {
          avgDeliveryMinutes = Math.round((sumMinutes / countMinutes) * 10) / 10;
        }
      }

      const quantityRescuedByUnit = [...byUnitMap.entries()].map(([unit, stats]) => ({
        unit,
        total: stats.total,
        listingCount: stats.listingCount,
      }));

      return reply.status(200).send({
        range: {
          from: from.toISOString(),
          to: to.toISOString(),
        },
        deliveredListings: deliveredListingsRows.length,
        expiredListings: expiredRow?.count ?? 0,
        failedPickups: failedRow?.count ?? 0,
        avgDeliveryMinutes,
        quantityRescuedByUnit,
        estimatedMeals: {
          donorProvidedTotal,
          listingsWithEstimate,
          listingsWithoutEstimate,
          note: 'Donor-provided estimates only. FoodRescue never converts weight or units into meals.',
        },
        safetyDisclaimer: FOOD_SAFETY_DISCLAIMER,
      });
    },
  );

  typedApp.get(
    '/notifications',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['notifications'],
        querystring: notificationsQuerySchema,
        response: {
          200: createPaginatedResponseSchema(notificationDtoSchema),
          400: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const q = request.query;
      const conditions: SQL[] = [
        eq(notifications.userId, auth.userId),
        eq(notifications.channel, 'in_app'),
      ];

      if (q.unreadOnly) {
        conditions.push(isNull(notifications.readAt));
      }

      if (q.cursor) {
        const cur = decodeNotifCursor(q.cursor);
        const curDate = new Date(cur.createdAt);
        conditions.push(
          or(
            sql`${notifications.createdAt} < ${curDate}`,
            and(
              sql`${notifications.createdAt} = ${curDate}`,
              sql`${notifications.id} < ${cur.id}`,
            ),
          )!,
        );
      }

      const rows = await db
        .select()
        .from(notifications)
        .where(and(...conditions))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(q.limit + 1);

      const hasMore = rows.length > q.limit;
      const pageRows = rows.slice(0, q.limit);

      const data = pageRows.map((n) => ({
        id: n.id,
        channel: n.channel as 'in_app' | 'email',
        eventType: n.eventType,
        title: n.title,
        body: n.body,
        resourceType: n.resourceType,
        resourceId: n.resourceId,
        readAt: n.readAt ? n.readAt.toISOString() : null,
        createdAt: n.createdAt.toISOString(),
      }));

      const last = pageRows.at(-1);
      const nextCursor =
        hasMore && last
          ? encodeNotifCursor({
              createdAt: last.createdAt.toISOString(),
              id: last.id,
            })
          : null;

      return reply.status(200).send({ data, nextCursor, hasMore });
    },
  );

  typedApp.post(
    '/notifications/:id/read',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['notifications'],
        params: notificationParamsSchema,
        response: {
          200: notificationDtoSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params;
      const now = new Date();

      const [updated] = await db
        .update(notifications)
        .set({ readAt: sql`COALESCE(${notifications.readAt}, ${now})` })
        .where(and(eq(notifications.id, id), eq(notifications.userId, auth.userId)))
        .returning();

      if (!updated) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Notification not found.');
      }

      return reply.status(200).send({
        id: updated.id,
        channel: updated.channel as 'in_app' | 'email',
        eventType: updated.eventType,
        title: updated.title,
        body: updated.body,
        resourceType: updated.resourceType,
        resourceId: updated.resourceId,
        readAt: updated.readAt ? updated.readAt.toISOString() : null,
        createdAt: updated.createdAt.toISOString(),
      });
    },
  );
}
