# FoodRescue — API Contract (`/api/v1`)

> Base path: `/api/v1`. Generated OpenAPI 3.1 served at `/docs` (Swagger UI) and `/openapi.json` via `@fastify/swagger` + `fastify-type-provider-zod`.
> References: [DATA-MODEL.md](./DATA-MODEL.md), [DECISIONS.md](./DECISIONS.md), [MATCHING-AND-FOOD-SAFETY.md](./MATCHING-AND-FOOD-SAFETY.md).
> **Status:** Implemented (`apps/api`, OpenAPI 3.1 served at `/openapi.json` & `/docs`).

## 1. Cross-Cutting Rules

- **Auth**: HTTP-only cookie `fr_access` (15m JWT) + `fr_refresh` (7d opaque, path `/api/v1/auth`). Active org scope resolved from JWT `orgId` or validated `X-Organisation-Id` header (must match active `memberships` row).
- **Headers**:
  - `X-Request-Id`: echoed on every response (generated UUIDv4 if omitted).
  - `Idempotency-Key`: **REQUIRED** on reservation, cancellation, pickup assignment/transition, and proof confirmation mutations (8–128 chars, opaque client UUID recommended). Same key + same canonical body hash returns original status & body (`X-Idempotent-Replay: true`); same key + different body hash returns `422 IDEMPOTENCY_KEY_REUSED`; concurrent in-flight duplicate returns `409 IDEMPOTENCY_IN_FLIGHT`.
