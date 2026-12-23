import { randomBytes } from 'node:crypto';
import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  acceptInvitationSchema,
  authResponseSchema,
  errorEnvelopeSchema,
  loginSchema,
  registerSchema,
  switchOrgSchema,
  type AuthResponseDto,
  type OrgRole,
  type OrgType,
} from '@foodrescue/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import { memberships, organisations, refreshSessions, users } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_TTL_SECONDS,
  clearAuthCookies,
  createAuthGuards,
  generateRefreshToken,
  hashIp,
  hashPassword,
  hashRefreshToken,
  loadActiveMemberships,
  resolveAuthFromRequest,
  setAuthCookies,
  signAccessToken,
  verifyInviteToken,
  verifyPassword,
} from '../../plugins/auth.js';

let dummyPasswordHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword('DummyRescue!TimingGuard2026');
  }
  return dummyPasswordHashPromise;
}

function defaultRoleForOrgType(type: Exclude<OrgType, 'platform'>): OrgRole {
  if (type === 'donor') return 'donor';
  if (type === 'community_kitchen') return 'community_kitchen';
  return 'ngo_coordinator';
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  const { db, env } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate } = createAuthGuards(db, env);

  typedApp.post(
    '/auth/register',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['auth'],
        body: registerSchema,
        response: {
          201: authResponseSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const input = request.body;
      const passwordHash = await hashPassword(input.password);
      const emailNormalized = input.email.toLowerCase();

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, emailNormalized), isNull(users.deletedAt)))
        .limit(1);

      if (existing.length > 0) {
        throw new AppError(
          409,
          ERROR_CODES.EMAIL_ALREADY_REGISTERED,
          'An account with this email already exists.',
        );
      }

      const assignedRole = input.role ?? defaultRoleForOrgType(input.organisationType);
      const secondaryRole: OrgRole =
        assignedRole === 'org_admin'
          ? defaultRoleForOrgType(input.organisationType)
          : 'org_admin';
      const isRecipientOrg =
        input.organisationType === 'ngo' || input.organisationType === 'community_kitchen';
      const defaultCategories = isRecipientOrg
        ? ['cooked_meals', 'bakery', 'produce', 'dry_goods', 'dairy_chilled', 'beverages']
        : [];
      const defaultStorage = isRecipientOrg
        ? (['hot_held', 'chilled', 'frozen', 'ambient', 'dry_packaged'] as const)
        : (['ambient', 'dry_packaged'] as const);
      const rawRefreshToken = generateRefreshToken();
      const refreshHash = hashRefreshToken(rawRefreshToken, env.JWT_REFRESH_SECRET);
      const refreshExpiresAt = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000);
      const familyId = crypto.randomUUID();
      const userAgent = request.headers['user-agent']?.slice(0, 256) ?? null;
      const ipHashed = hashIp(request.ip, env.JWT_REFRESH_SECRET);

      const created = await db.transaction(async (tx) => {
        const [org] = await tx
          .insert(organisations)
          .values({
            name: input.organisationName,
            type: input.organisationType,
            status: 'active',
            timezone: input.timezone,
            addressLine: input.addressLine ?? null,
            baseLatitude: input.baseLatitude ?? null,
            baseLongitude: input.baseLongitude ?? null,
            acceptedCategories: input.acceptedCategories ?? defaultCategories,
            supportedStorage: input.supportedStorage ?? [...defaultStorage],
          })
          .returning();

        if (!org) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to create organisation.');
        }

        const [user] = await tx
          .insert(users)
          .values({
            email: emailNormalized,
            passwordHash,
            fullName: input.fullName,
            phone: input.phone ?? null,
            status: 'active',
            lastLoginAt: new Date(),
          })
          .returning();

        if (!user) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to create user.');
        }

        const [membership] = await tx
          .insert(memberships)
          .values({
            organisationId: org.id,
            userId: user.id,
            role: assignedRole,
            status: 'active',
          })
          .returning();

        if (!membership) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to create membership.');
        }

        const [secondaryMembership] = await tx
          .insert(memberships)
          .values({
            organisationId: org.id,
            userId: user.id,
            role: secondaryRole,
            status: 'active',
          })
          .returning();

        await tx.insert(refreshSessions).values({
          userId: user.id,
          familyId,
          tokenHash: refreshHash,
          userAgent,
          ipHash: ipHashed,
          expiresAt: refreshExpiresAt,
        });

        return { org, user, membership, secondaryMembership };
      });

      const accessToken = await signAccessToken(
        {
          sub: created.user.id,
          orgId: created.org.id,
          role: created.membership.role,
          tv: created.user.tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
      );

      setAuthCookies(reply, env, { accessToken, refreshToken: rawRefreshToken });

      const membershipDtos = [created.membership, created.secondaryMembership]
        .filter((m): m is NonNullable<typeof m> => Boolean(m))
        .map((m) => ({
          id: m.id,
          organisationId: created.org.id,
          organisationName: created.org.name,
          organisationType: created.org.type,
          organisationStatus: created.org.status,
          role: m.role,
          status: m.status,
        }));

      const payload: AuthResponseDto = {
        user: {
          id: created.user.id,
          email: created.user.email,
          fullName: created.user.fullName,
          phone: created.user.phone,
          status: created.user.status,
        },
        activeOrganisationId: created.org.id,
        activeRole: created.membership.role,
        memberships: membershipDtos,
      };

      return reply.status(201).send(payload);
    },
  );

  typedApp.post(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['auth'],
        body: loginSchema,
        response: {
          200: authResponseSchema,
          401: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { email, password, organisationId } = request.body;
      const emailNormalized = email.toLowerCase();

      const [user] = await db
        .select()
        .from(users)
        .where(and(eq(users.email, emailNormalized), isNull(users.deletedAt)))
        .limit(1);

      const hashToVerify = user?.passwordHash ?? (await getDummyPasswordHash());
      const validPassword = await verifyPassword(hashToVerify, password);
      if (!user || !validPassword) {
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Invalid email or password.');
      }

      if (user.status !== 'active') {
        throw new AppError(403, ERROR_CODES.ACCOUNT_SUSPENDED, 'User account is suspended.');
      }

      const activeMemberships = await loadActiveMemberships(db, user.id);
      if (activeMemberships.length === 0) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'No active organisation membership found.',
        );
      }

      const selectedMembership = organisationId
        ? activeMemberships.find((m) => m.organisationId === organisationId)
        : activeMemberships[0];

      if (!selectedMembership) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'User is not an active member of the requested organisation.',
        );
      }

      const rawRefreshToken = generateRefreshToken();
      const refreshHash = hashRefreshToken(rawRefreshToken, env.JWT_REFRESH_SECRET);
      const refreshExpiresAt = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000);
      const familyId = crypto.randomUUID();
      const userAgent = request.headers['user-agent']?.slice(0, 256) ?? null;
      const ipHashed = hashIp(request.ip, env.JWT_REFRESH_SECRET);

      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ lastLoginAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, user.id));

        await tx.insert(refreshSessions).values({
          userId: user.id,
          familyId,
          tokenHash: refreshHash,
          userAgent,
          ipHash: ipHashed,
          expiresAt: refreshExpiresAt,
        });
      });

      const accessToken = await signAccessToken(
        {
          sub: user.id,
          orgId: selectedMembership.organisationId,
          role: selectedMembership.role,
          tv: user.tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
      );

      setAuthCookies(reply, env, { accessToken, refreshToken: rawRefreshToken });

      return reply.status(200).send({
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          phone: user.phone,
          status: user.status,
        },
        activeOrganisationId: selectedMembership.organisationId,
        activeRole: selectedMembership.role,
        memberships: activeMemberships,
      });
    },
  );

  typedApp.post(
    '/auth/refresh',
    {
      schema: {
        tags: ['auth'],
        response: {
          200: authResponseSchema,
          401: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const rawToken = request.cookies?.[REFRESH_COOKIE_NAME];
      if (!rawToken) {
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Refresh token missing.');
      }

      const tokenHash = hashRefreshToken(rawToken, env.JWT_REFRESH_SECRET);
      const now = new Date();
      const newRawRefreshToken = generateRefreshToken();
      const newRefreshHash = hashRefreshToken(newRawRefreshToken, env.JWT_REFRESH_SECRET);
      const newExpiresAt = new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000);
      const userAgent = request.headers['user-agent']?.slice(0, 256) ?? null;
      const ipHashed = hashIp(request.ip, env.JWT_REFRESH_SECRET);

      const outcome = await db.transaction(async (tx) => {
        const [session] = await tx
          .select()
          .from(refreshSessions)
          .where(eq(refreshSessions.tokenHash, tokenHash))
          .for('update');

        if (!session) {
          return { kind: 'missing' as const };
        }

        if (session.revokedAt !== null || session.replacedBySessionId !== null) {
          // Reuse detected: revoke entire session family immediately.
          await tx
            .update(refreshSessions)
            .set({ revokedAt: now })
            .where(
              and(eq(refreshSessions.familyId, session.familyId), isNull(refreshSessions.revokedAt)),
            );
          return { kind: 'reused' as const, familyId: session.familyId, userId: session.userId };
        }

        if (session.expiresAt.getTime() <= now.getTime()) {
          await tx
            .update(refreshSessions)
            .set({ revokedAt: now })
            .where(eq(refreshSessions.id, session.id));
          return { kind: 'expired' as const };
        }

        const [user] = await tx
          .select()
          .from(users)
          .where(and(eq(users.id, session.userId), isNull(users.deletedAt)))
          .limit(1);

        if (!user || user.status !== 'active') {
          await tx
            .update(refreshSessions)
            .set({ revokedAt: now })
            .where(eq(refreshSessions.familyId, session.familyId));
          return { kind: 'suspended' as const };
        }

        const activeMemberships = await tx
          .select({
            id: memberships.id,
            organisationId: memberships.organisationId,
            organisationName: organisations.name,
            organisationType: organisations.type,
            organisationStatus: organisations.status,
            role: memberships.role,
            status: memberships.status,
          })
          .from(memberships)
          .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
          .where(
            and(
              eq(memberships.userId, user.id),
              eq(memberships.status, 'active'),
              isNull(memberships.deletedAt),
              eq(organisations.status, 'active'),
              isNull(organisations.deletedAt),
            ),
          );

        if (activeMemberships.length === 0) {
          return { kind: 'no_memberships' as const };
        }

        const requestedOrgHeader = request.headers['x-organisation-id'];
        const requestedOrgId =
          typeof requestedOrgHeader === 'string' && requestedOrgHeader.trim().length > 0
            ? requestedOrgHeader.trim()
            : null;
        const selected =
          (requestedOrgId
            ? activeMemberships.find((m) => m.organisationId === requestedOrgId)
            : undefined) ?? activeMemberships[0]!;

        const [newSession] = await tx
          .insert(refreshSessions)
          .values({
            userId: user.id,
            familyId: session.familyId,
            tokenHash: newRefreshHash,
            userAgent,
            ipHash: ipHashed,
            expiresAt: newExpiresAt,
          })
          .returning();

        if (!newSession) {
          throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to rotate refresh session.');
        }

        await tx
          .update(refreshSessions)
          .set({
            revokedAt: now,
            replacedBySessionId: newSession.id,
          })
          .where(eq(refreshSessions.id, session.id));

        return { kind: 'ok' as const, user, activeMemberships, selected };
      });

      if (outcome.kind === 'reused') {
        request.log.warn(
          { familyId: outcome.familyId, userId: outcome.userId },
          'Refresh token reuse detected; revoked entire session family',
        );
        clearAuthCookies(reply, env);
        throw new AppError(
          401,
          ERROR_CODES.UNAUTHORIZED,
          'Refresh token reuse detected. Session family revoked.',
        );
      }

      if (outcome.kind === 'missing' || outcome.kind === 'expired') {
        clearAuthCookies(reply, env);
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired refresh token.');
      }

      if (outcome.kind === 'suspended') {
        clearAuthCookies(reply, env);
        throw new AppError(403, ERROR_CODES.ACCOUNT_SUSPENDED, 'User account is suspended.');
      }

      if (outcome.kind === 'no_memberships') {
        clearAuthCookies(reply, env);
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'No active organisation membership found.',
        );
      }

      const { activeMemberships, selected } = outcome;

      const accessToken = await signAccessToken(
        {
          sub: outcome.user.id,
          orgId: selected.organisationId,
          role: selected.role,
          tv: outcome.user.tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
      );

      setAuthCookies(reply, env, { accessToken, refreshToken: newRawRefreshToken });

      return reply.status(200).send({
        user: {
          id: outcome.user.id,
          email: outcome.user.email,
          fullName: outcome.user.fullName,
          phone: outcome.user.phone,
          status: outcome.user.status,
        },
        activeOrganisationId: selected.organisationId,
        activeRole: selected.role,
        memberships: activeMemberships,
      });
    },
  );

  typedApp.post(
    '/auth/logout',
    {
      schema: {
        tags: ['auth'],
        response: {
          200: z.object({ ok: z.literal(true) }),
        },
      },
    },
    async (request, reply) => {
      const rawRefresh = request.cookies?.[REFRESH_COOKIE_NAME];
      if (rawRefresh) {
        const tokenHash = hashRefreshToken(rawRefresh, env.JWT_REFRESH_SECRET);
        const [session] = await db
          .select({ familyId: refreshSessions.familyId })
          .from(refreshSessions)
          .where(eq(refreshSessions.tokenHash, tokenHash))
          .limit(1);

        if (session) {
          await db
            .update(refreshSessions)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(refreshSessions.familyId, session.familyId),
                isNull(refreshSessions.revokedAt),
              ),
            );
        }
      }

      clearAuthCookies(reply, env);
      return reply.status(200).send({ ok: true });
    },
  );

  typedApp.get(
    '/auth/me',
    {
      preHandler: authenticate,
      schema: {
        tags: ['auth'],
        response: {
          200: authResponseSchema,
          401: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      return reply.status(200).send({
        user: {
          id: auth.userId,
          email: auth.email,
          fullName: auth.fullName,
          phone: auth.phone,
          status: 'active',
        },
        activeOrganisationId: auth.activeOrganisationId,
        activeRole: auth.activeRole,
        memberships: auth.memberships,
      });
    },
  );

  typedApp.post(
    '/auth/switch-org',
    {
      preHandler: authenticate,
      schema: {
        tags: ['auth'],
        body: switchOrgSchema,
        response: {
          200: authResponseSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const target = request.body.membershipId
        ? auth.memberships.find(
            (m) =>
              m.id === request.body.membershipId &&
              m.organisationId === request.body.organisationId,
          )
        : request.body.role
          ? auth.memberships.find(
              (m) =>
                m.organisationId === request.body.organisationId &&
                m.role === request.body.role,
            )
          : auth.memberships.find(
              (m) => m.organisationId === request.body.organisationId,
            );

      if (!target) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      const accessToken = await signAccessToken(
        {
          sub: auth.userId,
          orgId: target.organisationId,
          role: target.role,
          tv: auth.tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
      );

      setAuthCookies(reply, env, { accessToken });

      return reply.status(200).send({
        user: {
          id: auth.userId,
          email: auth.email,
          fullName: auth.fullName,
          phone: auth.phone,
          status: 'active',
        },
        activeOrganisationId: target.organisationId,
        activeRole: target.role,
        memberships: auth.memberships,
      });
    },
  );

  typedApp.post(
    '/auth/invitations/accept',
    {
      schema: {
        tags: ['auth'],
        body: acceptInvitationSchema,
        response: {
          200: authResponseSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { membershipId, inviteToken, password, fullName } = request.body;
      const callerAuth = await resolveAuthFromRequest(request, db, env);
      const rawRefreshToken = generateRefreshToken();
      const refreshHash = hashRefreshToken(rawRefreshToken, env.JWT_REFRESH_SECRET);
      const refreshExpiresAt = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000);
      const familyId = crypto.randomUUID();
      const userAgent = request.headers['user-agent']?.slice(0, 256) ?? null;
      const ipHashed = hashIp(request.ip, env.JWT_REFRESH_SECRET);

      const passwordHashToSet = password ? await hashPassword(password) : null;

      const result = await db.transaction(async (tx) => {
        const [membership] = await tx
          .select()
          .from(memberships)
          .where(and(eq(memberships.id, membershipId), isNull(memberships.deletedAt)))
          .for('update');

        if (!membership) {
          throw new AppError(
            404,
            ERROR_CODES.INVITATION_NOT_FOUND,
            'Invitation not found.',
          );
        }

        if (membership.role === 'platform_admin') {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Platform admin invitations cannot be accepted through the public invitation endpoint.',
          );
        }

        if (membership.status === 'active') {
          throw new AppError(
            409,
            ERROR_CODES.INVITATION_ALREADY_ACCEPTED,
            'Invitation has already been accepted.',
          );
        }

        if (membership.status === 'suspended') {
          throw new AppError(403, ERROR_CODES.ACCOUNT_SUSPENDED, 'Invitation is suspended.');
        }

        const now = new Date();
        if (
          !membership.inviteTokenHash ||
          !membership.inviteTokenExpiresAt ||
          membership.inviteTokenExpiresAt.getTime() <= now.getTime() ||
          !verifyInviteToken(inviteToken, membership.inviteTokenHash, env.JWT_REFRESH_SECRET)
        ) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Invalid or expired invitation token.',
          );
        }

        const [user] = await tx
          .select()
          .from(users)
          .where(and(eq(users.id, membership.userId), isNull(users.deletedAt)))
          .for('update');

        if (!user || user.status !== 'active') {
          throw new AppError(403, ERROR_CODES.ACCOUNT_SUSPENDED, 'Invited user is suspended.');
        }

        const [org] = await tx
          .select()
          .from(organisations)
          .where(
            and(
              eq(organisations.id, membership.organisationId),
              eq(organisations.status, 'active'),
              isNull(organisations.deletedAt),
            ),
          )
          .limit(1);

        if (!org) {
          throw new AppError(404, ERROR_CODES.INVITATION_NOT_FOUND, 'Organisation is not active.');
        }

        const existingActive = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.userId, user.id),
              eq(memberships.status, 'active'),
              isNull(memberships.deletedAt),
            ),
          )
          .limit(1);

        const isExistingAccount = user.lastLoginAt !== null || existingActive.length > 0;
        if (isExistingAccount) {
          // Takeover protection: existing account holders must be authenticated as that user.
          if (!callerAuth || callerAuth.userId !== user.id) {
            throw new AppError(
              403,
              ERROR_CODES.FORBIDDEN,
              'Sign in as the invited account before accepting this invitation.',
            );
          }
        } else {
          if (!passwordHashToSet) {
            throw new AppError(
              422,
              ERROR_CODES.VALIDATION_ERROR,
              'Password is required to activate a newly invited account.',
              { field: 'password' },
            );
          }
          await tx
            .update(users)
            .set({
              passwordHash: passwordHashToSet,
              fullName: fullName ?? user.fullName,
              emailVerifiedAt: new Date(),
              lastLoginAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(users.id, user.id));
        }

        await tx
          .update(memberships)
          .set({
            status: 'active',
            inviteTokenHash: null,
            inviteTokenExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(memberships.id, membership.id));

        await tx.insert(refreshSessions).values({
          userId: user.id,
          familyId,
          tokenHash: refreshHash,
          userAgent,
          ipHash: ipHashed,
          expiresAt: refreshExpiresAt,
        });

        return { user, org, membership };
      });

      const activeMemberships = await loadActiveMemberships(db, result.user.id);
      const accessToken = await signAccessToken(
        {
          sub: result.user.id,
          orgId: result.org.id,
          role: result.membership.role,
          tv: result.user.tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
      );

      setAuthCookies(reply, env, { accessToken, refreshToken: rawRefreshToken });

      return reply.status(200).send({
        user: {
          id: result.user.id,
          email: result.user.email,
          fullName: fullName ?? result.user.fullName,
          phone: result.user.phone,
          status: result.user.status,
        },
        activeOrganisationId: result.org.id,
        activeRole: result.membership.role,
        memberships: activeMemberships,
      });
    },
  );
}

export function generateInvitePlaceholderSecret(): string {
  return randomBytes(24).toString('base64url');
}
