# FoodRescue — Test Plan (`TEST-PLAN.md`)

> References: [PRD.md](./PRD.md), [DATA-MODEL.md](./DATA-MODEL.md), [API-CONTRACT.md](./API-CONTRACT.md), [MATCHING-AND-FOOD-SAFETY.md](./MATCHING-AND-FOOD-SAFETY.md), [PERFORMANCE.md](./PERFORMANCE.md).
> **Status:** Test plan defined; **zero tests executed yet** (code not implemented).

## 1. Test Pyramid & Planned Tooling

| Layer | Tool | Scope | Target DB/Deps |
|---|---|---|---|
| Unit | Vitest | Matching formula, normalization, hard gates, expiry buffers, allergen checks, state machine guards, CSV formula escaping, PII redaction serializer | None (pure functions) |
| Integration | Vitest + Supertest | HTTP routes, auth/refresh rotation, Drizzle tx, partial unique indexes, MinIO presign/HEAD, outbox commits | Testcontainers / Docker PG16 + Redis 7 + MinIO |
| Concurrency & Race | Vitest (parallel `Promise.allSettled`) | 100-concurrent reserve, expiry vs reserve, accept-after-reassign, double proof upload, idempotency replay | Real PG16 (separate test DB) |
| Worker & Resilience | Vitest + BullMQ | Duplicate job execution, worker crash recovery, outbox relay lease recovery, DLQ routing & replay | Real PG16 + Redis 7 |
| E2E & A11y | Playwright + `@axe-core/playwright` | Full multi-role workflow, dual-browser reservation race, mobile volunteer viewport (`390×844`), WCAG 2.1 AA scan | Full Compose stack |
| Load / Smoke | k6 | Search p95, concurrent reserves, expiry batch soak | Seeded synthetic DB |

## 2. Unit Test Matrix

- **Matching scoring (`MATCHING-AND-FOOD-SAFETY.md`)**:
  - Exact weights sum to `1.00` (`0.30 + 0.25 + 0.20 + 0.15 + 0.10`).
  - `distance_score` boundary (`0 km → 1.0`, `max_radius_km → 0.0`, `> max → 0.0` clamped).
  - `expiry_urgency_score` boundary (`45m → 0.875`, `180m → 0.500`, `>= 360m → 0.000`).
  - `capacity_score` tracked sufficient (`1.0`), tight (`0.5`), untracked (`0.5` + note `unit_capacity_untracked`).
  - `category_score` preferred (`1.0`), secondary (`0.6`), incompatible (`0.0` excluded by gate).
  - `workload_score` (`0` active → `1.0`, at cap → `0.0`).
  - Tie-breaker order (`score DESC`, `preferred_pair DESC`, `distance_km ASC`, `target_id ASC`).
  - `explanation_json` includes `formula_version`, `advisory_only: true`, all inputs, raw/weighted sub-scores.
- **Hard eligibility gates**:
  - Expired listing, `< 30m` buffer, missing safety declaration, unconfirmed empty allergens, self-org, mismatched storage (`chilled` to ambient-only org), non-overlapping pickup window, volunteer at `max_concurrent_tasks`.
- **Quantity/meals invariant**:
  - Null `estimated_meals` stays `null` (assert no helper converts kg/trays/litres to meals!).
  - Impact reducer groups by `unit` and outputs exact `listingsWithEstimate` / `listingsWithoutEstimate`.
- **State machines**:
  - Every allowed & disallowed transition across 11 `food_listings` states and 9 `pickup_tasks` states.
- **Safety & redaction helpers**:
  - Browse serializer strips `phone`, `email`, `fullName`, `exactAddress`, `pickupInstructions`, `notes`, rounds coordinates to 3 decimals.
  - CSV sanitizer escapes `=CMD`, `+1`, `@sum`.

## 3. Integration, Concurrency & Security Scenarios (Critical)

