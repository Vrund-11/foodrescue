import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  capacityDtoSchema,
  errorEnvelopeSchema,
  upsertCapacitySchema,
  uuidSchema,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import { recipientCapacities, zones } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { createAuthGuards } from '../../plugins/auth.js';

const orgParamsSchema = z.object({
  organisationId: uuidSchema,
});

function formatCapacity(row: typeof recipientCapacities.$inferSelect) {
  return {
    id: row.id,
    organisationId: row.organisationId,
    zoneId: row.zoneId,
    unit: row.unit,
    maxQuantity: Number(row.maxQuantity),
    reservedQuantity: Number(row.reservedQuantity),
    storageCondition: row.storageCondition,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function registerCapacityRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireOrgScope, requireRole } = createAuthGuards(db, env);

  typedApp.get(
    '/organisations/:organisationId/capacity',
    {
      preHandler: [authenticate, requireOrgScope('organisationId')],
      schema: {
        tags: ['capacities'],
        params: orgParamsSchema,
        response: {
          200: z.object({ data: z.array(capacityDtoSchema) }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const rows = await db
        .select()
        .from(recipientCapacities)
        .where(eq(recipientCapacities.organisationId, organisationId));

      return reply.status(200).send({
        data: rows.map(formatCapacity),
      });
    },
  );

  typedApp.put(
    '/organisations/:organisationId/capacity',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('ngo_coordinator', 'community_kitchen', 'org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['capacities'],
        params: orgParamsSchema,
        body: upsertCapacitySchema,
        response: {
          200: capacityDtoSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const { zoneId, unit, maxQuantity, storageCondition } = request.body;
      const auth = request.auth!;

      if (zoneId) {
        const [zoneRow] = await db
          .select({ id: zones.id })
          .from(zones)
          .where(
            and(
              eq(zones.id, zoneId),
              eq(zones.organisationId, organisationId),
              isNull(zones.deletedAt),
            ),
          )
          .limit(1);
        if (!zoneRow) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found for organisation.');
        }
      }

      const upserted = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(recipientCapacities)
          .where(
            and(
              eq(recipientCapacities.organisationId, organisationId),
              eq(recipientCapacities.unit, unit),
              zoneId
                ? eq(recipientCapacities.zoneId, zoneId)
                : isNull(recipientCapacities.zoneId),
              storageCondition
                ? eq(recipientCapacities.storageCondition, storageCondition)
                : isNull(recipientCapacities.storageCondition),
            ),
          )
          .for('update')
          .limit(1);

        if (existing) {
          if (maxQuantity < Number(existing.reservedQuantity)) {
            throw new AppError(
              409,
              ERROR_CODES.INSUFFICIENT_CAPACITY,
              'maxQuantity cannot be less than currently reserved quantity.',
            );
          }
          const [updated] = await tx
            .update(recipientCapacities)
            .set({
              maxQuantity: maxQuantity.toFixed(3),
              updatedBy: auth.userId,
              updatedAt: new Date(),
            })
            .where(eq(recipientCapacities.id, existing.id))
            .returning();
          return updated!;
        }

        const [inserted] = await tx
          .insert(recipientCapacities)
          .values({
            organisationId,
            zoneId,
            unit,
            maxQuantity: maxQuantity.toFixed(3),
            reservedQuantity: '0.000',
            storageCondition,
            updatedBy: auth.userId,
          })
          .returning();
        return inserted!;
      });

      return reply.status(200).send(formatCapacity(upserted));
    },
  );
}
