import type {
  Allergen,
  FoodUnit,
  ListingStatus,
  MembershipRole,
  PickupStatus,
  StorageCondition,
} from '@foodrescue/contracts';

const ALLERGEN_LABELS: Record<Allergen, string> = {
  gluten: 'Gluten',
  dairy: 'Dairy',
  eggs: 'Eggs',
  nuts: 'Tree Nuts',
  peanuts: 'Peanuts',
  soy: 'Soy',
  fish: 'Fish',
  shellfish: 'Shellfish',
  sesame: 'Sesame',
  mustard: 'Mustard',
  celery: 'Celery',
  sulphites: 'Sulphites',
  other: 'Other',
};

const STORAGE_LABELS: Record<StorageCondition, string> = {
  hot_held: 'Hot-held (60°C+)',
  chilled: 'Chilled (0–5°C)',
  frozen: 'Frozen (-18°C)',
  ambient: 'Ambient',
  dry_packaged: 'Dry packaged',
};

const LISTING_STATUS_LABELS: Record<ListingStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  reserved: 'Reserved',
  pickup_assigned: 'Pickup Assigned',
  collected: 'Collected',
  delivered: 'Delivered',
  closed: 'Closed',
  expired: 'Expired',
  reservation_cancelled: 'Reservation Cancelled',
  pickup_failed: 'Pickup Failed',
  delivery_failed: 'Delivery Failed',
};

const PICKUP_STATUS_LABELS: Record<PickupStatus, string> = {
  assigned: 'Assigned',
  accepted: 'Accepted',
  rejected: 'Rejected',
  arrived: 'Arrived',
  collected: 'Collected',
  delivered: 'Delivered',
  failed: 'Failed',
  reassigned: 'Reassigned',
  cancelled: 'Cancelled',
};

const ROLE_LABELS: Record<MembershipRole, string> = {
  donor: 'Donor',
  ngo_coordinator: 'NGO Coordinator',
  volunteer: 'Volunteer',
  community_kitchen: 'Community Kitchen',
  org_admin: 'Organisation Admin',
  platform_admin: 'Platform Admin',
};

export const CATEGORY_OPTIONS = [
  { value: 'cooked_meals', label: 'Cooked Meals' },
  { value: 'bakery', label: 'Bakery & Bread' },
  { value: 'produce', label: 'Fresh Produce' },
  { value: 'dairy_chilled', label: 'Dairy & Chilled' },
  { value: 'dry_goods', label: 'Dry Pantry Goods' },
  { value: 'beverages', label: 'Packaged Beverages' },
] as const;

export const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ALLOWED_PROOF_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export function formatAllergen(allergen: Allergen): string {
  return ALLERGEN_LABELS[allergen] ?? allergen;
}

export function formatStorageCondition(storage: StorageCondition): string {
  return STORAGE_LABELS[storage] ?? storage;
}

export function formatListingStatus(status: ListingStatus): string {
  return LISTING_STATUS_LABELS[status] ?? status;
}

export function formatPickupStatus(status: PickupStatus): string {
  return PICKUP_STATUS_LABELS[status] ?? status;
}

export function formatRole(role: MembershipRole): string {
  return ROLE_LABELS[role] ?? role;
}

export function formatCategory(category: string): string {
  const match = CATEGORY_OPTIONS.find((item) => item.value === category);
  if (match) return match.label;
  return category
    .split('_')
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(' ');
}

export function formatQuantity(quantity: number, unit: FoodUnit): string {
  const formatted = Number.isInteger(quantity) ? quantity.toString() : quantity.toFixed(2).replace(/\.?0+$/, '');
  return `${formatted} ${unit}`;
}

export function formatDateTimeShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function buildOsmDirectionsUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/directions?to=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export async function sha256Hex(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const WEEKDAY_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
