import { loadEnv } from '@foodrescue/config';
import { ERROR_CODES, FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { describe, expect, it } from 'vitest';
import { haversineKm, roundCoord3 } from '../src/lib/geo.js';
import {
  checkOrganisationGates,
  checkVolunteerGates,
  scoreOrganisationCandidate,
  scoreVolunteerCandidate,
  sortScoredCandidates,
  type ListingForMatch,
  type OrganisationCandidateInput,
  type VolunteerCandidateInput,
} from '../src/lib/matching.js';
import {
  projectListing,
  type DonorOrgProjectionSource,
  type ListingProjectionSource,
} from '../src/lib/projection.js';
import {
  detectMimeFromMagicBytes,
  presignS3Url,
  s3GetObject,
  sha256Hex,
  verifyUploadBuffer,
} from '../src/lib/upload-verify.js';
import { isAuthorizedSseEvent } from '../src/modules/events-sse/routes.js';

describe('Matching Engine, Eligibility Gates, PII Redaction, Upload Verify, SSE Scope', () => {
  const now = new Date('2026-12-22T12:00:00Z');

  function makeListing(overrides: Partial<ListingForMatch> = {}): ListingForMatch {
    return {
      id: '44444444-4444-4444-8444-444444444401',
      organisationId: '11111111-1111-4111-8111-111111111101',
      status: 'published',
      category: 'cooked_meals',
      quantity: 20,
      unit: 'trays',
      storageCondition: 'hot_held',
      preparedAt: new Date(now.getTime() - 60 * 60_000),
      expiresAt: new Date(now.getTime() + 180 * 60_000), // 3h
      pickupStartAt: new Date(now.getTime() + 15 * 60_000),
      pickupEndAt: new Date(now.getTime() + 150 * 60_000),
      latitude: 12.9784,
      longitude: 77.6408,
      allergens: ['dairy'],
      allergensNoneConfirmed: false,
      allergenOtherText: null,
      handlingNotes: null,
      declarationAccepted: true,
      hasDeclaration: true,
      ...overrides,
    };
  }

  function makeOrg(overrides: Partial<OrganisationCandidateInput> = {}): OrganisationCandidateInput {
    return {
      id: '11111111-1111-4111-8111-111111111102',
      type: 'ngo',
      status: 'active',
      serviceRadiusKm: 10,
      acceptedCategories: ['cooked_meals', 'bakery'],
      preferredCategories: ['cooked_meals'],
      supportedStorage: ['hot_held', 'chilled', 'ambient'],
      operatingHoursJson: {},
      timezone: 'UTC',
      baseLatitude: 12.9784,
      baseLongitude: 77.6408,
      strictCapacity: false,
      maxConcurrentTasks: 10,
      activeOpenTasks: 2,
      trackedRemainingCapacity: 30,
      ...overrides,
    };
  }

  describe('Matching weights & hard eligibility gates', () => {
    it('computes exact deterministic scores and explanation_json with advisory_only=true', () => {
      const listing = makeListing({
        expiresAt: new Date(now.getTime() + 45 * 60_000), // 45m -> urgency = 1 - 45/360 = 0.875
        pickupEndAt: new Date(now.getTime() + 45 * 60_000),
      });
      const org = makeOrg({
        activeOpenTasks: 0, // workload = 1.0
        trackedRemainingCapacity: 20, // capacity = 1.0
      });

      const scored = scoreOrganisationCandidate(listing, org, { now });
      expect(scored).not.toBeNull();
      // distance=0 -> 1.0*0.30=0.30; urgency=0.875*0.25=0.2188; cap=1.0*0.20=0.20; cat=1.0*0.15=0.15; workload=1.0*0.10=0.10
      expect(scored!.explanation.advisory_only).toBe(true);
      expect(scored!.explanation.formula_version).toBe('v1.0.0');
      expect(scored!.explanation.scores.distance.raw).toBe(1);
      expect(scored!.explanation.scores.expiry_urgency.raw).toBe(0.875);
      expect(scored!.explanation.scores.capacity.raw).toBe(1);
      expect(scored!.explanation.scores.category.raw).toBe(1);
      expect(scored!.explanation.scores.workload.raw).toBe(1);
      expect(scored!.score).toBe(0.9688);
    });

    it('assigns neutral 0.5 capacity score with unit_capacity_untracked note when capacity is untracked', () => {
      const listing = makeListing(); // 180m -> urgency = 0.5
      const org = makeOrg({
        trackedRemainingCapacity: null,
        acceptedCategories: ['bakery', 'cooked_meals'],
        preferredCategories: ['bakery'], // secondary category -> 0.6
        activeOpenTasks: 10, // at cap -> workload = 0
      });

      const scored = scoreOrganisationCandidate(listing, org, { now });
      expect(scored).not.toBeNull();
      expect(scored!.explanation.scores.capacity.raw).toBe(0.5);
      expect(scored!.explanation.scores.category.raw).toBe(0.6);
      expect(scored!.explanation.scores.workload.raw).toBe(0);
      expect(scored!.explanation.notes).toContain('unit_capacity_untracked');
    });

    it('enforces all hard eligibility gates before scoring', () => {
      const baseListing = makeListing();
      const baseOrg = makeOrg();

      expect(
        checkOrganisationGates(makeListing({ status: 'draft' }), baseOrg, { now }),
      ).toEqual({ eligible: false, disqualifiedReason: 'listing_not_published' });

      expect(
        checkOrganisationGates(baseListing, makeOrg({ id: baseListing.organisationId }), { now }),
      ).toEqual({ eligible: false, disqualifiedReason: 'self_organisation' });

      expect(
        checkOrganisationGates(
          makeListing({ expiresAt: new Date(now.getTime() + 20 * 60_000) }),
          baseOrg,
          { now, minPickupBufferMin: 30 },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'expires_too_soon' });

      expect(
        checkOrganisationGates(makeListing({ hasDeclaration: false }), baseOrg, { now }),
      ).toEqual({ eligible: false, disqualifiedReason: 'missing_safety_declaration' });

      expect(
        checkOrganisationGates(
          makeListing({ allergens: [], allergensNoneConfirmed: false }),
          baseOrg,
          { now },
        ),
      ).toMatchObject({ eligible: false });

      // Outside service radius (approx ~111km per deg lat)
      expect(
        checkOrganisationGates(
          baseListing,
          makeOrg({ baseLatitude: 14.0, serviceRadiusKm: 50 }),
          { now },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'outside_service_radius' });

      // Incompatible category
      expect(
        checkOrganisationGates(
          baseListing,
          makeOrg({ acceptedCategories: ['produce'], preferredCategories: [] }),
          { now },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'category_incompatible' });

      // Incompatible storage
      expect(
        checkOrganisationGates(
          makeListing({ storageCondition: 'chilled' }),
          makeOrg({ supportedStorage: ['ambient', 'dry_packaged'] }),
          { now },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'storage_incompatible' });

      // Strict capacity insufficient
      expect(
        checkOrganisationGates(
          makeListing({ quantity: 25 }),
          makeOrg({ strictCapacity: true, trackedRemainingCapacity: 20 }),
          { now },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'insufficient_strict_capacity' });

      // Operating hours closed
      const weekdayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
      const dayKey = weekdayNames[baseListing.pickupStartAt.getUTCDay()]!;
      expect(
        checkOrganisationGates(
          baseListing,
          makeOrg({ operatingHoursJson: { [dayKey]: { closed: true } } }),
          { now },
        ),
      ).toEqual({ eligible: false, disqualifiedReason: 'no_window_overlap' });
    });

    it('gates & scores volunteer candidates and applies deterministic tie-breakers', () => {
      const reservedListing = makeListing({ status: 'reserved' });
      const day = reservedListing.pickupStartAt.getUTCDay();
      const baseVol: VolunteerCandidateInput = {
        id: '22222222-2222-4222-8222-222222222203',
        organisationId: '11111111-1111-4111-8111-111111111102',
        activeOpenTasks: 1,
        maxConcurrentTasks: 3,
        zoneLatitude: 12.9784,
        zoneLongitude: 77.6408,
        zoneRadiusKm: 10,
        availabilitySlots: [{ weekday: day, startTime: '09:00', endTime: '20:00', zoneId: null }],
        timezone: 'UTC',
      };

      expect(checkVolunteerGates(reservedListing, baseVol, { now })).toMatchObject({
        eligible: true,
      });
      expect(
        checkVolunteerGates(reservedListing, { ...baseVol, activeOpenTasks: 3 }, { now }),
      ).toEqual({ eligible: false, disqualifiedReason: 'volunteer_at_task_capacity' });
      expect(
        checkVolunteerGates(reservedListing, { ...baseVol, availabilitySlots: [] }, { now }),
      ).toEqual({ eligible: false, disqualifiedReason: 'volunteer_unavailable_for_window' });

      const scoredVol = scoreVolunteerCandidate(reservedListing, baseVol, { now });
      expect(scoredVol).not.toBeNull();
      expect(scoredVol!.targetType).toBe('volunteer');

      const sorted = sortScoredCandidates([
        {
          targetType: 'organisation',
          targetId: 'b',
          score: 0.8,
          distanceKm: 2,
          preferredPair: false,
          explanation: scoredVol!.explanation,
        },
        {
          targetType: 'organisation',
          targetId: 'a',
          score: 0.8,
          distanceKm: 5,
          preferredPair: true,
          explanation: scoredVol!.explanation,
        },
      ]);
      expect(sorted.map((s) => s.targetId)).toEqual(['a', 'b']);
    });

    it('computes Haversine distance & 3-decimal coordinate rounding', () => {
      expect(haversineKm(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0);
      expect(roundCoord3(12.978456)).toBe(12.978);
      expect(roundCoord3(77.640812)).toBe(77.641);
    });
  });

  describe('PII Redaction Matrix (projectListing)', () => {
    const listing: ListingProjectionSource = {
      id: '44444444-4444-4444-8444-444444444401',
      organisationId: '11111111-1111-4111-8111-111111111101',
      title: 'Vegetable Pulao',
      category: 'cooked_meals',
      quantity: '15.000',
      unit: 'kg',
      estimatedMeals: null,
      storageCondition: 'hot_held',
      preparedAt: new Date('2026-12-22T10:00:00Z'),
      expiresAt: new Date('2026-12-22T16:00:00Z'),
      pickupStartAt: new Date('2026-12-22T12:00:00Z'),
      pickupEndAt: new Date('2026-12-22T15:00:00Z'),
      allergensJson: ['dairy'],
      allergensNoneConfirmed: false,
      latitude: 12.978412,
      longitude: 77.640891,
      coarseAreaLabel: 'Indiranagar Central',
      exactAddress: '100 Feet Road, Secret Kitchen Door',
      pickupInstructions: 'Call gatekeeper',
      notes: 'Internal donor note',
      status: 'published',
      version: 1,
      publishedAt: new Date('2026-12-22T11:00:00Z'),
    };

    const donorOrg: DonorOrgProjectionSource = {
      id: '11111111-1111-4111-8111-111111111101',
      name: 'Harvest Bistro Private Name',
      type: 'donor',
      publicDisplayName: 'Local Restaurant Donor',
      contactPhone: '+91-90000-11111',
      contactEmail: 'secret@harvest.example',
    };

    it('redacts exactAddress, pickupInstructions, notes, contact PII and rounds coords on browse', () => {
      const projected = projectListing(listing, donorOrg, {
        userId: '22222222-2222-4222-8222-222222222204',
        activeOrganisationId: '11111111-1111-4111-8111-111111111103',
        activeRole: 'community_kitchen',
      });

      expect(projected.donorDisplayName).toBe('Local Restaurant Donor');
      expect(projected.latitude).toBe(12.978);
      expect(projected.longitude).toBe(77.641);
      expect(projected.safetyDisclaimer).toBe(FOOD_SAFETY_DISCLAIMER);
      expect('exactAddress' in projected).toBe(false);
      expect('pickupInstructions' in projected).toBe(false);
      expect('notes' in projected).toBe(false);
      expect('donorContact' in projected).toBe(false);
    });

    it('reveals pickup address and phone (without internal notes) to active reserving org & drops after delivery', () => {
      const activeReserved = projectListing(
        { ...listing, status: 'reserved' },
        donorOrg,
        {
          userId: '22222222-2222-4222-8222-222222222202',
          activeOrganisationId: '11111111-1111-4111-8111-111111111102',
          activeRole: 'ngo_coordinator',
          activeReservationOrgId: '11111111-1111-4111-8111-111111111102',
        },
      );
      expect('exactAddress' in activeReserved).toBe(true);
      if ('exactAddress' in activeReserved) {
        expect(activeReserved.exactAddress).toBe(listing.exactAddress);
        expect(activeReserved.notes).toBeNull();
        expect(activeReserved.donorContact?.phone).toBe(donorOrg.contactPhone);
      }

      const delivered = projectListing(
        { ...listing, status: 'delivered' },
        donorOrg,
        {
          userId: '22222222-2222-4222-8222-222222222202',
          activeOrganisationId: '11111111-1111-4111-8111-111111111102',
          activeRole: 'ngo_coordinator',
          activeReservationOrgId: '11111111-1111-4111-8111-111111111102',
        },
      );
      expect('exactAddress' in delivered).toBe(false);
    });

    it('strips donor email for assigned volunteer while showing pickup address and phone', () => {
      const volView = projectListing(
        { ...listing, status: 'pickup_assigned' },
        donorOrg,
        {
          userId: '22222222-2222-4222-8222-222222222203',
          activeOrganisationId: '11111111-1111-4111-8111-111111111102',
          activeRole: 'volunteer',
          assignedVolunteerId: '22222222-2222-4222-8222-222222222203',
        },
      );
      expect('exactAddress' in volView).toBe(true);
      if ('exactAddress' in volView) {
        expect(volView.donorContact?.phone).toBe(donorOrg.contactPhone);
        expect(volView.donorContact?.email).toBeNull();
        expect(volView.notes).toBeNull();
      }
    });
  });

  describe('Magic-byte upload verification, 5MB cap, SHA-256, & SigV4 presign', () => {
    it('detects valid JPEG, PNG, WebP, and PDF magic bytes and computes SHA-256', () => {
      const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
      expect(detectMimeFromMagicBytes(pngBuf)).toBe('image/png');
      const verified = verifyUploadBuffer(pngBuf, { declaredMime: 'image/png' });
      expect(verified.mimeType).toBe('image/png');
      expect(verified.byteSize).toBe(pngBuf.length);
      expect(verified.checksumSha256).toBe(sha256Hex(pngBuf));

      const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      expect(detectMimeFromMagicBytes(jpgBuf)).toBe('image/jpeg');

      const webpBuf = Buffer.concat([
        Buffer.from('RIFF', 'ascii'),
        Buffer.from([0x00, 0x00, 0x00, 0x00]),
        Buffer.from('WEBP', 'ascii'),
      ]);
      expect(detectMimeFromMagicBytes(webpBuf)).toBe('image/webp');

      const pdfBuf = Buffer.from('%PDF-1.7\n', 'ascii');
      expect(detectMimeFromMagicBytes(pdfBuf)).toBe('application/pdf');
    });

    it('rejects disguised HTML/EXE bytes, MIME mismatch, empty buffers, and >5MB files', () => {
      const htmlSpoof = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');
      expect(() =>
        verifyUploadBuffer(htmlSpoof, { declaredMime: 'image/jpeg' }),
      ).toThrowError(
        expect.objectContaining({ statusCode: 415, code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE }),
      );

      const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
      expect(() =>
        verifyUploadBuffer(pngBuf, { declaredMime: 'image/jpeg' }),
      ).toThrowError(
        expect.objectContaining({ statusCode: 415, code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE }),
      );

      expect(() => verifyUploadBuffer(Buffer.alloc(0))).toThrowError(
        expect.objectContaining({ statusCode: 422, code: ERROR_CODES.VALIDATION_ERROR }),
      );

      const oversized = Buffer.alloc(5_242_881);
      oversized[0] = 0xff;
      oversized[1] = 0xd8;
      oversized[2] = 0xff;
      expect(() => verifyUploadBuffer(oversized)).toThrowError(
        expect.objectContaining({ statusCode: 413, code: ERROR_CODES.PAYLOAD_TOO_LARGE }),
      );
    });

    it('generates SigV4 presigned URLs with expiry and signature', () => {
      const env = loadEnv({ NODE_ENV: 'test' });
      const putUrl = presignS3Url({
        env,
        method: 'PUT',
        objectKey: 'proofs/org/listing/task/file.png',
        contentType: 'image/png',
        contentLength: 128,
        expiresInSeconds: 300,
        now,
      });
      expect(putUrl).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
      expect(putUrl).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost');
      expect(putUrl).toContain('X-Amz-Expires=300');
      expect(putUrl).toContain('X-Amz-Signature=');

      const getUrl = presignS3Url({
        env,
        method: 'GET',
        objectKey: 'proofs/org/listing/task/file.png',
        responseContentDisposition: 'attachment',
        responseContentType: 'image/png',
        expiresInSeconds: 300,
        now,
      });
      expect(getUrl).toContain('response-content-disposition=attachment');
      expect(getUrl).toContain('response-content-type=image%2Fpng');
      expect(getUrl).toContain('X-Amz-Signature=');
    });

    it('aborts s3GetObject stream immediately when streamed bytes exceed maxBytes without content-length', async () => {
      const { createServer } = await import('node:http');
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.write(Buffer.alloc(1024, 1));
        res.write(Buffer.alloc(1024, 2));
        res.end();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      try {
        const env = loadEnv({ NODE_ENV: 'test', S3_ENDPOINT: `http://127.0.0.1:${port}` });
        await expect(
          s3GetObject({ env, objectKey: 'proofs/test.png', maxBytes: 1500 }),
        ).rejects.toMatchObject({ statusCode: 413, code: ERROR_CODES.PAYLOAD_TOO_LARGE });
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        );
      }
    });
  });

  describe('SSE Authorization Scoping', () => {
    const orgA = '11111111-1111-4111-8111-111111111101';
    const orgB = '11111111-1111-4111-8111-111111111102';
    const userA = '22222222-2222-4222-8222-222222222201';
    const userB = '22222222-2222-4222-8222-222222222202';

    it('isolates org/user events and limits platformBroadcast to platform_admin', () => {
      const orgAViewer = {
        userId: userA,
        activeOrganisationId: orgA,
        activeRole: 'donor' as const,
      };
      const adminViewer = {
        userId: '22222222-2222-4222-8222-222222222206',
        activeOrganisationId: '11111111-1111-4111-8111-111111111104',
        activeRole: 'platform_admin' as const,
      };

      expect(
        isAuthorizedSseEvent(
          { channelOrgId: orgA, channelUserId: null, platformBroadcast: false },
          orgAViewer,
        ),
      ).toBe(true);

      expect(
        isAuthorizedSseEvent(
          { channelOrgId: orgB, channelUserId: null, platformBroadcast: true },
          orgAViewer,
        ),
      ).toBe(false);

      expect(
        isAuthorizedSseEvent(
          {
            eventType: 'listing.updated',
            channelOrgId: orgB,
            channelUserId: null,
            platformBroadcast: true,
          },
          orgAViewer,
        ),
      ).toBe(true);

      expect(
        isAuthorizedSseEvent(
          { channelOrgId: orgB, channelUserId: null, platformBroadcast: true },
          adminViewer,
        ),
      ).toBe(true);

      expect(
        isAuthorizedSseEvent(
          { channelOrgId: orgA, channelUserId: userB, platformBroadcast: false },
          orgAViewer,
        ),
      ).toBe(false);
    });
  });
});
