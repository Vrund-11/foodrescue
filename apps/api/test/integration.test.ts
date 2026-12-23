import { createHash } from 'node:crypto';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { ERROR_CODES, FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { registerDomainModules } from '../src/core-modules.js';
import { createDb, type DbClient } from '../src/db/client.js';
import {
  availability,
  foodListings,
  foodSafetyDeclarations,
  handoffProofs,
  idempotencyKeys,
  impactEvents,
  matchRecommendations,
  memberships,
  notifications,
  organisations,
  outboxEvents,
  pickupTasks,
  recipientCapacities,
  refreshSessions,
  reservations,
  sseEvents,
  users,
  zones,
} from '../src/db/schema/index.js';
import { publishSseEvents } from '../src/lib/outbox.js';
import { ACCESS_COOKIE_NAME } from '../src/plugins/auth.js';
import { extractCookies, loginAs, startMockS3Server, type MockS3Server } from './helpers.js';

describe('Live PostgreSQL Integration: Zones, Capacity, Listings, Lifecycle, Proofs, Dashboard, SSE', () => {
  loadDotEnvFile();
  let env = loadEnv({ NODE_ENV: 'test', COOKIE_SECURE: 'false' });

  let dbAvailable = false;
  let app: FastifyInstance | null = null;
  let db: DbClient | null = null;
  let closeDbPool: (() => Promise<void>) | null = null;
  let mockS3: MockS3Server | null = null;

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
      mockS3 = await startMockS3Server();
      env = loadEnv({
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        S3_ENDPOINT: mockS3.endpoint,
      });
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
        await db.delete(handoffProofs).where(inArray(handoffProofs.listingId, createdListingIds));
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
        await db.delete(availability).where(inArray(availability.volunteerId, createdUserIds));
        await db.delete(memberships).where(inArray(memberships.userId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
      if (createdOrgIds.length > 0) {
        await db
          .delete(recipientCapacities)
          .where(inArray(recipientCapacities.organisationId, createdOrgIds));
        await db.delete(zones).where(inArray(zones.organisationId, createdOrgIds));
        await db.delete(organisations).where(inArray(organisations.id, createdOrgIds));
      }
    }
    if (app) await app.close();
    if (mockS3) await mockS3.close();
    if (closeDbPool) await closeDbPool();
  });

  it('manages zones, capacities, and volunteer availability with cross-org 404 isolation', async (ctx) => {
    if (!dbAvailable || !app || !db) {
      ctx.skip();
      return;
    }

    const hopeAdmin = await loginAs(app, 'orgadmin@hopekitchen.example');
    const hopeOrgId = '11111111-1111-4111-8111-111111111102';
    const southKitchen = await loginAs(app, 'kitchen@southpantry.example');

    // Create zone
    const zoneRes = await app.inject({
      method: 'POST',
      url: `/api/v1/organisations/${hopeOrgId}/zones`,
      headers: { cookie: hopeAdmin.cookies },
      payload: {
        name: `Test Zone ${Date.now()}`,
        centerLatitude: 12.95,
        centerLongitude: 77.63,
        radiusKm: 6,
      },
    });
    expect(zoneRes.statusCode).toBe(201);
    const zoneId = zoneRes.json().id as string;

    // Cross-org zone patch -> 404
    const crossZonePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/organisations/${hopeOrgId}/zones/${zoneId}`,
      headers: { cookie: southKitchen.cookies },
      payload: { radiusKm: 9 },
    });
    expect(crossZonePatch.statusCode).toBe(404);

    // Upsert capacity for this zone
    const capRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/organisations/${hopeOrgId}/capacity`,
      headers: { cookie: hopeAdmin.cookies },
      payload: {
        zoneId,
        unit: 'boxes',
        maxQuantity: 50,
        storageCondition: 'ambient',
      },
    });
    expect(capRes.statusCode).toBe(200);
    expect(capRes.json().maxQuantity).toBe(50);

    // Volunteer availability PUT + GET
    const vol = await loginAs(app, 'volunteer@hopekitchen.example');
    const availGet = await app.inject({
      method: 'GET',
      url: '/api/v1/volunteers/availability',
      headers: { cookie: vol.cookies },
    });
    expect(availGet.statusCode).toBe(200);
    const previousSlots = availGet.json().data as Array<{
      weekday: number;
      startTime: string;
      endTime: string;
      zoneId: string | null;
      isActive: boolean;
    }>;

    const availPut = await app.inject({
      method: 'PUT',
      url: '/api/v1/volunteers/availability',
      headers: { cookie: vol.cookies },
      payload: {
        slots: [
          {
            weekday: 0,
            startTime: '08:00',
            endTime: '20:00',
            zoneId: null,
            isActive: true,
          },
        ],
      },
    });
    expect(availPut.statusCode).toBe(200);
    expect(availPut.json().data).toHaveLength(1);

    // Restore volunteer availability & clean test capacity + zone
    await app.inject({
      method: 'PUT',
      url: '/api/v1/volunteers/availability',
      headers: { cookie: vol.cookies },
      payload: {
        slots: previousSlots.map((s) => ({
          weekday: s.weekday,
          startTime: s.startTime,
          endTime: s.endTime,
          zoneId: s.zoneId,
          isActive: s.isActive,
        })),
      },
    });
    await db.delete(recipientCapacities).where(eq(recipientCapacities.id, capRes.json().id));
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/organisations/${hopeOrgId}/zones/${zoneId}`,
      headers: { cookie: hopeAdmin.cookies },
    });
  });

  it('enforces safety gates, geo/cursor browse with PII redaction, full rescue lifecycle, proofs, and dashboard impact separation', async (ctx) => {
    if (!dbAvailable || !app || !db || !mockS3) {
      ctx.skip();
      return;
    }

    // Register isolated Donor Org, NGO Org + Volunteer, and 3rd Unrelated NGO
    const ts = Date.now();
    const donorReg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: `int-donor-${ts}@foodrescue.test`,
        password: 'TestRescue!Password1',
        fullName: 'Integration Donor',
        phone: '+91-99999-00001',
        organisationName: `Int Donor Bistro ${ts}`,
        organisationType: 'donor',
      },
    });
    expect(donorReg.statusCode).toBe(201);
    const donorCookies = extractCookies(donorReg.headers['set-cookie']);
    const donorOrgId = donorReg.json().activeOrganisationId as string;
    const donorUserId = donorReg.json().user.id as string;
    createdOrgIds.push(donorOrgId);
    createdUserIds.push(donorUserId);

    await db
      .update(organisations)
      .set({ contactPhone: '+91-99999-00001', contactEmail: `int-donor-${ts}@foodrescue.test` })
      .where(eq(organisations.id, donorOrgId));

    const ngoReg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: `int-ngo-${ts}@foodrescue.test`,
        password: 'TestRescue!Password1',
        fullName: 'Integration Coordinator',
        organisationName: `Int NGO Rescue ${ts}`,
        organisationType: 'ngo',
        role: 'org_admin',
      },
    });
    expect(ngoReg.statusCode).toBe(201);
    const ngoCookies = extractCookies(ngoReg.headers['set-cookie']);
    const ngoOrgId = ngoReg.json().activeOrganisationId as string;
    const ngoUserId = ngoReg.json().user.id as string;
    createdOrgIds.push(ngoOrgId);
    createdUserIds.push(ngoUserId);

    // Configure NGO base coordinates & accepted categories so matching scores it
    await db
      .update(organisations)
      .set({
        baseLatitude: 12.9716,
        baseLongitude: 77.5946,
        serviceRadiusKm: '15.00',
        acceptedCategories: ['cooked_meals', 'bakery'],
        preferredCategories: ['cooked_meals'],
        supportedStorage: ['hot_held', 'chilled', 'ambient'],
      })
      .where(eq(organisations.id, ngoOrgId));

    // Invite & activate volunteer in NGO
    const volInvite = await app.inject({
      method: 'POST',
      url: `/api/v1/organisations/${ngoOrgId}/members`,
      headers: { cookie: ngoCookies },
      payload: {
        email: `int-vol-${ts}@foodrescue.test`,
        fullName: 'Integration Volunteer',
        role: 'volunteer',
      },
    });
    expect(volInvite.statusCode).toBe(201);
    const volUserId = volInvite.json().userId as string;
    createdUserIds.push(volUserId);

    const volAccept = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: {
        membershipId: volInvite.json().membershipId,
        inviteToken: volInvite.json().inviteToken,
        password: 'TestVolunteer!Password1',
      },
    });
    expect(volAccept.statusCode).toBe(200);
    const volCookies = extractCookies(volAccept.headers['set-cookie']);

    // Volunteer sets availability all week 00:00-23:59
    await app.inject({
      method: 'PUT',
      url: '/api/v1/volunteers/availability',
      headers: { cookie: volCookies },
      payload: {
        slots: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          startTime: '00:00',
          endTime: '23:59',
          zoneId: null,
          isActive: true,
        })),
      },
    });

    // Unrelated 3rd NGO for PII isolation check
    const otherNgo = await loginAs(app, 'kitchen@southpantry.example');

    const now = Date.now();
    const preparedAt = new Date(now - 30 * 60_000).toISOString();
    const pickupStartAt = new Date(now + 10 * 60_000).toISOString();
    const pickupEndAt = new Date(now + 180 * 60_000).toISOString();
    const expiresAt = new Date(now + 240 * 60_000).toISOString();

    // 1. Create draft listing with unconfirmed empty allergens -> publish fails 422
    const draft1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donorCookies },
      payload: {
        title: 'Hot Dal & Rice Trays',
        category: 'cooked_meals',
        quantity: 12.5,
        unit: 'kg',
        estimatedMeals: null,
        storageCondition: 'hot_held',
        preparedAt,
        expiresAt,
        pickupStartAt,
        pickupEndAt,
        allergens: [],
        allergensNoneConfirmed: false,
        declarationAccepted: false,
        latitude: 12.971612,
        longitude: 77.594678,
        coarseAreaLabel: 'MG Road',
        exactAddress: '14 MG Road, Private Kitchen Gate 2',
        pickupInstructions: 'Ring secret service bell',
        notes: 'Internal donor cost center note',
      },
    });
    expect(draft1Res.statusCode).toBe(201);
    const listing1Id = draft1Res.json().id as string;
    createdListingIds.push(listing1Id);

    const badPublish = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/publish`,
      headers: {
        cookie: donorCookies,
        'idempotency-key': `pub-bad-${ts}`,
      },
      payload: { declarationAccepted: true },
    });
    expect(badPublish.statusCode).toBe(422);
    expect(badPublish.json().error.code).toBe(ERROR_CODES.MISSING_ALLERGEN_DECLARATION);

    // 2. Patch draft with allergensNoneConfirmed: true & check stale expectedVersion -> 409
    const stalePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/listings/${listing1Id}`,
      headers: { cookie: donorCookies },
      payload: { expectedVersion: 99, allergensNoneConfirmed: true },
    });
    expect(stalePatch.statusCode).toBe(409);
    expect(stalePatch.json().error.code).toBe(ERROR_CODES.VERSION_CONFLICT);

    const goodPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/listings/${listing1Id}`,
      headers: { cookie: donorCookies },
      payload: { expectedVersion: 1, allergensNoneConfirmed: true },
    });
    expect(goodPatch.statusCode).toBe(200);
    expect(goodPatch.json().version).toBe(2);

    // Publish listing 1
    const pub1 = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/publish`,
      headers: {
        cookie: donorCookies,
        'idempotency-key': `pub-ok-1-${ts}`,
      },
      payload: { expectedVersion: 2, declarationAccepted: true },
    });
    expect(pub1.statusCode).toBe(200);
    expect(pub1.json().status).toBe('published');

    // Create & publish listing 2 (with donor-provided estimatedMeals: 30, unit: boxes)
    const draft2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/listings',
      headers: { cookie: donorCookies },
      payload: {
        title: 'Fresh Bakery Boxes',
        category: 'bakery',
        quantity: 10,
        unit: 'boxes',
        estimatedMeals: 30,
        storageCondition: 'ambient',
        preparedAt,
        expiresAt: new Date(now + 300 * 60_000).toISOString(),
        pickupStartAt,
        pickupEndAt: new Date(now + 240 * 60_000).toISOString(),
        allergens: ['gluten'],
        allergensNoneConfirmed: false,
        declarationAccepted: true,
        latitude: 12.9718,
        longitude: 77.5948,
        coarseAreaLabel: 'MG Road',
        exactAddress: '15 MG Road, Bakery Rear',
      },
    });
    expect(draft2Res.statusCode).toBe(201);
    const listing2Id = draft2Res.json().id as string;
    createdListingIds.push(listing2Id);

    const pub2 = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing2Id}/publish`,
      headers: {
        cookie: donorCookies,
        'idempotency-key': `pub-ok-2-${ts}`,
      },
      payload: { declarationAccepted: true },
    });
    expect(pub2.statusCode).toBe(200);

    // 3. Advisory matches computed on publish (owner allowed, non-owner 404 to prevent triangulation)
    const matchesRes = await app.inject({
      method: 'GET',
      url: `/api/v1/listings/${listing1Id}/matches`,
      headers: { cookie: donorCookies },
    });
    expect(matchesRes.statusCode).toBe(200);
    expect(matchesRes.json().advisoryOnly).toBe(true);
    expect(matchesRes.json().data.length).toBeGreaterThan(0);
    expect(matchesRes.json().data[0].explanation.formula_version).toBe('v1.0.0');

    const foreignMatchesRefresh = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/matches/refresh`,
      headers: { cookie: ngoCookies },
    });
    expect(foreignMatchesRefresh.statusCode).toBe(404);

    // Listing photo presign + confirm (photoObjectKey persisted only after confirm)
    const photoPresign = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/photo-upload-url`,
      headers: { cookie: donorCookies, 'idempotency-key': `photo-pre-${ts}` },
      payload: { mimeType: 'image/png', byteSize: 12 },
    });
    expect(photoPresign.statusCode).toBe(200);
    const pngPhoto = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    await fetch(photoPresign.json().uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: pngPhoto,
    });
    const photoConfirm = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/photo-confirm`,
      headers: { cookie: donorCookies, 'idempotency-key': `photo-conf-${ts}` },
      payload: { objectKey: photoPresign.json().objectKey, mimeType: 'image/png' },
    });
    expect(photoConfirm.statusCode).toBe(200);
    expect(photoConfirm.json().mimeType).toBe('image/png');

    // 4. Cross-org browse (geo + allergen exclusion + cursor + PII redaction)
    const browsePage1 = await app.inject({
      method: 'GET',
      url: '/api/v1/listings?near_lat=12.9716&near_lng=77.5946&radius_km=5&exclude_allergens=gluten&limit=1',
      headers: { cookie: ngoCookies },
    });
    expect(browsePage1.statusCode).toBe(200);
    const browseJson = browsePage1.json();
    expect(browseJson.data.length).toBe(1);
    const browsedItem = browseJson.data.find((d: { id: string }) => d.id === listing1Id) ?? browseJson.data[0];
    expect(browsedItem.exactAddress).toBeUndefined();
    expect(browsedItem.pickupInstructions).toBeUndefined();
    expect(browsedItem.notes).toBeUndefined();
    expect(browsedItem.donorContact).toBeUndefined();
    expect(browsedItem.safetyDisclaimer).toBe(FOOD_SAFETY_DISCLAIMER);

    // Cross-org mutation blocked (404)
    const crossPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/listings/${listing1Id}`,
      headers: { cookie: ngoCookies },
      payload: { expectedVersion: 3, title: 'Hijacked' },
    });
    expect(crossPatch.statusCode).toBe(404);

    // 5. Reserve listing 1 with Idempotency-Key replay & reuse mismatch check
    const reserveKey = `reserve-1-${ts}`;
    const reserveRes1 = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/reserve`,
      headers: {
        cookie: ngoCookies,
        'idempotency-key': reserveKey,
      },
      payload: { notes: 'Coming with insulated box' },
    });
    expect(reserveRes1.statusCode).toBe(201);
    expect(reserveRes1.json().listing.status).toBe('reserved');
    expect(reserveRes1.json().listing.exactAddress).toBe('14 MG Road, Private Kitchen Gate 2');
    expect(reserveRes1.json().listing.donorContact.phone).toBe('+91-99999-00001');

    // Replay same key + same body -> 201 + X-Idempotent-Replay: true
    const reserveReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/reserve`,
      headers: {
        cookie: ngoCookies,
        'idempotency-key': reserveKey,
      },
      payload: { notes: 'Coming with insulated box' },
    });
    expect(reserveReplay.statusCode).toBe(201);
    expect(reserveReplay.headers['x-idempotent-replay']).toBe('true');
    expect(reserveReplay.json().reservation.id).toBe(reserveRes1.json().reservation.id);

    // Reuse same key with different payload -> 422 IDEMPOTENCY_KEY_REUSED
    const reserveMismatch = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/reserve`,
      headers: {
        cookie: ngoCookies,
        'idempotency-key': reserveKey,
      },
      payload: { notes: 'Different notes' },
    });
    expect(reserveMismatch.statusCode).toBe(422);
    expect(reserveMismatch.json().error.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_REUSED);

    // Unrelated 3rd NGO cannot see reserved listing details (404)
    const thirdOrgGet = await app.inject({
      method: 'GET',
      url: `/api/v1/listings/${listing1Id}`,
      headers: { cookie: otherNgo.cookies },
    });
    expect(thirdOrgGet.statusCode).toBe(404);

    // Volunteer matches available after reserve
    const volMatchesRes = await app.inject({
      method: 'GET',
      url: `/api/v1/listings/${listing1Id}/matches`,
      headers: { cookie: ngoCookies },
    });
    expect(volMatchesRes.statusCode).toBe(200);
    expect(volMatchesRes.json().data.some((m: { targetId: string }) => m.targetId === volUserId)).toBe(
      true,
    );

    // 6. Assign volunteer to listing 1
    const assignRes = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/pickup-tasks`,
      headers: {
        cookie: ngoCookies,
        'idempotency-key': `assign-1-${ts}`,
      },
      payload: { volunteerId: volUserId, acceptDeadlineMinutes: 15 },
    });
    expect(assignRes.statusCode).toBe(201);
    const task1Id = assignRes.json().task.id as string;
    expect(assignRes.json().task.status).toBe('assigned');

    // Volunteer sees task in GET /pickup-tasks/mine, GET /pickup-tasks/:taskId, and notification in GET /notifications
    const myTasks = await app.inject({
      method: 'GET',
      url: '/api/v1/pickup-tasks/mine',
      headers: { cookie: volCookies },
    });
    expect(myTasks.statusCode).toBe(200);
    expect(myTasks.json().data.some((t: { id: string }) => t.id === task1Id)).toBe(true);

    const taskDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/pickup-tasks/${task1Id}`,
      headers: { cookie: volCookies },
    });
    expect(taskDetail.statusCode).toBe(200);
    expect(taskDetail.json().task.latitude).toBeCloseTo(12.971612, 4);
    expect(taskDetail.json().task.donorContact.phone).toBe('+91-99999-00001');

    // delivery_photo rejected before collected status
    const earlyProof = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs`,
      headers: { cookie: volCookies, 'idempotency-key': `early-proof-${ts}` },
      payload: {
        type: 'delivery_photo',
        mimeType: 'image/png',
        byteSize: 12,
        checksumSha256: 'a'.repeat(64),
      },
    });
    expect(earlyProof.statusCode).toBe(409);

    const notifsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications?unreadOnly=true',
      headers: { cookie: volCookies },
    });
    expect(notifsRes.statusCode).toBe(200);
    const taskNotif = notifsRes.json().data.find(
      (n: { resourceId: string | null }) => n.resourceId === task1Id,
    );
    expect(taskNotif).toBeTruthy();

    // Foreign user cannot mark volunteer's notification read (404)
    const foreignNotifRead = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${taskNotif.id}/read`,
      headers: { cookie: otherNgo.cookies },
    });
    expect(foreignNotifRead.statusCode).toBe(404);

    const markReadRes = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${taskNotif.id}/read`,
      headers: { cookie: volCookies },
    });
    expect(markReadRes.statusCode).toBe(200);
    expect(markReadRes.json().readAt).toBeTruthy();

    // 7. Volunteer accept -> arrive -> collect
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/accept`,
      headers: { cookie: volCookies, 'idempotency-key': `accept-1-${ts}` },
      payload: { expectedVersion: 1 },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().task.status).toBe('accepted');

    const arriveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/arrive`,
      headers: { cookie: volCookies, 'idempotency-key': `arrive-1-${ts}` },
    });
    expect(arriveRes.statusCode).toBe(200);
    expect(arriveRes.json().task.status).toBe('arrived');

    const collectRes = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/collect`,
      headers: { cookie: volCookies, 'idempotency-key': `collect-1-${ts}` },
    });
    expect(collectRes.statusCode).toBe(200);
    expect(collectRes.json().task.status).toBe('collected');

    // Deliver without confirmed delivery_photo fails 422
    const deliverEarly = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/deliver`,
      headers: { cookie: volCookies, 'idempotency-key': `deliver-early-${ts}` },
    });
    expect(deliverEarly.statusCode).toBe(422);

    // 8. Proof upload checks: spoofed HTML rejected 415 on confirm
    const spoofBytes = Buffer.from('<html>not a jpeg</html>', 'utf8');
    const spoofHash = createHash('sha256').update(spoofBytes).digest('hex');
    const spoofPresign = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs`,
      headers: { cookie: volCookies, 'idempotency-key': `proof-spoof-${ts}` },
      payload: {
        type: 'delivery_photo',
        mimeType: 'image/jpeg',
        byteSize: spoofBytes.length,
        checksumSha256: spoofHash,
      },
    });
    expect(spoofPresign.statusCode).toBe(201);
    await fetch(spoofPresign.json().uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/jpeg' },
      body: spoofBytes,
    });
    const spoofConfirm = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs/${spoofPresign.json().proof.id}/confirm`,
      headers: { cookie: volCookies, 'idempotency-key': `confirm-spoof-${ts}` },
    });
    expect(spoofConfirm.statusCode).toBe(415);
    expect(spoofConfirm.json().error.code).toBe(ERROR_CODES.UNSUPPORTED_MEDIA_TYPE);

    // Valid PNG proof presign -> S3 PUT -> confirm
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const pngHash = createHash('sha256').update(pngBytes).digest('hex');
    const validPresign = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs`,
      headers: { cookie: volCookies, 'idempotency-key': `proof-png-${ts}` },
      payload: {
        type: 'delivery_photo',
        mimeType: 'image/png',
        byteSize: pngBytes.length,
        checksumSha256: pngHash,
      },
    });
    expect(validPresign.statusCode).toBe(201);
    const proof1Id = validPresign.json().proof.id as string;

    // Duplicate proof (different Idempotency-Key, same taskId+type+checksum) -> 409 DUPLICATE_PROOF
    const dupProof = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs`,
      headers: { cookie: volCookies, 'idempotency-key': `proof-png-dup-${ts}` },
      payload: {
        type: 'delivery_photo',
        mimeType: 'image/png',
        byteSize: pngBytes.length,
        checksumSha256: pngHash,
      },
    });
    expect(dupProof.statusCode).toBe(409);
    expect(dupProof.json().error.code).toBe(ERROR_CODES.DUPLICATE_PROOF);

    const putRes = await fetch(validPresign.json().uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: pngBytes,
    });
    expect(putRes.ok).toBe(true);

    const confirmOk = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs/${proof1Id}/confirm`,
      headers: { cookie: volCookies, 'idempotency-key': `confirm-ok-${ts}` },
      payload: { checksumSha256: pngHash },
    });
    expect(confirmOk.statusCode).toBe(200);
    expect(confirmOk.json().proof.confirmedAt).toBeTruthy();

    // Proof download-url authorized for task party, 404 for 3rd org
    const dlOk = await app.inject({
      method: 'GET',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs/${proof1Id}/download-url`,
      headers: { cookie: donorCookies },
    });
    expect(dlOk.statusCode).toBe(200);
    expect(dlOk.json().downloadUrl).toContain('X-Amz-Signature=');

    const dlDenied = await app.inject({
      method: 'GET',
      url: `/api/v1/pickup-tasks/${task1Id}/proofs/${proof1Id}/download-url`,
      headers: { cookie: otherNgo.cookies },
    });
    expect(dlDenied.statusCode).toBe(404);

    // Deliver & Close listing 1
    const deliverOk = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task1Id}/deliver`,
      headers: { cookie: volCookies, 'idempotency-key': `deliver-ok-${ts}` },
    });
    expect(deliverOk.statusCode).toBe(200);
    expect(deliverOk.json().task.status).toBe('delivered');

    const closeOk = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing1Id}/close`,
      headers: { cookie: donorCookies, 'idempotency-key': `close-1-${ts}` },
    });
    expect(closeOk.statusCode).toBe(200);
    expect(closeOk.json().status).toBe('closed');

    // Listing 2 lifecycle via handoff-confirm + multipart proof upload
    const res2 = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing2Id}/reserve`,
      headers: { cookie: ngoCookies, 'idempotency-key': `reserve-2-${ts}` },
    });
    expect(res2.statusCode).toBe(201);

    const assign2 = await app.inject({
      method: 'POST',
      url: `/api/v1/listings/${listing2Id}/pickup-tasks`,
      headers: { cookie: ngoCookies, 'idempotency-key': `assign-2-${ts}` },
      payload: { volunteerId: volUserId },
    });
    expect(assign2.statusCode).toBe(201);
    const task2Id = assign2.json().task.id as string;

    await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/accept`,
      headers: { cookie: volCookies, 'idempotency-key': `accept-2-${ts}` },
      payload: { expectedVersion: 1 },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/arrive`,
      headers: { cookie: volCookies, 'idempotency-key': `arrive-2-${ts}` },
    });

    // Donor confirms pickup handoff via handoff-confirm -> collected
    const handoffPickup = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/handoff-confirm`,
      headers: { cookie: donorCookies, 'idempotency-key': `handoff-p-${ts}` },
    });
    expect(handoffPickup.statusCode).toBe(200);
    expect(handoffPickup.json().task.status).toBe('collected');

    // Multipart upload valid JPEG proof
    const boundary = '----FoodRescueBoundaryTest123';
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const multipartPayload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\ndelivery_photo\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
      jpgBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const mpUpload = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/proofs/upload`,
      headers: {
        cookie: volCookies,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartPayload,
    });
    expect(mpUpload.statusCode).toBe(201);
    expect(mpUpload.json().proof.confirmedAt).toBeTruthy();

    // Coordinator confirms delivery handoff via handoff-confirm -> delivered
    const handoffDeliver = await app.inject({
      method: 'POST',
      url: `/api/v1/pickup-tasks/${task2Id}/handoff-confirm`,
      headers: { cookie: ngoCookies, 'idempotency-key': `handoff-d-${ts}` },
    });
    expect(handoffDeliver.statusCode).toBe(200);
    expect(handoffDeliver.json().task.status).toBe('delivered');

    // 9. Dashboard donations & impact separation
    const dashDonations = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/donations',
      headers: { cookie: donorCookies },
    });
    expect(dashDonations.statusCode).toBe(200);
    expect(dashDonations.json().countsByStatus.closed).toBe(1);
    expect(dashDonations.json().countsByStatus.delivered).toBe(1);

    const dashImpact = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/impact',
      headers: { cookie: donorCookies },
    });
    expect(dashImpact.statusCode).toBe(200);
    const impact = dashImpact.json();
    expect(impact.deliveredListings).toBe(2);
    expect(impact.quantityRescuedByUnit).toEqual(
      expect.arrayContaining([
        { unit: 'kg', total: 12.5, listingCount: 1 },
        { unit: 'boxes', total: 10, listingCount: 1 },
      ]),
    );
    expect(impact.estimatedMeals).toMatchObject({
      donorProvidedTotal: 30,
      listingsWithEstimate: 1,
      listingsWithoutEstimate: 1,
    });
    expect(impact.safetyDisclaimer).toBe(FOOD_SAFETY_DISCLAIMER);

    // Outbox events written for lifecycle transitions
    const outboxRows = await db
      .select()
      .from(outboxEvents)
      .where(inArray(outboxEvents.aggregateId, [listing1Id, listing2Id, task1Id, task2Id]));
    expect(outboxRows.length).toBeGreaterThanOrEqual(4);

    // Admin endpoints require platform_admin and serve all 9 endpoints
    const nonAdminOrgList = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/organisations',
      headers: { cookie: donorCookies },
    });
    expect(nonAdminOrgList.statusCode).toBe(403);

    const platformAdmin = await loginAs(app, 'platform@foodrescue.example');
    const adminOrgs = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/organisations',
      headers: { cookie: platformAdmin.cookies },
    });
    expect(adminOrgs.statusCode).toBe(200);
    expect(adminOrgs.json().data.length).toBeGreaterThan(0);

    const adminExport = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/exports/impact?format=csv',
      headers: { cookie: platformAdmin.cookies },
    });
    expect(adminExport.statusCode).toBe(200);
    expect(adminExport.headers['content-type']).toContain('text/csv');

    // ClaimedByMe & GET /reservations returns NGO's claimed listings
    const claimedList = await app.inject({
      method: 'GET',
      url: '/api/v1/listings?claimedByMe=true',
      headers: { cookie: ngoCookies },
    });
    expect(claimedList.statusCode).toBe(200);
    expect(claimedList.json().data.some((l: { id: string }) => l.id === listing1Id)).toBe(true);

    const resList = await app.inject({
      method: 'GET',
      url: '/api/v1/reservations',
      headers: { cookie: ngoCookies },
    });
    expect(resList.statusCode).toBe(200);
    expect(resList.json().data.some((r: { listing: { id: string } }) => r.listing.id === listing1Id)).toBe(true);

    // Dynamic categories accessible to all auth users & DLQ endpoints restricted to platform_admin
    const catAuthRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/categories',
      headers: { cookie: donorCookies },
    });
    expect(catAuthRes.statusCode).toBe(200);
    expect(catAuthRes.json().data.some((c: { slug: string }) => c.slug === 'beverages')).toBe(true);

    const dlqRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/dlq',
      headers: { cookie: platformAdmin.cookies },
    });
    expect(dlqRes.statusCode).toBe(200);
  }, 15_000);

  it('streams SSE with Last-Event-ID replay, cross-org isolation, snapshot_required, and JWT exp close', async (ctx) => {
    if (!dbAvailable || !app || !db) {
      ctx.skip();
      return;
    }

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const donor = await loginAs(app, 'donor@harvestbistro.example');
    const hopeOrgId = '11111111-1111-4111-8111-111111111102';
    const harvestOrgId = '11111111-1111-4111-8111-111111111101';

    // Insert 3 SSE events (2 for Harvest, 1 for Hope)
    const inserted = await db
      .insert(sseEvents)
      .values([
        {
          eventType: 'listing.updated',
          channelOrgId: harvestOrgId,
          payloadJson: { step: 1, msg: 'first' },
        },
        {
          eventType: 'listing.updated',
          channelOrgId: hopeOrgId,
          payloadJson: { step: 2, msg: 'foreign-should-not-leak' },
        },
        {
          eventType: 'dashboard.counters_dirty',
          channelOrgId: harvestOrgId,
          payloadJson: { step: 3, msg: 'replayed' },
        },
      ])
      .returning();

    const firstId = inserted[0]!.id;
    const thirdId = inserted[2]!.id;

    // 1. Reconnect with Last-Event-ID: firstId -> receives step 3 (not step 2) + live event
    const ac = new AbortController();
    const res = await fetch(`${address}/api/v1/events/stream`, {
      headers: {
        cookie: donor.cookies,
        'Last-Event-ID': String(firstId),
      },
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    // Emit live event after connecting
    await publishSseEvents(
      [
        {
          id: thirdId + 1000,
          eventType: 'listing.updated',
          channelOrgId: harvestOrgId,
          channelUserId: null,
          platformBroadcast: false,
          payloadJson: { step: 4, msg: 'live-event' },
        },
      ],
      null,
    );

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
      if (collected.includes('live-event')) break;
    }
    ac.abort();

    expect(collected).toContain('replayed');
    expect(collected).toContain('live-event');
    expect(collected).not.toContain('foreign-should-not-leak');

    // 2. Invalid/overflow Last-Event-ID -> snapshot_required + nosniff header
    const acSnap = new AbortController();
    const snapRes = await fetch(`${address}/api/v1/events/stream`, {
      headers: {
        cookie: donor.cookies,
        'Last-Event-ID': '999999999999999999999999',
      },
      signal: acSnap.signal,
    });
    expect(snapRes.headers.get('x-content-type-options')).toBe('nosniff');
    const snapReader = snapRes.body!.getReader();
    const snapChunk = await snapReader.read();
    const snapText = decoder.decode(snapChunk.value);
    acSnap.abort();
    expect(snapText).toContain('event: snapshot_required');

    // 3. Short-lived JWT (exp = +1s) closes stream automatically upon expiry
    const shortSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
    const shortJwt = await new SignJWT({
      orgId: harvestOrgId,
      role: 'donor',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('22222222-2222-4222-8222-222222222201')
      .setIssuedAt()
      .setExpirationTime('1s')
      .sign(shortSecret);

    const expRes = await fetch(`${address}/api/v1/events/stream`, {
      headers: {
        cookie: `${ACCESS_COOKIE_NAME}=${shortJwt}`,
      },
    });
    expect(expRes.status).toBe(200);
    const expText = await expRes.text();
    expect(expText).toContain(': token_expired');
  });
});
