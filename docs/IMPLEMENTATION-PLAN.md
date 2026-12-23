# FoodRescue — Implementation Plan (`IMPLEMENTATION-PLAN.md`)

> Milestones 1–6 aligned with [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md) (§14), [00-build-playbook.md](../../00-build-playbook.md), and [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md).
> **Current Status:** Implemented & CI-verified across `M1–M6` in GitHub Actions run `51319065552` (`70/70` Vitest tests, `5/5` Playwright visual/WCAG/live E2E, `5,000` synthetic listings `EXPLAIN ANALYZE`, and k6 smoke + 20-VU reserve contention). Local Windows Docker daemon was offline during M6 verification, so PG16/Redis7/MinIO/k6 runtime verification relies on CI Ubuntu containers.
>
> | Milestone | Status |
> |---|---|
> | M1 — Foundation, Auth, Orgs & Docker Setup | `[x]` Done (CI verified) |
> | M2 — Food Listings, Safety Declarations & Search | `[x]` Done (CI verified) |
> | M3 — Atomic Reservations, Capacity & Pickup State Machine | `[x]` Done (CI verified) |
> | M4 — Volunteer Assignment, Proofs, Workers & Notifications | `[x]` Done (CI verified) |
> | M5 — Advisory Matching, Leaflet Maps, SSE & Dashboards | `[x]` Done (CI verified) |
> | M6 — E2E, Accessibility, 5k Seed/EXPLAIN & k6 Contention | `[x]` Done (5k CI verified; 50k/500-VU local soak deferred) |

## Authority & Decision Log Reference

- Stack, `410` vs `409`, `reservation_cancelled` re-open, matching weights, meal separation: [DECISIONS.md](./DECISIONS.md) (ADR-001 through ADR-010).

## Milestone 1 — Foundation, Auth, Organisations & Docker Setup
- **Dependencies:** None (greenfield start inside `foodrescue/`).
- **Tasks:**
  - [ ] Scaffold pnpm workspace (`apps/api`, `apps/worker`, `apps/web`, `packages/contracts`, `packages/config`, `packages/ui`) with strict TSConfig, ESLint, Prettier, lockfile.
  - [ ] Add `infra/docker-compose.yml` (PostgreSQL 16, Redis 7, MinIO, Mailpit) + bucket init script + `.env.example`.
  - [ ] Implement `packages/config` Zod env validation (fail-fast; reject weak/dev secrets in `production`) + Pino logger with PII redaction.
  - [ ] Set up Drizzle ORM + Drizzle Kit; write initial migrations for `organisations`, `users`, `memberships`, `zones`, `refresh_sessions`, `idempotency_keys`, `outbox_events`, `sse_events`.
  - [ ] Implement `/health`, `/ready`, `/meta` (with food-safety disclaimer) and `@fastify/swagger` OpenAPI `/docs`.
  - [ ] Implement Argon2id auth (`/auth/register`, `/login`, `/refresh`, `/logout`, `/me`, `/switch-org`) with HTTP-only cookie JWT + refresh family rotation + reuse detection + CSRF Origin guard.
  - [ ] Implement org/membership/zone endpoints + RBAC & active-org guards.
  - [ ] Create dev-only seed script (`NODE_ENV !== 'production'` guard) with 7 demo accounts from `README.md`.
  - [ ] Add auth & cross-org isolation tests (SEC-02, SEC-03, SEC-05) + CI workflow (`typecheck`, `lint`, `build`, `test:unit`, `test:integration`).
- **Acceptance Criteria:** Fresh clone starts Compose, migrates, seeds, logs in all 6 roles, switches orgs, blocks cross-org reads/writes, rejects replayed refresh tokens.
- **Risks:** Windows Docker volume permissions, cookie `Secure` flag misconfig on localhost HTTP.
- **Exit Gate:** Record exact commands, migration/seed output, passing test counts, Swagger screenshot/check.

