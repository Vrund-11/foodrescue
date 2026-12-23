import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { ERROR_CODES } from '@foodrescue/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { registerDomainModules } from '../src/core-modules.js';
import { createDb, type DbClient } from '../src/db/client.js';
import {
  foodListings,
  foodSafetyDeclarations,
  idempotencyKeys,
  impactEvents,
  matchRecommendations,
  memberships,
  notifications,
  organisations,
  outboxEvents,
  pickupTasks,
  refreshSessions,
  reservations,
  users,
} from '../src/db/schema/index.js';
import { ACCESS_COOKIE_NAME, hashPassword, signAccessToken } from '../src/plugins/auth.js';
import { extractCookies, loginAs } from './helpers.js';

describe('Concurrency & Race Condition Suite (PG16 FOR UPDATE & Partial Unique Indexes)', () => {
  loadDotEnvFile();
  const env = loadEnv({ NODE_ENV: 'test', COOKIE_SECURE: 'false' });

  let dbAvailable = false;
  let app: FastifyInstance | null = null;
  let db: DbClient | null = null;
  let closeDbPool: (() => Promise<void>) | null = null;

  const createdListingIds: string[] = [];
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const conn = createDb(env.DATABASE_URL);
    try {
      await conn.pool.query('SELECT 1 FROM food_listings LIMIT 1');
      dbAvailable = true;
      db = conn.db;
      closeDbPool = () => conn.pool.end();
      const built = await buildApp({
        env,
        db,
        redis: null,
        registerModules: registerDomainModules,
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
    if (db) {
      if (createdListingIds.length > 0) {
        await db.delete(pickupTasks).where(inArray(pickupTasks.listingId, createdListingIds));
        await db.delete(reservations).where(inArray(reservations.listingId, createdListingIds));
        await db.delete(impactEvents).where(inArray(impactEvents.listingId, createdListingIds));
        await db
          .delete(matchRecommendations)
          .where(inArray(matchRecommendations.listingId, createdListingIds));
        await db
          .delete(foodSafetyDeclarations)
          .where(inArray(foodSafetyDeclarations.listingId, createdListingIds));
        await db.delete(foodListings).where(inArray(foodListings.id, createdListingIds));
      }
      if (createdUserIds.length > 0) {
        await db.delete(notifications).where(inArray(notifications.userId, createdUserIds));
        await db.delete(idempotencyKeys).where(inArray(idempotencyKeys.userId, createdUserIds));
        await db.delete(refreshSessions).where(inArray(refreshSessions.userId, createdUserIds));
        await db.delete(memberships).where(inArray(memberships.userId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
      if (createdOrgIds.length > 0) {
        await db.delete(organisations).where(inArray(organisations.id, createdOrgIds));
      }
    }
    if (app) await app.close();
    if (closeDbPool) await closeDbPool();
  });

  it('CON-01: 20 concurrent reservations on 1 published listing yield exactly 1x 201 and 19x 409', async (ctx) => {
    if (!dbAvailable || !app || !db) {
      ctx.skip();
      return;
    }

    const donor = await loginAs(app, 'donor@harvestbistro.example');
    const ts = Date.now();
    const now = Date.now();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donor.cookies },
      payload: {
        title: `Race Listing ${ts}`,
        category: 'cooked_meals',
        quantity: 25,
        unit: 'kg',
        storageCondition: 'hot_held',
        preparedAt: new Date(now - 30 * 60_000).toISOString(),
        expiresAt: new Date(now + 240 * 60_000).toISOString(),
        pickupStartAt: new Date(now + 10 * 60_000).toISOString(),
        pickupEndAt: new Date(now + 180 * 60_000).toISOString(),
        allergens: [],
        allergensNoneConfirmed: true,
        declarationAccepted: true,
        latitude: 12.9784,
        longitude: 77.6408,
        exactAddress: '100 Feet Road, Race Dock',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const listingId = createRes.json().id as string;
    createdListingIds.push(listingId);

    const pubRes = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/publish`,
      headers: { cookie: donor.cookies, 'idempotency-key': `race-pub-${ts}` },
      payload: { declarationAccepted: true },
    });
    expect(pubRes.statusCode).toBe(200);

    // Provision 20 independent NGOs + coordinators and login each
    const pwdHash = await hashPassword('RaceTest!Password2026');
    const ngoCookies: string[] = [];

    for (let i = 0; i < 20; i++) {
      const [org] = await db
        .insert(organisations)
        .values({
          name: `race-ngo-${ts}-${i}`,
          type: 'ngo',
          status: 'active',
        })
        .returning();
      createdOrgIds.push(org!.id);

      const email = `race-coord-${ts}-${i}@foodrescue.test`;
      const [user] = await db
        .insert(users)
        .values({
          email,
          passwordHash: pwdHash,
          fullName: `Race Coordinator ${i}`,
          status: 'active',
        })
        .returning();
      createdUserIds.push(user!.id);

      await db.insert(memberships).values({
        organisationId: org!.id,
        userId: user!.id,
        role: 'ngo_coordinator',
        status: 'active',
      });

      const token = await signAccessToken(
        {
          sub: user!.id,
          orgId: org!.id,
          role: 'ngo_coordinator',
          tv: 1,
        },
        env.JWT_ACCESS_SECRET,
      );
      ngoCookies.push(`${ACCESS_COOKIE_NAME}=${token}`);
    }

    // Fire 20 parallel reservations
    const responses = await Promise.all(
      ngoCookies.map((cookies, idx) =>
        app!.inject({
          method: 'POST',
          url: `/api/v1/listings/${listingId}/reserve`,
          headers: {
            cookie: cookies,
            'idempotency-key': `race-res-${ts}-${idx}`,
          },
          payload: {},
        }),
      ),
    );

    const status201 = responses.filter((r) => r.statusCode === 201);
    const status409 = responses.filter((r) => r.statusCode === 409);
    const statusOther = responses.filter((r) => r.statusCode !== 201 && r.statusCode !== 409);

    expect(statusOther).toHaveLength(0);
    expect(status201).toHaveLength(1);
    expect(status409).toHaveLength(19);
    for (const r of status409) {
      expect(r.json().error.code).toBe(ERROR_CODES.LISTING_ALREADY_RESERVED);
    }

    const activeReservations = await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.listingId, listingId), eq(reservations.status, 'active')));
    expect(activeReservations).toHaveLength(1);

    const reservedImpacts = await db
      .select()
      .from(impactEvents)
      .where(
        and(
          eq(impactEvents.listingId, listingId),
          eq(impactEvents.eventType, 'listing.reserved'),
        ),
      );
    expect(reservedImpacts).toHaveLength(1);

    const outboxRes = await db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, activeReservations[0]!.id),
          eq(outboxEvents.eventType, 'reservation.created'),
        ),
      );
    expect(outboxRes).toHaveLength(1);
  });

  it('CON-02: expiry-vs-reserve returns 410 LISTING_EXPIRED when expired and never splits state', async (ctx) => {
    if (!dbAvailable || !app || !db) {
      ctx.skip();
      return;
    }

    const donorToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222201',
        orgId: '11111111-1111-4111-8111-111111111101',
        role: 'donor',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const ngoToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222202',
        orgId: '11111111-1111-4111-8111-111111111102',
        role: 'ngo_coordinator',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const donor = { cookies: `${ACCESS_COOKIE_NAME}=${donorToken}` };
    const ngo = { cookies: `${ACCESS_COOKIE_NAME}=${ngoToken}` };
    const ts = Date.now();
    const now = Date.now();

    // Create published listing, then expire its timestamps in DB directly
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donor.cookies },
      payload: {
        title: `Expiry Race ${ts}`,
        category: 'cooked_meals',
        quantity: 5,
        unit: 'kg',
        storageCondition: 'hot_held',
        preparedAt: new Date(now - 60 * 60_000).toISOString(),
        expiresAt: new Date(now + 120 * 60_000).toISOString(),
        pickupStartAt: new Date(now + 10 * 60_000).toISOString(),
        pickupEndAt: new Date(now + 90 * 60_000).toISOString(),
        allergens: [],
        allergensNoneConfirmed: true,
        declarationAccepted: true,
        latitude: 12.9784,
        longitude: 77.6408,
        exactAddress: '100 Feet Road',
      },
    });
    const expiredListingId = createRes.json().id as string;
    createdListingIds.push(expiredListingId);

    await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${expiredListingId}/publish`,
      headers: { cookie: donor.cookies, 'idempotency-key': `exp-pub-${ts}` },
      payload: { declarationAccepted: true },
    });

    // Move timestamps into the past to simulate expiry at reserve moment
    await db
      .update(foodListings)
      .set({
        preparedAt: new Date(now - 120 * 60_000),
        pickupStartAt: new Date(now - 60 * 60_000),
        expiresAt: new Date(now - 5_000),
        pickupEndAt: new Date(now - 10_000),
      })
      .where(eq(foodListings.id, expiredListingId));

    const reserveExpired = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${expiredListingId}/reserve`,
      headers: { cookie: ngo.cookies, 'idempotency-key': `exp-res-${ts}` },
    });
    expect(reserveExpired.statusCode).toBe(410);
    expect(reserveExpired.json().error.code).toBe(ERROR_CODES.LISTING_EXPIRED);

    // Also race an unexpired published listing against an atomic expiry UPDATE
    const createRaceRes = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donor.cookies },
      payload: {
        title: `Concurrent Expiry ${ts}`,
        category: 'cooked_meals',
        quantity: 6,
        unit: 'kg',
        storageCondition: 'hot_held',
        preparedAt: new Date(now - 60 * 60_000).toISOString(),
        expiresAt: new Date(now + 120 * 60_000).toISOString(),
        pickupStartAt: new Date(now + 10 * 60_000).toISOString(),
        pickupEndAt: new Date(now + 90 * 60_000).toISOString(),
        allergens: [],
        allergensNoneConfirmed: true,
        declarationAccepted: true,
        latitude: 12.9784,
        longitude: 77.6408,
        exactAddress: '100 Feet Road',
      },
    });
    const raceListingId = createRaceRes.json().id as string;
    createdListingIds.push(raceListingId);

    await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${raceListingId}/publish`,
      headers: { cookie: donor.cookies, 'idempotency-key': `exp-race-pub-${ts}` },
      payload: { declarationAccepted: true },
    });

    const [reserveOutcome] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/listings/${raceListingId}/reserve`,
        headers: { cookie: ngo.cookies, 'idempotency-key': `exp-race-res-${ts}` },
      }),
      db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(foodListings)
          .where(eq(foodListings.id, raceListingId))
          .for('update')
          .limit(1);
        if (locked && locked.status === 'published') {
          await tx
            .update(foodListings)
            .set({ status: 'expired', version: locked.version + 1 })
            .where(eq(foodListings.id, raceListingId));
        }
      }),
    ]);

    const [finalRow] = await db
      .select()
      .from(foodListings)
      .where(eq(foodListings.id, raceListingId))
      .limit(1);
    const activeResRows = await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.listingId, raceListingId), eq(reservations.status, 'active')));

    if (reserveOutcome.statusCode === 201) {
      expect(finalRow!.status).toBe('reserved');
      expect(activeResRows).toHaveLength(1);
    } else {
      expect([409, 410]).toContain(reserveOutcome.statusCode);
      expect(finalRow!.status).toBe('expired');
      expect(activeResRows).toHaveLength(0);
    }
  });

  it('CON-03 & CON-05: accept-after-reassign yields 409 TASK_REASSIGNED and cancel-reservation resolves published vs expired', async (ctx) => {
    if (!dbAvailable || !app || !db) {
      ctx.skip();
      return;
    }

    const donorToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222201',
        orgId: '11111111-1111-4111-8111-111111111101',
        role: 'donor',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const coordToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222202',
        orgId: '11111111-1111-4111-8111-111111111102',
        role: 'ngo_coordinator',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const orgAdminToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222205',
        orgId: '11111111-1111-4111-8111-111111111102',
        role: 'org_admin',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const volAToken = await signAccessToken(
      {
        sub: '22222222-2222-4222-8222-222222222203',
        orgId: '11111111-1111-4111-8111-111111111102',
        role: 'volunteer',
        tv: 1,
      },
      env.JWT_ACCESS_SECRET,
    );
    const donor = { cookies: `${ACCESS_COOKIE_NAME}=${donorToken}` };
    const coord = { cookies: `${ACCESS_COOKIE_NAME}=${coordToken}` };
    const orgAdmin = { cookies: `${ACCESS_COOKIE_NAME}=${orgAdminToken}` };
    const volA = { cookies: `${ACCESS_COOKIE_NAME}=${volAToken}` };
    const hopeOrgId = '11111111-1111-4111-8111-111111111102';
    const volAId = '22222222-2222-4222-8222-222222222203';

    const ts = Date.now();
    const now = Date.now();

    // Provision Volunteer B in HopeKitchen
    const invB = await app.inject({
      method: 'POST',
      url: `/api/v1/organisations/${hopeOrgId}/members`,
      headers: { cookie: orgAdmin.cookies },
      payload: {
        email: `vol-b-${ts}@hopekitchen.example`,
        fullName: 'Volunteer Beta',
        role: 'volunteer',
      },
    });
    expect(invB.statusCode).toBe(201);
    const volBId = invB.json().userId as string;
    createdUserIds.push(volBId);

    const accB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: {
        membershipId: invB.json().membershipId,
        inviteToken: invB.json().inviteToken,
        password: 'VolunteerBeta!Password1',
      },
    });
    expect(accB.statusCode).toBe(200);
    const volBCookies = extractCookies(accB.headers['set-cookie']);

    // Create, publish, and reserve listing
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donor.cookies },
      payload: {
        title: `Reassign Race ${ts}`,
        category: 'cooked_meals',
        quantity: 8,
        unit: 'kg',
        storageCondition: 'hot_held',
        preparedAt: new Date(now - 30 * 60_000).toISOString(),
        expiresAt: new Date(now + 240 * 60_000).toISOString(),
        pickupStartAt: new Date(now + 10 * 60_000).toISOString(),
        pickupEndAt: new Date(now + 180 * 60_000).toISOString(),
        allergens: [],
        allergensNoneConfirmed: true,
        declarationAccepted: true,
        latitude: 12.9784,
        longitude: 77.6408,
        exactAddress: '100 Feet Road',
      },
    });
    const listingId = createRes.json().id as string;
    createdListingIds.push(listingId);

    await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/publish`,
      headers: { cookie: donor.cookies, 'idempotency-key': `reas-pub-${ts}` },
      payload: { declarationAccepted: true },
    });

    await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/reserve`,
      headers: { cookie: coord.cookies, 'idempotency-key': `reas-res-${ts}` },
    });

    // Assign Volunteer A (task1 v1)
    const assignA = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/pickup-tasks`,
      headers: { cookie: coord.cookies, 'idempotency-key': `reas-assignA-${ts}` },
      payload: { volunteerId: volAId },
    });
    expect(assignA.statusCode).toBe(201);
    const task1Id = assignA.json().task.id as string;

    // Coordinator reassigns to Volunteer B (task1 -> reassigned v2, creates task2 v1)
    const assignB = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/pickup-tasks`,
      headers: { cookie: coord.cookies, 'idempotency-key': `reas-assignB-${ts}` },
      payload: { volunteerId: volBId },
    });
    expect(assignB.statusCode).toBe(201);
    const task2Id = assignB.json().task.id as string;
    expect(task2Id).not.toBe(task1Id);

    // Volunteer A tries to accept stale task1 (expectedVersion: 1) -> 409 TASK_REASSIGNED!
    const staleAccept = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/accept`,
      headers: { cookie: volA.cookies, 'idempotency-key': `reas-stale-acc-${ts}` },
      payload: { expectedVersion: 1 },
    });
    expect(staleAccept.statusCode).toBe(409);
    expect(staleAccept.json().error.code).toBe(ERROR_CODES.TASK_REASSIGNED);

    // Volunteer B accepts task2 cleanly -> 200
    const volBAccept = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/accept`,
      headers: { cookie: volBCookies, 'idempotency-key': `reas-b-acc-${ts}` },
      payload: { expectedVersion: 1 },
    });
    expect(volBAccept.statusCode).toBe(200);
    expect(volBAccept.json().task.status).toBe('accepted');

    // CON-05: Cancel unexpired reservation -> cancels task2 & reopens listing to published
    const cancelUnexpired = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/cancel-reservation`,
      headers: { cookie: coord.cookies, 'idempotency-key': `cancel-unexp-${ts}` },
      payload: { reason: 'Volunteer vehicle unavailable' },
    });
    expect(cancelUnexpired.statusCode).toBe(200);
    expect(cancelUnexpired.json().listing.status).toBe('published');

    const [task2AfterCancel] = await db
      .select()
      .from(pickupTasks)
      .where(eq(pickupTasks.id, task2Id))
      .limit(1);
    expect(task2AfterCancel!.status).toBe('cancelled');

    // Re-reserve, move expiresAt to past, cancel -> transitions to expired!
    await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/reserve`,
      headers: { cookie: coord.cookies, 'idempotency-key': `re-res-${ts}` },
    });
    await db
      .update(foodListings)
      .set({
        preparedAt: new Date(Date.now() - 120 * 60_000),
        pickupStartAt: new Date(Date.now() - 60 * 60_000),
        expiresAt: new Date(Date.now() - 10_000),
        pickupEndAt: new Date(Date.now() - 15_000),
      })
      .where(eq(foodListings.id, listingId));

    const cancelExpired = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listingId}/cancel-reservation`,
      headers: { cookie: coord.cookies, 'idempotency-key': `cancel-exp-${ts}` },
      payload: { reason: 'Window passed before pickup' },
    });
    expect(cancelExpired.statusCode).toBe(200);
    expect(cancelExpired.json().listing.status).toBe('expired');
  });
});
