import type { StorageCondition } from './enums.js';

export const MATCH_FORMULA_VERSION = 'v1.0.0' as const;
export const MAX_MATCH_RADIUS_KM = 25;
export const EARTH_RADIUS_KM = 6371;

export const MATCH_WEIGHTS = {
  distance: 0.3,
  expiryUrgency: 0.25,
  capacity: 0.2,
  category: 0.15,
  workload: 0.1,
} as const;

export function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1, Math.max(0, val));
}

export function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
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

export function parseHhMmToMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(hhmm.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function getZonedWeekdayAndMinutes(
  date: Date,
  timeZone: string,
): { weekday: number; minutes: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
    const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '0';
    const dayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const hour = Number(hourStr) % 24;
    const minute = Number(minuteStr);
    return { weekday: dayMap[weekdayStr] ?? date.getUTCDay(), minutes: hour * 60 + minute };
  } catch {
    return {
      weekday: date.getUTCDay(),
      minutes: date.getUTCHours() * 60 + date.getUTCMinutes(),
    };
  }
}

export interface ScoreComponent {
  raw: number;
  weight: number;
  weighted: number;
}

export interface WeightedMatchScores {
  scores: {
    distance: ScoreComponent;
    expiry_urgency: ScoreComponent;
    capacity: ScoreComponent;
    category: ScoreComponent;
    workload: ScoreComponent;
  };
  totalScore: number;
}

export function computeWeightedMatchScores(raws: {
  distance: number;
  expiryUrgency: number;
  capacity: number;
  category: number;
  workload: number;
}): WeightedMatchScores {
  const distanceRaw = round4(clamp01(raws.distance));
  const expiryRaw = round4(clamp01(raws.expiryUrgency));
  const capacityRaw = round4(clamp01(raws.capacity));
  const categoryRaw = round4(clamp01(raws.category));
  const workloadRaw = round4(clamp01(raws.workload));

  const distanceWeighted = round4(distanceRaw * MATCH_WEIGHTS.distance);
  const expiryWeighted = round4(expiryRaw * MATCH_WEIGHTS.expiryUrgency);
  const capacityWeighted = round4(capacityRaw * MATCH_WEIGHTS.capacity);
  const categoryWeighted = round4(categoryRaw * MATCH_WEIGHTS.category);
  const workloadWeighted = round4(workloadRaw * MATCH_WEIGHTS.workload);

  const totalScore = round4(
    clamp01(
      distanceWeighted +
        expiryWeighted +
        capacityWeighted +
        categoryWeighted +
        workloadWeighted,
    ),
  );

  return {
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
    totalScore,
  };
}

export function sortByMatchTieBreaker<
  T extends { score: number; preferredPair: boolean; distanceKm: number; targetId: string },
>(candidates: readonly T[]): T[] {
  return [...candidates].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.preferredPair !== b.preferredPair) return a.preferredPair ? -1 : 1;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.targetId.localeCompare(b.targetId);
  });
}

export interface CapacityRowLike {
  zoneId: string | null;
  storageCondition: StorageCondition | null;
}

/**
 * Deterministic recipient capacity row matcher used on both reserve and release
 * so capacity increments/decrements always target the exact same `(org, unit, storage_condition, zone_id)` row.
 */
export function pickMatchingCapacityRow<T extends CapacityRowLike>(
  rows: readonly T[],
  listing: { storageCondition: StorageCondition; zoneId: string | null },
): T | undefined {
  if (rows.length === 0) return undefined;
  return (
    (listing.zoneId
      ? rows.find(
          (c) => c.storageCondition === listing.storageCondition && c.zoneId === listing.zoneId,
        )
      : undefined) ??
    rows.find((c) => c.storageCondition === listing.storageCondition && c.zoneId === null) ??
    (listing.zoneId
      ? rows.find((c) => c.storageCondition === null && c.zoneId === listing.zoneId)
      : undefined) ??
    rows.find((c) => c.storageCondition === null && c.zoneId === null) ??
    rows.find((c) => c.storageCondition === listing.storageCondition) ??
    rows[0]
  );
}
