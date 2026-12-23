import type {
  Allergen,
  FoodUnit,
  ListingStatus,
  OrgStatus,
  OrgType,
  StorageCondition,
} from '@foodrescue/contracts';
import {
  MATCH_FORMULA_VERSION,
  MAX_MATCH_RADIUS_KM,
  computeWeightedMatchScores,
  getZonedWeekdayAndMinutes,
  haversineKm,
  parseHhMmToMinutes,
  sortByMatchTieBreaker,
  validateSafetyDeclaration,
} from '@foodrescue/contracts';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../db/client.js';
import {
  availability,
  foodListings,
  foodSafetyDeclarations,
  matchRecommendations,
  memberships,
  organisations,
  pickupTasks,
  recipientCapacities,
  users,
  zones,
} from '../db/schema/index.js';

export { MATCH_FORMULA_VERSION, MAX_MATCH_RADIUS_KM };

export interface ListingForMatch {
  id: string;
  organisationId: string;
  status: ListingStatus;
  category: string;
  quantity: number;
  unit: FoodUnit;
  storageCondition: StorageCondition;
  preparedAt: Date;
  expiresAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  latitude: number;
  longitude: number;
  allergens: Allergen[];
  allergensNoneConfirmed: boolean;
  allergenOtherText: string | null;
  handlingNotes: string | null;
  declarationAccepted: boolean;
  hasDeclaration: boolean;
}

export interface OrganisationCandidateInput {
  id: string;
  type: OrgType;
  status: OrgStatus;
  serviceRadiusKm: number;
  acceptedCategories: string[];
  preferredCategories: string[];
  supportedStorage: StorageCondition[];
  operatingHoursJson: Record<string, unknown>;
  timezone: string;
  baseLatitude: number | null;
  baseLongitude: number | null;
  strictCapacity: boolean;
  maxConcurrentTasks: number;
  activeOpenTasks: number;
  trackedRemainingCapacity: number | null;
  preferredPair?: boolean;
}

export interface VolunteerCandidateInput {
  id: string;
  organisationId: string;
  activeOpenTasks: number;
  maxConcurrentTasks: number;
  zoneLatitude: number | null;
  zoneLongitude: number | null;
  zoneRadiusKm: number | null;
  availabilitySlots: Array<{
    weekday: number;
    startTime: string;
    endTime: string;
    zoneId: string | null;
  }>;
  timezone: string;
  preferredPair?: boolean;
}

export interface MatchExplanation {
  formula_version: string;
  computed_at: string;
  advisory_only: true;
  gates_passed: string[];
  inputs: Record<string, unknown>;
  scores: {
    distance: { raw: number; weight: number; weighted: number };
    expiry_urgency: { raw: number; weight: number; weighted: number };
    capacity: { raw: number; weight: number; weighted: number };
    category: { raw: number; weight: number; weighted: number };
    workload: { raw: number; weight: number; weighted: number };
  };
  total_score: number;
  tie_breaker: { preferred_pair: boolean; distance_km: number };
  notes: string[];
}

export interface ScoredCandidate {
  targetType: 'organisation' | 'volunteer';
  targetId: string;
  score: number;
  distanceKm: number;
  preferredPair: boolean;
  explanation: MatchExplanation;
}

export type GateCheckResult =
  | { eligible: true; gatesPassed: string[]; distanceKm: number; maxRadiusKm: number }
  | { eligible: false; disqualifiedReason: string };

function parseTimeToMinutes(hhmm: string): number {
  return parseHhMmToMinutes(hhmm) ?? 0;
}

