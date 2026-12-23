import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  errorEnvelopeSchema,
  inviteMemberSchema,
  membershipRoleSchema,
  membershipStatusSchema,
  organisationDtoSchema,
  updateOrgSchema,
  uuidSchema,
  zoneDtoSchema,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import { memberships, organisations, users, zones } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import {
  createAuthGuards,
  generateInviteToken,
  hashInviteToken,
  hashPassword,
} from '../../plugins/auth.js';
import { generateInvitePlaceholderSecret } from '../auth/routes.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const orgParamsSchema = z.object({
  organisationId: uuidSchema,
});

const memberListItemSchema = z.object({
  membershipId: uuidSchema,
  userId: uuidSchema,
  email: z.string().email(),
  fullName: z.string(),
  role: membershipRoleSchema,
  status: membershipStatusSchema,
});

const inviteResponseSchema = memberListItemSchema.extend({
  inviteToken: z.string().optional(),
});

function formatOrganisation(org: typeof organisations.$inferSelect) {
  return {
    id: org.id,
    name: org.name,
    type: org.type,
    status: org.status,
    serviceRadiusKm: Number(org.serviceRadiusKm),
    acceptedCategories: org.acceptedCategories,
    preferredCategories: org.preferredCategories,
    supportedStorage: org.supportedStorage,
    timezone: org.timezone,
    publicDisplayName: org.publicDisplayName,
    strictCapacity: org.strictCapacity,
    maxConcurrentTasks: org.maxConcurrentTasks,
    createdAt: org.createdAt.toISOString(),
  };
}

