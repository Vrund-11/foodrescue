# FoodRescue — Performance & Load Test Plan (`PERFORMANCE.md`)

> **Status: ALL RESULTS UNMEASURED.** Application code and seed harness are not yet built.
> Numbers below are **portfolio validation targets** from [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md) (§12) and [00-build-playbook.md](../../00-build-playbook.md) — **not** measured benchmarks, SLA guarantees, or production claims.
> Final measured report destination: `docs/performance/load-test-report.md` (to be created when tests execute).

## 1. Validation Targets (UNMEASURED)

| Metric / Workload | Target | Measurement Status | Measured Value |
|---|---|---|---|
| Seeded `food_listings` | `50,000` rows (mix of published, reserved, delivered, expired) | UNMEASURED | — |
| Seeded `organisations` + `users` | `10,000` combined (e.g., `2,000` orgs, `8,000` users) | UNMEASURED | — |
| Concurrent listing searches (`GET /listings`) | `500` VUs sustained (bbox + category + allergen exclude) | UNMEASURED | — |
| Search latency `p95` (indexed queries) | `< 500 ms` | UNMEASURED | — |
| Search latency `p99` | Track & report (no hard threshold yet) | UNMEASURED | — |
| Search error rate (non-429) | `< 0.5%` | UNMEASURED | — |
| Concurrent reserves on **1 hot listing** | `100` concurrent `POST /listings/:id/reserve` | UNMEASURED | — |
| Duplicate active reservations | **Exactly `0`** (`1` x `201`, `99` x `409`, `0` x `500`) | UNMEASURED | — |
| Expiry worker batch throughput | `10,000` expired `published` listings processed safely, `0` duplicate expiry events | UNMEASURED | — |
| Expiry batch total wall-clock time | Track & report (target baseline `< 60s` with 5 workers × batch 200) | UNMEASURED | — |
| Concurrent SSE connections | `500` open `/events/stream` streams + heartbeat stability | UNMEASURED | — |
| Normal API read/write `p95` | `< 500 ms` | UNMEASURED | — |
| Worker crash recovery | `0` lost `outbox_events`, `0` duplicate DB state transitions | UNMEASURED | — |

## 2. Reproducible Seed Profile (Planned)

Script target: `pnpm db:seed:perf` (refuses `NODE_ENV=production`).

| Entity | Count | Distribution |
|---|---|---|
| `organisations` | `2,000` | `1,100` donor, `500` ngo, `399` community_kitchen, `1` platform |
| `users` + `memberships` | `8,000` | ~`2,500` donors, `1,500` coordinators, `3,800` volunteers, `200` admins |
| `food_listings` | `50,000` | `15,000` `published` (spread across 5 city bboxes, expiry +15m..+12h), `10,000` `expired` ready for sweep (separate run) OR `10,000` already expired, `20,000` `delivered`/`closed`, `5,000` `reserved`/`pickup_assigned`/`failed` |
| `food_safety_declarations` | `50,000` | 1:1 complete for non-draft listings; ~30% `estimated_meals = NULL` to verify non-conversion |
| `impact_events` | `~180,000` | Realistic multi-step transitions |
| `zones` & `availability` | `4,000` / `15,000` | Realistic weekday windows for matching tests |

Use deterministic PRNG seed (e.g., `SEED=20261222`) so runs are repeatable.

## 3. Reproducible k6 Test Scripts (Planned under `tests/load/`)

### 3.1 `smoke.js` (sanity baseline)
- 5 VUs, 30s: login → `GET /listings` → `GET /dashboard/impact` → `GET /health`.
- Thresholds: `http_req_failed < 0.01`, `p(95) < 500ms`.

### 3.2 `search-500.js` (read-heavy geo + allergen filter)
- Ramping VUs: `0 → 100 (30s) → 500 (60s) → hold 500 (120s) → 0 (30s)`.
- Randomizes `(near_lat, near_lng)` across 5 city boxes, `radius_km ∈ {5,10,20}`, optional `category`, `exclude_allergens`, cursor page 1→2.
- Pre-check: capture `EXPLAIN (ANALYZE, BUFFERS)` verifying index usage (`idx_listings_cat_geo` / `idx_listings_published_exp_id` / `idx_listings_allergens_gin`) — flag any `Seq Scan` on `food_listings`.
- Note: disable or raise rate limiter solely in dedicated `perf` env profile (document exact flag in report!).