function checkOrgOperatingWindowOverlap(
  listing: ListingForMatch,
  org: OrganisationCandidateInput,
  minBufferMin: number,
): boolean {
  const hours = org.operatingHoursJson;
  if (!hours || Object.keys(hours).length === 0) {
    return true;
  }
  const startLocal = getZonedWeekdayAndMinutes(listing.pickupStartAt, org.timezone);
  const endLocal = getZonedWeekdayAndMinutes(listing.pickupEndAt, org.timezone);
  const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
  const key = dayNames[startLocal.weekday] ?? String(startLocal.weekday);
  const entry = (hours[key] ?? hours[String(startLocal.weekday)]) as
    | { open?: string; close?: string; closed?: boolean }
    | undefined;
  if (!entry) return true;
  if (entry.closed) return false;
  if (!entry.open || !entry.close) return true;
  const openMin = parseTimeToMinutes(entry.open);
  const closeMin = parseTimeToMinutes(entry.close);
  const winEndMin =
    endLocal.weekday === startLocal.weekday ? endLocal.minutes : 24 * 60;
  const overlap = Math.min(winEndMin, closeMin) - Math.max(startLocal.minutes, openMin);
  return overlap >= minBufferMin;
}

export function checkOrganisationGates(
  listing: ListingForMatch,
  org: OrganisationCandidateInput,
  options: { now?: Date; minPickupBufferMin?: number } = {},
): GateCheckResult {
  const now = options.now ?? new Date();
  const minPickupBufferMin = options.minPickupBufferMin ?? 30;
  const minExpiryMs = now.getTime() + minPickupBufferMin * 60_000;

  if (listing.status !== 'published') {
    return { eligible: false, disqualifiedReason: 'listing_not_published' };
  }
  if (listing.organisationId === org.id) {
    return { eligible: false, disqualifiedReason: 'self_organisation' };
  }
  if (listing.expiresAt.getTime() <= minExpiryMs) {
    return { eligible: false, disqualifiedReason: 'expires_too_soon' };
  }
  if (listing.pickupEndAt.getTime() <= minExpiryMs) {
    return { eligible: false, disqualifiedReason: 'pickup_window_closing' };
  }
  if (!listing.hasDeclaration) {
    return { eligible: false, disqualifiedReason: 'missing_safety_declaration' };
  }

  const safetyCheck = validateSafetyDeclaration(
    {
      preparedAt: listing.preparedAt,
      expiresAt: listing.expiresAt,
      pickupStartAt: listing.pickupStartAt,
      pickupEndAt: listing.pickupEndAt,
      storageCondition: listing.storageCondition,
      allergens: listing.allergens,
      allergensNoneConfirmed: listing.allergensNoneConfirmed,
      allergenOtherText: listing.allergenOtherText,
      handlingNotes: listing.handlingNotes,
      declarationAccepted: listing.declarationAccepted,
    },
    { now, minPublishBufferMin: 0 },
  );
  if (!safetyCheck.ok) {
    return { eligible: false, disqualifiedReason: `safety_gate:${safetyCheck.code}` };
  }

  if (org.status !== 'active' || (org.type !== 'ngo' && org.type !== 'community_kitchen')) {
    return { eligible: false, disqualifiedReason: 'organisation_ineligible' };
  }
  if (org.baseLatitude === null || org.baseLongitude === null) {
    return { eligible: false, disqualifiedReason: 'missing_organisation_coordinates' };
  }

  const maxRadiusKm = Math.min(org.serviceRadiusKm, MAX_MATCH_RADIUS_KM);
  const distanceKm = haversineKm(
    listing.latitude,
    listing.longitude,
    org.baseLatitude,
    org.baseLongitude,
  );
  if (distanceKm > maxRadiusKm) {
    return { eligible: false, disqualifiedReason: 'outside_service_radius' };
  }

  const accepted = new Set([...org.acceptedCategories, ...org.preferredCategories]);
  if (!accepted.has(listing.category)) {
    return { eligible: false, disqualifiedReason: 'category_incompatible' };
  }

  if (!org.supportedStorage.includes(listing.storageCondition)) {
    return { eligible: false, disqualifiedReason: 'storage_incompatible' };
  }

  if (org.trackedRemainingCapacity !== null) {
    if (org.trackedRemainingCapacity <= 0) {
      return { eligible: false, disqualifiedReason: 'capacity_exhausted' };
    }
    if (org.strictCapacity && org.trackedRemainingCapacity < listing.quantity) {
      return { eligible: false, disqualifiedReason: 'insufficient_strict_capacity' };
    }
  }

  if (!checkOrgOperatingWindowOverlap(listing, org, minPickupBufferMin)) {
    return { eligible: false, disqualifiedReason: 'no_window_overlap' };
  }

  return {
    eligible: true,
    gatesPassed: [
      'listing_published',
      'not_expired',
      'safety_declaration_complete',
      'within_radius',
      'category_compatible',
      'storage_compatible',
      'window_overlap',
      'capacity_available',
    ],
    distanceKm,
    maxRadiusKm,
  };
}

