import { z } from 'zod';
import {
  allergenSchema,
  errorCodeSchema,
  listingStatusSchema,
  matchTargetTypeSchema,
  membershipRoleSchema,
  membershipStatusSchema,
  orgStatusSchema,
  orgTypeSchema,
  pickupStatusSchema,
  proofTypeSchema,
  roleSchema,
  storageConditionSchema,
  unitSchema,
  userStatusSchema,
} from './enums.js';

export const uuidSchema = z.string().uuid();
export const isoDateTimeSchema = z.string().datetime({ offset: true });

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

export const cursorPaginationQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type CursorPaginationQuery = z.infer<typeof cursorPaginationQuerySchema>;

export function createPaginatedResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    data: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  });
}

// --- Auth & Memberships ---

export const registerSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(10).max(128),
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(6).max(32).optional(),
    organisationName: z.string().trim().min(2).max(160),
    organisationType: z.enum(['donor', 'ngo', 'community_kitchen']),
    role: roleSchema.optional(),
    timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata'),
    addressLine: z.string().trim().max(300).optional(),
    baseLatitude: z.number().min(-90).max(90).optional(),
    baseLongitude: z.number().min(-180).max(180).optional(),
    acceptedCategories: z.array(z.string().trim().min(1)).optional(),
    supportedStorage: z.array(storageConditionSchema).min(1).optional(),
  })
  .strict();
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
    organisationId: uuidSchema.optional(),
  })
  .strict();
export type LoginInput = z.infer<typeof loginSchema>;

export const switchOrgSchema = z
  .object({
    organisationId: uuidSchema,
    membershipId: uuidSchema.optional(),
    role: membershipRoleSchema.optional(),
  })
  .strict();
export type SwitchOrgInput = z.infer<typeof switchOrgSchema>;

export const acceptInvitationSchema = z
  .object({
    membershipId: uuidSchema,
    inviteToken: z.string().min(32).max(256),
    password: z.string().min(10).max(128).optional(),
    fullName: z.string().trim().min(2).max(120).optional(),
  })
  .strict();
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

export const membershipDtoSchema = z.object({
  id: uuidSchema,
  organisationId: uuidSchema,
  organisationName: z.string(),
  organisationType: orgTypeSchema,
  organisationStatus: orgStatusSchema,
  role: membershipRoleSchema,
  status: membershipStatusSchema,
});
export type MembershipDto = z.infer<typeof membershipDtoSchema>;

export const authUserSchema = z.object({
  id: uuidSchema,
  email: z.string().email(),
  fullName: z.string(),
  phone: z.string().nullable(),
  status: userStatusSchema,
});
export type AuthUserDto = z.infer<typeof authUserSchema>;

export const authResponseSchema = z.object({
  user: authUserSchema,
  activeOrganisationId: uuidSchema,
  activeRole: membershipRoleSchema,
  memberships: z.array(membershipDtoSchema),
});
export type AuthResponseDto = z.infer<typeof authResponseSchema>;

// --- Organisations, Zones, Capacities ---

export const createOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    type: z.enum(['donor', 'ngo', 'community_kitchen']),
    serviceRadiusKm: z.number().gt(0).max(50).default(10),
    acceptedCategories: z.array(z.string().trim().min(1)).default([]),
    preferredCategories: z.array(z.string().trim().min(1)).default([]),
    supportedStorage: z.array(storageConditionSchema).min(1).default(['ambient', 'dry_packaged']),
    timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata'),
    baseLatitude: z.number().min(-90).max(90).optional(),
    baseLongitude: z.number().min(-180).max(180).optional(),
    addressLine: z.string().trim().max(300).optional(),
  })
  .strict();

export const updateOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    serviceRadiusKm: z.number().gt(0).max(50).optional(),
    acceptedCategories: z.array(z.string().trim().min(1)).optional(),
    preferredCategories: z.array(z.string().trim().min(1)).optional(),
    supportedStorage: z.array(storageConditionSchema).min(1).optional(),
    operatingHoursJson: z.record(z.unknown()).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    publicDisplayName: z.string().trim().max(160).nullable().optional(),
    contactPhone: z.string().trim().max(32).nullable().optional(),
    contactEmail: z.string().trim().email().nullable().optional(),
    baseLatitude: z.number().min(-90).max(90).nullable().optional(),
    baseLongitude: z.number().min(-180).max(180).nullable().optional(),
    addressLine: z.string().trim().max(300).nullable().optional(),
    strictCapacity: z.boolean().optional(),
    maxConcurrentTasks: z.number().int().positive().max(100).optional(),
  })
  .strict();

