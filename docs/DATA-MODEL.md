# FoodRescue — Data Model (`DATA-MODEL.md`)

> PostgreSQL 16 + Drizzle ORM + Drizzle Kit migrations.
> References: [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md) (§7), [DECISIONS.md](./DECISIONS.md), [MATCHING-AND-FOOD-SAFETY.md](./MATCHING-AND-FOOD-SAFETY.md).
> **Status:** Target schema (migrations not yet generated).

## 1. Schema Conventions

- PKs: `uuid DEFAULT gen_random_uuid()` (except `sse_events.id` = `bigserial` for monotonic `Last-Event-ID` replay).
- Timestamps: `timestamptz NOT NULL DEFAULT now()` stored in UTC (`created_at`, `updated_at`).
- Soft delete: `deleted_at timestamptz NULL` on mutable domain tables (`organisations`, `users`, `memberships`, `zones`, `food_listings`, `availability`). Append-only/audit tables (`impact_events`, `outbox_events`, `sse_events`, `handoff_proofs`) are never soft-deleted.
- Tenant ownership: Every tenant-scoped row carries `organisation_id` (or `recipient_organisation_id`); queries filter explicitly by active membership org unless rule explicitly grants cross-org published-listing discovery.
- Quantities: `numeric(12,3)` + explicit `unit` enum. `estimated_meals` is nullable `integer` (donor-provided only, never auto-calculated).

## 2. PostgreSQL Enums

```sql
org_type            ENUM ('donor','ngo','community_kitchen','platform')
org_status          ENUM ('active','suspended','pending_review')
user_status         ENUM ('active','suspended')
membership_role     ENUM ('donor','ngo_coordinator','volunteer','community_kitchen','org_admin','platform_admin')
membership_status   ENUM ('active','invited','suspended')
storage_condition   ENUM ('hot_held','chilled','frozen','ambient','dry_packaged')
food_unit           ENUM ('kg','litres','trays','packets','boxes','pieces')
listing_status      ENUM ('draft','published','reserved','pickup_assigned','collected','delivered','closed','expired','reservation_cancelled','pickup_failed','delivery_failed')
reservation_status  ENUM ('active','cancelled','fulfilled','expired')
pickup_task_status  ENUM ('assigned','accepted','rejected','arrived','collected','delivered','failed','reassigned','cancelled')
proof_type          ENUM ('listing_photo','pickup_photo','delivery_photo','safety_doc','temp_log')
match_target_type   ENUM ('organisation','volunteer')
outbox_status       ENUM ('pending','processing','dispatched','failed')
```