export function scoreOrganisationCandidate(
  listing: ListingForMatch,
  org: OrganisationCandidateInput,
  options: { now?: Date; minPickupBufferMin?: number } = {},
): ScoredCandidate | null {
  const now = options.now ?? new Date();
  const gate = checkOrganisationGates(listing, org, options);
  if (!gate.eligible) return null;

  const notes: string[] = [];
  const distanceRaw = 1 - gate.distanceKm / gate.maxRadiusKm;

  const minutesUntilExpiry = Math.max(
    0,
    (listing.expiresAt.getTime() - now.getTime()) / 60_000,
  );
  const expiryRaw = 1 - minutesUntilExpiry / 360;
  const estimatedTravelMin = Math.ceil(gate.distanceKm * 3);
  if (minutesUntilExpiry - estimatedTravelMin < 15) {
    notes.push('tight_travel_buffer_advisory');
  }

  let capacityRaw: number;
  if (org.trackedRemainingCapacity !== null) {
    capacityRaw = org.trackedRemainingCapacity / listing.quantity;
  } else {
    capacityRaw = 0.5;
    notes.push('unit_capacity_untracked');
  }

  const isPreferred = org.preferredCategories.includes(listing.category);
  const categoryRaw = isPreferred ? 1.0 : 0.6;
  const workloadRaw = 1 - org.activeOpenTasks / Math.max(1, org.maxConcurrentTasks);

  const { scores, totalScore } = computeWeightedMatchScores({
    distance: distanceRaw,
    expiryUrgency: expiryRaw,
    capacity: capacityRaw,
    category: categoryRaw,
    workload: workloadRaw,
  });

  const distanceRounded = Math.round(gate.distanceKm * 100) / 100;

  return {
    targetType: 'organisation',
    targetId: org.id,
    score: totalScore,
    distanceKm: distanceRounded,
    preferredPair: Boolean(org.preferredPair),
    explanation: {
      formula_version: MATCH_FORMULA_VERSION,
      computed_at: now.toISOString(),
      advisory_only: true,
      gates_passed: gate.gatesPassed,
      inputs: {
        distance_km: distanceRounded,
        max_radius_km: gate.maxRadiusKm,
        minutes_until_expiry: Math.round(minutesUntilExpiry),
        estimated_travel_min: estimatedTravelMin,
        listing_quantity: listing.quantity,
        listing_unit: listing.unit,
        remaining_capacity: org.trackedRemainingCapacity,
        category: listing.category,
        category_tier: isPreferred ? 'preferred' : 'accepted',
        active_open_tasks: org.activeOpenTasks,
        max_concurrent_tasks: org.maxConcurrentTasks,
      },
      scores,
      total_score: totalScore,
      tie_breaker: {
        preferred_pair: Boolean(org.preferredPair),
        distance_km: distanceRounded,
      },
      notes,
    },
  };
}

