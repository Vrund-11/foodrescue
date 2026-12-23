import type { Allergen, FoodUnit, ListingStatus, StorageCondition } from '@foodrescue/contracts';
import type { Logger } from 'pino';
import { withTransaction, type PoolLike } from '../types.js';

export const FORMULA_VERSION = 'v1.0.0' as const;
export const MAX_MATCH_RADIUS_KM = 25;
export const DEFAULT_MIN_PICKUP_BUFFER_MIN = 30;
export const EARTH_RADIUS_KM = 6371;

export const MATCH_WEIGHTS = {
  distance: 0.3,
  expiryUrgency: 0.25,
  capacity: 0.2,
  category: 0.15,
  workload: 0.1,
} as const;

export interface MatchListingInput {
  id: string;
  organisationId: string;
  category: string;
  quantity: number;
  unit: FoodUnit;
  storageCondition: StorageCondition;
  expiresAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  latitude: number;
  longitude: number;
  status: ListingStatus;
}

export interface MatchSafetyDeclarationInput {
  preparedAt: Date;
  expiresAt: Date;
  storageCondition: StorageCondition | null;
  allergens: readonly Allergen[];
  allergensNoneConfirmed: boolean;
  declarationAccepted: boolean;
}

export interface RecipientCandidateInput {
  id: string;
  type: 'donor' | 'ngo' | 'community_kitchen' | 'platform';
  status: 'active' | 'suspended' | 'pending_review';
  serviceRadiusKm: number;
  acceptedCategories: readonly string[];
  preferredCategories: readonly string[];
  supportedStorage: readonly StorageCondition[];
  operatingHoursJson?: Record<string, unknown>;
  timezone?: string;
  baseLatitude: number | null;
  baseLongitude: number | null;
  strictCapacity: boolean;
  maxConcurrentTasks: number;
  activeOpenTasks: number;
  capacity?: {
    maxQuantity: number;
    reservedQuantity: number;
  } | null;
  preferredPair?: boolean;
}

export interface DisqualifiedCandidate {
  targetId: string;
  reason: string;
}

export interface MatchScoreComponent {
  raw: number;
  weight: number;
  weighted: number;
}

export interface MatchExplanation {
  formula_version: string;
  computed_at: string;
  advisory_only: true;
  gates_passed: string[];
  inputs: Record<string, unknown>;
  scores: {
    distance: MatchScoreComponent;
    expiry_urgency: MatchScoreComponent;
    capacity: MatchScoreComponent;
    category: MatchScoreComponent;
    workload: MatchScoreComponent;
  };
  total_score: number;
  tie_breaker: {
    preferred_pair: boolean;
    distance_km: number;
  };
  notes: string[];
}

export interface ScoredRecommendation {
  listingId: string;
  targetType: 'organisation' | 'volunteer';
  targetId: string;
  score: number;
  rank: number;
  advisoryOnly: true;
  formulaVersion: typeof FORMULA_VERSION;
  expiresAt: Date;
  explanation: MatchExplanation;
  preferredPair: boolean;
  distanceKm: number;
}

