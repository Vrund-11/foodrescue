import type {
  Allergen,
  AuthResponseDto,
  ErrorCode,
  FoodUnit,
  ListingDto,
  ListingStatus,
  MembershipRole,
  MembershipStatus,
  OrgStatus,
  OrgType,
  PickupStatus,
  ProofType,
  RedactedListingDto,
  StorageCondition,
} from '@foodrescue/contracts';

export interface PaginatedResponse<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode | string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}

export type AnyListing = RedactedListingDto | ListingDto;

export interface ReservationDto {
  id: string;
  listingId: string;
  recipientOrganisationId: string;
  reservedBy: string;
  status: 'active' | 'cancelled' | 'fulfilled' | 'expired';
  reservedAt: string;
  expiresAt: string;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

export interface ReserveListingResponse {
  reservation: ReservationDto;
  listing: ListingDto;
  safetyDisclaimer: string;
}

export interface PickupTaskDto {
  id: string;
  listingId: string;
  reservationId: string;
  recipientOrganisationId: string;
  volunteerId: string;
  status: PickupStatus;
  version: number;
  pickupWindowStart: string;
  pickupWindowEnd: string;
  acceptDeadlineAt: string;
  assignedAt: string;
  failureReason: string | null;
  listing?: Partial<ListingDto>;
  donorContact?: {
    organisationName: string;
    phone: string | null;
    email: string | null;
  };
  exactAddress?: string | null;
  pickupInstructions?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface ProofDto {
  id: string;
  pickupTaskId: string;
  listingId: string;
  type: ProofType;
  objectKey: string;
  mimeType: string;
  byteSize: number;
  checksumSha256: string;
  confirmedAt: string | null;
  createdAt: string;
}

export interface ProofPresignResponse {
  proof: ProofDto;
  uploadUrl: string;
  headers?: Record<string, string>;
}

export interface MatchExplanation {
  formula_version: string;
  computed_at: string;
  advisory_only: true;
  gates_passed: string[];
  inputs: Record<string, unknown>;
  scores: Record<
    string,
    {
      raw: number;
      weight: number;
      weighted: number;
    }
  >;
  total_score: number;
  tie_breaker: Record<string, unknown>;
  notes: string[];
}

export interface MatchRecommendationDto {
  id: string;
  listingId: string;
  targetType: 'organisation' | 'volunteer';
  targetId: string;
  targetLabel?: string;
  score: number;
  formulaVersion: string;
  rank: number;
  advisoryOnly: true;
  explanation: MatchExplanation;
  computedAt: string;
}

export interface AvailabilitySlotDto {
  id?: string;
  organisationId?: string;
  volunteerId?: string;
  weekday: number;
  startTime: string;
  endTime: string;
  zoneId: string | null;
  isActive: boolean;
}

export interface ZoneDto {
  id: string;
  organisationId: string;
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusKm: number;
  isActive: boolean;
  createdAt: string;
}

export interface CapacityDto {
  id: string;
  organisationId: string;
  zoneId: string | null;
  unit: FoodUnit;
  maxQuantity: number;
  reservedQuantity: number;
  storageCondition: StorageCondition | null;
  updatedAt: string;
}

export interface OrgMemberDto {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: MembershipRole;
  status: MembershipStatus;
  inviteToken?: string;
}

export interface NotificationDto {
  id: string;
  channel: 'in_app' | 'email';
  eventType: string;
  title: string;
  body: string;
  resourceType: string | null;
  resourceId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface DashboardDonationsDto {
  countsByStatus: Partial<Record<ListingStatus, number>>;
  expiringSoonCount: number;
  recentFailureCount: number;
}

export interface ImpactByUnitRow {
  unit: FoodUnit;
  total: number;
  listingCount: number;
}

export interface DashboardImpactDto {
  range: {
    from: string;
    to: string;
  };
  deliveredListings: number;
  expiredListings: number;
  failedPickups: number;
  avgDeliveryMinutes: number | null;
  quantityRescuedByUnit: ImpactByUnitRow[];
  estimatedMeals: {
    donorProvidedTotal: number;
    listingsWithEstimate: number;
    listingsWithoutEstimate: number;
    note: string;
  };
  safetyDisclaimer: string;
}

export interface AdminOrganisationRow {
  id: string;
  name: string;
  publicDisplayName: string | null;
  type: OrgType;
  status: OrgStatus;
  serviceRadiusKm: number;
  createdAt: string;
}

export interface AdminUserRow {
  id: string;
  email: string;
  fullName: string;
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface AdminAuditEventDto {
  id: string;
  listingId: string | null;
  organisationId: string | null;
  actorUserId: string | null;
  eventType: string;
  payloadJson: Record<string, unknown>;
  createdAt: string;
}

export interface CategoryConfigItem {
  slug: string;
  label: string;
  minPickupBufferMinutes: number;
  isActive: boolean;
}

export interface DlqJobRow {
  id: string;
  queueName: string;
  jobId: string | null;
  jobName: string;
  payloadJson: Record<string, unknown>;
  errorMessage: string;
  errorStack: string | null;
  attemptsMade: number;
  failedAt: string;
  replayedAt: string | null;
}

export interface ListingFilters {
  status?: ListingStatus | '';
  near_lat?: number;
  near_lng?: number;
  radius_km?: number;
  category?: string;
  storage_condition?: StorageCondition | '';
  exclude_allergens?: Allergen[];
  expires_before?: string;
  mine?: boolean;
  claimedByMe?: boolean;
  cursor?: string;
  limit?: number;
}

export type SessionAuth = AuthResponseDto;