export function checkVolunteerGates(
  listing: ListingForMatch,
  volunteer: VolunteerCandidateInput,
  options: { now?: Date } = {},
): GateCheckResult {
  const now = options.now ?? new Date();
  if (listing.status !== 'reserved' && listing.status !== 'pickup_failed') {
    return { eligible: false, disqualifiedReason: 'listing_not_awaiting_volunteer' };
  }
  if (listing.expiresAt.getTime() <= now.getTime()) {
    return { eligible: false, disqualifiedReason: 'listing_expired' };
  }
  if (volunteer.activeOpenTasks >= volunteer.maxConcurrentTasks) {
    return { eligible: false, disqualifiedReason: 'volunteer_at_task_capacity' };
  }

  const startLocal = getZonedWeekdayAndMinutes(listing.pickupStartAt, volunteer.timezone);
  const endLocal = getZonedWeekdayAndMinutes(listing.pickupEndAt, volunteer.timezone);
  const winEndMin = endLocal.weekday === startLocal.weekday ? endLocal.minutes : 24 * 60;

  const hasMatchingSlot = volunteer.availabilitySlots.some((slot) => {
    if (slot.weekday !== startLocal.weekday) return false;
    const slotStart = parseTimeToMinutes(slot.startTime);
    const slotEnd = parseTimeToMinutes(slot.endTime);
    const effectiveEnd = slotEnd === 23 * 60 + 59 ? 24 * 60 : slotEnd;
    return slotStart <= startLocal.minutes && effectiveEnd >= winEndMin;
  });

  if (!hasMatchingSlot) {
    return { eligible: false, disqualifiedReason: 'volunteer_unavailable_for_window' };
  }

  let distanceKm = 0;
  let maxRadiusKm = MAX_MATCH_RADIUS_KM;
  if (
    volunteer.zoneLatitude !== null &&
    volunteer.zoneLongitude !== null &&
    volunteer.zoneRadiusKm !== null
  ) {
    maxRadiusKm = volunteer.zoneRadiusKm + 5;
    distanceKm = haversineKm(
      listing.latitude,
      listing.longitude,
      volunteer.zoneLatitude,
      volunteer.zoneLongitude,
    );
    if (distanceKm > maxRadiusKm) {
      return { eligible: false, disqualifiedReason: 'outside_volunteer_zone' };
    }
  }

  return {
    eligible: true,
    gatesPassed: [
      'listing_reserved',
      'not_expired',
      'volunteer_active_member',
      'availability_slot_match',
      'under_task_capacity',
      'within_zone_radius',
    ],
    distanceKm,
    maxRadiusKm,
  };
}

export function scoreVolunteerCandidate(
  listing: ListingForMatch,
  volunteer: VolunteerCandidateInput,
  options: { now?: Date } = {},
): ScoredCandidate | null {
  const now = options.now ?? new Date();
  const gate = checkVolunteerGates(listing, volunteer, options);
  if (!gate.eligible) return null;

  const distanceRaw = 1 - gate.distanceKm / Math.max(1, gate.maxRadiusKm);
  const minutesUntilExpiry = Math.max(
    0,
    (listing.expiresAt.getTime() - now.getTime()) / 60_000,
  );
  const expiryRaw = 1 - minutesUntilExpiry / 360;
  const workloadRaw = 1 - volunteer.activeOpenTasks / Math.max(1, volunteer.maxConcurrentTasks);

  const { scores, totalScore } = computeWeightedMatchScores({
    distance: distanceRaw,
    expiryUrgency: expiryRaw,
    capacity: 1.0,
    category: 1.0,
    workload: workloadRaw,
  });
  const distanceRounded = Math.round(gate.distanceKm * 100) / 100;

  return {
    targetType: 'volunteer',
    targetId: volunteer.id,
    score: totalScore,
    distanceKm: distanceRounded,
    preferredPair: Boolean(volunteer.preferredPair),
    explanation: {
      formula_version: MATCH_FORMULA_VERSION,
      computed_at: now.toISOString(),
      advisory_only: true,
      gates_passed: gate.gatesPassed,
      inputs: {
        distance_km: distanceRounded,
        max_radius_km: gate.maxRadiusKm,
        minutes_until_expiry: Math.round(minutesUntilExpiry),
        active_open_tasks: volunteer.activeOpenTasks,
        max_concurrent_tasks: volunteer.maxConcurrentTasks,
      },
      scores,
      total_score: totalScore,
      tie_breaker: {
        preferred_pair: Boolean(volunteer.preferredPair),
        distance_km: distanceRounded,
      },
      notes: [],
    },
  };
}