export async function registerOrganisationRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireOrgScope, requireRole } = createAuthGuards(db, env);

  typedApp.get(
    '/organisations/:organisationId',
    {
      preHandler: [authenticate, requireOrgScope('organisationId')],
      schema: {
        tags: ['organisations'],
        params: orgParamsSchema,
        response: {
          200: organisationDtoSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const [org] = await db
        .select()
        .from(organisations)
        .where(and(eq(organisations.id, organisationId), isNull(organisations.deletedAt)))
        .limit(1);

      if (!org) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      return reply.status(200).send(formatOrganisation(org));
    },
  );

  typedApp.patch(
    '/organisations/:organisationId',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['organisations'],
        params: orgParamsSchema,
        body: updateOrgSchema,
        response: {
          200: organisationDtoSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const body = request.body;
      const patch: Partial<typeof organisations.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (body.name !== undefined) patch.name = body.name;
      if (body.serviceRadiusKm !== undefined) {
        patch.serviceRadiusKm = body.serviceRadiusKm.toFixed(2);
      }
      if (body.acceptedCategories !== undefined) patch.acceptedCategories = body.acceptedCategories;
      if (body.preferredCategories !== undefined) patch.preferredCategories = body.preferredCategories;
      if (body.supportedStorage !== undefined) patch.supportedStorage = body.supportedStorage;
      if (body.operatingHoursJson !== undefined) patch.operatingHoursJson = body.operatingHoursJson;
      if (body.timezone !== undefined) patch.timezone = body.timezone;
      if (body.publicDisplayName !== undefined) patch.publicDisplayName = body.publicDisplayName;
      if (body.contactPhone !== undefined) patch.contactPhone = body.contactPhone;
      if (body.contactEmail !== undefined) patch.contactEmail = body.contactEmail;
      if (body.baseLatitude !== undefined) patch.baseLatitude = body.baseLatitude;
      if (body.baseLongitude !== undefined) patch.baseLongitude = body.baseLongitude;
      if (body.addressLine !== undefined) patch.addressLine = body.addressLine;
      if (body.strictCapacity !== undefined) patch.strictCapacity = body.strictCapacity;
      if (body.maxConcurrentTasks !== undefined) patch.maxConcurrentTasks = body.maxConcurrentTasks;

      const [updated] = await db
        .update(organisations)
        .set(patch)
        .where(and(eq(organisations.id, organisationId), isNull(organisations.deletedAt)))
        .returning();

      if (!updated) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      return reply.status(200).send(formatOrganisation(updated));
    },
  );

  typedApp.get(
    '/organisations/:organisationId/members',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin', 'ngo_coordinator', 'community_kitchen'),
      ],
      schema: {
        tags: ['organisations'],
        params: orgParamsSchema,
        response: {
          200: z.object({ data: z.array(memberListItemSchema) }),
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const role = request.auth!.activeRole;
      const coordinatorVolunteerOnly =
        role === 'ngo_coordinator' || role === 'community_kitchen';

      const rows = await db
        .select({
          membershipId: memberships.id,
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          role: memberships.role,
          status: memberships.status,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .where(
          and(
            eq(memberships.organisationId, organisationId),
            isNull(memberships.deletedAt),
            isNull(users.deletedAt),
            ...(coordinatorVolunteerOnly
              ? [eq(memberships.role, 'volunteer'), eq(memberships.status, 'active')]
              : []),
          ),
        );

      return reply.status(200).send({ data: rows });
    },
  );

  typedApp.post(
    '/organisations/:organisationId/members',
    {
      preHandler: [
        authenticate,
        requireOrgScope('organisationId'),
        requireRole('org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['organisations'],
        params: orgParamsSchema,
        body: inviteMemberSchema,
        response: {
          201: inviteResponseSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const { email, fullName, role } = request.body;
      const emailNormalized = email.toLowerCase();

      const [org] = await db
        .select({ id: organisations.id })
        .from(organisations)
        .where(
          and(
            eq(organisations.id, organisationId),
            eq(organisations.status, 'active'),
            isNull(organisations.deletedAt),
          ),
        )
        .limit(1);

      if (!org) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      const placeholderPassword = await hashPassword(generateInvitePlaceholderSecret());
      const inviteToken = generateInviteToken();
      const inviteTokenHash = hashInviteToken(inviteToken, env.JWT_REFRESH_SECRET);
      const inviteTokenExpiresAt = new Date(Date.now() + INVITE_TTL_MS);

      const created = await db.transaction(async (tx) => {
        let [user] = await tx
          .select()
          .from(users)
          .where(and(eq(users.email, emailNormalized), isNull(users.deletedAt)))
          .limit(1);

        if (!user) {
          const [inserted] = await tx
            .insert(users)
            .values({
              email: emailNormalized,
              passwordHash: placeholderPassword,
              fullName,
              status: 'active',
            })
            .returning();
          user = inserted;
        }

        if (!user) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to provision invited user.');
        }

        const existingMembership = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.organisationId, organisationId),
              eq(memberships.userId, user.id),
              eq(memberships.role, role),
              isNull(memberships.deletedAt),
            ),
          )
          .limit(1);

        if (existingMembership.length > 0) {
          throw new AppError(
            409,
            ERROR_CODES.VERSION_CONFLICT,
            'User already has this role in the organisation.',
          );
        }

        const [membership] = await tx
          .insert(memberships)
          .values({
            organisationId,
            userId: user.id,
            role,
            status: 'invited',
            inviteTokenHash,
            inviteTokenExpiresAt,
          })
          .returning();

        if (!membership) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to create invitation.');
        }

        return { membership, user };
      });

      return reply.status(201).send({
        membershipId: created.membership.id,
        userId: created.user.id,
        email: created.user.email,
        fullName: created.user.fullName,
        role: created.membership.role,
        status: created.membership.status,
        ...(env.NODE_ENV !== 'production' ? { inviteToken } : {}),
      });
    },
  );

  typedApp.get(
    '/organisations/:organisationId/zones',
    {
      preHandler: [authenticate, requireOrgScope('organisationId')],
      schema: {
        tags: ['organisations'],
        params: orgParamsSchema,
        response: {
          200: z.object({ data: z.array(zoneDtoSchema) }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { organisationId } = request.params;
      const rows = await db
        .select()
        .from(zones)
        .where(and(eq(zones.organisationId, organisationId), isNull(zones.deletedAt)));

      return reply.status(200).send({
        data: rows.map((zRow) => ({
          id: zRow.id,
          organisationId: zRow.organisationId,
          name: zRow.name,
          centerLatitude: zRow.centerLatitude,
          centerLongitude: zRow.centerLongitude,
          radiusKm: Number(zRow.radiusKm),
          isActive: zRow.isActive,
          createdAt: zRow.createdAt.toISOString(),
        })),
      });
    },
  );
}