### 3.3 `reserve-100.js` (hot-listing contention)
- Pre-creates 1 `published` listing + 100 authenticated distinct NGO org tokens (stored in k6 `SharedArray`).
- Scenario `per-vu-iterations`: `100` VUs × `1` iteration starting simultaneously (`startTime: 0s`, barrier sync optional).
- Unique `Idempotency-Key` per VU.
- Post-run assertions via SQL check:
  - `SELECT count(*) FROM reservations WHERE listing_id = $1 AND status = 'active'` = **`1`**
  - `SELECT count(*) FROM impact_events WHERE listing_id = $1 AND event_type = 'listing.reserved'` = **`1`**
  - k6 custom counters: `status_201 == 1`, `status_409 == 99`, `status_5xx == 0`.

### 3.4 Expiry Batch Harness (`apps/worker` benchmark script)
- Seeds `10,000` `published` listings with `expires_at < NOW()`.
- Starts expiry workers (`CONCURRENCY=5`, batch `200`, `FOR UPDATE SKIP LOCKED`).
- Measures wall-clock duration, peak PG CPU/connections, Redis memory, and verifies:
  - `remaining_overdue = 0`
  - `count(impact_events WHERE event_type = 'listing.expired') == 10,000` (zero duplicates)
  - Re-running sweeper immediately produces `0` new events.

### 3.5 Planned Commands
```bash
docker compose -f infra/docker-compose.yml up -d
pnpm db:migrate && pnpm db:seed:perf
k6 run --out json=docs/performance/smoke-raw.json tests/load/smoke.js
k6 run --out json=docs/performance/search-500-raw.json tests/load/search-500.js
k6 run --out json=docs/performance/reserve-100-raw.json tests/load/reserve-100.js
```

## 4. Hardware & Environment Record Template

Fill this exact template inside `docs/performance/load-test-report.md` when executed:

```text
Date (UTC):            <YYYY-MM-DD HH:MM>
Git Commit SHA:        <sha>
OS / Kernel:           <e.g., Windows 11 / WSL2 Ubuntu 24.04>
CPU / Cores / Threads: <model + vCPU count>
RAM:                   <GB total / Docker limit>
Disk Type:             <NVMe / SSD>
Node.js / PG / Redis:  <exact versions>
Docker Limits:         <CPU/RAM allocated to Postgres/Redis>
Rate Limit Mode:       <enabled / perf-override>
API / Worker Replicas: <e.g., 1 API, 1 Worker (expiry concurrency 5)>
```

## 5. Known Bottleneck Hypotheses to Watch

- **Single-node laptop contention**: k6, Docker PG, Redis, API, and worker sharing one host CPU inflates tail latency (`p95`/`p99`) relative to isolated infra — note explicitly in report.
- **GIN + bbox composite plan**: `allergens_json` filter combined with geo bounding box may choose bitmap scan; validate with `EXPLAIN ANALYZE` and adjust index or PostGIS if `p95 > 500ms`.
- **Hot row lock queue (`reserve-100`)**: 100 concurrent `FOR UPDATE` waits serialize per row; verify `pg_stat_activity` pool size (`max = 20–50`) and statement timeout prevent connection pool exhaustion for unrelated routes.
- **SSE memory**: 500 open Node.js Fastify sockets + Postgres `sse_events` replay queries on reconnect burst — verify heap stays flat after disconnect.
- **Haversine math vs PostGIS**: Measure CPU share of trig distance calculation vs GiST `ST_DWithin` before adopting PostGIS (ADR-003).

## 6. Reporting Rule
Never copy unmeasured targets from §1 into a resume, README badge, or status report. Copy only exact observed figures linked to committed raw k6 JSON + SQL assertion output in `docs/performance/load-test-report.md`.
