import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  FOOD_SAFETY_DISCLAIMER,
  createPaginatedResponseSchema,
  cursorPaginationQuerySchema,
  errorEnvelopeSchema,
  isoDateTimeSchema,
  listingDtoSchema,
  orgStatusSchema,
  orgTypeSchema,
  redactedListingDtoSchema,
  userStatusSchema,
  uuidSchema,
} from '@foodrescue/contracts';
import { and, desc, eq, exists, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import {
  foodListings,
  impactEvents,
  organisations,
  outboxEvents,
  refreshSessions,
  reservations,
  users,
} from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { publishSseEvents, recordDomainEvents } from '../../lib/outbox.js';
import { projectListing } from '../../lib/projection.js';
import { createAuthGuards } from '../../plugins/auth.js';

const adminOrgRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  publicDisplayName: z.string().nullable(),
  type: orgTypeSchema,
  status: orgStatusSchema,
  serviceRadiusKm: z.number(),
  createdAt: isoDateTimeSchema,
});

const adminUserRowSchema = z.object({
  id: uuidSchema,
  email: z.string().email(),
  fullName: z.string(),
  status: userStatusSchema,
  createdAt: isoDateTimeSchema,
});

const statusUpdateBodySchema = z
  .object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(2).max(500),
  })
  .strict();

const categoryConfigItemSchema = z
  .object({
    slug: z.string().trim().min(2).max(64),
    label: z.string().trim().min(2).max(120),
    minPickupBufferMinutes: z.number().int().min(5).max(240),
    isActive: z.boolean(),
  })
  .strict();

const adminAuditEventSchema = z.object({
  id: uuidSchema,
  listingId: uuidSchema.nullable(),
  organisationId: uuidSchema.nullable(),
  actorUserId: uuidSchema.nullable(),
  eventType: z.string(),
  payloadJson: z.record(z.unknown()),
  createdAt: isoDateTimeSchema,
});

const idParamsSchema = z.object({
  id: uuidSchema,
});

const exportQuerySchema = z.object({
  from: isoDateTimeSchema.optional(),
  to: isoDateTimeSchema.optional(),
  format: z.enum(['csv', 'json']).default('csv'),
});

const dlqRowSchema = z.object({
  id: uuidSchema,
  queueName: z.string(),
  jobId: z.string().nullable(),
  jobName: z.string(),
  payloadJson: z.record(z.unknown()),
  errorMessage: z.string(),
  errorStack: z.string().nullable(),
  attemptsMade: z.number().int(),
  failedAt: isoDateTimeSchema,
  replayedAt: isoDateTimeSchema.nullable(),
});

const DEFAULT_CATEGORIES: Array<z.infer<typeof categoryConfigItemSchema>> = [
  { slug: 'cooked_meals', label: 'Cooked Meals', minPickupBufferMinutes: 30, isActive: true },
  { slug: 'bakery', label: 'Bakery & Bread', minPickupBufferMinutes: 30, isActive: true },
  { slug: 'produce', label: 'Fresh Produce', minPickupBufferMinutes: 30, isActive: true },
  { slug: 'dairy_chilled', label: 'Dairy & Chilled', minPickupBufferMinutes: 30, isActive: true },
  { slug: 'dry_goods', label: 'Dry & Packaged Goods', minPickupBufferMinutes: 30, isActive: true },
  { slug: 'beverages', label: 'Packaged Beverages', minPickupBufferMinutes: 30, isActive: true },
];

interface AuditCursor {
  occurredAt: string;
  id: string;
}

