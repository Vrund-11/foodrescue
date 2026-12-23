import { z } from 'zod';

export const FOOD_SAFETY_DISCLAIMER =
  'Coordination platform only; does not assure food safety.' as const;
export const DECLARATION_TEXT_VERSION = '2026-12-v1' as const;

export const ROLE_ENUM = [
  'donor',
  'ngo_coordinator',
  'volunteer',
  'community_kitchen',
  'org_admin',
] as const;
export type OrgRole = (typeof ROLE_ENUM)[number];
export const roleSchema = z.enum(ROLE_ENUM);

export const PLATFORM_ROLE_ENUM = ['platform_admin'] as const;
export type PlatformRole = (typeof PLATFORM_ROLE_ENUM)[number];
export const platformRoleSchema = z.enum(PLATFORM_ROLE_ENUM);

export const MEMBERSHIP_ROLE_ENUM = [...ROLE_ENUM, ...PLATFORM_ROLE_ENUM] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLE_ENUM)[number];
export const membershipRoleSchema = z.enum(MEMBERSHIP_ROLE_ENUM);

export const ORG_TYPE_ENUM = ['donor', 'ngo', 'community_kitchen', 'platform'] as const;
export type OrgType = (typeof ORG_TYPE_ENUM)[number];
export const orgTypeSchema = z.enum(ORG_TYPE_ENUM);

export const ORG_STATUS_ENUM = ['active', 'suspended', 'pending_review'] as const;
export type OrgStatus = (typeof ORG_STATUS_ENUM)[number];
export const orgStatusSchema = z.enum(ORG_STATUS_ENUM);

export const USER_STATUS_ENUM = ['active', 'suspended'] as const;
export type UserStatus = (typeof USER_STATUS_ENUM)[number];
export const userStatusSchema = z.enum(USER_STATUS_ENUM);

export const MEMBERSHIP_STATUS_ENUM = ['active', 'invited', 'suspended'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUS_ENUM)[number];
export const membershipStatusSchema = z.enum(MEMBERSHIP_STATUS_ENUM);

export const LISTING_STATUS_ENUM = [
  'draft',
  'published',
  'reserved',
  'pickup_assigned',
  'collected',
  'delivered',
  'closed',
  'expired',
  'reservation_cancelled',
  'pickup_failed',
  'delivery_failed',
] as const;
export type ListingStatus = (typeof LISTING_STATUS_ENUM)[number];
export const listingStatusSchema = z.enum(LISTING_STATUS_ENUM);

export const RESERVATION_STATUS_ENUM = ['active', 'cancelled', 'fulfilled', 'expired'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUS_ENUM)[number];
export const reservationStatusSchema = z.enum(RESERVATION_STATUS_ENUM);

export const PICKUP_STATUS_ENUM = [
  'assigned',
  'accepted',
  'rejected',
  'arrived',
  'collected',
  'delivered',
  'failed',
  'reassigned',
  'cancelled',
] as const;
export type PickupStatus = (typeof PICKUP_STATUS_ENUM)[number];
export const pickupStatusSchema = z.enum(PICKUP_STATUS_ENUM);

export const PROOF_TYPE_ENUM = [
  'listing_photo',
  'pickup_photo',
  'delivery_photo',
  'safety_doc',
  'temp_log',
] as const;
export type ProofType = (typeof PROOF_TYPE_ENUM)[number];
export const proofTypeSchema = z.enum(PROOF_TYPE_ENUM);

export const MATCH_TARGET_TYPE_ENUM = ['organisation', 'volunteer'] as const;
export type MatchTargetType = (typeof MATCH_TARGET_TYPE_ENUM)[number];
export const matchTargetTypeSchema = z.enum(MATCH_TARGET_TYPE_ENUM);

export const OUTBOX_STATUS_ENUM = ['pending', 'processing', 'dispatched', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUS_ENUM)[number];
export const outboxStatusSchema = z.enum(OUTBOX_STATUS_ENUM);

