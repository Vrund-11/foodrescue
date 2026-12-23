import {
  FOOD_SAFETY_DISCLAIMER,
  validateQuantityAndMeals,
  validateSafetyDeclaration,
} from '@foodrescue/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError, generateIdempotencyKey } from './lib/api.js';
import { defaultRouteForRole } from './lib/auth.js';
import { computeExpiryStatus, formatDurationMinutes } from './lib/expiry.js';
import {
  buildOsmDirectionsUrl,
  formatAllergen,
  formatCategory,
  formatListingStatus,
  formatPickupStatus,
  formatQuantity,
  formatRole,
  formatStorageCondition,
  haversineKm,
} from './lib/format.js';

describe('@foodrescue/web', () => {
  it('references shared food-safety disclaimer contract', () => {
    expect(FOOD_SAFETY_DISCLAIMER).toContain('Coordination platform only');
  });

  it('computes expiry tiers accurately for expired, critical, urgent, and healthy', () => {
    const baseNow = Date.UTC(2026, 11, 22, 12, 0, 0);

    const expired = computeExpiryStatus(new Date(baseNow - 60_000).toISOString(), baseNow);
    expect(expired.tier).toBe('expired');
    expect(expired.isExpired).toBe(true);
    expect(expired.label).toBe('Expired');

    const critical = computeExpiryStatus(new Date(baseNow + 38 * 60_000).toISOString(), baseNow);
    expect(critical.tier).toBe('critical');
    expect(critical.label).toBe('Critical · 38m left');
    expect(critical.isExpired).toBe(false);

    const urgent = computeExpiryStatus(new Date(baseNow + 105 * 60_000).toISOString(), baseNow);
    expect(urgent.tier).toBe('urgent');
    expect(urgent.label).toBe('Urgent · 1h 45m left');

    const healthy = computeExpiryStatus(new Date(baseNow + 200 * 60_000).toISOString(), baseNow);
    expect(healthy.tier).toBe('healthy');
    expect(healthy.label).toBe('Expires in 3h 20m');

    expect(formatDurationMinutes(1500)).toBe('1d 1h');
    expect(formatDurationMinutes(0)).toBe('0m');
  });

  it('separates physical quantity units from nullable donor meal estimates', () => {
    const validNullMeals = validateQuantityAndMeals({
      quantity: 18.5,
      unit: 'kg',
      estimatedMeals: null,
    });
    expect(validNullMeals).toEqual({
      ok: true,
      quantity: 18.5,
      unit: 'kg',
      estimatedMeals: null,
    });
    expect(formatQuantity(18.5, 'kg')).toBe('18.5 kg');
    expect(formatQuantity(24, 'trays')).toBe('24 trays');
  });

  it('validates mandatory allergen and declaration acceptance before publishing', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const missingAllergens = validateSafetyDeclaration(
      {
        preparedAt: new Date('2026-12-22T11:00:00Z'),
        expiresAt: new Date('2026-12-22T16:00:00Z'),
        pickupStartAt: new Date('2026-12-22T12:30:00Z'),
        pickupEndAt: new Date('2026-12-22T15:00:00Z'),
        storageCondition: 'hot_held',
        allergens: [],
        allergensNoneConfirmed: false,
        declarationAccepted: true,
      },
      { now },
    );
    expect(missingAllergens.ok).toBe(false);

    const complete = validateSafetyDeclaration(
      {
        preparedAt: new Date('2026-12-22T11:00:00Z'),
        expiresAt: new Date('2026-12-22T16:00:00Z'),
        pickupStartAt: new Date('2026-12-22T12:30:00Z'),
        pickupEndAt: new Date('2026-12-22T15:00:00Z'),
        storageCondition: 'hot_held',
        allergens: ['dairy'],
        allergensNoneConfirmed: false,
        declarationAccepted: true,
      },
      { now },
    );
    expect(complete.ok).toBe(true);
  });

  it('formats roles, statuses, allergens, storage, categories, and geo links cleanly', () => {
    expect(formatAllergen('peanuts')).toBe('Peanuts');
    expect(formatStorageCondition('hot_held')).toBe('Hot-held (60°C+)');
    expect(formatListingStatus('pickup_assigned')).toBe('Pickup Assigned');
    expect(formatPickupStatus('collected')).toBe('Collected');
    expect(formatRole('ngo_coordinator')).toBe('NGO Coordinator');
    expect(formatCategory('cooked_meals')).toBe('Cooked Meals');
    expect(formatCategory('custom_bakery')).toBe('Custom Bakery');
    expect(buildOsmDirectionsUrl(12.9784, 77.6408)).toBe(
      'https://www.openstreetmap.org/directions?to=12.978400,77.640800',
    );
    const dist = haversineKm(12.9784, 77.6408, 12.9352, 77.6245);
    expect(dist).toBeGreaterThan(4);
    expect(dist).toBeLessThan(6);
  });

  it('routes roles to expected landing workspaces and preserves ApiError metadata', () => {
    expect(defaultRouteForRole('donor')).toBe('/listings');
    expect(defaultRouteForRole('volunteer')).toBe('/pickups');
    expect(defaultRouteForRole('org_admin')).toBe('/zones');
    expect(defaultRouteForRole('platform_admin')).toBe('/admin');

    const err = new ApiError({
      status: 409,
      code: 'LISTING_ALREADY_RESERVED',
      message: 'Already reserved',
      requestId: 'req-123',
    });
    expect(err.status).toBe(409);
    expect(err.code).toBe('LISTING_ALREADY_RESERVED');
    expect(err.requestId).toBe('req-123');

    const k1 = generateIdempotencyKey();
    const k2 = generateIdempotencyKey();
    expect(k1.length).toBeGreaterThan(8);
    expect(k1).not.toBe(k2);
  });

  it('rejects non-image/non-pdf MIME types cleanly via shared MIME allowlists', async () => {
    const { ALLOWED_IMAGE_MIMES, ALLOWED_PROOF_MIMES } = await import('./lib/format.js');
    expect(ALLOWED_IMAGE_MIMES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(ALLOWED_PROOF_MIMES).toContain('application/pdf');
    expect(ALLOWED_PROOF_MIMES).not.toContain('text/html');
    expect(ALLOWED_IMAGE_MIMES).not.toContain('image/svg+xml');
  });
});