function encodeAuditCursor(c: AuditCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeAuditCursor(raw: string): AuditCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as AuditCursor).occurredAt === 'string' &&
      typeof (parsed as AuditCursor).id === 'string'
    ) {
      const d = new Date((parsed as AuditCursor).occurredAt);
      if (!Number.isNaN(d.getTime())) {
        return parsed as AuditCursor;
      }
    }
  } catch {
    // fall through
  }
  throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Invalid pagination cursor.');
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function registerAdminRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  const { db, env, redis } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireRole } = createAuthGuards(db, env);
  const adminGuards = [authenticate, requireRole('platform_admin')];

  let categoryCache = DEFAULT_CATEGORIES.map((c) => ({ ...c }));

  typedApp.get(
    '/admin/organisations',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        response: {
          200: z.object({ data: z.array(adminOrgRowSchema) }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (_request, reply) => {
      const rows = await db
        .select()
        .from(organisations)
        .where(isNull(organisations.deletedAt))
        .orderBy(desc(organisations.createdAt));

      return reply.status(200).send({
        data: rows.map((o) => ({
          id: o.id,
          name: o.name,
          publicDisplayName: o.publicDisplayName,
          type: o.type,
          status: o.status,
          serviceRadiusKm: Number(o.serviceRadiusKm),
          createdAt: o.createdAt.toISOString(),
        })),
      });
    },
  );

  typedApp.patch(
    '/admin/organisations/:id/status',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        params: idParamsSchema,
        body: statusUpdateBodySchema,
        response: {
          200: adminOrgRowSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { status, reason } = request.body;
      const now = new Date();

      const txRes = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(organisations)
          .set({ status, updatedAt: now })
          .where(and(eq(organisations.id, id), isNull(organisations.deletedAt)))
          .returning();

        if (!updated) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
        }

        const sseRows = await recordDomainEvents(tx, {
          sse: [
            {
              eventType: 'dashboard.counters_dirty',
              channelOrgId: id,
              platformBroadcast: true,
              payloadJson: { organisationId: id, status, reason },
            },
          ],
        });

        return { updated, sseRows };
      });

      await publishSseEvents(txRes.sseRows, redis);
      request.log.info(
        { organisationId: id, status, reason, actorUserId: request.auth!.userId },
        'Admin updated organisation status',
      );

      return reply.status(200).send({
        id: txRes.updated.id,
        name: txRes.updated.name,
        publicDisplayName: txRes.updated.publicDisplayName,
        type: txRes.updated.type,
        status: txRes.updated.status,
        serviceRadiusKm: Number(txRes.updated.serviceRadiusKm),
        createdAt: txRes.updated.createdAt.toISOString(),
      });
    },
  );

  typedApp.get(
    '/admin/users',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        response: {
          200: z.object({ data: z.array(adminUserRowSchema) }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (_request, reply) => {
      const rows = await db
        .select()
        .from(users)
        .where(isNull(users.deletedAt))
        .orderBy(desc(users.createdAt));

      return reply.status(200).send({
        data: rows.map((u) => ({
          id: u.id,
          email: u.email,
          fullName: u.fullName,
          status: u.status,
          createdAt: u.createdAt.toISOString(),
        })),
      });
    },
  );

  typedApp.patch(
    '/admin/users/:id/status',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        params: idParamsSchema,
        body: statusUpdateBodySchema,
        response: {
          200: adminUserRowSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { status, reason } = request.body;
      const now = new Date();

      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(users)
          .set({
            status,
            tokenVersion: sql`${users.tokenVersion} + 1`,
            updatedAt: now,
          })
          .where(and(eq(users.id, id), isNull(users.deletedAt)))
          .returning();

        if (!row) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'User not found.');
        }

        if (status === 'suspended') {
          await tx
            .update(refreshSessions)
            .set({ revokedAt: now })
            .where(and(eq(refreshSessions.userId, id), isNull(refreshSessions.revokedAt)));
        }

        return row;
      });

      request.log.info(
        { targetUserId: id, status, reason, actorUserId: request.auth!.userId },
        'Admin updated user status',
      );

      return reply.status(200).send({
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
      });
    },
  );

  async function persistCategories(nextCategories: Array<z.infer<typeof categoryConfigItemSchema>>) {
    categoryCache = nextCategories.map((c) => ({ ...c }));
    const [platformOrg] = await db
      .select({ id: organisations.id, operatingHoursJson: organisations.operatingHoursJson })
      .from(organisations)
      .where(and(eq(organisations.type, 'platform'), isNull(organisations.deletedAt)))
      .limit(1);

    if (platformOrg) {
      await db
        .update(organisations)
        .set({
          operatingHoursJson: {
            ...platformOrg.operatingHoursJson,
            categoryConfigs: categoryCache,
          },
          updatedAt: new Date(),
        })
        .where(eq(organisations.id, platformOrg.id));
    }
    return categoryCache;
  }

  typedApp.get(
    '/admin/categories',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['admin'],
        response: {
          200: z.object({ data: z.array(categoryConfigItemSchema) }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (_request, reply) => {
      const [platformOrg] = await db
        .select({ operatingHoursJson: organisations.operatingHoursJson })
        .from(organisations)
        .where(and(eq(organisations.type, 'platform'), isNull(organisations.deletedAt)))
        .limit(1);

      const stored = platformOrg?.operatingHoursJson?.categoryConfigs;
      if (Array.isArray(stored)) {
        const parsed = z.array(categoryConfigItemSchema).safeParse(stored);
        if (parsed.success) {
          categoryCache = parsed.data;
        }
      }

      return reply.status(200).send({ data: categoryCache });
    },
  );

  typedApp.put(
    '/admin/categories',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        body: z
          .object({
            categories: z.array(categoryConfigItemSchema).min(1).max(50),
          })
          .strict(),
        response: {
          200: z.object({ data: z.array(categoryConfigItemSchema) }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const saved = await persistCategories(request.body.categories);
      return reply.status(200).send({ data: saved });
    },
  );

  typedApp.post(
    '/admin/categories',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        body: categoryConfigItemSchema,
        response: {
          201: z.object({ data: z.array(categoryConfigItemSchema) }),
          403: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const slug = request.body.slug.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (categoryCache.some((c) => c.slug === slug)) {
        throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, `Category "${slug}" already exists.`);
      }
      const saved = await persistCategories([...categoryCache, { ...request.body, slug }]);
      return reply.status(201).send({ data: saved });
    },
  );

  typedApp.delete(
    '/admin/categories/:slug',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        params: z.object({ slug: z.string().min(1) }),
        response: {
          200: z.object({ data: z.array(categoryConfigItemSchema) }),
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { slug } = request.params;
      if (!categoryCache.some((c) => c.slug === slug)) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, `Category "${slug}" not found.`);
      }
      const saved = await persistCategories(
        categoryCache.map((c) => (c.slug === slug ? { ...c, isActive: false } : c)),
      );
      return reply.status(200).send({ data: saved });
    },
  );

  typedApp.get(
    '/admin/exceptions',
    {
      preHandler: [authenticate, requireRole('platform_admin', 'org_admin')],
      schema: {
        tags: ['admin'],
        response: {
          200: z.object({
            data: z.array(z.union([listingDtoSchema, redactedListingDtoSchema])),
          }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const isOrgAdmin = auth.activeRole === 'org_admin';
      const orgScope = isOrgAdmin
        ? or(
            eq(foodListings.organisationId, auth.activeOrganisationId),
            exists(
              db
                .select({ id: reservations.id })
                .from(reservations)
                .where(
                  and(
                    eq(reservations.listingId, foodListings.id),
                    eq(reservations.recipientOrganisationId, auth.activeOrganisationId),
                  ),
                ),
            ),
          )
        : undefined;

      const rows = await db
        .select({
          listing: foodListings,
          donorOrg: {
            id: organisations.id,
            name: organisations.name,
            type: organisations.type,
            publicDisplayName: organisations.publicDisplayName,
            contactPhone: organisations.contactPhone,
            contactEmail: organisations.contactEmail,
          },
        })
        .from(foodListings)
        .innerJoin(organisations, eq(foodListings.organisationId, organisations.id))
        .where(
          and(
            isNull(foodListings.deletedAt),
            inArray(foodListings.status, ['expired', 'pickup_failed', 'delivery_failed']),
            ...(orgScope ? [orgScope] : []),
          ),
        )
        .orderBy(desc(foodListings.updatedAt))
        .limit(50);

      return reply.status(200).send({
        data: rows.map(({ listing, donorOrg }) =>
          projectListing(listing, donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }),
        ),
      });
    },
  );

  typedApp.get(
    '/admin/audit',
    {
      preHandler: [authenticate, requireRole('platform_admin', 'org_admin')],
      schema: {
        tags: ['admin'],
        querystring: cursorPaginationQuerySchema.extend({
          listingId: uuidSchema.optional(),
        }),
        response: {
          200: createPaginatedResponseSchema(adminAuditEventSchema),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const q = request.query;
      const conditions: SQL[] = [];

      if (auth.activeRole === 'org_admin') {
        conditions.push(
          or(
            eq(impactEvents.organisationId, auth.activeOrganisationId),
            eq(impactEvents.recipientOrganisationId, auth.activeOrganisationId),
          )!,
        );
      }

      if (q.listingId) {
        conditions.push(eq(impactEvents.listingId, q.listingId));
      }

      if (q.cursor) {
        const cur = decodeAuditCursor(q.cursor);
        const curDate = new Date(cur.occurredAt);
        conditions.push(
          or(
            sql`${impactEvents.occurredAt} < ${curDate}`,
            and(
              sql`${impactEvents.occurredAt} = ${curDate}`,
              sql`${impactEvents.id} < ${cur.id}`,
            ),
          )!,
        );
      }

      const rows = await db
        .select()
        .from(impactEvents)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(impactEvents.occurredAt), desc(impactEvents.id))
        .limit(q.limit + 1);

      const hasMore = rows.length > q.limit;
      const pageRows = rows.slice(0, q.limit);

      const data = pageRows.map((row) => ({
        id: row.id,
        listingId: row.listingId,
        organisationId: row.organisationId,
        actorUserId: row.actorId,
        eventType: row.eventType,
        payloadJson: {
          previousStatus: row.previousStatus,
          nextStatus: row.nextStatus,
          reason: row.reason,
          quantity: row.quantity ? Number(row.quantity) : null,
          unit: row.unit,
          estimatedMeals: row.estimatedMeals,
          recipientOrganisationId: row.recipientOrganisationId,
          ...row.metadataJson,
        },
        createdAt: row.occurredAt.toISOString(),
      }));

      const last = pageRows.at(-1);
      const nextCursor =
        hasMore && last
          ? encodeAuditCursor({
              occurredAt: last.occurredAt.toISOString(),
              id: last.id,
            })
          : null;

      return reply.status(200).send({ data, nextCursor, hasMore });
    },
  );

  async function ensureDlqTable() {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS dead_letter_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        queue_name text NOT NULL,
        job_id text,
        job_name text NOT NULL,
        payload_json jsonb NOT NULL,
        error_message text NOT NULL,
        error_stack text,
        attempts_made integer NOT NULL DEFAULT 0,
        failed_at timestamptz NOT NULL DEFAULT now(),
        replayed_at timestamptz
      )
    `);
  }

  typedApp.get(
    '/admin/dlq',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        response: {
          200: z.object({ data: z.array(dlqRowSchema) }),
          403: errorEnvelopeSchema,
        },
      },
    },
    async (_request, reply) => {
      await ensureDlqTable();
      const res = await db.execute<{
        id: string;
        queue_name: string;
        job_id: string | null;
        job_name: string;
        payload_json: Record<string, unknown>;
        error_message: string;
        error_stack: string | null;
        attempts_made: number;
        failed_at: Date | string;
        replayed_at: Date | string | null;
      }>(sql`
        SELECT id, queue_name, job_id, job_name, payload_json, error_message, error_stack,
               attempts_made, failed_at, replayed_at
        FROM dead_letter_jobs
        ORDER BY failed_at DESC
        LIMIT 50
      `);

      return reply.status(200).send({
        data: res.rows.map((r) => ({
          id: r.id,
          queueName: r.queue_name,
          jobId: r.job_id,
          jobName: r.job_name,
          payloadJson: r.payload_json ?? {},
          errorMessage: r.error_message,
          errorStack: r.error_stack,
          attemptsMade: Number(r.attempts_made),
          failedAt: new Date(r.failed_at).toISOString(),
          replayedAt: r.replayed_at ? new Date(r.replayed_at).toISOString() : null,
        })),
      });
    },
  );

  typedApp.post(
    '/admin/dlq/:id/replay',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        params: idParamsSchema,
        response: {
          200: dlqRowSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      await ensureDlqTable();
      const { id } = request.params;
      const now = new Date();

      const res = await db.execute<{
        id: string;
        queue_name: string;
        job_id: string | null;
        job_name: string;
        payload_json: Record<string, unknown>;
        error_message: string;
        error_stack: string | null;
        attempts_made: number;
        failed_at: Date | string;
        replayed_at: Date | string | null;
      }>(sql`
        SELECT id, queue_name, job_id, job_name, payload_json, error_message, error_stack,
               attempts_made, failed_at, replayed_at
        FROM dead_letter_jobs
        WHERE id = ${id}
        LIMIT 1
      `);

      const row = res.rows[0];
      if (!row) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Dead-letter job not found.');
      }

      const payload = (row.payload_json ?? {}) as Record<string, unknown>;
      const outboxEventId =
        typeof payload.outboxEventId === 'string' ? payload.outboxEventId : null;
      const aggregateType =
        typeof payload.aggregateType === 'string' ? payload.aggregateType : row.queue_name;
      const aggregateId =
        typeof payload.aggregateId === 'string' ? payload.aggregateId : row.id;
      const eventType =
        typeof payload.eventType === 'string' ? payload.eventType : row.job_name;

      await db.transaction(async (tx) => {
        if (outboxEventId) {
          await tx
            .update(outboxEvents)
            .set({
              status: 'pending',
              attempts: 0,
              lockedUntil: null,
              nextAttemptAt: now,
              lastError: null,
            })
            .where(eq(outboxEvents.id, outboxEventId));
        } else {
          await tx.insert(outboxEvents).values({
            aggregateType,
            aggregateId,
            eventType,
            payloadJson: payload,
            status: 'pending',
            nextAttemptAt: now,
          });
        }

        await tx.execute(sql`
          UPDATE dead_letter_jobs
          SET replayed_at = ${now}
          WHERE id = ${id}
        `);
      });

      return reply.status(200).send({
        id: row.id,
        queueName: row.queue_name,
        jobId: row.job_id,
        jobName: row.job_name,
        payloadJson: payload,
        errorMessage: row.error_message,
        errorStack: row.error_stack,
        attemptsMade: Number(row.attempts_made),
        failedAt: new Date(row.failed_at).toISOString(),
        replayedAt: now.toISOString(),
      });
    },
  );

  typedApp.get(
    '/admin/exports/impact',
    {
      preHandler: adminGuards,
      schema: {
        tags: ['admin'],
        querystring: exportQuerySchema,
      },
    },
    async (request, reply) => {
      const now = new Date();
      const from = request.query.from
        ? new Date(request.query.from)
        : new Date(now.getTime() - 30 * 24 * 60 * 60_000);
      const to = request.query.to ? new Date(request.query.to) : now;

      if (from.getTime() > to.getTime()) {
        throw new AppError(400, ERROR_CODES.BAD_REQUEST, '`from` must precede `to`.');
      }

      const rows = await db
        .select({
          category: foodListings.category,
          status: foodListings.status,
          storageCondition: foodListings.storageCondition,
          unit: foodListings.unit,
          quantity: foodListings.quantity,
          estimatedMeals: foodListings.estimatedMeals,
          publishedAt: foodListings.publishedAt,
          updatedAt: foodListings.updatedAt,
        })
        .from(foodListings)
        .where(
          and(
            isNull(foodListings.deletedAt),
            inArray(foodListings.status, [
              'delivered',
              'closed',
              'expired',
              'pickup_failed',
              'delivery_failed',
            ]),
            gte(foodListings.updatedAt, from),
            lte(foodListings.updatedAt, to),
          ),
        )
        .orderBy(desc(foodListings.updatedAt));

      const anonymised = rows.map((r) => ({
        category: r.category,
        status: r.status,
        storageCondition: r.storageCondition,
        quantity: Number(r.quantity),
        unit: r.unit,
        estimatedMeals: r.estimatedMeals,
        publishedDate: r.publishedAt ? r.publishedAt.toISOString().slice(0, 10) : null,
        updatedDate: r.updatedAt.toISOString().slice(0, 10),
      }));

      if (request.query.format === 'json') {
        return reply.status(200).send({
          range: { from: from.toISOString(), to: to.toISOString() },
          safetyDisclaimer: FOOD_SAFETY_DISCLAIMER,
          rows: anonymised,
        });
      }

      const header =
        'category,status,storage_condition,quantity,unit,donor_estimated_meals,published_date,updated_date';
      const lines = anonymised.map((r) =>
        [
          csvCell(r.category),
          csvCell(r.status),
          csvCell(r.storageCondition),
          csvCell(r.quantity),
          csvCell(r.unit),
          csvCell(r.estimatedMeals),
          csvCell(r.publishedDate),
          csvCell(r.updatedDate),
        ].join(','),
      );
      const csvBody = `${header}\n${lines.join('\n')}\n`;

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          'attachment; filename="foodrescue-impact-anonymised.csv"',
        )
        .status(200)
        .send(csvBody);
    },
  );
}
