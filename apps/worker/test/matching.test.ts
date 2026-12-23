import { describe, expect, it } from 'vitest';
import {
  FORMULA_VERSION,
  haversineKm,
  scoreRecipientMatches,
  scoreVolunteerMatches,
  type MatchListingInput,
  type MatchSafetyDeclarationInput,
  type RecipientCandidateInput,
  type VolunteerCandidateInput,
} from '../src/handlers/matching.js';

const NOW = new Date('2026-12-22T12:00:00.000Z');

function makeListing(overrides: Partial<MatchListingInput> = {}): MatchListingInput {
  return {
    id: '44444444-4444-4444-8444-444444444401',
    organisationId: '11111111-1111-4111-8111-111111111101',
    category: 'cooked_meals',
    quantity: 20,
    unit: 'trays',
    storageCondition: 'hot_held',
    expiresAt: new Date(NOW.getTime() + 180 * 60_000), // 3h -> urgency raw = 0.5
    pickupStartAt: new Date(NOW.getTime() + 15 * 60_000),
    pickupEndAt: new Date(NOW.getTime() + 120 * 60_000),
    latitude: 12.9784,
    longitude: 77.6408,
    status: 'published',
    ...overrides,
  };
}

function makeSafety(overrides: Partial<MatchSafetyDeclarationInput> = {}): MatchSafetyDeclarationInput {
  return {
    preparedAt: new Date(NOW.getTime() - 30 * 60_000),
    expiresAt: new Date(NOW.getTime() + 180 * 60_000),
    storageCondition: 'hot_held',
    allergens: ['gluten'],
    allergensNoneConfirmed: false,
    declarationAccepted: true,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<RecipientCandidateInput> = {}): RecipientCandidateInput {
  return {
    id: '11111111-1111-4111-8111-111111111102',
    type: 'ngo',
    status: 'active',
    serviceRadiusKm: 10,
    acceptedCategories: ['cooked_meals', 'bakery'],
    preferredCategories: ['cooked_meals'],
    supportedStorage: ['hot_held', 'chilled', 'ambient'],
    operatingHoursJson: {},
    timezone: 'Asia/Kolkata',
    baseLatitude: 12.9784,
    baseLongitude: 77.6408,
    strictCapacity: false,
    maxConcurrentTasks: 10,
    activeOpenTasks: 2,
    capacity: { maxQuantity: 40, reservedQuantity: 10 },
    ...overrides,
  };
}

describe('matching engine formula & gates', () => {
  it('computes exact 0.30/0.25/0.20/0.15/0.10 weighted score and explanation_json', () => {
    const listing = makeListing();
    const candidate = makeCandidate(); // dist=0 -> 1.0, exp=3h -> 0.5, cap=30/20 -> 1.0, cat=preferred -> 1.0, workload=1-2/10=0.8

    const { recommendations, disqualified } = scoreRecipientMatches({
      listing,
      safetyDeclaration: makeSafety(),
      candidates: [candidate],
      now: NOW,
    });

    expect(disqualified).toHaveLength(0);
    expect(recommendations).toHaveLength(1);
    const rec = recommendations[0]!;
    // 1.0*0.30 + 0.5*0.25 + 1.0*0.20 + 1.0*0.15 + 0.8*0.10 = 0.30 + 0.125 + 0.20 + 0.15 + 0.08 = 0.855
    expect(rec.score).toBe(0.855);
    expect(rec.formulaVersion).toBe(FORMULA_VERSION);
    expect(rec.advisoryOnly).toBe(true);
    expect(rec.rank).toBe(1);
    expect(rec.explanation.scores.distance.weighted).toBe(0.3);
    expect(rec.explanation.scores.expiry_urgency.weighted).toBe(0.125);
    expect(rec.explanation.scores.capacity.weighted).toBe(0.2);
    expect(rec.explanation.scores.category.weighted).toBe(0.15);
    expect(rec.explanation.scores.workload.weighted).toBe(0.08);
  });

  it('assigns neutral 0.5000 capacity score when unit capacity is untracked on non-strict org', () => {
    const { recommendations } = scoreRecipientMatches({
      listing: makeListing(),
      safetyDeclaration: makeSafety(),
      candidates: [makeCandidate({ capacity: null, strictCapacity: false })],
      now: NOW,
    });

    expect(recommendations).toHaveLength(1);
    const rec = recommendations[0]!;
    expect(rec.explanation.scores.capacity.raw).toBe(0.5);
    expect(rec.explanation.notes).toContain('unit_capacity_untracked');
  });

  it('blocks all matches when safety declaration is missing or unaccepted (zero AI override)', () => {
    const noDecl = scoreRecipientMatches({
      listing: makeListing(),
      safetyDeclaration: null,
      candidates: [makeCandidate()],
      now: NOW,
    });
    expect(noDecl.recommendations).toHaveLength(0);
    expect(noDecl.disqualified[0]?.reason).toBe('safety_declaration_incomplete');

    const unaccepted = scoreRecipientMatches({
      listing: makeListing(),
      safetyDeclaration: makeSafety({ declarationAccepted: false }),
      candidates: [makeCandidate()],
      now: NOW,
    });
    expect(unaccepted.recommendations).toHaveLength(0);

    const missingAllergens = scoreRecipientMatches({
      listing: makeListing(),
      safetyDeclaration: makeSafety({ allergens: [], allergensNoneConfirmed: false }),
      candidates: [makeCandidate()],
      now: NOW,
    });
    expect(missingAllergens.recommendations).toHaveLength(0);
  });

  it('enforces hard eligibility gates for self-org, expiry buffer, radius, category, storage, and strict capacity', () => {
    const listing = makeListing();

    const nearExpiry = scoreRecipientMatches({
      listing: makeListing({ expiresAt: new Date(NOW.getTime() + 20 * 60_000) }),
      safetyDeclaration: makeSafety(),
      candidates: [makeCandidate()],
      now: NOW,
    });
    expect(nearExpiry.recommendations).toHaveLength(0);
    expect(nearExpiry.disqualified[0]?.reason).toBe('listing_near_or_past_expiry');

    const candidates: RecipientCandidateInput[] = [
      makeCandidate({ id: listing.organisationId }), // self-org
      makeCandidate({ id: 'org-bad-type', type: 'donor' }),
      makeCandidate({ id: 'org-too-far', baseLatitude: 13.5, baseLongitude: 78.0 }),
      makeCandidate({ id: 'org-bad-cat', acceptedCategories: ['bakery'], preferredCategories: [] }),
      makeCandidate({ id: 'org-bad-storage', supportedStorage: ['ambient'] }),
      makeCandidate({
        id: 'org-low-cap',
        strictCapacity: true,
        capacity: { maxQuantity: 20, reservedQuantity: 5 }, // remaining 15 < 20
      }),
    ];

    const res = scoreRecipientMatches({
      listing,
      safetyDeclaration: makeSafety(),
      candidates,
      now: NOW,
    });

    expect(res.recommendations).toHaveLength(0);
    expect(res.disqualified.map((d) => d.reason)).toEqual([
      'self_organisation',
      'org_ineligible_status_or_type',
      'outside_service_radius',
      'category_incompatible',
      'storage_incompatible',
      'insufficient_capacity',
    ]);
  });

  it('breaks equal scores deterministically by preferredPair, shorter distance, then targetId ASC', () => {
    const c1 = makeCandidate({
      id: 'org-b',
      baseLatitude: 12.9784,
      baseLongitude: 77.6408,
      preferredPair: false,
    });
    const c2 = makeCandidate({
      id: 'org-a',
      baseLatitude: 12.9784,
      baseLongitude: 77.6408,
      preferredPair: true,
    });
    const c3 = makeCandidate({
      id: 'org-c',
      baseLatitude: 12.9784,
      baseLongitude: 77.6408,
      preferredPair: false,
    });

    const { recommendations } = scoreRecipientMatches({
      listing: makeListing(),
      safetyDeclaration: makeSafety(),
      candidates: [c3, c1, c2],
      now: NOW,
    });

    expect(recommendations.map((r) => [r.targetId, r.rank])).toEqual([
      ['org-a', 1],
      ['org-b', 2],
      ['org-c', 3],
    ]);
    expect(haversineKm(12.9784, 77.6408, 12.9784, 77.6408)).toBe(0);
  });

  it('filters and scores volunteer candidates by availability, active membership, and task cap', () => {
    const reservedListing = makeListing({
      status: 'reserved',
      pickupStartAt: new Date('2026-12-22T06:00:00.000Z'), // 11:30 IST Tuesday (weekday=2)
      pickupEndAt: new Date('2026-12-22T07:00:00.000Z'), // 12:30 IST
    });

    const eligible: VolunteerCandidateInput = {
      volunteerId: 'vol-1',
      organisationId: '11111111-1111-4111-8111-111111111102',
      membershipActive: true,
      userActive: true,
      maxConcurrentTasks: 3,
      activeOpenTasks: 1,
      orgTimezone: 'Asia/Kolkata',
      availableSlots: [
        {
          weekday: 2,
          startTime: '09:00',
          endTime: '14:00',
          zoneLatitude: 12.9784,
          zoneLongitude: 77.6408,
          zoneRadiusKm: 10,
        },
      ],
    };

    const atCap: VolunteerCandidateInput = {
      ...eligible,
      volunteerId: 'vol-2',
      activeOpenTasks: 3,
    };

    const wrongSlot: VolunteerCandidateInput = {
      ...eligible,
      volunteerId: 'vol-3',
      availableSlots: [
        {
          weekday: 2,
          startTime: '15:00',
          endTime: '18:00',
          zoneLatitude: 12.9784,
          zoneLongitude: 77.6408,
          zoneRadiusKm: 10,
        },
      ],
    };

    const res = scoreVolunteerMatches({
      listing: reservedListing,
      candidates: [eligible, atCap, wrongSlot],
      now: new Date('2026-12-22T05:30:00.000Z'),
    });

    expect(res.recommendations).toHaveLength(1);
    expect(res.recommendations[0]?.targetId).toBe('vol-1');
    expect(res.disqualified).toEqual([
      { targetId: 'vol-2', reason: 'volunteer_at_task_cap' },
      { targetId: 'vol-3', reason: 'outside_availability_window' },
    ]);
  });
});