export function sortScoredCandidates(candidates: ScoredCandidate[]): ScoredCandidate[] {
  return sortByMatchTieBreaker(candidates);
}

export async function computeAndStoreMatchesForListing(params: {
  db: DbClient;
  listingId: string;
  minPickupBufferMin?: number;
  targetOrgIdForVolunteers?: string;
}): Promise<
  Array<{
    id: string;
    listingId: string;
    targetType: 'organisation' | 'volunteer';
    targetId: string;
    score: number;
    formulaVersion: string;
    rank: number;
    advisoryOnly: true;
    explanation: MatchExplanation;
    computedAt: string;
  }>
> {
  const { db, listingId, minPickupBufferMin = 30, targetOrgIdForVolunteers } = params;
  const now = new Date();

  const [row] = await db
    .select({
      listing: foodListings,
      decl: foodSafetyDeclarations,
    })
    .from(foodListings)
    .leftJoin(foodSafetyDeclarations, eq(foodSafetyDeclarations.listingId, foodListings.id))
    .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
    .limit(1);

  if (!row) return [];

  const listing: ListingForMatch = {
    id: row.listing.id,
    organisationId: row.listing.organisationId,
    status: row.listing.status,
    category: row.listing.category,
    quantity: Number(row.listing.quantity),
    unit: row.listing.unit,
    storageCondition: row.listing.storageCondition,
    preparedAt: row.listing.preparedAt,
    expiresAt: row.listing.expiresAt,
    pickupStartAt: row.listing.pickupStartAt,
    pickupEndAt: row.listing.pickupEndAt,
    latitude: row.listing.latitude,
    longitude: row.listing.longitude,
    allergens: row.listing.allergensJson,
    allergensNoneConfirmed: row.listing.allergensNoneConfirmed,
    allergenOtherText: row.decl?.allergenOtherText ?? null,
    handlingNotes: row.decl?.handlingNotes ?? null,
    declarationAccepted: row.decl?.declarationAccepted ?? false,
    hasDeclaration: Boolean(row.decl),
  };

  let ranked: ScoredCandidate[] = [];
  let targetType: 'organisation' | 'volunteer' = 'organisation';

  if (listing.status === 'published') {
    const candidateOrgs = await db
      .select()
      .from(organisations)
      .where(
        and(
          eq(organisations.status, 'active'),
          inArray(organisations.type, ['ngo', 'community_kitchen']),
          isNull(organisations.deletedAt),
        ),
      );

    const capacities = await db
      .select()
      .from(recipientCapacities)
      .where(eq(recipientCapacities.unit, listing.unit));

    const openTasksRows = await db
      .select({
        orgId: pickupTasks.recipientOrganisationId,
        count: sql<number>`count(*)::int`,
      })
      .from(pickupTasks)
      .where(inArray(pickupTasks.status, ['assigned', 'accepted', 'arrived', 'collected']))
      .groupBy(pickupTasks.recipientOrganisationId);

    const openTaskMap = new Map(openTasksRows.map((r) => [r.orgId, r.count]));
    const capMap = new Map<string, number>();
    for (const c of capacities) {
      if (c.storageCondition && c.storageCondition !== listing.storageCondition) continue;
      const rem = Math.max(0, Number(c.maxQuantity) - Number(c.reservedQuantity));
      const prev = capMap.get(c.organisationId);
      capMap.set(c.organisationId, prev === undefined ? rem : Math.max(prev, rem));
    }

    const scored: ScoredCandidate[] = [];
    for (const org of candidateOrgs) {
      const result = scoreOrganisationCandidate(
        listing,
        {
          id: org.id,
          type: org.type,
          status: org.status,
          serviceRadiusKm: Number(org.serviceRadiusKm),
          acceptedCategories: org.acceptedCategories,
          preferredCategories: org.preferredCategories,
          supportedStorage: org.supportedStorage,
          operatingHoursJson: org.operatingHoursJson,
          timezone: org.timezone,
          baseLatitude: org.baseLatitude,
          baseLongitude: org.baseLongitude,
          strictCapacity: org.strictCapacity,
          maxConcurrentTasks: org.maxConcurrentTasks,
          activeOpenTasks: openTaskMap.get(org.id) ?? 0,
          trackedRemainingCapacity: capMap.get(org.id) ?? null,
        },
        { now, minPickupBufferMin },
      );
      if (result) scored.push(result);
    }
    ranked = sortScoredCandidates(scored);
  } else if (
    (listing.status === 'reserved' || listing.status === 'pickup_failed') &&
    targetOrgIdForVolunteers
  ) {
    targetType = 'volunteer';
    const [orgRow] = await db
      .select({ timezone: organisations.timezone })
      .from(organisations)
      .where(eq(organisations.id, targetOrgIdForVolunteers))
      .limit(1);

    const volMembers = await db
      .select({
        userId: users.id,
        maxConcurrentTasks: users.maxConcurrentTasks,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(
        and(
          eq(memberships.organisationId, targetOrgIdForVolunteers),
          eq(memberships.role, 'volunteer'),
          eq(memberships.status, 'active'),
          isNull(memberships.deletedAt),
          eq(users.status, 'active'),
          isNull(users.deletedAt),
        ),
      );

    if (volMembers.length > 0) {
      const volIds = volMembers.map((v) => v.userId);
      const availRows = await db
        .select({
          avail: availability,
          zone: zones,
        })
        .from(availability)
        .leftJoin(zones, eq(availability.zoneId, zones.id))
        .where(
          and(
            eq(availability.organisationId, targetOrgIdForVolunteers),
            inArray(availability.volunteerId, volIds),
            eq(availability.isActive, true),
            isNull(availability.deletedAt),
          ),
        );

      const volTasks = await db
        .select({
          volunteerId: pickupTasks.volunteerId,
          count: sql<number>`count(*)::int`,
        })
        .from(pickupTasks)
        .where(
          and(
            inArray(pickupTasks.volunteerId, volIds),
            inArray(pickupTasks.status, ['assigned', 'accepted', 'arrived', 'collected']),
          ),
        )
        .groupBy(pickupTasks.volunteerId);
      const volTaskMap = new Map(volTasks.map((r) => [r.volunteerId, r.count]));

      const scored: ScoredCandidate[] = [];
      for (const vm of volMembers) {
        const slots = availRows.filter((a) => a.avail.volunteerId === vm.userId);
        const primaryZone = slots.find((s) => s.zone !== null)?.zone ?? null;
        const result = scoreVolunteerCandidate(
          listing,
          {
            id: vm.userId,
            organisationId: targetOrgIdForVolunteers,
            activeOpenTasks: volTaskMap.get(vm.userId) ?? 0,
            maxConcurrentTasks: vm.maxConcurrentTasks,
            zoneLatitude: primaryZone?.centerLatitude ?? null,
            zoneLongitude: primaryZone?.centerLongitude ?? null,
            zoneRadiusKm: primaryZone ? Number(primaryZone.radiusKm) : null,
            availabilitySlots: slots.map((s) => ({
              weekday: s.avail.weekday,
              startTime: s.avail.startTime,
              endTime: s.avail.endTime,
              zoneId: s.avail.zoneId,
            })),
            timezone: orgRow?.timezone ?? 'Asia/Kolkata',
          },
          { now },
        );
        if (result) scored.push(result);
      }
      ranked = sortScoredCandidates(scored);
    }
  }

  // Replace stored recommendations for this listing + targetType + formulaVersion
  await db
    .delete(matchRecommendations)
    .where(
      and(
        eq(matchRecommendations.listingId, listingId),
        eq(matchRecommendations.targetType, targetType),
        eq(matchRecommendations.formulaVersion, MATCH_FORMULA_VERSION),
      ),
    );

  if (ranked.length === 0) return [];

  const inserted = await db
    .insert(matchRecommendations)
    .values(
      ranked.map((item, idx) => ({
        listingId,
        targetType: item.targetType,
        targetId: item.targetId,
        score: item.score.toFixed(4),
        formulaVersion: MATCH_FORMULA_VERSION,
        explanationJson: item.explanation as unknown as Record<string, unknown>,
        rank: idx + 1,
        advisoryOnly: true,
        computedAt: now,
        expiresAt: listing.expiresAt,
      })),
    )
    .returning();

  const hydrated = await hydrateTargetLabels(
    db,
    inserted
      .sort((a, b) => a.rank - b.rank)
      .map((r) => ({
        id: r.id,
        listingId: r.listingId,
        targetType: r.targetType,
        targetId: r.targetId,
        score: Number(r.score),
        formulaVersion: r.formulaVersion,
        rank: r.rank,
        advisoryOnly: true as const,
        explanation: r.explanationJson as unknown as MatchExplanation,
        computedAt: r.computedAt.toISOString(),
      })),
  );
  return hydrated;
}

async function hydrateTargetLabels<
  T extends { targetType: 'organisation' | 'volunteer'; targetId: string; targetLabel?: string },
>(db: DbClient, items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const orgIds = [...new Set(items.filter((i) => i.targetType === 'organisation').map((i) => i.targetId))];
  const volIds = [...new Set(items.filter((i) => i.targetType === 'volunteer').map((i) => i.targetId))];

  const [orgRows, volRows] = await Promise.all([
    orgIds.length > 0
      ? db
          .select({
            id: organisations.id,
            name: organisations.name,
            publicDisplayName: organisations.publicDisplayName,
          })
          .from(organisations)
          .where(inArray(organisations.id, orgIds))
      : Promise.resolve([]),
    volIds.length > 0
      ? db
          .select({ id: users.id, fullName: users.fullName })
          .from(users)
          .where(inArray(users.id, volIds))
      : Promise.resolve([]),
  ]);

  const orgMap = new Map(orgRows.map((o) => [o.id, o.publicDisplayName ?? o.name]));
  const volMap = new Map(volRows.map((v) => [v.id, v.fullName]));

  return items.map((item) => ({
    ...item,
    targetLabel:
      item.targetType === 'organisation'
        ? (orgMap.get(item.targetId) ?? 'Partner Organisation')
        : (volMap.get(item.targetId) ?? 'Volunteer'),
  }));
}

export async function getStoredMatchesForListing(
  db: DbClient,
  listingId: string,
  targetType?: 'organisation' | 'volunteer',
) {
  const rows = await db
    .select()
    .from(matchRecommendations)
    .where(
      targetType
        ? and(
            eq(matchRecommendations.listingId, listingId),
            eq(matchRecommendations.targetType, targetType),
          )
        : eq(matchRecommendations.listingId, listingId),
    )
    .orderBy(desc(matchRecommendations.score));

  return hydrateTargetLabels(
    db,
    rows.map((r) => ({
      id: r.id,
      listingId: r.listingId,
      targetType: r.targetType,
      targetId: r.targetId,
      score: Number(r.score),
      formulaVersion: r.formulaVersion,
      rank: r.rank,
      advisoryOnly: true as const,
      explanation: r.explanationJson as unknown as MatchExplanation,
      computedAt: r.computedAt.toISOString(),
    })),
  );
}

export async function diagnoseZeroMatchesForListing(params: {
  db: DbClient;
  listingId: string;
  targetType: 'organisation' | 'volunteer';
  viewerOrgId?: string;
  minPickupBufferMin?: number;
}): Promise<string | null> {
  const { db, listingId, targetType, viewerOrgId, minPickupBufferMin = 30 } = params;
  const now = new Date();

  const [row] = await db
    .select({
      listing: foodListings,
      decl: foodSafetyDeclarations,
    })
    .from(foodListings)
    .leftJoin(foodSafetyDeclarations, eq(foodSafetyDeclarations.listingId, foodListings.id))
    .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
    .limit(1);

  if (!row) return null;

  const listing: ListingForMatch = {
    id: row.listing.id,
    organisationId: row.listing.organisationId,
    status: row.listing.status,
    category: row.listing.category,
    quantity: Number(row.listing.quantity),
    unit: row.listing.unit,
    storageCondition: row.listing.storageCondition,
    preparedAt: row.listing.preparedAt,
    expiresAt: row.listing.expiresAt,
    pickupStartAt: row.listing.pickupStartAt,
    pickupEndAt: row.listing.pickupEndAt,
    latitude: row.listing.latitude,
    longitude: row.listing.longitude,
    allergens: row.listing.allergensJson,
    allergensNoneConfirmed: row.listing.allergensNoneConfirmed,
    allergenOtherText: row.decl?.allergenOtherText ?? null,
    handlingNotes: row.decl?.handlingNotes ?? null,
    declarationAccepted: row.decl?.declarationAccepted ?? false,
    hasDeclaration: Boolean(row.decl),
  };

  if (targetType === 'organisation') {
    const orgs = await db
      .select()
      .from(organisations)
      .where(
        and(
          viewerOrgId
            ? eq(organisations.id, viewerOrgId)
            : inArray(organisations.type, ['ngo', 'community_kitchen']),
          eq(organisations.status, 'active'),
          isNull(organisations.deletedAt),
        ),
      );
    if (orgs.length === 0) {
      return 'No active NGO or community kitchen organisations registered yet.';
    }
    const reasons: string[] = [];
    for (const org of orgs) {
      const gate = checkOrganisationGates(
        listing,
        {
          id: org.id,
          type: org.type,
          status: org.status,
          serviceRadiusKm: Number(org.serviceRadiusKm),
          acceptedCategories: org.acceptedCategories,
          preferredCategories: org.preferredCategories,
          supportedStorage: org.supportedStorage,
          operatingHoursJson: org.operatingHoursJson,
          timezone: org.timezone,
          baseLatitude: org.baseLatitude,
          baseLongitude: org.baseLongitude,
          strictCapacity: org.strictCapacity,
          maxConcurrentTasks: org.maxConcurrentTasks,
          activeOpenTasks: 0,
          trackedRemainingCapacity: null,
        },
        { now, minPickupBufferMin },
      );
      if (!gate.eligible) reasons.push(gate.disqualifiedReason);
    }
    if (reasons.includes('missing_organisation_coordinates')) {
      return viewerOrgId
        ? 'Your organisation has no base coordinates set. Add your location in Org & Zones.'
        : 'Candidate organisations have not configured base coordinates in Org & Zones.';
    }
    if (reasons.length > 0) {
      return `No eligible organisation match (${[...new Set(reasons)].slice(0, 3).join(', ')}).`;
    }
    return null;
  }

  if (!viewerOrgId) return null;
  const volMembers = await db
    .select({
      userId: users.id,
      maxConcurrentTasks: users.maxConcurrentTasks,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .where(
      and(
        eq(memberships.organisationId, viewerOrgId),
        eq(memberships.role, 'volunteer'),
        eq(memberships.status, 'active'),
        isNull(memberships.deletedAt),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
      ),
    );
  if (volMembers.length === 0) {
    return 'No active volunteers in your organisation yet. Invite a volunteer in Org & Zones.';
  }
  const availCount = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(availability)
    .where(
      and(
        eq(availability.organisationId, viewerOrgId),
        inArray(availability.volunteerId, volMembers.map((v) => v.userId)),
        eq(availability.isActive, true),
        isNull(availability.deletedAt),
      ),
    );
  if ((availCount[0]?.count ?? 0) === 0) {
    return 'Active volunteers have not configured weekly availability windows yet.';
  }
  return 'No volunteer availability window or service zone covers this pickup window.';
}
