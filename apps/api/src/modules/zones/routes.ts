import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  createZoneSchema,
  errorEnvelopeSchema,
  updateZoneSchema,
  uuidSchema,
  zoneDtoSchema,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import { zones } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { createAuthGuards } from '../../plugins/auth.js';

const orgParamsSchema = z.object({
  organisationId: uuidSchema,
});

const orgZoneParamsSchema = z.object({
  organisationId: uuidSchema,
  zoneId: uuidSchema,
});

const zoneParamsSchema = z.object({
  zoneId: uuidSchema,
});

function formatZone(zRow: typeof zones.$inferSelect) {
  return {
    id: zRow.id,
    organisationId: zRow.organisationId,
    name: zRow.name,
    centerLatitude: zRow.centerLatitude,
    centerLongitude: zRow.centerLongitude,
    radiusKm: Number(zRow.radiusKm),
    isActive: zRow.isActive,
    createdAt: zRow.createdAt.toISOString(),
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code?: string }).code === '23505') return true;
  if ('cause' in err) return isPgUniqueViolation((err as { cause?: unknown }).cause);
  return false;
}

export async function registerZoneRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireOrgScope, requireRole } = createAuthGuards(db, env);

  async function createZoneForOrg(
    organisationId: string,
    body: z.infer<typeof createZoneSchema>,
  ) {
    try {
      const [inserted] = await db
        .insert(zones)
        .values({
          organisationId,
          name: body.name,
          centerLatitude: body.centerLatitude,
          centerLongitude: body.centerLongitude,
          radiusKm: body.radiusKm.toFixed(2),
          isActive: body.isActive,
        })
        .returning();
      return formatZone(inserted!);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(
          409,
          ERROR_CODES.VERSION_CONFLICT,
          'A zone with this name already exists for the organisation.',
        );
      }
      throw err;
    }
  }

  async function updateZoneForOrg(
    organisationId: string,
    zoneId: string,
    body: z.infer<typeof updateZoneSchema>,
  ) {
    const patch: Partial<typeof zones.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.name !== undefined) patch.name = body.name;
    if (body.centerLatitude !== undefined) patch.centerLatitude = body.centerLatitude;
    if (body.centerLongitude !== undefined) patch.centerLongitude = body.centerLongitude;
    if (body.radiusKm !== undefined) patch.radiusKm = body.radiusKm.toFixed(2);
    if (body.isActive !== undefined) patch.isActive = body.isActive;

    try {
      const [updated] = await db
        .update(zones)
        .set(patch)
        .where(
          and(
            eq(zones.id, zoneId),
            eq(zones.organisationId, organisationId),
            isNull(zones.deletedAt),
          ),
        )
        .returning();
      if (!updated) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
      }
      return formatZone(updated);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(
          409,
          ERROR_CODES.VERSION_CONFLICT,
          'A zone with this name already exists for the organisation.',
        );
      }
      throw err;
    }
  }

  async function deleteZoneForOrg(organisationId: string, zoneId: string) {
    const [deleted] = await db
      .update(zones)
      .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(zones.id, zoneId),
          eq(zones.organisationId, organisationId),
          isNull(zones.deletedAt),
        ),
      )
      .returning({ id: zones.id });
    if (!deleted) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
    }
    return { deleted: true, id: deleted.id };
  }

  // Note: GET /organisations/:organisationId/zones is registered in modules/organisations/routes.ts
  typedApp.post(
    '/organisations/:organisationId/zones',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['zones'],
        params: orgParamsSchema,
        body: createZoneSchema,
        response: {
          201: zoneDtoSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const created = await createZoneForOrg(request.params.organisationId, request.body);
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/organisations/:organisationId/zones/:zoneId',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['zones'],
        params: orgZoneParamsSchema,
        body: updateZoneSchema,
        response: {
          200: zoneDtoSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await updateZoneForOrg(
        request.params.organisationId,
        request.params.zoneId,
        request.body,
      );
      return reply.status(200).send(updated);
    },
  );

  typedApp.delete(
    '/organisations/:organisationId/zones/:zoneId',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['zones'],
        params: orgZoneParamsSchema,
        response: {
          200: z.object({ deleted: z.boolean(), id: uuidSchema }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const res = await deleteZoneForOrg(request.params.organisationId, request.params.zoneId);
      return reply.status(200).send(res);
    },
  );

  // Scoped convenience aliases (/zones) for active org
  typedApp.get(
    '/zones',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['zones'],
        response: {
          200: z.object({ data: z.array(zoneDtoSchema) }),
        },
      },
    },
    async (request, reply) => {
      const rows = await db
        .select()
        .from(zones)
        .where(
          and(
            eq(zones.organisationId, request.auth!.activeOrganisationId),
            isNull(zones.deletedAt),
          ),
        );
      return reply.status(200).send({ data: rows.map(formatZone) });
    },
  );

  typedApp.post(
    '/zones',
    {
      preHandler: [authenticate, requireRole('org_admin', 'platform_admin')],
      schema: {
        tags: ['zones'],
        body: createZoneSchema,
        response: {
          201: zoneDtoSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const created = await createZoneForOrg(request.auth!.activeOrganisationId, request.body);
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/zones/:zoneId',
    {
      preHandler: [authenticate, requireRole('org_admin', 'platform_admin')],
      schema: {
        tags: ['zones'],
        params: zoneParamsSchema,
        body: updateZoneSchema,
        response: {
          200: zoneDtoSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await updateZoneForOrg(
        request.auth!.activeOrganisationId,
        request.params.zoneId,
        request.body,
      );
      return reply.status(200).send(updated);
    },
  );

  typedApp.delete(
    '/zones/:zoneId',
    {
      preHandler: [authenticate, requireRole('org_admin', 'platform_admin')],
      schema: {
        tags: ['zones'],
        params: zoneParamsSchema,
        response: {
          200: z.object({ deleted: z.boolean(), id: uuidSchema }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const res = await deleteZoneForOrg(
        request.auth!.activeOrganisationId,
        request.params.zoneId,
      );
      return reply.status(200).send(res);
    },
  );
}