Note: `food_listings.status` never permanently holds `reservation_cancelled` after commit (transient audit state re-opens to `published` or ends in `expired`; see [DECISIONS.md](./DECISIONS.md#adr-006)). Enum retains `reservation_cancelled` for historical parity with `impact_events` and spec §5.

## 3. Entity Relationship Overview

```mermaid
erDiagram
  organisations ||--o{ memberships : has
  users ||--o{ memberships : holds
  organisations ||--o{ zones : defines
  organisations ||--o{ recipient_capacities : tracks
  organisations ||--o{ food_listings : owns
  food_listings ||--o| food_safety_declarations : requires
  food_listings ||--o{ reservations : claimed_by
  food_listings ||--o{ pickup_tasks : fulfilled_by
  pickup_tasks ||--o{ handoff_proofs : evidenced_by
  organisations ||--o{ availability : schedules
  food_listings ||--o{ match_recommendations : scores
  food_listings ||--o{ impact_events : audits
  users ||--o{ refresh_sessions : authenticates
  users ||--o{ notifications : receives
```

## 4. Table Definitions (All 18 Tables)

### 4.1 `organisations`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK `gen_random_uuid()` |
| `name` | `text` | NO | `char_length(name) BETWEEN 2 AND 160` |
| `type` | `org_type` | NO | |
| `status` | `org_status` | NO | `'active'` |
| `service_radius_km` | `numeric(5,2)` | NO | `10.00 CHECK (service_radius_km > 0 AND service_radius_km <= 50)` |
| `accepted_categories` | `text[]` | NO | `'{}'` |
| `preferred_categories` | `text[]` | NO | `'{}'` |
| `supported_storage` | `storage_condition[]` | NO | `'{ambient,dry_packaged}'` |
| `operating_hours_json` | `jsonb` | NO | `'{}'` (per-weekday open/close + timezone IANA string) |
| `timezone` | `text` | NO | `'Asia/Kolkata'` |
| `public_display_name` | `text` | YES | Optional masked/public name before claim |
| `contact_phone` | `text` | YES | Redacted until authorized claim |
| `contact_email` | `text` | YES | Redacted until authorized claim |
| `base_latitude` / `base_longitude` | `double precision` | YES | `CHECK (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)` |
| `address_line` | `text` | YES | Redacted until authorized claim |
| `strict_capacity` | `boolean` | NO | `false` |
| `max_concurrent_tasks` | `integer` | NO | `10 CHECK (max_concurrent_tasks > 0)` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | Soft delete |

Indexes: `idx_orgs_status_type (status, type) WHERE deleted_at IS NULL`; `idx_orgs_geo (base_latitude, base_longitude) WHERE status = 'active' AND deleted_at IS NULL`.

### 4.2 `users`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `email` | `citext` | NO | UNIQUE (`WHERE deleted_at IS NULL`) |
| `password_hash` | `text` | NO | Argon2id PHC string |
| `full_name` | `text` | NO | Redacted from cross-org browse |
| `phone` | `text` | YES | Redacted until authorized claim/task |
| `status` | `user_status` | NO | `'active'` |
| `token_version` | `integer` | NO | `1` (increment revokes all access tokens) |
| `email_verified_at` | `timestamptz` | YES | |
| `max_concurrent_tasks` | `integer` | NO | `3 CHECK (max_concurrent_tasks > 0)` (volunteer cap) |
| `last_login_at` | `timestamptz` | YES | |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | |

Indexes: `uq_users_email_active UNIQUE (email) WHERE deleted_at IS NULL`; `idx_users_status (status)`.

### 4.3 `memberships`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK → `organisations(id)` ON DELETE RESTRICT |
| `user_id` | `uuid` | NO | FK → `users(id)` ON DELETE RESTRICT |
| `role` | `membership_role` | NO | |
| `status` | `membership_status` | NO | `'active'` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | |

Constraints/Indexes: `uq_membership_org_user_role UNIQUE (organisation_id, user_id, role) WHERE deleted_at IS NULL`; `idx_memberships_user (user_id, status)`.

### 4.4 `zones`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK → `organisations(id)` |
| `name` | `text` | NO | |
| `center_latitude` / `center_longitude` | `double precision` | NO | Range check |
| `radius_km` | `numeric(5,2)` | NO | `CHECK (radius_km > 0 AND radius_km <= 50)` |
| `is_active` | `boolean` | NO | `true` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | |

Indexes: `uq_zones_org_name UNIQUE (organisation_id, name) WHERE deleted_at IS NULL`; `idx_zones_org_active (organisation_id, is_active)`.

### 4.5 `recipient_capacities`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK → `organisations(id)` |
| `zone_id` | `uuid` | YES | FK → `zones(id)` |
| `unit` | `food_unit` | NO | Unit tracked (no cross-unit auto-conversion) |
| `max_quantity` | `numeric(12,3)` | NO | `CHECK (max_quantity >= 0)` |
| `reserved_quantity` | `numeric(12,3)` | NO | `0 CHECK (reserved_quantity >= 0)` |
| `storage_condition` | `storage_condition` | YES | Optional cold/ambient split |
| `updated_by` | `uuid` | NO | FK → `users(id)` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |

Invariant: `CHECK (reserved_quantity <= max_quantity)` (enforced when `strict_capacity=true` via app check + constraint).
Indexes: `uq_rec_cap_org_unit_zone_storage UNIQUE NULLS NOT DISTINCT (organisation_id, unit, zone_id, storage_condition)`.

### 4.6 `food_listings`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK → `organisations(id)` (donor org) |
| `donor_id` | `uuid` | NO | FK → `users(id)` |
| `zone_id` | `uuid` | YES | FK → `zones(id)` |
| `title` | `text` | NO | `char_length(title) BETWEEN 3 AND 140` |
| `category` | `text` | NO | Validated against platform category config |
| `quantity` | `numeric(12,3)` | NO | `CHECK (quantity > 0)` |
| `unit` | `food_unit` | NO | |
| `estimated_meals` | `integer` | YES | `CHECK (estimated_meals IS NULL OR estimated_meals > 0)` (donor-only!) |
| `storage_condition` | `storage_condition` | NO | Synced with declaration |
| `prepared_at` | `timestamptz` | NO | `CHECK (prepared_at < expires_at)` |
| `expires_at` | `timestamptz` | NO | |
| `pickup_start_at` | `timestamptz` | NO | `CHECK (pickup_start_at < pickup_end_at)` |
| `pickup_end_at` | `timestamptz` | NO | `CHECK (pickup_end_at <= expires_at)` |
| `allergens_json` | `jsonb` | NO | `'[]'::jsonb` (mirrored from active declaration for fast SQL filter) |
| `allergens_none_confirmed` | `boolean` | NO | `false` |
| `latitude` / `longitude` | `double precision` | NO | Range check; rounded on cross-org browse |
| `coarse_area_label` | `text` | YES | e.g., `"Indiranagar East"` (safe before claim) |
| `exact_address` | `text` | NO | Redacted until authorized reservation/task |
| `pickup_instructions` | `text` | YES | Redacted until authorized reservation/task |
| `notes` | `text` | YES | Redacted internal notes until authorized |
| `photo_object_key` | `text` | YES | MinIO key (presigned GET) |
| `status` | `listing_status` | NO | `'draft'` |
| `version` | `integer` | NO | `1` (bumped on every update/transition) |
| `published_at` | `timestamptz` | YES | |
| `closed_at` | `timestamptz` | YES | |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | Soft delete (`draft` only via API) |

Constraints: `CHECK (status = 'draft' OR jsonb_array_length(allergens_json) > 0 OR allergens_none_confirmed = true)`.
Indexes:
- `idx_listings_org_status_exp (organisation_id, status, expires_at)`
- `idx_listings_status_pickup (status, pickup_start_at, pickup_end_at) WHERE deleted_at IS NULL`
- `idx_listings_published_exp_id (expires_at ASC, id ASC) WHERE status = 'published' AND deleted_at IS NULL` (cursor + expiry sweep)
- `idx_listings_cat_geo (status, category, latitude, longitude) WHERE status = 'published' AND deleted_at IS NULL`
- `idx_listings_allergens_gin GIN (allergens_json) WHERE status = 'published'` (allergen exclusion filter)
- Optional v2 PostGIS: `location geography(Point,4326)` + `USING GiST (location)`.

### 4.7 `food_safety_declarations`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `listing_id` | `uuid` | NO | UNIQUE FK → `food_listings(id)` ON DELETE CASCADE |
| `prepared_at` | `timestamptz` | NO | |
| `expires_at` | `timestamptz` | NO | `CHECK (expires_at > prepared_at)` |
| `storage_condition` | `storage_condition` | NO | |
| `allergens_json` | `jsonb` | NO | |
| `allergens_none_confirmed` | `boolean` | NO | `false` |
| `allergen_other_text` | `text` | YES | Required if `'other'` in `allergens_json` |
| `handling_notes` | `text` | YES | Max 500 chars |
| `declaration_text_version` | `text` | NO | e.g., `'2026-12-v1'` |
| `declaration_accepted` | `boolean` | NO | `false` |
| `accepted_at` | `timestamptz` | YES | Set server-side when accepted |
| `accepted_by` | `uuid` | YES | FK → `users(id)` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |

Constraint: `CHECK (jsonb_array_length(allergens_json) > 0 OR allergens_none_confirmed = true OR declaration_accepted = false)`.

### 4.8 `reservations`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `listing_id` | `uuid` | NO | FK → `food_listings(id)` |
| `recipient_organisation_id` | `uuid` | NO | FK → `organisations(id)` |
| `reserved_by` | `uuid` | NO | FK → `users(id)` |
| `status` | `reservation_status` | NO | `'active'` |
| `reserved_at` | `timestamptz` | NO | `now()` |
| `expires_at` | `timestamptz` | NO | Hold/pickup expiry (`min(listing.pickup_end_at, reserved_at + 2h)` configurable) |
| `cancelled_at` | `timestamptz` | YES | |
| `cancelled_by` | `uuid` | YES | FK → `users(id)` |
| `cancellation_reason` | `text` | YES | |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |

Critical Indexes:
- **`uq_active_reservation_per_listing UNIQUE (listing_id) WHERE status = 'active'`** (hard guarantee against duplicate active claims)
- `idx_reservations_recipient_status (recipient_organisation_id, status, reserved_at DESC)`
- `idx_reservations_exp (status, expires_at) WHERE status = 'active'`

### 4.9 `pickup_tasks`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `listing_id` | `uuid` | NO | FK → `food_listings(id)` |
| `reservation_id` | `uuid` | NO | FK → `reservations(id)` |
| `recipient_organisation_id` | `uuid` | NO | FK → `organisations(id)` |
| `volunteer_id` | `uuid` | NO | FK → `users(id)` |
| `assigned_by` | `uuid` | NO | FK → `users(id)` |
| `status` | `pickup_task_status` | NO | `'assigned'` |
| `version` | `integer` | NO | `1` (guards accept-after-reassign race!) |
| `pickup_window_start` | `timestamptz` | NO | |
| `pickup_window_end` | `timestamptz` | NO | `CHECK (pickup_window_end > pickup_window_start)` |
| `accept_deadline_at` | `timestamptz` | NO | Default `min(now()+15m, pickup_window_end)` |
| `assigned_at` | `timestamptz` | NO | `now()` |
| `accepted_at` / `rejected_at` / `arrived_at` / `collected_at` / `delivered_at` / `failed_at` / `reassigned_at` / `cancelled_at` | `timestamptz` | YES | |
| `failure_reason` | `text` | YES | |
| `superseded_by_task_id` | `uuid` | YES | Self-FK → `pickup_tasks(id)` on reassign |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |

Critical Indexes:
- **`uq_open_pickup_task_per_listing UNIQUE (listing_id) WHERE status IN ('assigned','accepted','arrived','collected')`**
- `idx_pickup_tasks_volunteer_status (volunteer_id, status, pickup_window_start)`
- `idx_pickup_tasks_deadline (status, accept_deadline_at) WHERE status = 'assigned'`
- `idx_pickup_tasks_missed (status, pickup_window_end) WHERE status IN ('assigned','accepted','arrived')`

### 4.10 `handoff_proofs`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `pickup_task_id` | `uuid` | NO | FK → `pickup_tasks(id)` |
| `listing_id` | `uuid` | NO | FK → `food_listings(id)` |
| `type` | `proof_type` | NO | |
| `object_key` | `text` | NO | UNIQUE (`storage key in private bucket`) |
| `mime_type` | `text` | NO | `'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'` |
| `byte_size` | `integer` | NO | `CHECK (byte_size > 0 AND byte_size <= 5242880)` |
| `checksum_sha256` | `char(64)` | NO | Lowercase hex SHA-256 |
| `uploaded_by` | `uuid` | NO | FK → `users(id)` |
| `confirmed_at` | `timestamptz` | YES | NULL until HEAD check succeeds |
| `created_at` | `timestamptz` | NO | `now()` |

Critical Index: **`uq_proof_dedupe UNIQUE (pickup_task_id, type, checksum_sha256)`** (stops double proof upload!).

### 4.11 `availability`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK → `organisations(id)` |
| `volunteer_id` | `uuid` | NO | FK → `users(id)` |
| `weekday` | `smallint` | NO | `CHECK (weekday BETWEEN 0 AND 6)` (0=Sun) |
| `start_time` | `time` | NO | Local org timezone |
| `end_time` | `time` | NO | `CHECK (end_time > start_time)` |
| `zone_id` | `uuid` | YES | FK → `zones(id)` |
| `is_active` | `boolean` | NO | `true` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | |

Index: `idx_avail_org_day (organisation_id, weekday, start_time, end_time) WHERE is_active = true AND deleted_at IS NULL`; `idx_avail_vol (volunteer_id, weekday)`.

### 4.12 `match_recommendations`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `listing_id` | `uuid` | NO | FK → `food_listings(id)` ON DELETE CASCADE |
| `target_type` | `match_target_type` | NO | `'organisation'` or `'volunteer'` |
| `target_id` | `uuid` | NO | Org ID or Volunteer User ID |
| `score` | `numeric(5,4)` | NO | `CHECK (score >= 0 AND score <= 1)` |
| `formula_version` | `text` | NO | `'v1.0.0'` |
| `explanation_json` | `jsonb` | NO | Full breakdown (see [MATCHING-AND-FOOD-SAFETY.md](./MATCHING-AND-FOOD-SAFETY.md#53-stored-explanation-json-match_recommendationsexplanation_json)) |
| `rank` | `smallint` | NO | `>= 1` |
| `advisory_only` | `boolean` | NO | `true` (`CHECK (advisory_only = true)`) |
| `computed_at` | `timestamptz` | NO | `now()` |
| `expires_at` | `timestamptz` | NO | Matches `listing.expires_at` |

Indexes: `uq_match_listing_target_ver UNIQUE (listing_id, target_type, target_id, formula_version)`; `idx_match_listing_score (listing_id, target_type, score DESC)`.

### 4.13 `impact_events` (Immutable Audit + Impact Ledger)
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `event_key` | `text` | NO | UNIQUE (idempotency key e.g. `expire:<listingId>`) |
| `listing_id` | `uuid` | NO | FK → `food_listings(id)` |
| `organisation_id` | `uuid` | NO | Donor org ID |
| `recipient_organisation_id` | `uuid` | YES | Recipient org ID when applicable |
| `event_type` | `text` | NO | e.g., `listing.published`, `listing.reserved`, `listing.expired`, `listing.reservation_cancelled`, `task.delivered`, `listing.closed` |
| `previous_status` | `text` | YES | |
| `next_status` | `text` | YES | |
| `reason` | `text` | YES | |
| `quantity` | `numeric(12,3)` | YES | Snapshot at event time |
| `unit` | `food_unit` | YES | Snapshot at event time |
| `estimated_meals` | `integer` | YES | Donor-only snapshot (NULL if unprovided) |
| `actor_id` | `uuid` | YES | FK → `users(id)` (NULL for system/worker) |
| `occurred_at` | `timestamptz` | NO | `now()` |
| `metadata_json` | `jsonb` | NO | `'{}'` (no donor phone/email) |

Indexes: `idx_impact_listing_time (listing_id, occurred_at ASC)`; `idx_impact_type_time (event_type, occurred_at DESC)`; `idx_impact_org_time (organisation_id, occurred_at DESC)`.

### 4.14 `notifications`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `user_id` | `uuid` | NO | FK → `users(id)` |
| `organisation_id` | `uuid` | YES | FK → `organisations(id)` |
| `channel` | `text` | NO | `'in_app' | 'email'` |
| `event_type` | `text` | NO | |
| `dedupe_key` | `text` | NO | UNIQUE (`user_id:event_id:channel`) |
| `title` | `text` | NO | |
| `body` | `text` | NO | Minimal PII |
| `resource_type` / `resource_id` | `text` / `uuid` | YES | Deep link target |
| `read_at` | `timestamptz` | YES | |
| `sent_at` | `timestamptz` | YES | SMTP ack for email |
| `created_at` | `timestamptz` | NO | `now()` |

Indexes: `idx_notif_user_unread (user_id, created_at DESC) WHERE read_at IS NULL AND channel = 'in_app'`.

### 4.15 `refresh_sessions`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `user_id` | `uuid` | NO | FK → `users(id)` ON DELETE CASCADE |
| `family_id` | `uuid` | NO | Reuse detection group |
| `token_hash` | `char(64)` | NO | UNIQUE SHA-256 of opaque refresh token |
| `user_agent` | `text` | YES | Truncated <=256 |
| `ip_hash` | `char(64)` | YES | Salted SHA-256 |
| `expires_at` | `timestamptz` | NO | |
| `revoked_at` | `timestamptz` | YES | |
| `replaced_by_session_id` | `uuid` | YES | Self-FK |
| `created_at` | `timestamptz` | NO | `now()` |

Indexes: `idx_refresh_family (family_id)`; `idx_refresh_expires (expires_at)`.

### 4.16 `outbox_events`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `aggregate_type` | `text` | NO | `'food_listing' | 'reservation' | 'pickup_task'` |
| `aggregate_id` | `uuid` | NO | |
| `event_type` | `text` | NO | e.g., `reservation.created` |
| `payload_json` | `jsonb` | NO | Minimal IDs & safe fields (no raw PII/secrets) |
| `status` | `outbox_status` | NO | `'pending'` |
| `attempts` | `integer` | NO | `0` |
| `max_attempts` | `integer` | NO | `5` |
| `locked_until` | `timestamptz` | YES | Lease for crash recovery |
| `next_attempt_at` | `timestamptz` | NO | `now()` |
| `dispatched_at` | `timestamptz` | YES | |
| `last_error` | `text` | YES | Truncated error string |
| `created_at` | `timestamptz` | NO | `now()` |

Index: `idx_outbox_pending (status, next_attempt_at) WHERE status IN ('pending','processing')`.

### 4.17 `idempotency_keys`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | YES | FK → `organisations(id)` (NULL allowed for non-org auth routes) |
| `user_id` | `uuid` | NO | FK → `users(id)` |
| `idempotency_key` | `text` | NO | `char_length BETWEEN 8 AND 128` |
| `http_method` | `text` | NO | |
| `route_path` | `text` | NO | |
| `request_hash` | `char(64)` | NO | SHA-256 of canonical JSON body (mismatch → `422 IDEMPOTENCY_KEY_REUSED`) |
| `response_status` | `smallint` | YES | NULL while in-flight |
| `response_body_json` | `jsonb` | YES | |
| `locked_until` | `timestamptz` | NO | 30s in-flight lock (`409` on concurrent duplicate) |
| `expires_at` | `timestamptz` | NO | `now() + interval '24 hours'` |
| `created_at` | `timestamptz` | NO | `now()` |

Index: `uq_idemp_scope UNIQUE (user_id, organisation_id, idempotency_key, http_method, route_path)`; `idx_idemp_exp (expires_at)`.

### 4.18 `sse_events`
| Column | Type | Null | Default / Constraints |
|---|---|---|---|
| `id` | `bigserial` | NO | PK (sent as SSE `id:` line) |
| `event_type` | `text` | NO | e.g., `listing.updated`, `task.assigned`, `listing.expiring` |
| `channel_org_id` | `uuid` | YES | Target org scope |
| `channel_user_id` | `uuid` | YES | Target user scope (e.g., volunteer) |
| `platform_broadcast` | `boolean` | NO | `false` (admin/platform feeds) |
| `payload_json` | `jsonb` | NO | Strictly PII-safe minimal payload |
| `created_at` | `timestamptz` | NO | `now()` |

Indexes: `idx_sse_org_id (channel_org_id, id)`; `idx_sse_user_id (channel_user_id, id)`; `idx_sse_created (created_at)` (24h pruning).

## 5. State Machines

### 5.1 `food_listings.status` (11 States)

| From | To | Trigger / Actor | Guard Conditions | Side Effects (same tx) |
|---|---|---|---|---|
| `draft` | `published` | Donor / Org Admin | Valid safety declaration (`accepted=true`), `expires_at > NOW()+15m`, `pickup_end_at <= expires_at`, `quantity > 0`, allergen confirmed | Set `published_at`, bump `version`, write `impact_events`, `outbox_events` (`matching`), `sse_events` |
| `draft` | *(soft delete)* | Donor / Org Admin | `status = 'draft'` only | Set `deleted_at` |
| `published` | `reserved` | NGO / Kitchen / Org Admin | `FOR UPDATE`, `status='published'`, `expires_at > NOW()`, `pickup_end_at > NOW()`, active org, capacity check | Insert active `reservations`, bump `version`, reserve capacity if tracked, emit outbox+SSE+impact |
| `published` | `expired` | Expiry worker or reserve-time check | `expires_at <= NOW()` OR `pickup_end_at <= NOW()` | Bump `version`, unique `impact_events` (`expire:<id>`), emit outbox+SSE |
| `reserved` | `pickup_assigned` | NGO / Kitchen / Org Admin | Active reservation exists, valid eligible volunteer, unexpired | Insert `pickup_tasks(assigned)`, bump `version`, notify volunteer via outbox+SSE |
| `reserved` | `reservation_cancelled` → `published` | Reserving Org / Platform Admin | `expires_at > NOW() AND pickup_end_at > NOW()` | Mark reservation `cancelled`, release capacity, write transient `reservation_cancelled` impact+outbox, persist `published`, trigger re-matching |
| `reserved` | `reservation_cancelled` → `expired` | Reserving Org / Platform Admin | `expires_at <= NOW() OR pickup_end_at <= NOW()` | Mark reservation `cancelled`, release capacity, write `reservation_cancelled` + `expired` impact, persist `expired` |
| `reserved` | `expired` | Expiry worker | `expires_at <= NOW()` while still uncollected | Cancel active reservation, release capacity, persist `expired`, notify donor+recipient |
| `pickup_assigned` | `reservation_cancelled` → `published`/`expired` | Reserving Org / Platform Admin | Task not yet `collected` | Cancel active `pickup_task`, cancel reservation, release capacity, then re-open (`published`) or expire (`expired`) |
| `pickup_assigned` | `collected` | Assigned Volunteer | Active task is `arrived` (or `accepted`→`arrived`→`collected`) | Update task `collected`, listing `collected`, bump `version`, emit impact+outbox+SSE |
| `pickup_assigned` | `pickup_failed` | Volunteer / Donor / Coordinator / Escalation Worker | Missed window, donor no-show, unsafe/spoiled on inspection | Mark task `failed`, listing `pickup_failed`, record `failure_reason`, alert donor/admin |
| `pickup_failed` | `pickup_assigned` | Coordinator (retry before expiry) | `expires_at > NOW() + 15m`, new task created | Create replacement task, mark old `reassigned`, listing `pickup_assigned` |
| `pickup_failed` | `expired` | Expiry worker | `expires_at <= NOW()` | Cancel active reservation, terminal `expired` |
| `collected` | `delivered` | Assigned Volunteer (or Recipient Confirm) | At least 1 confirmed `delivery_photo` proof attached (configurable flag `REQUIRE_DELIVERY_PROOF=true`) | Mark task `delivered`, listing `delivered`, mark reservation `fulfilled`, emit impact+outbox+SSE |
| `collected` | `delivery_failed` | Volunteer / Recipient / Admin | Spoilage in transit, recipient closed/refused | Mark task `failed`, listing `delivery_failed`, record reason, alert admin+donor |
| `delivered` | `closed` | Donor / Org Admin (or auto-close after 48h) | `status = 'delivered'` | Set `closed_at`, finalize `listing.closed` impact event |

Terminal states: `closed`, `expired`, `delivery_failed`. (Note: `pickup_failed` may retry once if unexpired or transition to `expired` / `reservation_cancelled`.)

### 5.2 `pickup_tasks.status` (9 States)

| From | To | Actor / Trigger | Guard |
|---|---|---|---|
| *(new)* | `assigned` | Recipient Coordinator / Org Admin | Listing `reserved` or `pickup_failed` (unexpired), volunteer active + available |
| `assigned` | `accepted` | Assigned Volunteer | `version` match, `NOW() <= accept_deadline_at`, task not reassigned/cancelled |
| `assigned` | `rejected` | Assigned Volunteer | `version` match; leaves listing `reserved` for new assignment |
| `assigned` / `accepted` | `reassigned` | Coordinator / Escalation Worker | Atomically creates new `assigned` task (`superseded_by_task_id` set), bumps old `version` (blocks stale accept!) |
| `assigned` / `accepted` | `cancelled` | Coordinator / Admin | Reservation cancelled or listing expired |
| `accepted` | `arrived` | Assigned Volunteer | Within pickup window (or grace period) |
| `arrived` | `collected` | Assigned Volunteer | Donor handoff acknowledged (optional `pickup_photo`) |
| `collected` | `delivered` | Assigned Volunteer | Delivery proof confirmed (`handoff_proofs.confirmed_at IS NOT NULL`) |
| `assigned` / `accepted` / `arrived` / `collected` | `failed` | Volunteer / Donor / Coordinator / Worker | Reason required; triggers `pickup_failed` (pre-collect) or `delivery_failed` (post-collect) |

## 6. Concurrency Pattern — Atomic Reservation SQL Flow

```sql
BEGIN;
-- 1. Lock idempotency row or detect duplicate/in-flight request
-- 2. Lock target listing row exclusively
SELECT id, status, version, expires_at, pickup_end_at, category, quantity, unit, storage_condition, organisation_id
FROM food_listings
WHERE id = $1 AND deleted_at IS NULL
FOR UPDATE;
-- App checks:
--   missing -> 404 LISTING_NOT_FOUND
--   status = 'expired' OR (status = 'published' AND (expires_at <= NOW() OR pickup_end_at <= NOW())) -> 410 LISTING_EXPIRED
--   status != 'published' -> 409 LISTING_ALREADY_RESERVED / INVALID_STATE_TRANSITION
--   self-org (organisation_id = $recipientOrgId) -> 422 CANNOT_RESERVE_OWN_LISTING
--   safety declaration incomplete -> 422 SAFETY_DECLARATION_INCOMPLETE
--   strict_capacity insufficient -> 409 INSUFFICIENT_CAPACITY
-- 3. Insert active reservation (guarded by uq_active_reservation_per_listing)
INSERT INTO reservations (listing_id, recipient_organisation_id, reserved_by, status, expires_at)
VALUES ($1, $2, $3, 'active', LEAST($pickup_end_at, NOW() + interval '2 hours'))
RETURNING id;
-- 4. Update listing status + optimistic version
UPDATE food_listings SET status = 'reserved', version = version + 1, updated_at = NOW()
WHERE id = $1 AND status = 'published' AND version = $expected_version;
-- 5. Append impact_events, outbox_events, sse_events, update idempotency_keys
COMMIT;
```

Expiry worker uses `SELECT id FROM food_listings WHERE status IN ('published','reserved') AND expires_at <= NOW() AND deleted_at IS NULL ORDER BY expires_at ASC LIMIT 200 FOR UPDATE SKIP LOCKED` to process 10,000-row batches cleanly across parallel workers without double-expiry (`event_key = 'expire:' || id` unique constraint guarantees single expiry event).

## 7. Retention, Archival & Migrations

- `sse_events`: prune rows older than `24h` (hourly `cleanup` job).
- `idempotency_keys`: prune rows older than `24h`.
- `refresh_sessions`: prune expired/revoked rows older than `30d`.
- `outbox_events`: prune `dispatched` rows older than `14d`; retain `failed` rows for investigation.
- `handoff_proofs` / temp uploads: delete unconfirmed orphan MinIO objects older than `24h`; confirmed proof retention `180d` local policy (configurable).
- `impact_events` / `food_listings` / `reservations`: retained indefinitely in anonymised/soft-deleted form for impact audit.
- **Drizzle Kit migration workflow**:
  - Schema source: `apps/api/src/db/schema/*.ts`
  - Generate: `pnpm drizzle-kit generate` (committed SQL files under `apps/api/drizzle/`)
  - Apply: `pnpm db:migrate` (runs `drizzle-kit migrate` / programmatic migrator at deploy/start)
  - Never run `push` in shared/prod environments; custom partial indexes & SQL CHECKs live directly in Drizzle schema + SQL migration files.