export interface VolunteerCandidateInput {
  volunteerId: string;
  organisationId: string;
  membershipActive: boolean;
  userActive: boolean;
  maxConcurrentTasks: number;
  activeOpenTasks: number;
  availableSlots: ReadonlyArray<{
    weekday: number;
    startTime: string;
    endTime: string;
    zoneLatitude: number | null;
    zoneLongitude: number | null;
    zoneRadiusKm: number | null;
  }>;
  orgTimezone: string;
  preferredPair?: boolean;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function isSafetyDeclarationComplete(
  decl: MatchSafetyDeclarationInput | null,
  now: Date,
): boolean {
  if (!decl || !decl.declarationAccepted || !decl.storageCondition) {
    return false;
  }
  if (decl.preparedAt.getTime() > now.getTime()) {
    return false;
  }
  if (decl.expiresAt.getTime() <= decl.preparedAt.getTime()) {
    return false;
  }
  return decl.allergens.length > 0 || decl.allergensNoneConfirmed;
}

function parseHhMmToMinutes(timeStr: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(timeStr.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function getLocalWeekdayAndMinutes(date: Date, timeZone: string): { weekday: number; minutes: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const wdStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return {
      weekday: weekdayMap[wdStr] ?? date.getUTCDay(),
      minutes: hour * 60 + minute,
    };
  } catch {
    return {
      weekday: date.getUTCDay(),
      minutes: date.getUTCHours() * 60 + date.getUTCMinutes(),
    };
  }
}

function hasOperatingWindowOverlap(
  listing: MatchListingInput,
  operatingHoursJson: Record<string, unknown> | undefined,
  timezone: string,
  minBufferMin: number,
): boolean {
  if (!operatingHoursJson || Object.keys(operatingHoursJson).length === 0) {
    return listing.pickupEndAt.getTime() - listing.pickupStartAt.getTime() >= minBufferMin * 60_000;
  }

  const localStart = getLocalWeekdayAndMinutes(listing.pickupStartAt, timezone);
  const localEnd = getLocalWeekdayAndMinutes(listing.pickupEndAt, timezone);
  const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
  const dayKey = dayNames[localStart.weekday] ?? String(localStart.weekday);
  const dayEntry =
    (operatingHoursJson[dayKey] as Record<string, unknown> | undefined) ??
    (operatingHoursJson[String(localStart.weekday)] as Record<string, unknown> | undefined);

  if (!dayEntry || typeof dayEntry !== 'object') {
    return true;
  }
  if (dayEntry.closed === true) {
    return false;
  }

  const openStr = typeof dayEntry.open === 'string' ? dayEntry.open : null;
  const closeStr = typeof dayEntry.close === 'string' ? dayEntry.close : null;
  if (!openStr || !closeStr) {
    return true;
  }

  const openMin = parseHhMmToMinutes(openStr);
  const closeMin = parseHhMmToMinutes(closeStr);
  if (openMin === null || closeMin === null) {
    return true;
  }

  const endMin = localEnd.weekday === localStart.weekday ? localEnd.minutes : 24 * 60;
  const overlap = Math.min(endMin, closeMin) - Math.max(localStart.minutes, openMin);
  return overlap >= minBufferMin;
}

export function scoreRecipientMatches(params: {
  listing: MatchListingInput;
  safetyDeclaration: MatchSafetyDeclarationInput | null;
  candidates: readonly RecipientCandidateInput[];
  now?: Date;
  minPickupBufferMin?: number;
  limit?: number;
}): { recommendations: ScoredRecommendation[]; disqualified: DisqualifiedCandidate[] } {
  const now = params.now ?? new Date();
  const minBufferMin = params.minPickupBufferMin ?? DEFAULT_MIN_PICKUP_BUFFER_MIN;
  const limit = params.limit ?? 20;
  const { listing, safetyDeclaration } = params;

  const disqualified: DisqualifiedCandidate[] = [];

  if (listing.status !== 'published') {
    return {
      recommendations: [],
      disqualified: params.candidates.map((c) => ({ targetId: c.id, reason: 'listing_not_published' })),
    };
  }

  const minGateTime = now.getTime() + minBufferMin * 60_000;
  if (listing.expiresAt.getTime() <= minGateTime) {
    return {
      recommendations: [],
      disqualified: params.candidates.map((c) => ({ targetId: c.id, reason: 'listing_near_or_past_expiry' })),
    };
  }

  if (listing.pickupEndAt.getTime() <= minGateTime) {
    return {
      recommendations: [],
      disqualified: params.candidates.map((c) => ({ targetId: c.id, reason: 'pickup_window_insufficient' })),
    };
  }

  if (!isSafetyDeclarationComplete(safetyDeclaration, now)) {
    return {
      recommendations: [],
      disqualified: params.candidates.map((c) => ({ targetId: c.id, reason: 'safety_declaration_incomplete' })),
    };
  }

  const scored: ScoredRecommendation[] = [];

  for (const org of params.candidates) {
    if (org.id === listing.organisationId) {
      disqualified.push({ targetId: org.id, reason: 'self_organisation' });
      continue;
    }

    if (org.status !== 'active' || (org.type !== 'ngo' && org.type !== 'community_kitchen')) {
      disqualified.push({ targetId: org.id, reason: 'org_ineligible_status_or_type' });
      continue;
    }

    if (org.baseLatitude === null || org.baseLongitude === null) {
      disqualified.push({ targetId: org.id, reason: 'missing_org_coordinates' });
      continue;
    }

    const maxRadiusKm = Math.min(org.serviceRadiusKm, MAX_MATCH_RADIUS_KM);
    const distanceKm = haversineKm(
      listing.latitude,
      listing.longitude,
      org.baseLatitude,
      org.baseLongitude,
    );

    if (distanceKm > maxRadiusKm) {
      disqualified.push({ targetId: org.id, reason: 'outside_service_radius' });
      continue;
    }

    const isPreferredCat = org.preferredCategories.includes(listing.category);
    const isAcceptedCat = org.acceptedCategories.includes(listing.category) || isPreferredCat;
    if (!isAcceptedCat) {
      disqualified.push({ targetId: org.id, reason: 'category_incompatible' });
      continue;
    }

    if (!org.supportedStorage.includes(listing.storageCondition)) {
      disqualified.push({ targetId: org.id, reason: 'storage_incompatible' });
      continue;
    }

    const remainingCapacity = org.capacity
      ? Math.max(0, org.capacity.maxQuantity - org.capacity.reservedQuantity)
      : null;

    if (remainingCapacity !== null) {
      if (remainingCapacity <= 0 || (org.strictCapacity && remainingCapacity < listing.quantity)) {
        disqualified.push({ targetId: org.id, reason: 'insufficient_capacity' });
        continue;
      }
    } else if (org.strictCapacity) {
      disqualified.push({ targetId: org.id, reason: 'strict_capacity_unconfigured' });
      continue;
    }

    if (
      !hasOperatingWindowOverlap(
        listing,
        org.operatingHoursJson,
        org.timezone ?? 'Asia/Kolkata',
        minBufferMin,
      )
    ) {
      disqualified.push({ targetId: org.id, reason: 'no_operating_window_overlap' });
      continue;
    }

    const minutesLeft = (listing.expiresAt.getTime() - now.getTime()) / 60_000;
    const estimatedTravelMin = Math.ceil(distanceKm * 3);
    const notes: string[] = [];

    if (minutesLeft - estimatedTravelMin < 15) {
      notes.push('tight_travel_margin');
    }

    const distanceRaw = round4(clamp01(1 - distanceKm / maxRadiusKm));
    const expiryRaw = round4(clamp01(1 - minutesLeft / 360));
    const capacityRaw =
      remainingCapacity !== null
        ? round4(clamp01(remainingCapacity / listing.quantity))
        : 0.5;
    if (remainingCapacity === null) {
      notes.push('unit_capacity_untracked');
    }

    const categoryRaw = isPreferredCat ? 1.0 : 0.6;
    const maxTasks = Math.max(1, org.maxConcurrentTasks);
    const workloadRaw = round4(clamp01(1 - org.activeOpenTasks / maxTasks));

    const distanceWeighted = round4(distanceRaw * MATCH_WEIGHTS.distance);
    const expiryWeighted = round4(expiryRaw * MATCH_WEIGHTS.expiryUrgency);
    const capacityWeighted = round4(capacityRaw * MATCH_WEIGHTS.capacity);
    const categoryWeighted = round4(categoryRaw * MATCH_WEIGHTS.category);
    const workloadWeighted = round4(workloadRaw * MATCH_WEIGHTS.workload);

    const totalScore = round4(
      distanceRaw * MATCH_WEIGHTS.distance +
        expiryRaw * MATCH_WEIGHTS.expiryUrgency +
        capacityRaw * MATCH_WEIGHTS.capacity +
        categoryRaw * MATCH_WEIGHTS.category +
        workloadRaw * MATCH_WEIGHTS.workload,
    );

    const preferredPair = org.preferredPair === true;

    scored.push({
      listingId: listing.id,
      targetType: 'organisation',
      targetId: org.id,
      score: totalScore,
      rank: 1,
      advisoryOnly: true,
      formulaVersion: FORMULA_VERSION,
      expiresAt: listing.expiresAt,
      preferredPair,
      distanceKm: round4(distanceKm),
      explanation: {
        formula_version: FORMULA_VERSION,
        computed_at: now.toISOString(),
        advisory_only: true,
        gates_passed: [
          'listing_published',
          'not_expired',
          'safety_declaration_complete',
          'within_radius',
          'category_compatible',
          'storage_compatible',
          'window_overlap',
          'capacity_available',
        ],
        inputs: {
          distance_km: round4(distanceKm),
          max_radius_km: maxRadiusKm,
          minutes_until_expiry: Math.round(minutesLeft),
          estimated_travel_min: estimatedTravelMin,
          listing_quantity: listing.quantity,
          listing_unit: listing.unit,
          remaining_capacity: remainingCapacity,
          category: listing.category,
          category_tier: isPreferredCat ? 'preferred' : 'accepted',
          active_open_tasks: org.activeOpenTasks,
          max_concurrent_tasks: maxTasks,
        },
        scores: {
          distance: { raw: distanceRaw, weight: MATCH_WEIGHTS.distance, weighted: distanceWeighted },
          expiry_urgency: {
            raw: expiryRaw,
            weight: MATCH_WEIGHTS.expiryUrgency,
            weighted: expiryWeighted,
          },
          capacity: { raw: capacityRaw, weight: MATCH_WEIGHTS.capacity, weighted: capacityWeighted },
          category: { raw: categoryRaw, weight: MATCH_WEIGHTS.category, weighted: categoryWeighted },
          workload: { raw: workloadRaw, weight: MATCH_WEIGHTS.workload, weighted: workloadWeighted },
        },
        total_score: totalScore,
        tie_breaker: {
          preferred_pair: preferredPair,
          distance_km: round4(distanceKm),
        },
        notes,
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.preferredPair !== b.preferredPair) return a.preferredPair ? -1 : 1;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.targetId.localeCompare(b.targetId);
  });

  const top = scored.slice(0, limit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  return { recommendations: top, disqualified };
}

export function scoreVolunteerMatches(params: {
  listing: MatchListingInput;
  candidates: readonly VolunteerCandidateInput[];
  now?: Date;
  limit?: number;
}): { recommendations: ScoredRecommendation[]; disqualified: DisqualifiedCandidate[] } {
  const now = params.now ?? new Date();
  const limit = params.limit ?? 20;
  const { listing } = params;
  const disqualified: DisqualifiedCandidate[] = [];

  if (
    (listing.status !== 'reserved' && listing.status !== 'pickup_failed') ||
    listing.expiresAt.getTime() <= now.getTime()
  ) {
    return {
      recommendations: [],
      disqualified: params.candidates.map((c) => ({
        targetId: c.volunteerId,
        reason: 'listing_not_awaiting_volunteer',
      })),
    };
  }

  const scored: ScoredRecommendation[] = [];

  for (const vol of params.candidates) {
    if (!vol.membershipActive || !vol.userActive) {
      disqualified.push({ targetId: vol.volunteerId, reason: 'inactive_volunteer' });
      continue;
    }

    if (vol.activeOpenTasks >= vol.maxConcurrentTasks) {
      disqualified.push({ targetId: vol.volunteerId, reason: 'volunteer_at_task_cap' });
      continue;
    }

    const pickupLocal = getLocalWeekdayAndMinutes(listing.pickupStartAt, vol.orgTimezone);
    const pickupEndLocal = getLocalWeekdayAndMinutes(listing.pickupEndAt, vol.orgTimezone);
    const matchingSlot = vol.availableSlots.find((slot) => {
      if (slot.weekday !== pickupLocal.weekday) return false;
      const startMin = parseHhMmToMinutes(slot.startTime);
      const endMin = parseHhMmToMinutes(slot.endTime);
      if (startMin === null || endMin === null) return false;
      const reqEnd = pickupEndLocal.weekday === pickupLocal.weekday ? pickupEndLocal.minutes : 24 * 60;
      return startMin <= pickupLocal.minutes && endMin >= reqEnd;
    });

    if (!matchingSlot) {
      disqualified.push({ targetId: vol.volunteerId, reason: 'outside_availability_window' });
      continue;
    }

    let distanceKm = 0;
    let maxRadiusKm = MAX_MATCH_RADIUS_KM;
    if (
      matchingSlot.zoneLatitude !== null &&
      matchingSlot.zoneLongitude !== null &&
      matchingSlot.zoneRadiusKm !== null
    ) {
      distanceKm = haversineKm(
        listing.latitude,
        listing.longitude,
        matchingSlot.zoneLatitude,
        matchingSlot.zoneLongitude,
      );
      maxRadiusKm = matchingSlot.zoneRadiusKm + 5;
      if (distanceKm > maxRadiusKm) {
        disqualified.push({ targetId: vol.volunteerId, reason: 'outside_volunteer_zone' });
        continue;
      }
    }

    const minutesLeft = (listing.expiresAt.getTime() - now.getTime()) / 60_000;
    const distanceRaw = round4(clamp01(1 - distanceKm / Math.max(1, maxRadiusKm)));
    const expiryRaw = round4(clamp01(1 - minutesLeft / 360));
    const capacityRaw = 0.5;
    const categoryRaw = 1.0;
    const workloadRaw = round4(clamp01(1 - vol.activeOpenTasks / Math.max(1, vol.maxConcurrentTasks)));

    const totalScore = round4(
      distanceRaw * MATCH_WEIGHTS.distance +
        expiryRaw * MATCH_WEIGHTS.expiryUrgency +
        capacityRaw * MATCH_WEIGHTS.capacity +
        categoryRaw * MATCH_WEIGHTS.category +
        workloadRaw * MATCH_WEIGHTS.workload,
    );

    const preferredPair = vol.preferredPair === true;

    scored.push({
      listingId: listing.id,
      targetType: 'volunteer',
      targetId: vol.volunteerId,
      score: totalScore,
      rank: 1,
      advisoryOnly: true,
      formulaVersion: FORMULA_VERSION,
      expiresAt: listing.expiresAt,
      preferredPair,
      distanceKm: round4(distanceKm),
      explanation: {
        formula_version: FORMULA_VERSION,
        computed_at: now.toISOString(),
        advisory_only: true,
        gates_passed: [
          'active_volunteer_membership',
          'availability_covers_pickup',
          'under_max_concurrent_tasks',
          'within_zone_radius',
        ],
        inputs: {
          distance_km: round4(distanceKm),
          max_radius_km: maxRadiusKm,
          minutes_until_expiry: Math.round(minutesLeft),
          active_open_tasks: vol.activeOpenTasks,
          max_concurrent_tasks: vol.maxConcurrentTasks,
        },
        scores: {
          distance: {
            raw: distanceRaw,
            weight: MATCH_WEIGHTS.distance,
            weighted: round4(distanceRaw * MATCH_WEIGHTS.distance),
          },
          expiry_urgency: {
            raw: expiryRaw,
            weight: MATCH_WEIGHTS.expiryUrgency,
            weighted: round4(expiryRaw * MATCH_WEIGHTS.expiryUrgency),
          },
          capacity: {
            raw: capacityRaw,
            weight: MATCH_WEIGHTS.capacity,
            weighted: round4(capacityRaw * MATCH_WEIGHTS.capacity),
          },
          category: {
            raw: categoryRaw,
            weight: MATCH_WEIGHTS.category,
            weighted: round4(categoryRaw * MATCH_WEIGHTS.category),
          },
          workload: {
            raw: workloadRaw,
            weight: MATCH_WEIGHTS.workload,
            weighted: round4(workloadRaw * MATCH_WEIGHTS.workload),
          },
        },
        total_score: totalScore,
        tie_breaker: {
          preferred_pair: preferredPair,
          distance_km: round4(distanceKm),
        },
        notes: ['volunteer_capacity_neutral'],
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.preferredPair !== b.preferredPair) return a.preferredPair ? -1 : 1;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.targetId.localeCompare(b.targetId);
  });

  const top = scored.slice(0, limit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  return { recommendations: top, disqualified };
}

interface DbListingDeclRow {
  id: string;
  organisation_id: string;
  category: string;
  quantity: string;
  unit: FoodUnit;
  storage_condition: StorageCondition;
  expires_at: Date;
  pickup_start_at: Date;
  pickup_end_at: Date;
  latitude: number;
  longitude: number;
  status: ListingStatus;
  decl_prepared_at: Date | null;
  decl_expires_at: Date | null;
  decl_storage_condition: StorageCondition | null;
  decl_allergens_json: Allergen[] | null;
  decl_allergens_none_confirmed: boolean | null;
  decl_accepted: boolean | null;
}

interface DbOrgRow {
  id: string;
  type: 'donor' | 'ngo' | 'community_kitchen' | 'platform';
  status: 'active' | 'suspended' | 'pending_review';
  service_radius_km: string;
  accepted_categories: string[];
  preferred_categories: string[];
  supported_storage: StorageCondition[];
  operating_hours_json: Record<string, unknown>;
  timezone: string;
  base_latitude: number | null;
  base_longitude: number | null;
  strict_capacity: boolean;
  max_concurrent_tasks: number;
  active_open_tasks: string;
  max_quantity: string | null;
  reserved_quantity: string | null;
}

interface DbVolunteerRow {
  volunteer_id: string;
  organisation_id: string;
  user_status: 'active' | 'suspended';
  membership_status: 'active' | 'invited' | 'suspended';
  max_concurrent_tasks: number;
  active_open_tasks: string;
  timezone: string;
  weekday: number;
  start_time: string;
  end_time: string;
  center_latitude: number | null;
  center_longitude: number | null;
  radius_km: string | null;
}

export interface MatchingJobData {
  listingId: string;
  targetType?: 'organisation' | 'volunteer';
  recipientOrganisationId?: string;
}

export async function runMatchingJob(
  pool: PoolLike,
  data: MatchingJobData,
  options: { now?: Date; minPickupBufferMin?: number; logger?: Logger } = {},
): Promise<{ upserted: number; disqualified: number }> {
  const now = options.now ?? new Date();
  const targetType = data.targetType ?? 'organisation';

  const listingRes = await pool.query<DbListingDeclRow>(
    `SELECT fl.id, fl.organisation_id, fl.category, fl.quantity, fl.unit,
            fl.storage_condition, fl.expires_at, fl.pickup_start_at, fl.pickup_end_at,
            fl.latitude, fl.longitude, fl.status,
            fsd.prepared_at AS decl_prepared_at,
            fsd.expires_at AS decl_expires_at,
            fsd.storage_condition AS decl_storage_condition,
            fsd.allergens_json AS decl_allergens_json,
            fsd.allergens_none_confirmed AS decl_allergens_none_confirmed,
            fsd.declaration_accepted AS decl_accepted
     FROM food_listings fl
     LEFT JOIN food_safety_declarations fsd ON fsd.listing_id = fl.id
     WHERE fl.id = $1 AND fl.deleted_at IS NULL`,
    [data.listingId],
  );

  const row = listingRes.rows[0];
  if (!row) {
    return { upserted: 0, disqualified: 0 };
  }

  const listing: MatchListingInput = {
    id: row.id,
    organisationId: row.organisation_id,
    category: row.category,
    quantity: Number(row.quantity),
    unit: row.unit,
    storageCondition: row.storage_condition,
    expiresAt: new Date(row.expires_at),
    pickupStartAt: new Date(row.pickup_start_at),
    pickupEndAt: new Date(row.pickup_end_at),
    latitude: row.latitude,
    longitude: row.longitude,
    status: row.status,
  };

  let scoredResult: { recommendations: ScoredRecommendation[]; disqualified: DisqualifiedCandidate[] };

  if (targetType === 'volunteer') {
    const recipientOrgId = data.recipientOrganisationId;
    if (!recipientOrgId) {
      return { upserted: 0, disqualified: 0 };
    }

    const volRes = await pool.query<DbVolunteerRow>(
      `SELECT m.user_id AS volunteer_id,
              m.organisation_id,
              u.status AS user_status,
              m.status AS membership_status,
              u.max_concurrent_tasks,
              o.timezone,
              a.weekday,
              a.start_time::text AS start_time,
              a.end_time::text AS end_time,
              z.center_latitude,
              z.center_longitude,
              z.radius_km,
              (
                SELECT COUNT(*)::text
                FROM pickup_tasks pt
                WHERE pt.volunteer_id = m.user_id
                  AND pt.status IN ('assigned', 'accepted', 'arrived', 'collected')
              ) AS active_open_tasks
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       JOIN organisations o ON o.id = m.organisation_id
       JOIN availability a ON a.volunteer_id = m.user_id AND a.organisation_id = m.organisation_id
       LEFT JOIN zones z ON z.id = a.zone_id AND z.deleted_at IS NULL AND z.is_active = true
       WHERE m.organisation_id = $1
         AND m.role = 'volunteer'
         AND m.deleted_at IS NULL
         AND u.deleted_at IS NULL
         AND a.deleted_at IS NULL
         AND a.is_active = true`,
      [recipientOrgId],
    );

    const byVol = new Map<string, VolunteerCandidateInput>();
    for (const v of volRes.rows) {
      const existing = byVol.get(v.volunteer_id);
      const slot = {
        weekday: v.weekday,
        startTime: v.start_time,
        endTime: v.end_time,
        zoneLatitude: v.center_latitude,
        zoneLongitude: v.center_longitude,
        zoneRadiusKm: v.radius_km !== null ? Number(v.radius_km) : null,
      };
      if (existing) {
        existing.availableSlots = [...existing.availableSlots, slot];
      } else {
        byVol.set(v.volunteer_id, {
          volunteerId: v.volunteer_id,
          organisationId: v.organisation_id,
          membershipActive: v.membership_status === 'active',
          userActive: v.user_status === 'active',
          maxConcurrentTasks: v.max_concurrent_tasks,
          activeOpenTasks: Number(v.active_open_tasks),
          availableSlots: [slot],
          orgTimezone: v.timezone,
        });
      }
    }

    scoredResult = scoreVolunteerMatches({
      listing,
      candidates: [...byVol.values()],
      now,
    });
  } else {
    const safetyDeclaration: MatchSafetyDeclarationInput | null =
      row.decl_accepted !== null && row.decl_prepared_at && row.decl_expires_at
        ? {
            preparedAt: new Date(row.decl_prepared_at),
            expiresAt: new Date(row.decl_expires_at),
            storageCondition: row.decl_storage_condition,
            allergens: row.decl_allergens_json ?? [],
            allergensNoneConfirmed: Boolean(row.decl_allergens_none_confirmed),
            declarationAccepted: Boolean(row.decl_accepted),
          }
        : null;

    const orgRes = await pool.query<DbOrgRow>(
      `SELECT o.id, o.type, o.status, o.service_radius_km,
              o.accepted_categories, o.preferred_categories, o.supported_storage,
              o.operating_hours_json, o.timezone, o.base_latitude, o.base_longitude,
              o.strict_capacity, o.max_concurrent_tasks,
              (
                SELECT COUNT(*)::text
                FROM pickup_tasks pt
                WHERE pt.recipient_organisation_id = o.id
                  AND pt.status IN ('assigned', 'accepted', 'arrived', 'collected')
              ) AS active_open_tasks,
              rc.max_quantity,
              rc.reserved_quantity
       FROM organisations o
       LEFT JOIN LATERAL (
         SELECT max_quantity, reserved_quantity
         FROM recipient_capacities rc
         WHERE rc.organisation_id = o.id
           AND rc.unit = $1
           AND (rc.storage_condition IS NULL OR rc.storage_condition = $2)
         ORDER BY rc.storage_condition NULLS LAST
         LIMIT 1
       ) rc ON true
       WHERE o.deleted_at IS NULL
         AND o.type IN ('ngo', 'community_kitchen')
         AND o.status = 'active'`,
      [listing.unit, listing.storageCondition],
    );

    const candidates: RecipientCandidateInput[] = orgRes.rows.map((o) => ({
      id: o.id,
      type: o.type,
      status: o.status,
      serviceRadiusKm: Number(o.service_radius_km),
      acceptedCategories: o.accepted_categories,
      preferredCategories: o.preferred_categories,
      supportedStorage: o.supported_storage,
      operatingHoursJson: o.operating_hours_json,
      timezone: o.timezone,
      baseLatitude: o.base_latitude,
      baseLongitude: o.base_longitude,
      strictCapacity: o.strict_capacity,
      maxConcurrentTasks: o.max_concurrent_tasks,
      activeOpenTasks: Number(o.active_open_tasks),
      capacity:
        o.max_quantity !== null && o.reserved_quantity !== null
          ? {
              maxQuantity: Number(o.max_quantity),
              reservedQuantity: Number(o.reserved_quantity),
            }
          : null,
    }));

    scoredResult = scoreRecipientMatches({
      listing,
      safetyDeclaration,
      candidates,
      now,
      minPickupBufferMin: options.minPickupBufferMin,
    });
  }

  await withTransaction(pool, async (client) => {
    const keepIds = scoredResult.recommendations.map((r) => r.targetId);
    if (keepIds.length === 0) {
      await client.query(
        `DELETE FROM match_recommendations
         WHERE listing_id = $1 AND target_type = $2 AND formula_version = $3`,
        [listing.id, targetType, FORMULA_VERSION],
      );
    } else {
      await client.query(
        `DELETE FROM match_recommendations
         WHERE listing_id = $1
           AND target_type = $2
           AND formula_version = $3
           AND NOT (target_id = ANY($4::uuid[]))`,
        [listing.id, targetType, FORMULA_VERSION, keepIds],
      );
    }

    for (const rec of scoredResult.recommendations) {
      await client.query(
        `INSERT INTO match_recommendations (
           listing_id, target_type, target_id, score, formula_version,
           explanation_json, rank, advisory_only, computed_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, true, $8, $9)
         ON CONFLICT (listing_id, target_type, target_id, formula_version)
         DO UPDATE SET
           score = EXCLUDED.score,
           explanation_json = EXCLUDED.explanation_json,
           rank = EXCLUDED.rank,
           computed_at = EXCLUDED.computed_at,
           expires_at = EXCLUDED.expires_at`,
        [
          rec.listingId,
          rec.targetType,
          rec.targetId,
          rec.score.toFixed(4),
          rec.formulaVersion,
          JSON.stringify(rec.explanation),
          rec.rank,
          now,
          rec.expiresAt,
        ],
      );
    }
  });

  options.logger?.debug(
    {
      listingId: listing.id,
      targetType,
      upserted: scoredResult.recommendations.length,
      disqualified: scoredResult.disqualified.length,
    },
    'Matching calculation complete',
  );

  return {
    upserted: scoredResult.recommendations.length,
    disqualified: scoredResult.disqualified.length,
  };
}