## Milestone 2 — Food Listings, Safety Declarations, Photo Upload & Search
- **Dependencies:** Milestone 1.
- **Tasks:**
  - [ ] Migrations for `food_listings`, `food_safety_declarations`, `impact_events` + geo/status/allergen GIN indexes.
  - [ ] Implement shared Zod schemas, allergen enum, and listing state machine guards in `packages/contracts` (keep `quantity`+`unit` separate from nullable `estimated_meals`).
  - [ ] Implement donor endpoints: create/edit/soft-delete draft, `POST /publish` (mandatory declaration + future expiry + allergen gate), donor photo presign/confirm (MinIO MIME magic-byte + 5 MB check).
  - [ ] Implement `GET /listings` with bbox + Haversine radius, category, storage, `exclude_allergens`, expiry filters, cursor pagination (`(expires_at, id)`).
  - [ ] Implement allowlist PII redaction serializer (SEC-01) so cross-org browse never leaks donor phone/email/exact address/notes.
  - [ ] Implement minimal Donor listing form (mandatory safety disclaimer checkbox + allergen checklist) & NGO `/discover` list view with expiry countdown badges (color+text+icon).
  - [ ] Unit + integration tests (INT-01, SEC-01, state transitions).
- **Acceptance Criteria:** Cannot publish without complete safety declaration or future expiry; `estimated_meals` stays `null` if blank; cross-org browse hides PII.
- **Risks:** Timezone bugs comparing client local dates vs UTC `timestamptz`; slow bbox query without matching composite index.
- **Exit Gate:** `EXPLAIN ANALYZE` check on browse query + passing safety/redaction tests.

## Milestone 3 — Atomic Reservations, Recipient Capacity & Pickup State Machine
- **Dependencies:** Milestone 2.
- **Tasks:**
  - [ ] Migrations for `recipient_capacities`, `reservations`, `pickup_tasks` + partial unique indexes (`uq_active_reservation_per_listing`, `uq_open_pickup_task_per_listing`).
  - [ ] Implement `Idempotency-Key` middleware/store (body SHA-256 hash check, replay header, concurrent in-flight `409`).
  - [ ] Implement `POST /listings/:id/reserve` (`FOR UPDATE` lock, `409` already reserved, `410` expired, capacity check, atomic `impact_events` + `outbox_events` + `sse_events`).
  - [ ] Implement `POST /listings/:id/cancel-reservation` (re-open to `published` if unexpired else `expired`; cancels uncollected task).
  - [ ] Implement `POST /listings/:id/close`, `POST /report-pickup-failed`, `PUT /organisations/:id/capacity`.
  - [ ] Implement `pickup_tasks` state machine API endpoints (`assign`/`reassign`, `accept`, `reject`, `arrive`, `collect`, `deliver`, `fail`) with `version` guard.
  - [ ] Write concurrency tests CON-01 (100 concurrent reserves), CON-02 (expiry vs reserve race), CON-03 (accept after reassign), CON-05 (cancel unexpired/expired), INT-02, INT-03.
  - [ ] Wire NGO reserve modal (handles `409`/`410` clearly) & active reservations view.
- **Acceptance Criteria:** 100 concurrent reserves produce exactly 1 `201` and 99 `409`; expired reserve returns `410`; zero duplicate active reservations.
- **Risks:** Deadlocks if multiple tables locked in inconsistent order (rule: always lock `idempotency_keys` → `food_listings` → `reservations` → `pickup_tasks` → `recipient_capacities`).
- **Exit Gate:** All concurrency integration tests green against real PG16.

## Milestone 4 — Volunteer Assignment, Proofs, Background Workers & Notifications
- **Dependencies:** Milestone 3.
- **Tasks:**
  - [ ] Migrations for `availability`, `handoff_proofs`, `notifications`.
  - [ ] Build `apps/worker` with BullMQ queues (`expiry`, `matching` stub, `notifications`, `pickup`, `analytics`, `cleanup`), `*-dlq`, and `outbox-relay` (`FOR UPDATE SKIP LOCKED` lease recovery).
  - [ ] Implement idempotent `expiry` sweeper (`event_key = expire:<id>`) handling both `published` and stale uncollected `reserved` listings.
  - [ ] Implement `pickup` escalation delayed jobs (accept deadline + missed pickup window) and `cleanup` orphan upload/expired token/SSE pruning.
  - [ ] Implement volunteer availability APIs & mobile-first `/volunteer/tasks` + task execution stepper (`390×844`).
  - [ ] Implement proof upload presign + SHA-256 dedup (`uq_proof_dedupe`) + MinIO `HEAD`/magic-byte `/confirm` + authorized 5m GET presign.
  - [ ] Implement in-app notifications inbox + Mailpit SMTP dispatch + DLQ list/replay CLI script.
  - [ ] Tests: CON-04 (double proof upload), SEC-04 (MIME spoof), WRK-01..04 (double expiry, crash recovery, outbox lease, DLQ replay).