export const organisationDtoSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  type: orgTypeSchema,
  status: orgStatusSchema,
  serviceRadiusKm: z.number(),
  acceptedCategories: z.array(z.string()),
  preferredCategories: z.array(z.string()),
  supportedStorage: z.array(storageConditionSchema),
  operatingHoursJson: z.record(z.unknown()),
  timezone: z.string(),
  publicDisplayName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  contactEmail: z.string().nullable(),
  baseLatitude: z.number().nullable(),
  baseLongitude: z.number().nullable(),
  addressLine: z.string().nullable(),
  strictCapacity: z.boolean(),
  maxConcurrentTasks: z.number().int(),
  createdAt: isoDateTimeSchema,
});
export type OrganisationDto = z.infer<typeof organisationDtoSchema>;

export const inviteMemberSchema = z
  .object({
    email: z.string().trim().email().max(254),
    fullName: z.string().trim().min(2).max(120),
    role: roleSchema,
  })
  .strict();

export const updateMembershipSchema = z
  .object({
    role: roleSchema.optional(),
    status: membershipStatusSchema.optional(),
  })
  .strict();

export const createZoneSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    centerLatitude: z.number().min(-90).max(90),
    centerLongitude: z.number().min(-180).max(180),
    radiusKm: z.number().gt(0).max(50),
    isActive: z.boolean().default(true),
  })
  .strict();

export const updateZoneSchema = createZoneSchema.partial().strict();

export const zoneDtoSchema = z.object({
  id: uuidSchema,
  organisationId: uuidSchema,
  name: z.string(),
  centerLatitude: z.number(),
  centerLongitude: z.number(),
  radiusKm: z.number(),
  isActive: z.boolean(),
  createdAt: isoDateTimeSchema,
});

export const upsertCapacitySchema = z
  .object({
    zoneId: uuidSchema.nullable().default(null),
    unit: unitSchema,
    maxQuantity: z.number().min(0),
    storageCondition: storageConditionSchema.nullable().default(null),
  })
  .strict();

export const capacityDtoSchema = z.object({
  id: uuidSchema,
  organisationId: uuidSchema,
  zoneId: uuidSchema.nullable(),
  unit: unitSchema,
  maxQuantity: z.number(),
  reservedQuantity: z.number(),
  storageCondition: storageConditionSchema.nullable(),
  updatedAt: isoDateTimeSchema,
});

// --- Listings & Safety Declarations ---

export const safetyDeclarationInputSchema = z
  .object({
    preparedAt: isoDateTimeSchema,
    expiresAt: isoDateTimeSchema,
    storageCondition: storageConditionSchema,
    allergens: z.array(allergenSchema),
    allergensNoneConfirmed: z.boolean(),
    allergenOtherText: z.string().trim().max(200).nullable().optional(),
    handlingNotes: z.string().trim().max(500).nullable().optional(),
    declarationAccepted: z.boolean(),
  })
  .strict();

