import { describe, expect, it } from 'vitest';
import {
  ALLERGEN_ENUM,
  ERROR_CODES,
  LISTING_STATUS_ENUM,
  LISTING_TRANSITIONS,
  PICKUP_STATUS_ENUM,
  PICKUP_TASK_TRANSITIONS,
  PLATFORM_ROLE_ENUM,
  ROLE_ENUM,
  STORAGE_CONDITION_ENUM,
  TERMINAL_LISTING_STATUSES,
  TERMINAL_PICKUP_STATUSES,
  UNIT_ENUM,
  assertListingTransition,
  assertPickupTaskTransition,
  canTransitionListing,
  canTransitionPickupTask,
  createListingSchema,
  resolveReservationCancelOutcome,
  validateQuantityAndMeals,
  validateSafetyDeclaration,
} from './index.js';

describe('@foodrescue/contracts', () => {
  it('defines canonical role, status, allergen, unit, and storage enums', () => {
    expect(ROLE_ENUM).toEqual([
      'donor',
      'ngo_coordinator',
      'volunteer',
      'community_kitchen',
      'org_admin',
    ]);
    expect(PLATFORM_ROLE_ENUM).toEqual(['platform_admin']);
    expect(LISTING_STATUS_ENUM).toHaveLength(11);
    expect(PICKUP_STATUS_ENUM).toHaveLength(9);
    expect(ALLERGEN_ENUM).toContain('gluten');
    expect(ALLERGEN_ENUM).toContain('other');
    expect(UNIT_ENUM).toEqual(['kg', 'litres', 'trays', 'packets', 'boxes', 'pieces']);
    expect(STORAGE_CONDITION_ENUM).toHaveLength(5);
  });

  it('enforces the 11-state food_listings transition matrix', () => {
    for (const status of LISTING_STATUS_ENUM) {
      expect(LISTING_TRANSITIONS[status]).toBeDefined();
    }
    expect(canTransitionListing('draft', 'published')).toBe(true);
    expect(canTransitionListing('draft', 'reserved')).toBe(false);
    expect(canTransitionListing('published', 'reserved')).toBe(true);
    expect(canTransitionListing('reserved', 'pickup_assigned')).toBe(true);
    expect(canTransitionListing('pickup_assigned', 'collected')).toBe(true);
    expect(canTransitionListing('collected', 'delivered')).toBe(true);
    expect(canTransitionListing('delivered', 'closed')).toBe(true);
    expect(canTransitionListing('reservation_cancelled', 'published')).toBe(true);
    expect(canTransitionListing('reservation_cancelled', 'expired')).toBe(true);

    for (const terminal of TERMINAL_LISTING_STATUSES) {
      expect(LISTING_TRANSITIONS[terminal]).toEqual([]);
    }

    expect(() => assertListingTransition('closed', 'published')).toThrow(
      /Invalid listing state transition/,
    );
  });

  it('re-opens reservation_cancelled to published when unexpired, else expired', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    expect(
      resolveReservationCancelOutcome({
        now,
        expiresAt: new Date('2026-12-22T14:00:00Z'),
        pickupEndAt: new Date('2026-12-22T13:30:00Z'),
      }),
    ).toBe('published');

    expect(
      resolveReservationCancelOutcome({
        now,
        expiresAt: new Date('2026-12-22T14:00:00Z'),
        pickupEndAt: new Date('2026-12-22T11:59:00Z'),
      }),
    ).toBe('expired');
  });

  it('enforces the 9-state pickup_tasks transition matrix', () => {
    for (const status of PICKUP_STATUS_ENUM) {
      expect(PICKUP_TASK_TRANSITIONS[status]).toBeDefined();
    }
    expect(canTransitionPickupTask('assigned', 'accepted')).toBe(true);
    expect(canTransitionPickupTask('assigned', 'reassigned')).toBe(true);
    expect(canTransitionPickupTask('accepted', 'arrived')).toBe(true);
    expect(canTransitionPickupTask('arrived', 'collected')).toBe(true);
    expect(canTransitionPickupTask('collected', 'delivered')).toBe(true);
    expect(canTransitionPickupTask('reassigned', 'accepted')).toBe(false);

    for (const terminal of TERMINAL_PICKUP_STATUSES) {
      expect(PICKUP_TASK_TRANSITIONS[terminal]).toEqual([]);
    }

    expect(() => assertPickupTaskTransition('delivered', 'collected')).toThrow(
      /Invalid pickup task state transition/,
    );
  });

  it('validates mandatory food-safety declarations and rejects missing allergens or future preparedAt', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const base = {
      preparedAt: new Date('2026-12-22T10:30:00Z'),
      expiresAt: new Date('2026-12-22T16:30:00Z'),
      pickupStartAt: new Date('2026-12-22T12:00:00Z'),
      pickupEndAt: new Date('2026-12-22T15:30:00Z'),
      storageCondition: 'hot_held' as const,
      allergens: ['dairy'] as const,
      allergensNoneConfirmed: false,
      declarationAccepted: true,
    };

    expect(validateSafetyDeclaration(base, { now })).toEqual({ ok: true });

    const futurePrepared = validateSafetyDeclaration(
      { ...base, preparedAt: new Date('2026-12-22T12:15:00Z') },
      { now },
    );
    expect(futurePrepared).toMatchObject({ ok: false, code: ERROR_CODES.INVALID_PREPARED_TIME });

    const soonExpiry = validateSafetyDeclaration(
      { ...base, expiresAt: new Date('2026-12-22T12:10:00Z') },
      { now, minPublishBufferMin: 15 },
    );
    expect(soonExpiry).toMatchObject({ ok: false, code: ERROR_CODES.INVALID_EXPIRY_TIME });

    const missingAllergens = validateSafetyDeclaration(
      { ...base, allergens: [], allergensNoneConfirmed: false },
      { now },
    );
    expect(missingAllergens).toMatchObject({
      ok: false,
      code: ERROR_CODES.MISSING_ALLERGEN_DECLARATION,
    });

    const noneConfirmed = validateSafetyDeclaration(
      { ...base, allergens: [], allergensNoneConfirmed: true },
      { now },
    );
    expect(noneConfirmed).toEqual({ ok: true });

    const otherMissingText = validateSafetyDeclaration(
      { ...base, allergens: ['other'], allergenOtherText: '  ' },
      { now },
    );
    expect(otherMissingText).toMatchObject({
      ok: false,
      code: ERROR_CODES.MISSING_ALLERGEN_DECLARATION,
    });

    const notAccepted = validateSafetyDeclaration({ ...base, declarationAccepted: false }, { now });
    expect(notAccepted).toMatchObject({ ok: false, code: ERROR_CODES.DECLARATION_NOT_ACCEPTED });
  });

  it('keeps quantity and donor-only nullable estimatedMeals strictly separate without auto-conversion', () => {
    const withoutMeals = validateQuantityAndMeals({
      quantity: 12.5,
      unit: 'kg',
      estimatedMeals: null,
    });
    expect(withoutMeals).toEqual({
      ok: true,
      quantity: 12.5,
      unit: 'kg',
      estimatedMeals: null,
    });

    const parsed = createListingSchema.parse({
      title: 'Surplus veg trays',
      category: 'cooked_meals',
      quantity: 5,
      unit: 'trays',
      storageCondition: 'hot_held',
      preparedAt: '2026-12-22T10:00:00Z',
      expiresAt: '2026-12-22T16:00:00Z',
      pickupStartAt: '2026-12-22T12:00:00Z',
      pickupEndAt: '2026-12-22T15:00:00Z',
      allergens: [],
      allergensNoneConfirmed: true,
      declarationAccepted: true,
      latitude: 12.9716,
      longitude: 77.5946,
      exactAddress: '14 MG Road',
    });
    expect(parsed.estimatedMeals).toBeNull();

    expect(
      validateQuantityAndMeals({ quantity: 5, unit: 'trays', estimatedMeals: 0 }),
    ).toMatchObject({ ok: false, code: ERROR_CODES.VALIDATION_ERROR });
  });
});
