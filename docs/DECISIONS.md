# FoodRescue — Architecture Decision Records (DECISIONS.md)

> Records concrete technical choices, conflict resolutions against [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md), alternatives rejected, and trade-offs.

## Summary Table

| ADR | Date | Decision | Status |
|---|---|---|---|
| ADR-001 | 2026-12-22 | Modular monolith (`apps/api` + `apps/worker`) on Fastify + TypeScript | Accepted |
| ADR-002 | 2026-12-22 | Shared stack: React/Vite/Tailwind, Drizzle + PG16, Redis/BullMQ, Zod, MinIO, Mailpit, Leaflet | Accepted |
| ADR-003 | 2026-12-22 | Optional PostGIS — v1 uses Haversine + bbox btree index | Accepted |
| ADR-004 | 2026-12-22 | Single-unit reservation lock (`FOR UPDATE` + partial unique index); no partial-lot splitting in v1 | Accepted |
| ADR-005 | 2026-12-22 | `410 Gone` for expired listing reserve vs `409 Conflict` for already-reserved/version mismatch | Accepted |
| ADR-006 | 2026-12-22 | `reservation_cancelled` re-opens listing to `published` if unexpired, else `expired` | Accepted |
| ADR-007 | 2026-12-22 | Deterministic advisory matching (`0.30/0.25/0.20/0.15/0.10`) — no AI safety decisions | Accepted |
| ADR-008 | 2026-12-22 | Separate `quantity` + `unit` and nullable donor-provided `estimated_meals` (no auto-conversion) | Accepted |
| ADR-009 | 2026-12-22 | Transactional outbox + DB-persisted `sse_events` for replay; Redis Pub/Sub for live fanout | Accepted |
| ADR-010 | 2026-12-22 | Argon2id + HTTP-only JWT access (15m) + rotating refresh sessions (7d) | Accepted |

---

## ADR-001 — Modular Monolith + Separate Worker Process
- **Problem**: Balance maintainability, transactional consistency, and job isolation for a ₹0 portfolio/MVP build.
- **Choice**: One TypeScript monorepo (`pnpm` workspaces) with `apps/api` (Fastify), `apps/worker` (BullMQ + outbox relay), `apps/web` (mobile-first responsive SPA/PWA-ready; omits separate `apps/mobile-pwa` for v1), `packages/{contracts,config,ui}`.
- **Alternatives**: Microservices (rejected: distributed tx overhead for reserve+outbox+audit), Express (rejected: weaker native schema typing/Swagger speed than Fastify), single API+worker process (rejected: heavy expiry sweeps starve HTTP event loop).
- **Consequences**: Strong ACID guarantees and fast local dev; future service extraction possible along `apps/api/src/modules/*` boundaries.

## ADR-002 — Shared Free Stack Selection
- **Problem**: Playbook allows Prisma or Drizzle, Express or Fastify, Jest or Vitest, k6 or autocannon; pick one of each.
- **Choice**: React + Vite + Tailwind CSS; Node.js 22 LTS + Fastify; Drizzle ORM + Drizzle Kit + PostgreSQL 16; Redis 7 + BullMQ; Zod (`fastify-type-provider-zod`) + `@fastify/swagger`; Pino; MinIO (S3-compatible); Mailpit; Leaflet + OpenStreetMap; Vitest + Supertest + Playwright; k6; Docker Compose.
- **Alternatives**: Prisma (heavier query engine binary, less transparent raw `FOR UPDATE` SQL locks), Jest (slower TS/ESM), paid maps/SMS/S3 (violates ₹0 rule).
- **Consequences**: SQL-explicit transactions and partial unique indexes via Drizzle; single Zod source of truth for runtime validation, TS types, and OpenAPI schema.

## ADR-003 — Haversine + Bounding-Box Prefilter (PostGIS Optional)
- **Problem**: Need nearby listing search & distance scoring within 25 km service radius without mandatory GIS image complexity.
- **Choice**: Store `latitude`/`longitude` (`double precision`) with btree index `(status, latitude, longitude)`. Query bounding box `[lat ± dLat, lng ± dLng]` then exact Haversine distance. Keep PostGIS as documented v2 upgrade if polygon zones or >500k geo listings appear.
- **Alternatives**: Mandatory PostGIS from day 1 (adds image/migration/local Windows setup friction while simple radius queries fit bbox+Haversine cleanly at 50k rows).
- **Consequences**: Fast indexed search with zero extension deps; polygon zone matching deferred (v1 zones store center lat/lng + `radius_km`).

## ADR-004 — Atomic Single-Active-Reservation Strategy
- **Problem**: Spec §7 notes "one active reservation per listing unless listing supports partial quantities". Need rock-solid race prevention.
- **Choice**: v1 supports whole-listing reservation only. Enforce via `SELECT ... FROM food_listings WHERE id = $1 FOR UPDATE`, re-check status & timestamps, AND DB partial unique index `UNIQUE (listing_id) WHERE status = 'active'` on `reservations`, plus `version` optimistic increment. No external calls inside transaction.
- **Alternatives**: Optimistic locking only (unnecessary retry storms under 100 concurrent reserves), Redis distributed lock (split-brain risk, weaker than DB ACID).
- **Consequences**: Zero duplicate active reservations guaranteed by PostgreSQL even across multiple API replicas. Partial-quantity lots deferred to v2 (`remaining_quantity` + allocation table).