export const createListingSchema = z
  .object({
    zoneId: uuidSchema.nullable().optional(),
    title: z.string().trim().min(3).max(140),
    category: z.string().trim().min(2).max(64),
    quantity: z.number().positive(),
    unit: unitSchema,
    estimatedMeals: z.number().int().positive().nullable().default(null),
    storageCondition: storageConditionSchema,
    preparedAt: isoDateTimeSchema,
    expiresAt: isoDateTimeSchema,
    pickupStartAt: isoDateTimeSchema,
    pickupEndAt: isoDateTimeSchema,
    allergens: z.array(allergenSchema).default([]),
    allergensNoneConfirmed: z.boolean().default(false),
    allergenOtherText: z.string().trim().max(200).nullable().optional(),
    handlingNotes: z.string().trim().max(500).nullable().optional(),
    declarationAccepted: z.boolean().default(false),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    coarseAreaLabel: z.string().trim().max(120).nullable().optional(),
    exactAddress: z.string().trim().min(3).max(300),
    pickupInstructions: z.string().trim().max(500).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export const updateListingSchema = createListingSchema
  .partial()
  .extend({
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const publishListingSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    declarationAccepted: z.literal(true),
  })
  .strict();

export const listingQuerySchema = cursorPaginationQuerySchema.extend({
  status: listingStatusSchema.optional(),
  near_lat: z.coerce.number().min(-90).max(90).optional(),
  near_lng: z.coerce.number().min(-180).max(180).optional(),
  radius_km: z.coerce.number().gt(0).max(50).optional(),
  category: z.string().trim().optional(),
  storage_condition: storageConditionSchema.optional(),
  exclude_allergens: z.string().optional(),
  expires_before: isoDateTimeSchema.optional(),
  mine: z.coerce.boolean().optional(),
  claimedByMe: z.coerce.boolean().optional(),
});

export const redactedListingDtoSchema = z.object({
  id: uuidSchema,
  organisationId: uuidSchema,
  donorDisplayName: z.string(),
  title: z.string(),
  category: z.string(),
  quantity: z.number(),
  unit: unitSchema,
  estimatedMeals: z.number().int().nullable(),
  storageCondition: storageConditionSchema,
  preparedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  pickupStartAt: isoDateTimeSchema,
  pickupEndAt: isoDateTimeSchema,
  allergens: z.array(allergenSchema),
  allergensNoneConfirmed: z.boolean(),
  latitude: z.number(),
  longitude: z.number(),
  coarseAreaLabel: z.string().nullable(),
  photoObjectKey: z.string().nullable().optional(),
  status: listingStatusSchema,
  version: z.number().int(),
  publishedAt: isoDateTimeSchema.nullable(),
  safetyDisclaimer: z.string(),
});
export type RedactedListingDto = z.infer<typeof redactedListingDtoSchema>;

export const listingDtoSchema = redactedListingDtoSchema.extend({
  exactAddress: z.string(),
  pickupInstructions: z.string().nullable(),
  notes: z.string().nullable(),
  donorContact: z
    .object({
      organisationName: z.string(),
      phone: z.string().nullable(),
      email: z.string().nullable(),
    })
    .optional(),
});
export type ListingDto = z.infer<typeof listingDtoSchema>;

// --- Reservations ---

export const reserveListingSchema = z
  .object({
    notes: z.string().trim().max(300).optional(),
  })
  .strict();

export const cancelReservationSchema = z
  .object({
    reason: z.string().trim().min(2).max(300),
  })
  .strict();

export const reservationDtoSchema = z.object({
  id: uuidSchema,
  listingId: uuidSchema,
  recipientOrganisationId: uuidSchema,
  reservedBy: uuidSchema,
  status: z.enum(['active', 'cancelled', 'fulfilled', 'expired']),
  reservedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  cancelledAt: isoDateTimeSchema.nullable(),
  cancellationReason: z.string().nullable(),
});

// --- Pickup Tasks & Proofs ---

export const assignPickupTaskSchema = z
  .object({
    volunteerId: uuidSchema,
    acceptDeadlineMinutes: z.number().int().min(5).max(120).default(15),
  })
  .strict();

export const acceptPickupTaskSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const failPickupTaskSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const pickupTaskDtoSchema = z.object({
  id: uuidSchema,
  listingId: uuidSchema,
  reservationId: uuidSchema,
  recipientOrganisationId: uuidSchema,
  volunteerId: uuidSchema,
  status: pickupStatusSchema,
  version: z.number().int(),
  pickupWindowStart: isoDateTimeSchema,
  pickupWindowEnd: isoDateTimeSchema,
  acceptDeadlineAt: isoDateTimeSchema,
  assignedAt: isoDateTimeSchema,
  failureReason: z.string().nullable(),
});

export const createProofPresignSchema = z
  .object({
    type: proofTypeSchema,
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
    byteSize: z.number().int().min(1).max(5_242_880),
    checksumSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const confirmProofSchema = z
  .object({
    checksumSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();

export const proofDtoSchema = z.object({
  id: uuidSchema,
  pickupTaskId: uuidSchema,
  listingId: uuidSchema,
  type: proofTypeSchema,
  objectKey: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int(),
  checksumSha256: z.string(),
  confirmedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});

// --- Availability ---

export const availabilitySlotSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
    endTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
    zoneId: uuidSchema.nullable().default(null),
    isActive: z.boolean().default(true),
  })
  .strict();

export const replaceAvailabilitySchema = z
  .object({
    volunteerId: uuidSchema.optional(),
    slots: z.array(availabilitySlotSchema).max(42),
  })
  .strict();

export const availabilityDtoSchema = availabilitySlotSchema.extend({
  id: uuidSchema,
  organisationId: uuidSchema,
  volunteerId: uuidSchema,
});

// --- Matching ---

export const matchExplanationSchema = z.object({
  formula_version: z.string(),
  computed_at: isoDateTimeSchema,
  advisory_only: z.literal(true),
  gates_passed: z.array(z.string()),
  inputs: z.record(z.unknown()),
  scores: z.record(
    z.object({
      raw: z.number(),
      weight: z.number(),
      weighted: z.number(),
    }),
  ),
  total_score: z.number(),
  tie_breaker: z.record(z.unknown()),
  notes: z.array(z.string()),
});

export const matchRecommendationDtoSchema = z.object({
  id: uuidSchema,
  listingId: uuidSchema,
  targetType: matchTargetTypeSchema,
  targetId: uuidSchema,
  targetLabel: z.string().optional(),
  score: z.number().min(0).max(1),
  formulaVersion: z.string(),
  rank: z.number().int().min(1),
  advisoryOnly: z.literal(true),
  explanation: matchExplanationSchema,
  computedAt: isoDateTimeSchema,
});

// --- Dashboard & Impact ---

export const dashboardDonationsDtoSchema = z.object({
  countsByStatus: z.record(listingStatusSchema, z.number().int().nonnegative()),
  expiringSoonCount: z.number().int().nonnegative(),
  recentFailureCount: z.number().int().nonnegative(),
});

export const impactByUnitRowSchema = z.object({
  unit: unitSchema,
  total: z.number().nonnegative(),
  listingCount: z.number().int().nonnegative(),
});

export const estimatedMealsSummarySchema = z.object({
  donorProvidedTotal: z.number().int().nonnegative(),
  listingsWithEstimate: z.number().int().nonnegative(),
  listingsWithoutEstimate: z.number().int().nonnegative(),
  note: z.string(),
});

export const dashboardImpactDtoSchema = z.object({
  range: z.object({
    from: isoDateTimeSchema,
    to: isoDateTimeSchema,
  }),
  deliveredListings: z.number().int().nonnegative(),
  expiredListings: z.number().int().nonnegative(),
  failedPickups: z.number().int().nonnegative(),
  avgDeliveryMinutes: z.number().nullable(),
  quantityRescuedByUnit: z.array(impactByUnitRowSchema),
  estimatedMeals: estimatedMealsSummarySchema,
  safetyDisclaimer: z.string(),
});

// --- Notifications & SSE ---

export const notificationsQuerySchema = cursorPaginationQuerySchema.extend({
  unreadOnly: z.coerce.boolean().optional(),
});

export const notificationDtoSchema = z.object({
  id: uuidSchema,
  channel: z.enum(['in_app', 'email']),
  eventType: z.string(),
  title: z.string(),
  body: z.string(),
  resourceType: z.string().nullable(),
  resourceId: uuidSchema.nullable(),
  readAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});

export const sseEventTypeSchema = z.enum([
  'listing.updated',
  'reservation.created',
  'reservation.cancelled',
  'task.assigned',
  'task.accepted',
  'task.reassigned',
  'task.status_changed',
  'listing.expiring_soon',
  'dashboard.counters_dirty',
  'snapshot_required',
]);

export const sseFrameSchema = z.object({
  id: z.union([z.number().int().positive(), z.string()]),
  event: sseEventTypeSchema,
  data: z.record(z.unknown()),
});

export interface SseBroadcastEvent {
  id: number;
  eventType: string;
  channelOrgId: string | null;
  channelUserId: string | null;
  platformBroadcast: boolean;
  payloadJson: Record<string, unknown>;
}