- **Pagination**: Cursor-based only (`?limit=20&cursor=<base64url>`). `limit` default `20`, max `100`. Response wraps `{ data: [...], nextCursor: string | null, hasMore: boolean }`.
- **Timestamps**: ISO-8601 UTC (`2026-12-22T12:00:00.000Z`).
- **Disclaimer**: Meta/listing endpoints return `safetyDisclaimer: "Coordination platform only; does not assure food safety."`
- **Conflict Resolution vs Source Spec** ([DECISIONS.md](./DECISIONS.md#adr-005)):
  - `409 Conflict`: listing already reserved, task reassigned/stale version, invalid state transition.
  - `410 Gone`: attempting to reserve an **expired** listing (`status='expired'` or `expires_at <= NOW()` or `pickup_end_at <= NOW()`).

## 2. Standard Error Envelope

```json
{
  "error": {
    "code": "LISTING_ALREADY_RESERVED",
    "message": "This listing has already been reserved by another organisation.",
    "requestId": "6f8a2b1c-9e42-4c6e-812d-b53f2f3f21a1",
    "details": { "listingId": "...", "currentStatus": "reserved" }
  }
}
```

Key codes: `400 BAD_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 LISTING_ALREADY_RESERVED` | `VERSION_CONFLICT` | `INVALID_STATE_TRANSITION` | `TASK_REASSIGNED` | `INSUFFICIENT_CAPACITY` | `IDEMPOTENCY_IN_FLIGHT` | `DUPLICATE_PROOF`, `410 LISTING_EXPIRED`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 VALIDATION_ERROR` | `MISSING_ALLERGEN_DECLARATION` | `DECLARATION_NOT_ACCEPTED` | `INVALID_EXPIRY_TIME` | `IDEMPOTENCY_KEY_REUSED` | `CANNOT_RESERVE_OWN_LISTING`, `429 RATE_LIMITED`, `503 STORAGE_UNAVAILABLE` | `SERVICE_UNAVAILABLE`.

## 3. PII Redaction Matrix

| Field | Unauth | Browse `published` (other NGO/Kitchen) | Reserving Org (active `reserved` / `pickup_assigned` / `collected`) | Assigned Volunteer (`assigned`..`collected`) | Donor Org (owner) | Platform Admin |
|---|---|---|---|---|---|---|
| Title, category, qty, unit, `estimated_meals` (nullable), allergens, storage, expiry, pickup window | — (401) | Visible | Visible | Visible | Visible | Visible |
| Donor org name | — | `public_display_name` or org type (`"Restaurant Donor"`) | Full `name` | Full `name` | Full `name` | Full `name` |
| Coordinates | — | Rounded 3 decimals (~110m) + `coarse_area_label` | Exact | Exact | Exact | Exact |
| `exact_address` & `pickup_instructions` | — | **Redacted** | Visible | Visible | Visible | Visible |
| Donor `full_name`, `phone`, `email` | — | **Redacted** | Visible (contact only while active) | Visible (pickup phone only) | Visible | Visible (audited) |
| Internal `notes` | — | **Redacted** | Redacted | Redacted | Visible | Visible |
| Volunteer `phone` / `full_name` | — | **Redacted** | Visible on own org task | Own | Visible (`full_name` + masked/pickup contact) | Visible |
| Impact CSV export | — | Forbidden | Forbidden | Forbidden | Org summary only | **Anonymised** (zero PII, zero exact coords) |

## 4. Endpoint Inventory

### 4.1 Health & Meta
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness `{ status: "ok" }` (never hits external deps) |
| `GET` | `/ready` | Public | Readiness: PG + Redis + MinIO ping (`200` or `503`) |
| `GET` | `/meta` | Public | API version, formula version, allergen enum, safety disclaimer |

### 4.2 Auth & Sessions
| Method | Path | Auth | Notes |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Create user + initial org or join invite (rate-limited) |
| `POST` | `/auth/login` | Public | Sets `fr_access` + `fr_refresh` cookies; returns user + memberships |
| `POST` | `/auth/refresh` | `fr_refresh` cookie | Rotates refresh token; revokes whole family on replay |
| `POST` | `/auth/logout` | Authenticated | Revokes refresh family, clears cookies |
| `GET` | `/auth/me` | Authenticated | Current user, memberships, active org |
| `POST` | `/auth/switch-org` | Authenticated | Issues new `fr_access` scoped to `{ organisationId }` |

### 4.3 Organisations, Members, Zones & Capacity
| Method | Path | Roles | Notes |
|---|---|---|---|
| `GET` | `/organisations/:organisationId` | Member / `platform_admin` | Org profile (redacted if cross-org) |
| `PATCH` | `/organisations/:organisationId` | `org_admin`, `platform_admin` | Update radius, accepted/preferred categories, storage, hours |
| `GET` | `/organisations/:organisationId/members` | `org_admin`, `platform_admin` | List members |
| `POST` | `/organisations/:organisationId/members` | `org_admin`, `platform_admin` | Invite/add member with role |
| `PATCH` | `/organisations/:organisationId/members/:membershipId` | `org_admin`, `platform_admin` | Change role or suspend |
| `GET` / `POST` | `/organisations/:organisationId/zones` | Member (GET) / `org_admin` (POST) | Service zones |
| `PATCH` / `DELETE` | `/organisations/:organisationId/zones/:zoneId` | `org_admin` | Soft delete |
| `GET` | `/organisations/:organisationId/capacity` | Member / `platform_admin` | Capacity rows grouped by `unit` |
| `PUT` | `/organisations/:organisationId/capacity` | `ngo_coordinator`, `community_kitchen`, `org_admin` | Upsert capacity per `(unit, zone_id, storage_condition)` |

### 4.4 Volunteers & Availability
| Method | Path | Roles | Notes |
|---|---|---|---|
| `GET` | `/volunteers/availability` | `volunteer` (own), `ngo_coordinator`, `org_admin` | Filter by weekday/zone |
| `PUT` | `/volunteers/availability` | `volunteer` | Replace own weekly availability slots |
| `GET` | `/volunteers/pickup-tasks` | `volunteer` | Assigned/active/past tasks (cursor paginated) |

### 4.5 Food Listings & Reservations
| Method | Path | Roles | Idemp? | Notes |
|---|---|---|---|---|
| `POST` | `/listings` | `donor`, `org_admin` | Optional | Create `draft` (validates safety fields if submitted) |
| `GET` | `/listings` | Authenticated | No | Filters: `status`, `near_lat`, `near_lng`, `radius_km`, `category`, `storage_condition`, `exclude_allergens`, `expires_before`, `mine=true`, `cursor`, `limit`. Cross-org returns only `published` + unexpired with PII redacted. |
| `GET` | `/listings/:listingId` | Donor / Recipient / Assigned Vol / Admin (or any Recipient if `published`) | No | Applies PII matrix |
| `PATCH` | `/listings/:listingId` | Donor owner / `org_admin` | Optional | Allowed only in `draft` or `published`; checks `expectedVersion` (`409 VERSION_CONFLICT`). Re-checks safety declaration if `published`. |
| `DELETE` | `/listings/:listingId` | Donor owner / `org_admin` | No | Soft-delete `draft` only |
| `POST` | `/listings/:listingId/publish` | Donor owner / `org_admin` | **Yes** | Enforces complete `food_safety_declarations` + future expiry |
| `POST` | `/listings/:listingId/reserve` | `ngo_coordinator`, `community_kitchen`, `org_admin` | **Yes** | Atomic `FOR UPDATE` claim (`201` / `409` / `410`) |
| `POST` | `/listings/:listingId/cancel-reservation` | Reserving org / `platform_admin` | **Yes** | Re-opens to `published` if unexpired, else `expired` |
| `POST` | `/listings/:listingId/close` | Donor owner / `org_admin` | **Yes** | `delivered → closed` |
| `POST` | `/listings/:listingId/report-pickup-failed` | Donor owner / Reserving org / `platform_admin` | **Yes** | Transitions `pickup_assigned → pickup_failed` with reason |
| `POST` | `/listings/:listingId/photo-upload-url` | Donor owner / `org_admin` | **Yes** | Presigned MinIO PUT for listing food photo |
| `GET` | `/listings/:listingId/matches` | Reserving/Eligible org / Donor / Admin | No | Stored advisory `match_recommendations` + `explanation_json` |
| `POST` | `/listings/:listingId/matches/refresh` | Coordinator / Admin | No | Enqueues `matching` job (returns `202`) |

### 4.6 Pickup Tasks & Proofs
| Method | Path | Roles | Idemp? | Notes |
|---|---|---|---|---|
| `POST` | `/listings/:listingId/pickup-tasks` | Reserving org (`ngo_coordinator`, `community_kitchen`, `org_admin`) | **Yes** | Assigns volunteer (or reassigns existing task atomically, bumping old `version`) |
| `POST` | `/pickup-tasks/:taskId/accept` | Assigned `volunteer` | **Yes** | Requires `expectedVersion` (`409 TASK_REASSIGNED` if stale) |
| `POST` | `/pickup-tasks/:taskId/reject` | Assigned `volunteer` | **Yes** | Leaves listing `reserved` |
| `POST` | `/pickup-tasks/:taskId/arrive` | Assigned `volunteer` | **Yes** | `accepted → arrived` |
| `POST` | `/pickup-tasks/:taskId/collect` | Assigned `volunteer` | **Yes** | `arrived → collected` (updates listing `collected`) |
| `POST` | `/pickup-tasks/:taskId/deliver` | Assigned `volunteer` | **Yes** | `collected → delivered` (requires confirmed delivery proof) |
| `POST` | `/pickup-tasks/:taskId/fail` | Assigned `volunteer` / Coordinator / Donor | **Yes** | Marks task `failed` + listing `pickup_failed` or `delivery_failed` |
| `POST` | `/pickup-tasks/:taskId/proofs` | Assigned `volunteer` / Donor | **Yes** | Step 1: validate MIME/size/sha256, return presigned PUT URL (or Step 2 `confirm` endpoint below) |
| `POST` | `/pickup-tasks/:taskId/proofs/:proofId/confirm` | Assigned `volunteer` / Donor | **Yes** | HEAD-checks MinIO size + MIME + checksum, marks `confirmed_at` (`409 DUPLICATE_PROOF` on dup) |
| `GET` | `/pickup-tasks/:taskId/proofs/:proofId/download-url` | Authorized task parties / Admin | No | Short-lived (5m) presigned GET URL |

### 4.7 Dashboard, Notifications, SSE & Platform Admin
| Method | Path | Roles | Notes |
|---|---|---|---|
| `GET` | `/dashboard/donations` | Authenticated (org-scoped; global for `platform_admin`) | Counts by status, expiring soon (<60m), recent failures |
| `GET` | `/dashboard/impact` | Authenticated (org-scoped; global for `platform_admin`) | Quantity grouped by `unit` + separate donor-provided `estimated_meals` sum + coverage count + avg delivery time |
| `GET` | `/notifications` | Authenticated | Cursor paginated in-app notifications (`unreadOnly=true`) |
| `POST` | `/notifications/:id/read` | Owner user | Mark read |
| `GET` | `/events/stream` | Authenticated | SSE stream (`Accept: text/event-stream`), supports `Last-Event-ID` |
| `GET` | `/admin/organisations` | `platform_admin` | List/filter orgs |
| `PATCH` | `/admin/organisations/:id/status` | `platform_admin` | Suspend/activate org (revokes active flows alert) |
| `PATCH` | `/admin/users/:id/status` | `platform_admin` | Suspend/activate user + bumps `token_version` |
| `GET` / `PUT` | `/admin/categories` | Auth (GET) / `platform_admin` (PUT) | Configure categories & safety minimums |
| `GET` | `/admin/exceptions` | `platform_admin`, `org_admin` | Expired & failed donations with audit history |
| `GET` | `/admin/exports/impact` | `platform_admin` | Anonymised CSV/JSON (`?from=&to=&format=csv`) |
| `GET` | `/admin/audit` | `platform_admin`, `org_admin` (own org) | Immutable `impact_events` cursor query |

## 5. Key JSON Examples

### 5.1 Create Listing (`POST /api/v1/listings`)
```json
{
  "title": "Cooked veg pulao & dal (event surplus)",
  "category": "cooked_meals",
  "quantity": 18.5,
  "unit": "kg",
  "estimatedMeals": 40,
  "preparedAt": "2026-12-22T10:30:00Z",
  "expiresAt": "2026-12-22T16:30:00Z",
  "pickupStartAt": "2026-12-22T12:00:00Z",
  "pickupEndAt": "2026-12-22T15:30:00Z",
  "storageCondition": "hot_held",
  "allergens": ["dairy"],
  "allergensNoneConfirmed": false,
  "declarationAccepted": true,
  "latitude": 12.9716,
  "longitude": 77.5946,
  "coarseAreaLabel": "Central Zone",
  "exactAddress": "14 MG Road, Gate 2 Kitchen Dock",
  "pickupInstructions": "Ring service bell; bring insulated crates."
}
```

### 5.2 Reserve Listing (`POST /api/v1/listings/:listingId/reserve`)
Request headers: `Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d`
Response `201 Created`:
```json
{
  "reservation": {
    "id": "b1a7...2e",
    "listingId": "f4c1...9a",
    "recipientOrganisationId": "a22b...11",
    "status": "active",
    "reservedAt": "2026-12-22T12:05:12Z",
    "expiresAt": "2026-12-22T14:05:12Z"
  },
  "listing": {
    "id": "f4c1...9a",
    "status": "reserved",
    "version": 3,
    "exactAddress": "14 MG Road, Gate 2 Kitchen Dock",
    "pickupInstructions": "Ring service bell; bring insulated crates.",
    "donorContact": { "organisationName": "Annapurna Bistro", "phone": "+91-90000-00001" }
  },
  "safetyDisclaimer": "Coordination platform only; does not assure food safety."
}
```

### 5.3 Impact Dashboard (`GET /api/v1/dashboard/impact`)
```json
{
  "range": { "from": "2026-12-01T00:00:00Z", "to": "2026-12-22T23:59:59Z" },
  "deliveredListings": 14,
  "expiredListings": 2,
  "failedPickups": 1,
  "avgDeliveryMinutes": 48.2,
  "quantityRescuedByUnit": [
    { "unit": "kg", "total": 124.5, "listingCount": 6 },
    { "unit": "trays", "total": 32, "listingCount": 5 },
    { "unit": "packets", "total": 90, "listingCount": 3 }
  ],
  "estimatedMeals": {
    "donorProvidedTotal": 215,
    "listingsWithEstimate": 9,
    "listingsWithoutEstimate": 5,
    "note": "Donor-provided estimates only. FoodRescue never converts weight or units into meals."
  }
}
```

## 6. SSE Contract (`GET /api/v1/events/stream`)

Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`. Heartbeat comment `: ping\n\n` every `15s`.

Events scoped strictly by authenticated `user_id` + active `organisation_id` (plus `platform_broadcast` for `platform_admin`):
- `listing.updated` (published/reserved/expired/closed)
- `reservation.created` / `reservation.cancelled`
- `task.assigned` / `task.accepted` / `task.reassigned` / `task.status_changed`
- `listing.expiring_soon` (< 60m remaining)
- `dashboard.counters_dirty`
- `snapshot_required` (sent when `Last-Event-ID` is older than 24h retention or > 500 missed events!)

Wire format:
```text
id: 1042
event: task.assigned
data: {"taskId":"...","listingId":"...","status":"assigned","acceptDeadlineAt":"2026-12-22T12:25:00Z"}

```
Reconnect flow: Browser `EventSource` sends `Last-Event-ID: 1042`. Server queries `sse_events WHERE id > 1042` authorized for caller ordered `ASC LIMIT 500`. If oldest retained ID > `1042` OR count hits `500` cap, server emits `event: snapshot_required` instructing client to re-fetch active lists/dashboard via REST and resume from `latestEventId`.