## ADR-005 — Conflict Resolution: `410 Gone` for Expired Listing Reserve
- **Problem**: Source spec §8 specifies "`409 Conflict` when a listing has already been reserved" but does not assign a code for reserving an **expired** listing.
- **Choice**: Return `409 Conflict` (`LISTING_ALREADY_RESERVED`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`) for contention/state conflicts, and **`410 Gone`** (`LISTING_EXPIRED`) when `status = 'expired'` OR (`status = 'published'` AND (`expires_at <= NOW()` OR `pickup_end_at <= NOW()`)).
- **Alternatives**: Return `409` for everything (blurs retryable contention vs permanent time expiration), `404` (misleading — listing exists in audit/history).
- **Consequences**: Clients display distinct UX ("Already claimed by another org — browse alternatives" vs "Listing expired — no longer safe to claim"). API contract documents exact code difference vs source spec.

## ADR-006 — Conflict Resolution: `reservation_cancelled` Transition Semantics
- **Problem**: Source spec §5 lists `reserved → reservation_cancelled` without specifying whether the listing can be claimed again.
- **Choice**: Inside one atomic cancellation transaction: set `reservations.status = 'cancelled'`, cancel any uncollected `pickup_task`, record transient `reservation_cancelled` event in `impact_events` + `outbox_events` + `sse_events`. If `expires_at > NOW() AND pickup_end_at > NOW()`, set `food_listings.status = 'published'` (re-open for rescue, bump `version`, trigger matching); else set `food_listings.status = 'expired'` (terminal).
- **Alternatives**: Make `reservation_cancelled` permanently terminal (wastes usable food before expiry).
- **Consequences**: Maximizes rescued food safely while keeping full audit trace that a cancellation occurred. Same rule documented in `PRD.md`, `DATA-MODEL.md`, `API-CONTRACT.md`.

## ADR-007 — Deterministic Advisory Matching & Formula Reconciliation
- **Problem**: Source spec §5 mentions 7 factors (including organisation preference & volunteer availability) while §9 specifies a 5-weight formula (`0.30/0.25/0.20/0.15/0.10`).
- **Choice**: Preserve exact §9 weights (`0.30` distance, `0.25` expiry urgency, `0.20` capacity, `0.15` category, `0.10` workload). Model **volunteer availability** as a hard eligibility gate before scoring volunteer candidates. Treat **organisation preference** as a secondary tie-breaker for equal scores (NOT altering the 5 weights). All safety checks (expiry, allergen declaration, pickup window) are hard deterministic gates. Matching is **advisory only** — human coordinator must confirm.
- **Alternatives**: Invent new weights summing to 1.0 (deviates from spec §9), AI/LLM ranking (unsafe/opaque/slow/non-deterministic).
- **Consequences**: Transparent stored `explanation_json` per recommendation; safe offline operation with zero LLM dependency.

## ADR-008 — Separate Quantity/Unit vs Donor-Provided Estimated Meals
- **Problem**: Mixing kg, litres, trays, and packets into fake "meals rescued" metrics causes misleading impact reporting.
- **Choice**: Require `quantity > 0` + explicit `unit` enum. Store `estimated_meals` as nullable positive integer entered **only by donor** — never auto-converted from weight/volume/trays. Dashboard reports totals grouped by `unit` and sums `estimated_meals` separately alongside count of listings missing estimates.
- **Alternatives**: Apply fixed 0.4 kg/meal heuristic (explicitly prohibited by authority guide — distorts soups/drinks/raw ingredients/packaging weight).
- **Consequences**: Honest, auditable impact metrics.

## ADR-009 — Transactional Outbox + Durable `sse_events` Table
- **Problem**: Source spec §11 requires SSE reconnect replay via `Last-Event-ID`, and playbook requires outbox atomicity.
- **Choice**: Commit business mutation + `impact_events` + `outbox_events` + `sse_events` (monotonic `bigserial id`) in the **same DB transaction**. Worker relays `outbox_events` to BullMQ and Redis Pub/Sub. On SSE reconnect, API queries `sse_events WHERE id > lastEventId` scoped to authorized user/org channels (24h retention); if `lastEventId` is older than retention or gap > 500 events, API emits `event: snapshot_required` with fresh state snapshot instruction.
- **Alternatives**: Redis Streams only (loses events if Redis crashes before flush or not written atomically with Postgres).
- **Consequences**: Zero silent gap between commit and reconnect replay; no exactly-once claim for external SMTP delivery.

## ADR-010 — Auth: Argon2id + HTTP-Only JWT + Refresh Rotation
- **Problem**: Secure multi-org browser auth without localStorage JWT XSS exposure.
- **Choice**: Hash passwords with Argon2id (OWASP params). Short-lived JWT access token (`15m`, HTTP-only cookie `fr_access`) + opaque refresh token (`7d`, HTTP-only cookie `fr_refresh`, `Path=/api/v1/auth`), stored SHA-256 hashed in `refresh_sessions` with `family_id` rotation and reuse detection (revoking entire family on replay). CSRF protected via `SameSite=Lax` + Origin header check on mutating routes + custom header `X-Requested-With` / double-submit optional for cross-origin.
- **Alternatives**: Bearer tokens in `localStorage` (XSS risk), server-only Redis sessions (couples API availability strictly to Redis for every read).
- **Consequences**: Stateless 15m reads, instant revocation on logout/suspension/reuse via DB refresh check + `users.status` / `token_version` check.