- **Acceptance Criteria:** Delivery proof required before `delivered` (configurable); double upload rejected `409`; duplicate expiry job creates 1 event; Mailpit captures emails without blocking core flows when stopped.
- **Risks:** SMTP crash causing duplicate email (documented at-least-once; in-app deduped).
- **Exit Gate:** Kill/restart worker mid-job smoke check + Mailpit verification + passing worker tests.

## Milestone 5 — Advisory Matching, Leaflet Maps, SSE & Operations Dashboards
- **Dependencies:** Milestone 4.
- **Tasks:**
  - [ ] Migration for `match_recommendations` (`CHECK (advisory_only = true)`).
  - [ ] Implement deterministic hard gates + weighted scorer (`0.30/0.25/0.20/0.15/0.10`, `v1.0.0`) + `explanation_json` persistence in `matching` worker.
  - [ ] Implement `GET /listings/:id/matches` & UI expandable score breakdown panel + manual override on assign screen.
  - [ ] Implement `GET /events/stream` SSE handler with Redis Pub/Sub live fanout + `sse_events` `Last-Event-ID` replay + `snapshot_required` fallback + org-switch reconnect.
  - [ ] Add Leaflet + OpenStreetMap split list/map view on `/discover` and zone center-radius editor on `/org/zones` (list fallback if tiles unavailable).
  - [ ] Implement `/dashboard/donations`, `/dashboard/impact` (grouped by `unit` + separate donor-provided `estimated_meals` coverage), admin moderation (`suspend` org/user), categories config, exceptions view, anonymised CSV/JSON export with formula-injection escaping.
  - [ ] Tests: SSE-01/02, full matching unit matrix, dashboard impact aggregation test (no meal auto-conversion!).
- **Acceptance Criteria:** Coordinators see ranked advisory suggestions with transparent scores; SSE reconnect replays missed events; map failure does not break browsing.
- **Risks:** OSM tile throttling (keep configurable `TILE_URL`); SSE connection leaks (clean abort listener + 15s heartbeat).
- **Exit Gate:** Verify reconnect replay + all 6 role dashboards functional.

## Milestone 6 — Load Tests, E2E, Accessibility, Docs Polish & Demo
- **Dependencies:** Milestone 5.
- **Tasks:**
  - [ ] Write Playwright E2E golden path (`donor → ngo → volunteer → proof → donor close → impact`), dual-browser reserve race, and `@axe-core/playwright` WCAG 2.1 AA suite.
  - [ ] Build synthetic seed generator (`50,000` listings, `10,000` orgs/users) with clear non-prod flag.
  - [ ] Author k6 scripts (`tests/load/smoke.js`, `search-500.js`, `reserve-100.js`) and expiry batch harness (`10,000` expired rows).
  - [ ] Run benchmarks on documented local hardware; write measured output + `EXPLAIN ANALYZE` notes to `docs/performance/load-test-report.md` and update `PERFORMANCE.md`.
  - [ ] Update `README.md` status, checkboxes above with real evidence, and record 2-minute local demo walkthrough covering spec §15 script.
- **Acceptance Criteria:** Zero critical/serious Axe issues; measured numbers recorded honestly (no fabricated targets); fresh-dev README runbook verified.
- **Risks:** Hardware CPU/RAM limits on single laptop skewing 500-VU results (record exact specs & bottlenecks truthfully).
- **Exit Gate:** Final handoff report with exact passing/blocked tests, observed metrics, known limitations, and demo credentials.
