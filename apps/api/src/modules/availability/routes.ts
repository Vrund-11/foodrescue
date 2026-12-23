import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  availabilityDtoSchema,
  errorEnvelopeSchema,
  replaceAvailabilitySchema,
  uuidSchema,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import { availability, memberships, zones } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { createAuthGuards } from '../../plugins/auth.js';

const availabilityQuerySchema = z.object({
  weekday: z.coerce.number().int().min(0).max(6).optional(),
  zoneId: uuidSchema.optional(),
  volunteerId: uuidSchema.optional(),
});

function parseTimeSec(t: string): number {
  const parts = t.split(':').map(Number);
  return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}

function normalizeTime(t: string): string {
  return t.length === 5 ? `${t}:00` : t;
}

export async function registerAvailabilityRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireRole } = createAuthGuards(db, env);

  typedApp.get(
    '/volunteers/availability',
    {
      preHandler: [
        authenticate,
        requireRole(
          'volunteer',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['availability'],
        querystring: availabilityQuerySchema,
        response: {
          200: z.object({ data: z.array(availabilityDtoSchema) }),
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { weekday, zoneId, volunteerId } = request.query;

      const conditions = [
        eq(availability.organisationId, auth.activeOrganisationId),
        isNull(availability.deletedAt),
      ];

      if (auth.activeRole === 'volunteer') {
        conditions.push(eq(availability.volunteerId, auth.userId));
      } else if (volunteerId) {
        conditions.push(eq(availability.volunteerId, volunteerId));
      }

      if (weekday !== undefined) {
        conditions.push(eq(availability.weekday, weekday));
      }
      if (zoneId) {
        conditions.push(eq(availability.zoneId, zoneId));
      }

      const rows = await db
        .select()
        .from(availability)
        .where(and(...conditions));

      return reply.status(200).send({
        data: rows.map((r) => ({
          id: r.id,
          organisationId: r.organisationId,
          volunteerId: r.volunteerId,
          weekday: r.weekday,
          startTime: r.startTime,
          endTime: r.endTime,
          zoneId: r.zoneId,
          isActive: r.isActive,
        })),
      });
    },
  );

  typedApp.put(
    '/volunteers/availability',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['availability'],
        body: replaceAvailabilitySchema,
        response: {
          200: z.object({ data: z.array(availabilityDtoSchema) }),
          404: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { slots, volunteerId } = request.body;
      let targetVolunteerId = auth.userId;

      if (volunteerId && volunteerId !== auth.userId) {
        if (auth.activeRole !== 'org_admin' && auth.activeRole !== 'platform_admin') {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Only organisation admins can update another volunteer schedule.',
          );
        }
        const [member] = await db
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.organisationId, auth.activeOrganisationId),
              eq(memberships.userId, volunteerId),
              eq(memberships.role, 'volunteer'),
              eq(memberships.status, 'active'),
              isNull(memberships.deletedAt),
            ),
          )
          .limit(1);
        if (!member) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Active volunteer not found in organisation.');
        }
        targetVolunteerId = volunteerId;
      }

      for (const slot of slots) {
        if (parseTimeSec(slot.endTime) <= parseTimeSec(slot.startTime)) {
          throw new AppError(
            422,
            ERROR_CODES.VALIDATION_ERROR,
            'endTime must be strictly after startTime.',
          );
        }
      }

      const zoneIds = [...new Set(slots.map((s) => s.zoneId).filter((z): z is string => Boolean(z)))];
      if (zoneIds.length > 0) {
        const validZones = await db
          .select({ id: zones.id })
          .from(zones)
          .where(
            and(
              eq(zones.organisationId, auth.activeOrganisationId),
              isNull(zones.deletedAt),
            ),
          );
        const validSet = new Set(validZones.map((z) => z.id));
        for (const zid of zoneIds) {
          if (!validSet.has(zid)) {
            throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found for organisation.');
          }
        }
      }

      const now = new Date();
      const inserted = await db.transaction(async (tx) => {
        await tx
          .update(availability)
          .set({ deletedAt: now, isActive: false, updatedAt: now })
          .where(
            and(
              eq(availability.organisationId, auth.activeOrganisationId),
              eq(availability.volunteerId, targetVolunteerId),
              isNull(availability.deletedAt),
            ),
          );

        if (slots.length === 0) return [];

        return tx
          .insert(availability)
          .values(
            slots.map((s) => ({
              organisationId: auth.activeOrganisationId,
              volunteerId: targetVolunteerId,
              weekday: s.weekday,
              startTime: normalizeTime(s.startTime),
              endTime: normalizeTime(s.endTime),
              zoneId: s.zoneId,
              isActive: s.isActive,
            })),
          )
          .returning();
      });

      return reply.status(200).send({
        data: inserted.map((r) => ({
          id: r.id,
          organisationId: r.organisationId,
          volunteerId: r.volunteerId,
          weekday: r.weekday,
          startTime: r.startTime,
          endTime: r.endTime,
          zoneId: r.zoneId,
          isActive: r.isActive,
        })),
      });
    },
  );
}
