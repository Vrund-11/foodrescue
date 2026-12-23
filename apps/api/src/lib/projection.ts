import {
  FOOD_SAFETY_DISCLAIMER,
  type Allergen,
  type FoodUnit,
  type ListingDto,
  type ListingStatus,
  type MembershipRole,
  type OrgType,
  type RedactedListingDto,
  type StorageCondition,
} from '@foodrescue/contracts';
import { roundCoord3 } from './geo.js';

export interface ListingProjectionSource {
  id: string;
  organisationId: string;
  title: string;
  category: string;
  quantity: string | number;
  unit: FoodUnit;
  estimatedMeals: number | null;
  storageCondition: StorageCondition;
  preparedAt: Date;
  expiresAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  allergensJson: Allergen[];
  allergensNoneConfirmed: boolean;
  latitude: number;
  longitude: number;
  coarseAreaLabel: string | null;
  exactAddress: string;
  pickupInstructions: string | null;
  notes: string | null;
  photoObjectKey?: string | null;
  status: ListingStatus;
  version: number;
  publishedAt: Date | null;
}

export interface DonorOrgProjectionSource {
  id: string;
  name: string;
  type: OrgType;
  publicDisplayName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
}

export interface ProjectionViewer {
  userId: string;
  activeOrganisationId: string;
  activeRole: MembershipRole;
  activeReservationOrgId?: string | null;
  assignedVolunteerId?: string | null;
}

const ACTIVE_RESCUE_STATUSES = new Set<ListingStatus>([
  'reserved',
  'pickup_assigned',
  'collected',
  'pickup_failed',
]);

function defaultOrgTypeLabel(type: OrgType): string {
  if (type === 'donor') return 'Donor Organisation';
  if (type === 'community_kitchen') return 'Community Kitchen';
  if (type === 'ngo') return 'NGO Partner';
  return 'Platform';
}

export function projectListing(
  listing: ListingProjectionSource,
  donorOrg: DonorOrgProjectionSource,
  viewer: ProjectionViewer,
): ListingDto | RedactedListingDto {
  const isDonorOwner = viewer.activeOrganisationId === listing.organisationId;
  const isPlatformAdmin = viewer.activeRole === 'platform_admin';
  const isReservingOrg =
    Boolean(viewer.activeReservationOrgId) &&
    viewer.activeReservationOrgId === viewer.activeOrganisationId &&
    ACTIVE_RESCUE_STATUSES.has(listing.status);
  const isAssignedVolunteer =
    Boolean(viewer.assignedVolunteerId) &&
    viewer.assignedVolunteerId === viewer.userId &&
    ACTIVE_RESCUE_STATUSES.has(listing.status);

  const authorizedForAddress =
    isDonorOwner || isPlatformAdmin || isReservingOrg || isAssignedVolunteer;

  const base: RedactedListingDto = {
    id: listing.id,
    organisationId: listing.organisationId,
    donorDisplayName: authorizedForAddress
      ? donorOrg.name
      : donorOrg.publicDisplayName ?? defaultOrgTypeLabel(donorOrg.type),
    title: listing.title,
    category: listing.category,
    quantity: Number(listing.quantity),
    unit: listing.unit,
    estimatedMeals: listing.estimatedMeals,
    storageCondition: listing.storageCondition,
    preparedAt: listing.preparedAt.toISOString(),
    expiresAt: listing.expiresAt.toISOString(),
    pickupStartAt: listing.pickupStartAt.toISOString(),
    pickupEndAt: listing.pickupEndAt.toISOString(),
    allergens: listing.allergensJson,
    allergensNoneConfirmed: listing.allergensNoneConfirmed,
    latitude: authorizedForAddress ? listing.latitude : roundCoord3(listing.latitude),
    longitude: authorizedForAddress ? listing.longitude : roundCoord3(listing.longitude),
    coarseAreaLabel: listing.coarseAreaLabel,
    photoObjectKey: listing.photoObjectKey ?? null,
    status: listing.status,
    version: listing.version,
    publishedAt: listing.publishedAt ? listing.publishedAt.toISOString() : null,
    safetyDisclaimer: FOOD_SAFETY_DISCLAIMER,
  };

  if (!authorizedForAddress) {
    return base;
  }

  return {
    ...base,
    exactAddress: listing.exactAddress,
    pickupInstructions: listing.pickupInstructions,
    notes: isDonorOwner || isPlatformAdmin ? listing.notes : null,
    donorContact: {
      organisationName: donorOrg.name,
      phone: donorOrg.contactPhone,
      email: isAssignedVolunteer && !isDonorOwner && !isPlatformAdmin ? null : donorOrg.contactEmail,
    },
  };
}
