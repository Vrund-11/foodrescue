# FoodRescue — Architecture

> References: [PRD.md](./PRD.md), [DATA-MODEL.md](./DATA-MODEL.md), [API-CONTRACT.md](./API-CONTRACT.md), [DECISIONS.md](./DECISIONS.md), [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md).
> **Status:** Target design (application code not yet implemented).

## 1. Architectural Style

**Modular monolith** + separate **worker process** sharing one PostgreSQL 16 database, one Redis 7 instance, and one MinIO bucket (local S3-compatible). Microservices rejected for v1 (see [DECISIONS.md](./DECISIONS.md#adr-001)) because concurrency invariants (atomic reserve + outbox + audit) rely on single-DB ACID transactions.

```mermaid
flowchart LR
  Web["apps/web (React + Vite + Tailwind + Leaflet)"]
  API["apps/api (Fastify + Zod + OpenAPI)"]
  Worker["apps/worker (BullMQ + Outbox Relay)"]
  PG["PostgreSQL 16 (Drizzle ORM)"]
  Redis["Redis 7 (BullMQ + RateLimit + PubSub)"]
  MinIO["MinIO (S3-compatible Object Storage)"]
  Mailpit["Mailpit (Local SMTP Capture)"]
  OSM["OpenStreetMap Tile Server (Dev only)"]

  Web -- "HTTPS/HTTP REST + SSE (/api/v1)" --> API
  Web -- "Presigned PUT/GET" --> MinIO
  Web -- "Map tiles" --> OSM
  API -- "Transactions + FOR UPDATE" --> PG
  API -- "RateLimit + Cache + SSE PubSub Sub" --> Redis
  API -- "Presign URLs + HEAD verify" --> MinIO
  Worker -- "SKIP LOCKED + Outbox Poll + Jobs" --> PG
  Worker -- "Queues + DLQ + SSE PubSub Pub" --> Redis
  Worker -- "Cleanup temp objects" --> MinIO
  Worker -- "Notification emails" --> Mailpit
```

## 2. Monorepo & Backend Module Boundaries

```text
apps/api/src/modules/
  auth/            # login, refresh rotation, logout, session revocation, password hash
  organisations/   # org CRUD, memberships, active-org guard, zones, suspension
  categories/      # platform food categories & operating policy config
  listings/        # donor CRUD, safety declarations, publish, search, expiry validation
  reservations/    # atomic reserve/cancel tx, recipient capacity check, idempotency
  pickups/         # pickup_tasks state machine, assign/reassign/accept/reject/arrive/collect/deliver/fail
  proofs/          # presigned PUT issue, SHA-256 confirm, duplicate dedup, authorized GET presign
  matching/        # deterministic eligibility gates + weighted advisory scorer + explanations
  notifications/   # in-app inbox, read state, email preference dispatch
  analytics/       # dashboard counters, impact aggregation by unit + nullable meals, anonymised export
  realtime/        # SSE stream handler, Last-Event-ID replay from sse_events, snapshot fallback
  audit/           # impact_events writer, admin history query
  health/          # /health (liveness), /ready (DB + Redis + MinIO checks)
```

Shared packages:
- `packages/contracts`: Zod schemas, API DTOs, role enums, listing/task transition tables, allergen codes.
- `packages/config`: env validation (fails fast at boot on missing prod secrets), Pino logger factory with redaction.
- `packages/ui`: Tailwind primitives (expiry countdown badge, allergen chip list, status pill, empty/error states).

Boundary rules:
- Modules communicate via exported service interfaces inside the same process; cross-module writes requiring atomicity accept a Drizzle transaction handle (`tx`).
- Direct table imports across modules prohibited except read-only analytics queries.
- All state mutations validate via shared transition guards in `packages/contracts` AND enforce DB constraints.

## 3. Request Lifecycle (Write Mutation Example: Reserve Listing)

```mermaid
sequenceDiagram
  participant C as NGO Client
  participant A as Fastify API
  participant R as Redis
  participant DB as PostgreSQL
  participant W as Worker (Outbox Relay)
  participant SSE as SSE Subscribers

  C->>A: POST /api/v1/listings/:id/reserve (Idempotency-Key)
  A->>A: Auth JWT + Org membership + Zod validation
  A->>R: Check rate limit
  A->>DB: BEGIN tx
  A->>DB: Lookup/lock idempotency_keys (org_id, key)
  A->>DB: SELECT food_listings WHERE id=:id FOR UPDATE
  A->>DB: Re-check status=published, expires_at>NOW(), pickup_end_at>NOW()
  A->>DB: Re-check eligibility & recipient capacity
  A->>DB: INSERT reservations (active) [partial unique index]
  A->>DB: UPDATE food_listings SET status=reserved, version=version+1
  A->>DB: INSERT impact_events + outbox_events + sse_events
  A->>DB: Save response in idempotency_keys
  A->>DB: COMMIT tx
  A-->>C: 201 Created (reservation + authorized donor contact)
  W->>DB: Poll outbox_events FOR UPDATE SKIP LOCKED
  W->>R: Publish SSE event + enqueue matching/notifications/analytics
  R-->>SSE: Push event (id, type, payload)
```

Note on SSE commit consistency: `sse_events` row is written inside the **same DB transaction** as the business mutation so an instant reconnect with `Last-Event-ID` never loses an event between commit and worker poll. Redis Pub/Sub only accelerates low-latency fanout across API instances; PostgreSQL `sse_events` is the durable replay log.

## 4. Background Worker Topology (`apps/worker`)

Six BullMQ queues matching source spec plus internal outbox relay:

| Queue | Trigger / Schedule | Job Names | Idempotency Strategy | Retry / DLQ |
|---|---|---|---|---|
| `outbox-relay` | Poller every 500ms (or LISTEN/NOTIFY wakeup) | `dispatch_outbox` | `outbox_events.status` transition `pending → processing → dispatched` via `FOR UPDATE SKIP LOCKED` | 5 exp retries (1s–60s); alert `failed` rows |
| `expiry` | Repeatable every 30s + reserve-time trigger | `sweep_expired_listings`, `expire_listing` | Conditional `UPDATE ... WHERE status IN ('published','reserved') AND expires_at <= NOW()`; unique `event_key` in `impact_events` | 5 exp retries → `expiry-dlq` |
| `matching` | Event (`listing.published`, `listing.reopened`, `reservation.cancelled`) | `compute_recipient_matches`, `compute_volunteer_matches` | Upsert by `(listing_id, target_type, target_id, formula_version)` | 3 exp retries → `matching-dlq` |
| `notifications` | Event (`reservation.*`, `pickup.*`, `listing.expiring_soon`) | `send_in_app`, `send_email` | Dedupe key `(recipient_user_id, event_id, channel)` in `notifications` table | 5 exp retries → `notifications-dlq` (check Mailpit message ID / ledger before retry) |
| `pickup` | Delayed job per `accept_deadline_at` & `pickup_window_end` + 60s sweeper | `escalate_unaccepted_task`, `escalate_missed_pickup` | Check current task status & `version` before mutating | 5 exp retries → `pickup-dlq` |
| `analytics` | Event + repeatable 5m roll-up | `record_impact_rollup` | Upsert counters / query from immutable `impact_events` | 3 exp retries → `analytics-dlq` |
| `cleanup` | Repeatable hourly | `delete_orphan_uploads`, `prune_expired_tokens`, `prune_sse_events` | Safe delete where object unreferenced > 24h (`HEAD`/DB check) | 3 exp retries → `cleanup-dlq` |

**No exactly-once delivery claim:** External side effects (SMTP email via Mailpit) are **at-least-once**. A worker crash after SMTP send and before DB ack may resend once; `dedupe_key` prevents duplicate in-app rows and idempotent updates prevent double expiry/state transitions.

## 5. Geospatial Strategy (v1 vs Growth Path)

- **v1 (default, no extension required)**: `latitude double precision`, `longitude double precision` + composite btree index `(status, latitude, longitude)`. API computes degree bounding box from `(near_lat, near_lng, radius_km)` to hit index, then applies exact Haversine distance filter in SQL/TS (`distance_km <= radius_km`).
- **v2 swap path (optional PostGIS)**: Add `location geography(Point, 4326)` generated column + `GiST` index when listing volume or polygon zones justify extension overhead. See [DECISIONS.md](./DECISIONS.md#adr-003).

## 6. Deployment Topology (Local Dev vs Single-Host Prod Target)

- **Local Dev**: `infra/docker-compose.yml` runs Postgres 16, Redis 7, MinIO, Mailpit. Host (or optional app containers) runs `apps/api`, `apps/worker`, `apps/web`.
- **Single-Host Production-like Target** (not deployed yet): Reverse proxy (Caddy/Nginx TLS) → 1..N stateless `apps/api` replicas + 1..N `apps/worker` replicas → managed or containerized Postgres (backups enabled) + Redis + S3-compatible bucket. Stateless JWT + DB-backed `sse_events` + Redis Pub/Sub allows horizontal API scaling without sticky sessions.

## 7. Failure Modes & Degradation

| Dependency Down | System Behavior | Recovery |
|---|---|---|
| Redis unavailable | Reads/writes to Postgres still commit (`outbox_events` & `sse_events` durable). Rate limiter degrades to strict in-memory fallback (logged warning). Real-time SSE falls back to 5s DB polling or client refresh. Enqueue waits until outbox relay reconnects. | Outbox relay drains backlog automatically on Redis recovery. |
| MinIO unavailable | Listing text/safety creation still works; proof upload returns `503 STORAGE_UNAVAILABLE` with retry prompt. No DB proof row committed before MinIO `HEAD` verification. | Retry upload with same `Idempotency-Key` once MinIO recovers. |
| Mailpit / SMTP unavailable | In-app notifications still written to DB; email job retries with exponential backoff then lands in `notifications-dlq`. Core reservation/pickup unaffected. | Replay `notifications-dlq` after SMTP recovery. |
| PostgreSQL unavailable | `/ready` returns `503`; mutations fail closed with `503 SERVICE_UNAVAILABLE`. Zero silent writes. | Restore DB; API reconnects pool automatically. |
| Worker crash mid-job | BullMQ stall detection retries job; `outbox_events` locked rows released after lease timeout (`locked_until`). Idempotency keys prevent double expiry/state change. | Supervisor restarts worker; inspect `*-dlq`. |
| OSM tile server blocked/down | Leaflet displays clean blank/grid fallback; list view + distance badges + reservation remain 100% usable. | Swap `TILE_URL` env var. |

## 8. Key Scaling Decisions & Trade-offs

- **Row lock (`FOR UPDATE`) on single listing row**: Ideal for high contention on one hot listing (e.g., 100 concurrent reserves) — serializes briefly per row without locking entire table; lock hold time kept minimal (no network/S3/SMTP calls inside tx!).
- **Read-heavy browse cache**: Optional short-TTL (5–10s) Redis cache for anonymous/zone-level bbox counts or dashboard rollups; NEVER cache reserve eligibility decisions (always read DB inside tx).
- **Cursor pagination**: `(expires_at ASC, id ASC)` or `(created_at DESC, id DESC)` keyset eliminates `OFFSET` degradation at 50k+ listings.
- **Separate `apps/worker` process**: Isolates expiry sweeps, matching computations, and cleanup from API event loop latency.