| ID | Scenario | Setup / Action | Expected Result |
|---|---|---|---|
| INT-01 | Missing safety declaration blocks publish | Create draft without `allergens_none_confirmed` & empty `allergens` → `POST /publish` | `422 MISSING_ALLERGEN_DECLARATION`; listing stays `draft` |
| INT-02 | Reserve idempotency replay | `POST /reserve` twice with same `Idempotency-Key` & body | Both return `201` with identical `reservation.id`; second sets `X-Idempotent-Replay: true`; 1 DB row |
| INT-03 | Idempotency key body mismatch | Same `Idempotency-Key` on different body/listing | `422 IDEMPOTENCY_KEY_REUSED` |
| **CON-01** | **100 concurrent reservations** | Seed 1 `published` listing + 100 distinct NGOs; fire 100 parallel `POST /listings/:id/reserve` (unique keys) | **Exactly 1 `201 Created`**, **99 `409 Conflict` (`LISTING_ALREADY_RESERVED`)**, **0 `500`**, DB has **1** active reservation, **1** `listing.reserved` impact event, **1** outbox row |
| **CON-02** | **Expiry vs Reservation race** | Listing `expires_at = NOW() + 50ms`; fire concurrent reserve + expiry worker `expire_listing` | Either (a) reserve commits first → `201` + `reserved`, OR (b) expiry commits first → `410 LISTING_EXPIRED` + `expired`. **Never** both `active` reservation AND `expired` with orphaned state. |
| **CON-03** | **Accept after Reassign race** | Volunteer A has task v1 (`assigned`); coordinator reassigns to Volunteer B (task v1 → `reassigned`, version v2; creates task2); Volunteer A submits `POST /pickup-tasks/:task1/accept` (`expectedVersion: 1`) | Volunteer A receives `409 TASK_REASSIGNED`; task1 stays `reassigned`; task2 remains active for Volunteer B |
| **CON-04** | **Double proof upload** | Fire 2 parallel `POST /proofs` or `/confirm` with identical `(taskId, type, sha256)` | Exactly 1 proof row created; duplicate returns `409 DUPLICATE_PROOF` (or idempotent replay if same `Idempotency-Key`) |
| CON-05 | Cancel unexpired vs expired reservation | Cancel `reserved` listing with +2h expiry vs listing past `expires_at` | Unexpired → `published` (re-claimable, `reservation_cancelled` in `impact_events`); expired → `expired` (terminal) |
| **SEC-01** | **Cross-org PII leak** | NGO B calls `GET /listings?status=published` and `GET /listings/:id` before reserving | No `phone`, `email`, `exactAddress`, `pickupInstructions`, `notes`, or unrounded coords in JSON body |
| SEC-02 | Cross-org mutation denial | NGO B tries `PATCH /listings/:id`, `POST /cancel-reservation`, `GET /organisations/:orgA/capacity`, `GET /proofs/:id/download-url` | All return `403` or `404` |
| SEC-03 | Refresh token reuse detection | Replay rotated `fr_refresh` token | `401` + entire `family_id` revoked; subsequent refresh with valid child also `401` |
| SEC-04 | Proof MIME spoof | Upload HTML/EXE bytes declaring `image/jpeg` | `/confirm` rejects `415 UNSUPPORTED_MEDIA_TYPE`; unconfirmed row flagged for cleanup |
| SEC-05 | Suspended user token revocation | Admin suspends donor/volunteer → user calls protected route | Immediate `401` via `token_version` mismatch |
| **WRK-01** | **Expiry idempotency (double run)** | Enqueue `expire_listing` twice for same expired listing | Exactly **1** `impact_events` (`event_key = expire:<id>`) and **1** outbox event |
| WRK-02 | Notification worker crash after send | Simulate throw between SMTP send mock & DB `sent_at` update; retry | Worker retries safely; **1** in-app row (`dedupe_key`); email documented at-least-once |
| WRK-03 | Outbox lease recovery | Row stuck `processing` past `locked_until` | Second relay picks up via `FOR UPDATE SKIP LOCKED` and dispatches |
| WRK-04 | DLQ replay | Force SMTP failure 5x → job enters `notifications-dlq`; restore SMTP & replay | Job succeeds, row marked `sent_at`, DLQ cleared |
| SSE-01 | `Last-Event-ID` replay | Emit 5 events; disconnect; reconnect with `Last-Event-ID: <id_1>` | Receives exact events 2..5 in order without loss |
| SSE-02 | `Last-Event-ID` gap/expired | Reconnect with ID older than retention or >500 gap | Emits `event: snapshot_required` |

## 4. Playwright E2E & Accessibility Scenarios

1. **Primary Golden Path**: Donor creates listing with safety declaration (`estimated_meals` left blank for one, filled for another) → publishes → NGO sees nearby card (PII redacted, allergen chips visible) → reserves → exact address revealed → checks advisory volunteer match explanation → assigns volunteer → volunteer (mobile `390×844`) accepts → arrived → collected → uploads PNG proof → delivered → donor closes → dashboard shows qty grouped by unit + separate meal estimate coverage (`1 of 2 listings`).
2. **Dual-Browser Race**: Two independent browser contexts (`ngo.a`, `ngo.b`) click `Reserve` simultaneously → one transitions to active reservation, other sees clear `409` banner & alternative list.
3. **Expired Listing UX**: Reserve button disabled on expired card; direct API POST returns `410`.
4. **A11y Audit (`@axe-core/playwright`)**: Run on `/login`, `/donor/listings/new`, `/discover`, `/discover/listings/:id`, `/volunteer/tasks/:id`, `/recipient/capacity` — assert **0 critical/serious** WCAG 2.1 AA violations.

## 5. Planned Commands (Not Yet Runnable)

```bash
# Unit
pnpm test:unit

# Integration + concurrency + worker (requires Docker Compose test DB + Redis + MinIO)
pnpm test:integration
pnpm vitest run apps/api/test/concurrency/reserve-race.test.ts

# E2E + Axe a11y
pnpm exec playwright test tests/e2e/golden-path.spec.ts
pnpm exec playwright test tests/e2e/dual-reserve-race.spec.ts

# Load tests (see PERFORMANCE.md)
k6 run tests/load/smoke.js
k6 run tests/load/search-500.js
k6 run tests/load/reserve-100.js
```
