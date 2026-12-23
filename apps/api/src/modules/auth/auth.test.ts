import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { ERROR_CODES, FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { registerDomainModules } from '../../core-modules.js';
import { createDb, type DbClient } from '../../db/client.js';
import { memberships, organisations, refreshSessions, users } from '../../db/schema/index.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  createCsrfOriginHook,
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../../plugins/auth.js';

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return arr
    .map((raw) => raw.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join('; ');
}

function getCookieValue(
  setCookieHeader: string | string[] | undefined,
  name: string,
): string | undefined {
  if (!setCookieHeader) return undefined;
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of arr) {
    const first = raw.split(';')[0]?.trim();
    if (first && first.startsWith(`${name}=`)) {
      return first.slice(name.length + 1);
    }
  }
  return undefined;
}

describe('Auth, RBAC, and Core API', () => {
  loadDotEnvFile();
  const env = loadEnv({ NODE_ENV: 'test', COOKIE_SECURE: 'false' });

  describe('Unit security primitives', () => {
    it('hashes passwords with Argon2id ($argon2id$) and rejects weak/common passwords', async () => {
      const hashed = await hashPassword('StrongRescue!2026');
      expect(hashed.startsWith('$argon2id$')).toBe(true);
      expect(await verifyPassword(hashed, 'StrongRescue!2026')).toBe(true);
      expect(await verifyPassword(hashed, 'WrongPassword!2026')).toBe(false);

      await expect(hashPassword('short')).rejects.toThrow(/at least 10 characters/);
      await expect(hashPassword('password1234')).rejects.toThrow(/too common/);
    });

    it('signs and verifies HS256 access tokens and hashes refresh tokens deterministically', async () => {
      const token = await signAccessToken(
        {
          sub: '22222222-2222-4222-8222-222222222201',
          orgId: '11111111-1111-4111-8111-111111111101',
          role: 'donor',
          tv: 1,
        },
        env.JWT_ACCESS_SECRET,
      );

      const verified = await verifyAccessToken(token, env.JWT_ACCESS_SECRET);
      expect(verified).toEqual({
        sub: '22222222-2222-4222-8222-222222222201',
        orgId: '11111111-1111-4111-8111-111111111101',
        role: 'donor',
        tv: 1,
      });

      await expect(
        verifyAccessToken(token, 'completely-different-secret-32-chars-minimum'),
      ).rejects.toThrow();

      const raw = generateRefreshToken();
      const digest = hashRefreshToken(raw, env.JWT_REFRESH_SECRET);
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    });

    it('blocks untrusted Origin or Referer headers via CSRF hook', async () => {
      const hook = createCsrfOriginHook(env);

      await expect(
        hook({
          method: 'POST',
          headers: { origin: 'https://evil.attacker.example' },
          cookies: {},
        } as never),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: ERROR_CODES.CSRF_ORIGIN_MISMATCH,
      });

      await expect(
        hook({
          method: 'POST',
          headers: { origin: 'http://localhost:5173' },
          cookies: {},
        } as never),
      ).resolves.toBeUndefined();

      await expect(
        hook({
          method: 'DELETE',
          headers: { referer: 'https://evil.attacker.example/steal' },
          cookies: { [ACCESS_COOKIE_NAME]: 'abc' },
        } as never),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: ERROR_CODES.CSRF_ORIGIN_MISMATCH,
      });

      await expect(
        hook({
          method: 'POST',
          headers: { 'sec-fetch-site': 'cross-site' },
          cookies: { [ACCESS_COOKIE_NAME]: 'abc' },
        } as never),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: ERROR_CODES.CSRF_ORIGIN_MISMATCH,
      });
    });

    it('exposes /api/v1/health, /api/v1/meta, OpenAPI JSON, and X-Request-Id without DB', async () => {
      const fakeDb = {} as DbClient;
      const { app } = await buildApp({ env, db: fakeDb, redis: null });
      try {
        const healthRes = await app.inject({
          method: 'GET',
          url: '/api/v1/health',
          headers: { 'x-request-id': 'req-test-123' },
        });
        expect(healthRes.statusCode).toBe(200);
        expect(healthRes.headers['x-request-id']).toBe('req-test-123');
        expect(healthRes.json()).toMatchObject({ status: 'ok' });

        const metaRes = await app.inject({ method: 'GET', url: '/api/v1/meta' });
        expect(metaRes.statusCode).toBe(200);
        expect(metaRes.json().safetyDisclaimer).toBe(FOOD_SAFETY_DISCLAIMER);
        expect(metaRes.json().requireDeliveryProof).toBe(true);
        expect(metaRes.json().uploadMaxBytes).toBe(5_242_880);

        const openApiRes = await app.inject({ method: 'GET', url: '/openapi.json' });
        expect(openApiRes.statusCode).toBe(200);
        expect(openApiRes.json().openapi).toMatch(/^3\./);

        const invalidRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { email: 'not-an-email', password: '' },
        });
        expect(invalidRes.statusCode).toBe(422);
        expect(invalidRes.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
        expect(invalidRes.json().error.requestId).toBeTruthy();
      } finally {
        await app.close();
      }
    });
  });

  describe('PostgreSQL Integration: Auth flows, refresh reuse revocation, invitation guards, and cross-org 404', async () => {
    let dbAvailable = false;
    let app: FastifyInstance | null = null;
    let db: DbClient | null = null;
    let closeDbPool: (() => Promise<void>) | null = null;

    beforeAll(async () => {
      const conn = createDb(env.DATABASE_URL);
      try {
        await conn.pool.query('SELECT 1 FROM users LIMIT 1');
        dbAvailable = true;
        db = conn.db;
        closeDbPool = () => conn.pool.end();
        const built = await buildApp({
          env,
          db,
          redis: null,
          registerModules: async (v1, deps) => {
            await registerDomainModules(v1, deps);
          },
        });
        app = built.app;
      } catch (err) {
        await conn.pool.end();
        if (process.env.CI === 'true') {
          throw new Error(
            `PostgreSQL integration DB must be available in CI: ${(err as Error).message}`,
          );
        }
      }
    });

    afterAll(async () => {
      if (app) await app.close();
      if (closeDbPool) await closeDbPool();
    });

    it('registers, logs in, refreshes with rotation + family reuse revocation, switches org, and logs out', async (ctx) => {
      if (!dbAvailable || !app || !db) {
        ctx.skip();
        return;
      }

      const uniqueEmail = `test-donor-${Date.now()}@foodrescue.test`;
      const registerRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: uniqueEmail,
          password: 'TestRescue!Password1',
          fullName: 'Test Donor',
          organisationName: `Test Kitchen ${Date.now()}`,
          organisationType: 'donor',
        },
      });
      expect(registerRes.statusCode).toBe(201);
      const regBody = registerRes.json();
      expect(regBody.user.email).toBe(uniqueEmail);
      expect(regBody.activeRole).toBe('donor');
      expect(regBody.memberships.some((m: { role: string }) => m.role === 'org_admin')).toBe(true);

      // Duplicate register returns 409
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: uniqueEmail,
          password: 'TestRescue!Password1',
          fullName: 'Test Donor',
          organisationName: 'Another Kitchen',
          organisationType: 'donor',
        },
      });
      expect(dupRes.statusCode).toBe(409);
      expect(dupRes.json().error.code).toBe(ERROR_CODES.EMAIL_ALREADY_REGISTERED);

      // Login
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: uniqueEmail,
          password: 'TestRescue!Password1',
        },
      });
      expect(loginRes.statusCode).toBe(200);
      const initialCookies = extractCookies(loginRes.headers['set-cookie']);
      const token1 = getCookieValue(loginRes.headers['set-cookie'], REFRESH_COOKIE_NAME);
      expect(token1).toBeTruthy();

      // /auth/me works with access cookie
      const meRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: initialCookies },
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().user.email).toBe(uniqueEmail);

      // Refresh rotates token1 -> token2 even if X-Organisation-Id header is stale/foreign (falls back before rotating)
      const refresh1 = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: {
          cookie: `${REFRESH_COOKIE_NAME}=${token1}`,
          'x-organisation-id': '11111111-1111-4111-8111-111111111199',
        },
      });
      expect(refresh1.statusCode).toBe(200);
      expect(refresh1.json().activeOrganisationId).toBe(regBody.activeOrganisationId);
      const token2 = getCookieValue(refresh1.headers['set-cookie'], REFRESH_COOKIE_NAME);
      expect(token2).toBeTruthy();
      expect(token2).not.toBe(token1);

      // Replaying revoked token1 triggers family revocation -> 401
      const replayRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${token1}` },
      });
      expect(replayRes.statusCode).toBe(401);

      // Even token2 (same family) is now revoked!
      const afterReplayRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${token2}` },
      });
      expect(afterReplayRes.statusCode).toBe(401);

      // Logout works with fr_refresh cookie even when fr_access is missing, and revokes family
      const login2 = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: uniqueEmail,
          password: 'TestRescue!Password1',
        },
      });
      const token3 = getCookieValue(login2.headers['set-cookie'], REFRESH_COOKIE_NAME);
      const logoutNoAccess = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${token3}` },
      });
      expect(logoutNoAccess.statusCode).toBe(200);
      const refreshAfterLogout = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${token3}` },
      });
      expect(refreshAfterLogout.statusCode).toBe(401);

      // CSRF protection blocks untrusted Origin
      const csrfFail = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          cookie: initialCookies,
          origin: 'https://evil.example',
        },
      });
      expect(csrfFail.statusCode).toBe(403);
      expect(csrfFail.json().error.code).toBe(ERROR_CODES.CSRF_ORIGIN_MISMATCH);

      // Cleanup test user/org
      await db.delete(refreshSessions).where(eq(refreshSessions.userId, regBody.user.id));
      await db.delete(memberships).where(eq(memberships.userId, regBody.user.id));
      await db.delete(users).where(eq(users.id, regBody.user.id));
      await db.delete(organisations).where(eq(organisations.id, regBody.activeOrganisationId));
    });

    it('enforces cross-org 404 isolation, RBAC role guards, and invitation takeover/platform_admin protections', async (ctx) => {
      if (!dbAvailable || !app || !db) {
        ctx.skip();
        return;
      }

      // Login as seeded South Pantry community_kitchen user
      const southLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'kitchen@southpantry.example',
          password: 'RescueDev123!',
        },
      });
      expect(southLogin.statusCode).toBe(200);
      const southCookies = extractCookies(southLogin.headers['set-cookie']);

      const harvestOrgId = '11111111-1111-4111-8111-111111111101';
      const hopeOrgId = '11111111-1111-4111-8111-111111111102';

      // Cross-org read returns 404 (no ID enumeration leak!)
      const crossOrgRead = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${harvestOrgId}`,
        headers: { cookie: southCookies },
      });
      expect(crossOrgRead.statusCode).toBe(404);

      const crossOrgZones = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${hopeOrgId}/zones`,
        headers: { cookie: southCookies },
      });
      expect(crossOrgZones.statusCode).toBe(404);

      // Volunteer inside HopeKitchen cannot list members (403), org_admin can (200)
      const volLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'volunteer@hopekitchen.example',
          password: 'RescueDev123!',
        },
      });
      expect(volLogin.statusCode).toBe(200);
      const volCookies = extractCookies(volLogin.headers['set-cookie']);

      const volMembers = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${hopeOrgId}/members`,
        headers: { cookie: volCookies },
      });
      expect(volMembers.statusCode).toBe(403);

      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'orgadmin@hopekitchen.example',
          password: 'RescueDev123!',
        },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminCookies = extractCookies(adminLogin.headers['set-cookie']);

      const adminMembers = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${hopeOrgId}/members`,
        headers: { cookie: adminCookies },
      });
      expect(adminMembers.statusCode).toBe(200);

      // Coordinator can read active volunteers via /members (403 for non-volunteers excluded)
      const coordLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'coordinator@hopekitchen.example',
          password: 'RescueDev123!',
        },
      });
      const coordCookies = extractCookies(coordLogin.headers['set-cookie']);
      const coordMembers = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${hopeOrgId}/members`,
        headers: { cookie: coordCookies },
      });
      expect(coordMembers.statusCode).toBe(200);
      expect(coordMembers.json().data.every((m: { role: string }) => m.role === 'volunteer')).toBe(
        true,
      );

      // org_admin can PATCH organisation profile
      const patchOrg = await app.inject({
        method: 'PATCH',
        url: `/api/v1/organisations/${hopeOrgId}`,
        headers: { cookie: adminCookies },
        payload: { serviceRadiusKm: 15 },
      });
      expect(patchOrg.statusCode).toBe(200);
      expect(patchOrg.json().serviceRadiusKm).toBe(15);

      // platform_admin can inspect Harvest Bistro
      const platformLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'platform@foodrescue.example',
          password: 'RescueDev123!',
        },
      });
      expect(platformLogin.statusCode).toBe(200);
      const platformCookies = extractCookies(platformLogin.headers['set-cookie']);

      const platformRead = await app.inject({
        method: 'GET',
        url: `/api/v1/organisations/${harvestOrgId}`,
        headers: { cookie: platformCookies },
      });
      expect(platformRead.statusCode).toBe(200);
      expect(platformRead.json().name).toBe('harvest-bistro');

      // org_admin can read org-scoped audit & exceptions; non-admin cannot
      const orgAuditRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/audit',
        headers: { cookie: adminCookies },
      });
      expect(orgAuditRes.statusCode).toBe(200);
      expect(
        orgAuditRes.json().data.every(
          (e: { organisationId: string | null; payloadJson: Record<string, unknown> }) =>
            e.organisationId === hopeOrgId || e.payloadJson?.recipientOrganisationId === hopeOrgId,
        ),
      ).toBe(true);

      const volAuditDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/audit',
        headers: { cookie: volCookies },
      });
      expect(volAuditDenied.statusCode).toBe(403);

      // Invite a brand-new volunteer to HopeKitchen, test PATCH member, and accept
      const inviteEmail = `new-vol-${Date.now()}@hopekitchen.example`;
      const inviteRes = await app.inject({
        method: 'POST',
        url: `/api/v1/organisations/${hopeOrgId}/members`,
        headers: { cookie: adminCookies },
        payload: {
          email: inviteEmail,
          fullName: 'Invited Volunteer',
          role: 'volunteer',
        },
      });
      expect(inviteRes.statusCode).toBe(201);
      const invited = inviteRes.json();
      expect(typeof invited.inviteToken).toBe('string');
      expect(invited.inviteToken.length).toBeGreaterThanOrEqual(32);

      // Accept without inviteToken fails 422
      const acceptNoToken = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: invited.membershipId,
          password: 'InvitedVolunteer!2026',
        },
      });
      expect(acceptNoToken.statusCode).toBe(422);

      // Accept with wrong inviteToken fails 403
      const acceptWrongToken = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: invited.membershipId,
          inviteToken: 'wrong-token-value-with-sufficient-length-32-chars',
          password: 'InvitedVolunteer!2026',
        },
      });
      expect(acceptWrongToken.statusCode).toBe(403);

      // Accept without password fails 422
      const acceptNoPwd = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: invited.membershipId,
          inviteToken: invited.inviteToken,
        },
      });
      expect(acceptNoPwd.statusCode).toBe(422);

      // Accept with password + inviteToken activates membership & issues session
      const acceptOk = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: invited.membershipId,
          inviteToken: invited.inviteToken,
          password: 'InvitedVolunteer!2026',
        },
      });
      expect(acceptOk.statusCode).toBe(200);
      expect(acceptOk.json().activeRole).toBe('volunteer');

      // org_admin can update member role via PATCH /organisations/:id/members/:membershipId
      const patchRoleOk = await app.inject({
        method: 'PATCH',
        url: `/api/v1/organisations/${hopeOrgId}/members/${invited.membershipId}`,
        headers: { cookie: adminCookies },
        payload: { role: 'ngo_coordinator' },
      });
      expect(patchRoleOk.statusCode).toBe(200);
      expect(patchRoleOk.json().role).toBe('ngo_coordinator');

      // Replay accept -> 409 INVITATION_ALREADY_ACCEPTED
      const acceptReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: invited.membershipId,
          inviteToken: invited.inviteToken,
        },
      });
      expect(acceptReplay.statusCode).toBe(409);

      // Takeover guard: invite an ALREADY active user (volunteer@hopekitchen.example) as donor in HopeKitchen
      const existingInviteRes = await app.inject({
        method: 'POST',
        url: `/api/v1/organisations/${hopeOrgId}/members`,
        headers: { cookie: adminCookies },
        payload: {
          email: 'volunteer@hopekitchen.example',
          fullName: 'Vikram Nair',
          role: 'donor',
        },
      });
      expect(existingInviteRes.statusCode).toBe(201);
      const existingInviteId = existingInviteRes.json().membershipId;
      const existingInviteToken = existingInviteRes.json().inviteToken;

      // Unauthenticated caller attempting to accept existing user's invite -> 403 FORBIDDEN!
      const takeoverAttempt = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: existingInviteId,
          inviteToken: existingInviteToken,
          password: 'AttackerPassword!2026',
        },
      });
      expect(takeoverAttempt.statusCode).toBe(403);

      // Authenticated as the actual invited user succeeds and enables switch-org/role
      const legitimateAccept = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        headers: { cookie: volCookies },
        payload: {
          membershipId: existingInviteId,
          inviteToken: existingInviteToken,
        },
      });
      expect(legitimateAccept.statusCode).toBe(200);

      // platform_admin invitation cannot be accepted via /auth/invitations/accept
      const [platformInvite] = await db
        .insert(memberships)
        .values({
          organisationId: '11111111-1111-4111-8111-111111111104',
          userId: invited.userId,
          role: 'platform_admin',
          status: 'invited',
        })
        .returning();

      const platformAcceptAttempt = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: {
          membershipId: platformInvite!.id,
          inviteToken: 'dummy-token-value-with-sufficient-length-32chars',
        },
      });
      expect(platformAcceptAttempt.statusCode).toBe(403);

      // Cleanup test records
      await db.delete(refreshSessions).where(eq(refreshSessions.userId, invited.userId));
      await db.delete(memberships).where(eq(memberships.id, platformInvite!.id));
      await db.delete(memberships).where(eq(memberships.id, existingInviteId));
      await db.delete(memberships).where(eq(memberships.id, invited.membershipId));
      await db.delete(users).where(eq(users.id, invited.userId));
    });
  });
});
