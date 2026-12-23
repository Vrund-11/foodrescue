import type { ListingStatus, PickupStatus } from './enums.js';

export const LISTING_TRANSITIONS: Record<ListingStatus, readonly ListingStatus[]> = {
  draft: ['published'],
  published: ['reserved', 'expired'],
  reserved: ['pickup_assigned', 'reservation_cancelled', 'expired'],
  pickup_assigned: ['reservation_cancelled', 'collected', 'pickup_failed'],
  collected: ['delivered', 'delivery_failed'],
  delivered: ['closed', 'delivery_failed'],
  closed: [],
  expired: [],
  reservation_cancelled: ['published', 'expired'],
  pickup_failed: ['pickup_assigned', 'reservation_cancelled', 'expired'],
  delivery_failed: [],
};

export const TERMINAL_LISTING_STATUSES: readonly ListingStatus[] = [
  'closed',
  'expired',
  'delivery_failed',
] as const;

export function canTransitionListing(from: ListingStatus, to: ListingStatus): boolean {
  return LISTING_TRANSITIONS[from].includes(to);
}

export function assertListingTransition(from: ListingStatus, to: ListingStatus): void {
  if (!canTransitionListing(from, to)) {
    throw new Error(`Invalid listing state transition: ${from} -> ${to}`);
  }
}

export function resolveReservationCancelOutcome(params: {
  expiresAt: Date;
  pickupEndAt: Date;
  now?: Date;
}): 'published' | 'expired' {
  const now = params.now ?? new Date();
  return params.expiresAt.getTime() > now.getTime() && params.pickupEndAt.getTime() > now.getTime()
    ? 'published'
    : 'expired';
}

export const PICKUP_TASK_TRANSITIONS: Record<PickupStatus, readonly PickupStatus[]> = {
  assigned: ['accepted', 'rejected', 'reassigned', 'cancelled', 'failed'],
  accepted: ['arrived', 'reassigned', 'cancelled', 'failed'],
  rejected: [],
  arrived: ['collected', 'failed'],
  collected: ['delivered', 'failed'],
  delivered: [],
  failed: [],
  reassigned: [],
  cancelled: [],
};

export const OPEN_PICKUP_STATUSES: readonly PickupStatus[] = [
  'assigned',
  'accepted',
  'arrived',
  'collected',
] as const;

export const TERMINAL_PICKUP_STATUSES: readonly PickupStatus[] = [
  'rejected',
  'delivered',
  'failed',
  'reassigned',
  'cancelled',
] as const;

export function canTransitionPickupTask(from: PickupStatus, to: PickupStatus): boolean {
  return PICKUP_TASK_TRANSITIONS[from].includes(to);
}

export function assertPickupTaskTransition(from: PickupStatus, to: PickupStatus): void {
  if (!canTransitionPickupTask(from, to)) {
    throw new Error(`Invalid pickup task state transition: ${from} -> ${to}`);
  }
}
