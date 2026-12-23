import type {
  Allergen,
  AuthResponseDto,
  FoodUnit,
  ListingDto,
  LoginInput,
  OrganisationDto,
  RegisterInput,
  StorageCondition,
} from '@foodrescue/contracts';
import type {
  AdminAuditEventDto,
  AdminOrganisationRow,
  AdminUserRow,
  AnyListing,
  ApiErrorBody,
  AvailabilitySlotDto,
  CapacityDto,
  CategoryConfigItem,
  DashboardDonationsDto,
  DashboardImpactDto,
  DlqJobRow,
  ListingFilters,
  MatchRecommendationDto,
  NotificationDto,
  OrgMemberDto,
  PaginatedResponse,
  PickupTaskDto,
  ProofDto,
  ProofPresignResponse,
  ReservationDto,
  ReserveListingResponse,
  ZoneDto,
} from '../types/api.js';

export interface CreateListingPayload {
  zoneId?: string | null;
  title: string;
  category: string;
  quantity: number;
  unit: FoodUnit;
  estimatedMeals: number | null;
  storageCondition: StorageCondition;
  preparedAt: string;
  expiresAt: string;
  pickupStartAt: string;
  pickupEndAt: string;
  allergens: Allergen[];
  allergensNoneConfirmed: boolean;
  allergenOtherText?: string | null;
  handlingNotes?: string | null;
  declarationAccepted: boolean;
  latitude: number;
  longitude: number;
  coarseAreaLabel?: string | null;
  exactAddress: string;
  pickupInstructions?: string | null;
  notes?: string | null;
}

export const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '/api/v1';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly details?: Record<string, unknown>;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

let activeOrgHeader: string | null = null;