export const OUTBOX_EVENT_TYPES = {
  LISTING_PUBLISHED: 'listing.published',
  LISTING_UPDATED: 'listing.updated',
  LISTING_REOPENED: 'listing.reopened',
  LISTING_CLOSED: 'listing.closed',
  LISTING_EXPIRED: 'listing.expired',
  LISTING_EXPIRING_SOON: 'listing.expiring_soon',
  LISTING_PICKUP_FAILED: 'listing.pickup_failed',
  RESERVATION_CREATED: 'reservation.created',
  RESERVATION_CANCELLED: 'reservation.cancelled',
  RESERVATION_EXPIRED: 'reservation.expired',
  PICKUP_TASK_ASSIGNED: 'pickup_task.assigned',
  PICKUP_TASK_REASSIGNED: 'pickup_task.reassigned',
  PICKUP_TASK_ACCEPTED: 'pickup_task.accepted',
  PICKUP_TASK_COLLECTED: 'pickup_task.collected',
  PICKUP_TASK_DELIVERED: 'pickup_task.delivered',
  PICKUP_TASK_FAILED: 'pickup_task.failed',
  PICKUP_REMINDER: 'pickup.reminder',
  PICKUP_MISSED: 'pickup.missed',
  PICKUP_ESCALATED: 'pickup.escalated',
  ORGANISATION_MEMBER_INVITED: 'organisation.member_invited',
} as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[keyof typeof OUTBOX_EVENT_TYPES];

export const ALLERGEN_ENUM = [
  'gluten',
  'dairy',
  'eggs',
  'nuts',
  'peanuts',
  'soy',
  'fish',
  'shellfish',
  'sesame',
  'mustard',
  'celery',
  'sulphites',
  'other',
] as const;
export type Allergen = (typeof ALLERGEN_ENUM)[number];
export const allergenSchema = z.enum(ALLERGEN_ENUM);

export const UNIT_ENUM = ['kg', 'litres', 'trays', 'packets', 'boxes', 'pieces'] as const;
export type FoodUnit = (typeof UNIT_ENUM)[number];
export const unitSchema = z.enum(UNIT_ENUM);

export const STORAGE_CONDITION_ENUM = [
  'hot_held',
  'chilled',
  'frozen',
  'ambient',
  'dry_packaged',
] as const;
export type StorageCondition = (typeof STORAGE_CONDITION_ENUM)[number];
export const storageConditionSchema = z.enum(STORAGE_CONDITION_ENUM);

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  LISTING_NOT_FOUND: 'LISTING_NOT_FOUND',
  LISTING_ALREADY_RESERVED: 'LISTING_ALREADY_RESERVED',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  TASK_REASSIGNED: 'TASK_REASSIGNED',
  INSUFFICIENT_CAPACITY: 'INSUFFICIENT_CAPACITY',
  IDEMPOTENCY_IN_FLIGHT: 'IDEMPOTENCY_IN_FLIGHT',
  DUPLICATE_PROOF: 'DUPLICATE_PROOF',
  LISTING_EXPIRED: 'LISTING_EXPIRED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  MISSING_ALLERGEN_DECLARATION: 'MISSING_ALLERGEN_DECLARATION',
  DECLARATION_NOT_ACCEPTED: 'DECLARATION_NOT_ACCEPTED',
  INVALID_EXPIRY_TIME: 'INVALID_EXPIRY_TIME',
  INVALID_PREPARED_TIME: 'INVALID_PREPARED_TIME',
  MISSING_STORAGE_CONDITION: 'MISSING_STORAGE_CONDITION',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  CANNOT_RESERVE_OWN_LISTING: 'CANNOT_RESERVE_OWN_LISTING',
  SAFETY_DECLARATION_INCOMPLETE: 'SAFETY_DECLARATION_INCOMPLETE',
  RATE_LIMITED: 'RATE_LIMITED',
  STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  CSRF_ORIGIN_MISMATCH: 'CSRF_ORIGIN_MISMATCH',
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  INVITATION_NOT_FOUND: 'INVITATION_NOT_FOUND',
  INVITATION_ALREADY_ACCEPTED: 'INVITATION_ALREADY_ACCEPTED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
export const errorCodeSchema = z.enum(
  Object.values(ERROR_CODES) as [ErrorCode, ...ErrorCode[]],
);