export function setActiveOrgHeader(organisationId: string | null): void {
  activeOrgHeader = organisationId;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `fr-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const headerReqId = res.headers.get('x-request-id') ?? 'unknown';
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (body && body.error) {
      return new ApiError({
        status: res.status,
        code: body.error.code ?? `HTTP_${res.status}`,
        message: body.error.message ?? res.statusText,
        requestId: body.error.requestId ?? headerReqId,
        details: body.error.details,
      });
    }
  } catch {
    // Non-JSON error body
  }
  return new ApiError({
    status: res.status,
    code: `HTTP_${res.status}`,
    message: res.statusText || 'Request failed',
    requestId: headerReqId,
  });
}

let refreshPromise: Promise<boolean> | null = null;

export async function attemptSessionRefresh(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: activeOrgHeader ? { 'X-Organisation-Id': activeOrgHeader } : undefined,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    skipRefresh?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (activeOrgHeader) {
    headers['X-Organisation-Id'] = activeOrgHeader;
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const doFetch = () =>
    fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });

  let res = await doFetch();

  if (res.status === 401 && !options.skipRefresh && !path.startsWith('/auth/')) {
    const refreshed = await attemptSessionRefresh();
    if (refreshed) {
      res = await doFetch();
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

function toQueryString(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== '') {
      search.set(key, String(val));
    }
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

export const api = {
  // Auth
  me: () => apiRequest<AuthResponseDto>('/auth/me', { skipRefresh: false }),
  login: (input: LoginInput) =>
    apiRequest<AuthResponseDto>('/auth/login', { method: 'POST', body: input, skipRefresh: true }),
  register: (input: RegisterInput) =>
    apiRequest<AuthResponseDto>('/auth/register', { method: 'POST', body: input, skipRefresh: true }),
  logout: () =>
    apiRequest<{ ok: true }>('/auth/logout', { method: 'POST', skipRefresh: true }),
  switchOrg: (organisationId: string, opts?: { membershipId?: string; role?: string }) =>
    apiRequest<AuthResponseDto>('/auth/switch-org', {
      method: 'POST',
      body: { organisationId, ...opts },
    }),
  acceptInvitation: (payload: {
    membershipId: string;
    inviteToken: string;
    password?: string;
    fullName?: string;
  }) =>
    apiRequest<AuthResponseDto>('/auth/invitations/accept', {
      method: 'POST',
      body: payload,
      skipRefresh: true,
    }),

  // Meta
  meta: () =>
    apiRequest<{
      version: string;
      formulaVersion: string;
      allergens: string[];
      units: string[];
      storageConditions: string[];
      safetyDisclaimer: string;
      requireDeliveryProof: boolean;
      uploadMaxBytes: number;
    }>('/meta', { skipRefresh: true }),

  // Listings
  listListings: (filters: ListingFilters = {}) => {
    const qs = toQueryString({
      status: filters.status,
      near_lat: filters.near_lat,
      near_lng: filters.near_lng,
      radius_km: filters.radius_km,
      category: filters.category,
      storage_condition: filters.storage_condition,
      exclude_allergens:
        filters.exclude_allergens && filters.exclude_allergens.length > 0
          ? filters.exclude_allergens.join(',')
          : undefined,
      expires_before: filters.expires_before,
      mine: filters.mine,
      claimedByMe: filters.claimedByMe,
      cursor: filters.cursor,
      limit: filters.limit,
    });
    return apiRequest<PaginatedResponse<AnyListing>>(`/listings${qs}`);
  },
  listReservations: (status?: 'active' | 'cancelled' | 'fulfilled' | 'expired') =>
    apiRequest<{ data: Array<{ reservation: ReservationDto; listing: AnyListing }> }>(
      `/reservations${toQueryString({ status, limit: 40 })}`,
    ),
  getListing: (listingId: string) => apiRequest<AnyListing>(`/listings/${listingId}`),
  createListing: (payload: CreateListingPayload, idempotencyKey?: string) =>
    apiRequest<ListingDto>('/listings', {
      method: 'POST',
      body: payload,
      idempotencyKey: idempotencyKey ?? generateIdempotencyKey(),
    }),
  updateListing: (
    listingId: string,
    payload: Partial<CreateListingPayload> & { expectedVersion: number },
  ) =>
    apiRequest<ListingDto>(`/listings/${listingId}`, {
      method: 'PATCH',
      body: payload,
    }),
  deleteListing: (listingId: string) =>
    apiRequest<{ deleted: boolean; id: string }>(`/listings/${listingId}`, {
      method: 'DELETE',
    }),
  withdrawListing: (listingId: string, reason: string | undefined, idempotencyKey: string) =>
    apiRequest<ListingDto>(`/listings/${listingId}/withdraw`, {
      method: 'POST',
      body: reason ? { reason } : {},
      idempotencyKey,
    }),
  disputeListing: (listingId: string, reason: string, idempotencyKey: string) =>
    apiRequest<ListingDto>(`/listings/${listingId}/dispute`, {
      method: 'POST',
      body: { reason },
      idempotencyKey,
    }),
  publishListing: (listingId: string, expectedVersion?: number, idempotencyKey?: string) =>
    apiRequest<ListingDto>(`/listings/${listingId}/publish`, {
      method: 'POST',
      body: { expectedVersion, declarationAccepted: true },
      idempotencyKey: idempotencyKey ?? generateIdempotencyKey(),
    }),
  reserveListing: (listingId: string, notes: string | undefined, idempotencyKey: string) =>
    apiRequest<ReserveListingResponse>(`/listings/${listingId}/reserve`, {
      method: 'POST',
      body: notes ? { notes } : {},
      idempotencyKey,
    }),
  cancelReservation: (listingId: string, reason: string, idempotencyKey: string) =>
    apiRequest<{ reservation: ReservationDto; listing: AnyListing }>(
      `/listings/${listingId}/cancel-reservation`,
      {
        method: 'POST',
        body: { reason },
        idempotencyKey,
      },
    ),
  presignListingPhoto: (
    listingId: string,
    payload: { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; byteSize: number },
    idempotencyKey: string,
  ) =>
    apiRequest<{
      objectKey: string;
      uploadUrl: string;
      method: 'PUT';
      expiresInSeconds: number;
    }>(`/listings/${listingId}/photo-upload-url`, {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),
  confirmListingPhoto: (
    listingId: string,
    payload: { objectKey: string; mimeType?: 'image/jpeg' | 'image/png' | 'image/webp' },
    idempotencyKey?: string,
  ) =>
    apiRequest<{
      objectKey: string;
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
      byteSize: number;
      checksumSha256: string;
    }>(`/listings/${listingId}/photo-confirm`, {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),
  uploadListingPhotoMultipart: async (listingId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const headers: Record<string, string> = {};
    if (activeOrgHeader) {
      headers['X-Organisation-Id'] = activeOrgHeader;
    }
    const res = await fetch(`${API_BASE}/listings/${listingId}/photo-upload`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return (await res.json()) as {
      objectKey: string;
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
      byteSize: number;
      checksumSha256: string;
    };
  },
  getListingPhotoDownloadUrl: (listingId: string) =>
    apiRequest<{ objectKey: string; downloadUrl: string; expiresInSeconds: number }>(
      `/listings/${listingId}/photo-download-url`,
    ),
  closeListing: (listingId: string, idempotencyKey: string) =>
    apiRequest<ListingDto>(`/listings/${listingId}/close`, {
      method: 'POST',
      body: {},
      idempotencyKey,
    }),
  reportPickupFailed: (listingId: string, reason: string, idempotencyKey: string) =>
    apiRequest<ListingDto>(`/listings/${listingId}/report-pickup-failed`, {
      method: 'POST',
      body: { reason },
      idempotencyKey,
    }),

  // Matching
  getListingMatches: (listingId: string) =>
    apiRequest<{
      listingId: string;
      advisoryOnly: true;
      diagnosticReason?: string | null;
      data: MatchRecommendationDto[];
    }>(`/listings/${listingId}/matches`),
  refreshListingMatches: (listingId: string) =>
    apiRequest<{
      listingId: string;
      advisoryOnly: true;
      diagnosticReason?: string | null;
      data: MatchRecommendationDto[];
    }>(`/listings/${listingId}/matches/refresh`, {
      method: 'POST',
      body: {},
    }),

  // Pickup Tasks & Proofs
  assignPickupTask: (
    listingId: string,
    payload: { volunteerId: string; acceptDeadlineMinutes: number },
    idempotencyKey: string,
  ) =>
    apiRequest<{ task: PickupTaskDto; listing: AnyListing }>(`/listings/${listingId}/pickup-tasks`, {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),
  listVolunteerPickupTasks: (cursorOrParams?: string | { cursor?: string; listingId?: string }) => {
    const opts =
      typeof cursorOrParams === 'string'
        ? { cursor: cursorOrParams }
        : (cursorOrParams ?? {});
    return apiRequest<PaginatedResponse<PickupTaskDto>>(
      `/volunteers/pickup-tasks${toQueryString({
        cursor: opts.cursor,
        listingId: opts.listingId,
        limit: 30,
      })}`,
    );
  },
  getPickupTask: (taskId: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}`),
  listTaskProofs: (taskId: string) =>
    apiRequest<{ data: ProofDto[] }>(`/pickup-tasks/${taskId}/proofs`),
  acceptPickupTask: (taskId: string, expectedVersion: number, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/accept`, {
      method: 'POST',
      body: { expectedVersion },
      idempotencyKey,
    }),
  rejectPickupTask: (taskId: string, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/reject`, {
      method: 'POST',
      body: {},
      idempotencyKey,
    }),
  arrivePickupTask: (taskId: string, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/arrive`, {
      method: 'POST',
      body: {},
      idempotencyKey,
    }),
  collectPickupTask: (taskId: string, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/collect`, {
      method: 'POST',
      body: {},
      idempotencyKey,
    }),
  deliverPickupTask: (taskId: string, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/deliver`, {
      method: 'POST',
      body: {},
      idempotencyKey,
    }),
  failPickupTask: (taskId: string, reason: string, idempotencyKey: string) =>
    apiRequest<{ task: PickupTaskDto }>(`/pickup-tasks/${taskId}/fail`, {
      method: 'POST',
      body: { reason },
      idempotencyKey,
    }),
  presignProof: (
    taskId: string,
    payload: {
      type: 'pickup_photo' | 'delivery_photo' | 'listing_photo' | 'safety_doc' | 'temp_log';
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
      byteSize: number;
      checksumSha256: string;
    },
    idempotencyKey: string,
  ) =>
    apiRequest<ProofPresignResponse>(`/pickup-tasks/${taskId}/proofs`, {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),
  confirmProof: (
    taskId: string,
    proofId: string,
    checksumSha256: string,
    idempotencyKey: string,
  ) =>
    apiRequest<{ proof: ProofDto }>(`/pickup-tasks/${taskId}/proofs/${proofId}/confirm`, {
      method: 'POST',
      body: { checksumSha256 },
      idempotencyKey,
    }),
  uploadProofMultipart: async (
    taskId: string,
    file: File,
    type: 'pickup_photo' | 'delivery_photo' | 'listing_photo' | 'safety_doc' | 'temp_log' = 'delivery_photo',
  ) => {
    const form = new FormData();
    form.append('type', type);
    form.append('file', file);
    const headers: Record<string, string> = {};
    if (activeOrgHeader) {
      headers['X-Organisation-Id'] = activeOrgHeader;
    }
    const res = await fetch(`${API_BASE}/pickup-tasks/${taskId}/proofs/upload`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return (await res.json()) as { proof: ProofDto };
  },
  getProofDownloadUrl: (taskId: string, proofId: string) =>
    apiRequest<{ downloadUrl: string; expiresInSeconds: number; proof: ProofDto }>(
      `/pickup-tasks/${taskId}/proofs/${proofId}/download-url`,
    ),

  // Dashboard
  getDashboardDonations: () => apiRequest<DashboardDonationsDto>('/dashboard/donations'),
  getDashboardImpact: (from?: string, to?: string) =>
    apiRequest<DashboardImpactDto>(`/dashboard/impact${toQueryString({ from, to })}`),

  // Availability
  getAvailability: (volunteerId?: string) =>
    apiRequest<{ data: AvailabilitySlotDto[] }>(
      `/volunteers/availability${toQueryString({ volunteerId })}`,
    ),
  replaceAvailability: (slots: AvailabilitySlotDto[], volunteerId?: string) =>
    apiRequest<{ data: AvailabilitySlotDto[] }>('/volunteers/availability', {
      method: 'PUT',
      body: { slots, ...(volunteerId ? { volunteerId } : {}) },
    }),

  // Organisations, Members, Zones, Capacity
  getOrganisation: (organisationId: string) =>
    apiRequest<OrganisationDto>(`/organisations/${organisationId}`),
  updateOrganisation: (organisationId: string, payload: Record<string, unknown>) =>
    apiRequest<OrganisationDto>(`/organisations/${organisationId}`, {
      method: 'PATCH',
      body: payload,
    }),
  listMembers: (organisationId: string) =>
    apiRequest<{ data: OrgMemberDto[] }>(`/organisations/${organisationId}/members`),
  inviteMember: (
    organisationId: string,
    payload: { email: string; fullName: string; role: string },
  ) =>
    apiRequest<OrgMemberDto>(`/organisations/${organisationId}/members`, {
      method: 'POST',
      body: payload,
    }),
  resendMemberInvite: (organisationId: string, membershipId: string) =>
    apiRequest<OrgMemberDto>(
      `/organisations/${organisationId}/members/${membershipId}/resend-invite`,
      { method: 'POST', body: {} },
    ),
  updateMember: (
    organisationId: string,
    membershipId: string,
    payload: { role?: string; status?: string },
  ) =>
    apiRequest<OrgMemberDto>(`/organisations/${organisationId}/members/${membershipId}`, {
      method: 'PATCH',
      body: payload,
    }),
  listZones: (organisationId: string) =>
    apiRequest<{ data: ZoneDto[] }>(`/organisations/${organisationId}/zones`),
  createZone: (
    organisationId: string,
    payload: {
      name: string;
      centerLatitude: number;
      centerLongitude: number;
      radiusKm: number;
      isActive: boolean;
    },
  ) =>
    apiRequest<ZoneDto>(`/organisations/${organisationId}/zones`, {
      method: 'POST',
      body: payload,
    }),
  updateZone: (
    organisationId: string,
    zoneId: string,
    payload: Partial<{
      name: string;
      centerLatitude: number;
      centerLongitude: number;
      radiusKm: number;
      isActive: boolean;
    }>,
  ) =>
    apiRequest<ZoneDto>(`/organisations/${organisationId}/zones/${zoneId}`, {
      method: 'PATCH',
      body: payload,
    }),
  deleteZone: (organisationId: string, zoneId: string) =>
    apiRequest<void>(`/organisations/${organisationId}/zones/${zoneId}`, { method: 'DELETE' }),
  listCapacity: (organisationId: string) =>
    apiRequest<{ data: CapacityDto[] }>(`/organisations/${organisationId}/capacity`),
  upsertCapacity: (
    organisationId: string,
    payload: {
      zoneId: string | null;
      unit: FoodUnit;
      maxQuantity: number;
      storageCondition: StorageCondition | null;
    },
  ) =>
    apiRequest<CapacityDto>(`/organisations/${organisationId}/capacity`, {
      method: 'PUT',
      body: payload,
    }),

  // Notifications
  listNotifications: (unreadOnly = false, cursor?: string) =>
    apiRequest<PaginatedResponse<NotificationDto>>(
      `/notifications${toQueryString({ unreadOnly: unreadOnly || undefined, cursor, limit: 25 })}`,
    ),
  markNotificationRead: (id: string) =>
    apiRequest<NotificationDto>(`/notifications/${id}/read`, { method: 'POST', body: {} }),

  // Admin & Org Audit
  adminListOrganisations: () =>
    apiRequest<{ data: AdminOrganisationRow[] }>('/admin/organisations'),
  adminUpdateOrgStatus: (id: string, status: 'active' | 'suspended', reason: string) =>
    apiRequest<AdminOrganisationRow>(`/admin/organisations/${id}/status`, {
      method: 'PATCH',
      body: { status, reason },
    }),
  adminListUsers: () => apiRequest<{ data: AdminUserRow[] }>('/admin/users'),
  adminUpdateUserStatus: (id: string, status: 'active' | 'suspended', reason: string) =>
    apiRequest<AdminUserRow>(`/admin/users/${id}/status`, {
      method: 'PATCH',
      body: { status, reason },
    }),
  adminGetCategories: () => apiRequest<{ data: CategoryConfigItem[] }>('/admin/categories'),
  adminPutCategories: (categories: CategoryConfigItem[]) =>
    apiRequest<{ data: CategoryConfigItem[] }>('/admin/categories', {
      method: 'PUT',
      body: { categories },
    }),
  adminCreateCategory: (category: CategoryConfigItem) =>
    apiRequest<{ data: CategoryConfigItem[] }>('/admin/categories', {
      method: 'POST',
      body: category,
    }),
  adminDeactivateCategory: (slug: string) =>
    apiRequest<{ data: CategoryConfigItem[] }>(`/admin/categories/${encodeURIComponent(slug)}`, {
      method: 'DELETE',
    }),
  adminExceptions: () => apiRequest<{ data: AnyListing[] }>('/admin/exceptions'),
  adminAudit: (cursor?: string, listingId?: string) =>
    apiRequest<PaginatedResponse<AdminAuditEventDto>>(
      `/admin/audit${toQueryString({ cursor, listingId, limit: 30 })}`,
    ),
  adminListDlq: () => apiRequest<{ data: DlqJobRow[] }>('/admin/dlq'),
  adminReplayDlq: (id: string) =>
    apiRequest<DlqJobRow>(`/admin/dlq/${id}/replay`, { method: 'POST', body: {} }),
};
