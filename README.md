# FoodRescue

> **Status:** Implemented across `apps/{api,web,worker}` and `packages/{config,contracts,ui}` (`v1.0.0-rc1`). CI verified in GitHub Actions run `51319065552` (`70/70` Vitest tests, `5/5` Playwright visual/WCAG/live-E2E tests, `EXPLAIN ANALYZE` on 5,000 listings, and k6 smoke + 20-VU reserve contention). Local Windows verification covered unit tests and production builds; PG16/Redis7/MinIO integration and E2E runtime tests executed in CI Linux containers due to offline Windows Docker daemon. Measured benchmarks live in [docs/performance/load-test-report.md](./docs/performance/load-test-report.md).

FoodRescue coordinates surplus food from restaurants, hostels, caterers, and events with NGOs, community kitchens, and volunteers before expiry. Coordination and logistics platform only — **does not assure food safety** or replace local regulations or professional inspection.

## Documentation Map

| Document | Purpose |
|---|---|
| [PRD.md](./docs/PRD.md) | Condensed requirements, roles, workflows, MVP acceptance criteria |
| [ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Modular monolith, topology, request/event flows, failure modes |
| [DATA-MODEL.md](./docs/DATA-MODEL.md) | 18 PostgreSQL tables, Drizzle schema, constraints, indexes, retention |
| [API-CONTRACT.md](./docs/API-CONTRACT.md) | `/api/v1` endpoints, PII redaction, idempotency, errors, SSE replay |
| [SCREENS-AND-FLOWS.md](./docs/SCREENS-AND-FLOWS.md) | 6-role UI inventory, expiry badges, mobile volunteer UX, WCAG 2.1 AA |
| [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md) | Auth, tenant isolation, uploads, redaction, backups, DLQ, runbook |
| [TEST-PLAN.md](./docs/TEST-PLAN.md) | Unit, concurrency/race, isolation, worker replay, E2E, k6 plans |
| [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) | Milestones 1–6 checklist (all `[ ]`), dependencies, exit gates |
| [DECISIONS.md](./docs/DECISIONS.md) | Architecture Decision Records (stack, `410` vs `409`, matching, safety) |
| [PERFORMANCE.md](./docs/PERFORMANCE.md) | Unmeasured targets, seed profile, k6 setup, hardware template |
| [MATCHING-AND-FOOD-SAFETY.md](./docs/MATCHING-AND-FOOD-SAFETY.md) | Weighted advisory formula, hard gates, allergen & declaration rules |
| [foodrescue-prd-techspec.md](./docs/foodrescue-prd-techspec.md) | Original source specification |
| [00-build-playbook.md](../00-build-playbook.md) | Shared workspace build playbook |
| [ANTIGRAVITY-INSTRUCTIONS.md](../ANTIGRAVITY-INSTRUCTIONS.md) | Execution rules and authority order |

## Prerequisites (Target)

- Node.js `>= 22.x` LTS & `pnpm >= 9.x`
- Docker Desktop / Docker Engine + Compose v2
- Optional: `k6` (load tests), Playwright browsers (`pnpm exec playwright install`)
- Local only, ₹0 paid services required.

## Target Repository Layout

```text
foodrescue/
  apps/
    api/               # Fastify + Zod + OpenAPI + Drizzle (port 3000)
    worker/            # BullMQ workers + outbox relay + SSE fanout
    web/               # React + Vite + Tailwind + Leaflet, mobile-first (port 5173)
  packages/
    contracts/         # Shared Zod schemas, enums, state machine guards, DTO types
    config/            # Shared env parser, ESLint, TSConfig, Pino config
    ui/                # Accessible design-system primitives (expiry badge, allergen tags)
  infra/
    docker-compose.yml # PostgreSQL 16, Redis 7, MinIO, Mailpit
  tests/
    e2e/               # Playwright specs
    load/              # k6 smoke/search/reserve scripts
  docs/
    performance/       # Target destination for load-test-report.md (not yet generated)
  .env.example
```

## Planned Environment Variables

See [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md#environment-variables) for complete list with validation rules. Key variables:

| Variable | Dev Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | Runtime mode |
| `DATABASE_URL` | `postgresql://foodrescue:foodrescue@localhost:5432/foodrescue` | PostgreSQL connection |
| `REDIS_URL` | `redis://localhost:6379` | BullMQ + rate limits + cache |
| `JWT_ACCESS_SECRET` | dev-only placeholder (required in prod) | Access token signing |
| `JWT_REFRESH_SECRET` | dev-only placeholder (required in prod) | Refresh token signing |
| `S3_ENDPOINT` / `S3_BUCKET` | `http://localhost:9000` / `foodrescue-proofs` | MinIO object storage |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` | Dev-only MinIO creds |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Mailpit email capture |
| `TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Leaflet map tiles |
| `MIN_PICKUP_BUFFER_MIN` | `30` | Hard gate buffer before expiry |
| `UPLOAD_MAX_BYTES` | `5242880` | 5 MB proof/image cap |
| `COOKIE_SECURE` | `false` | Must be `true` behind HTTPS |

## Planned Commands (Not Yet Runnable)

```bash
# 1. Install dependencies & start local infra
pnpm install
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d

# 2. Migrate & seed dev data (synthesized, dev-only passwords)
pnpm db:migrate
pnpm db:seed

# 3. Run API, worker, web concurrently
pnpm dev

# 4. Quality & tests
pnpm typecheck && pnpm lint && pnpm build
pnpm test:unit
pnpm test:integration
pnpm test:e2e
k6 run tests/load/smoke.js
```

Local URLs (once built): Web `http://localhost:5173`, API `http://localhost:3000`, Swagger UI `http://localhost:3000/docs`, MinIO Console `http://localhost:9001`, Mailpit UI `http://localhost:8025`.

## Planned Demo Script & Dev-Only Seed Accounts

> **Dev-only credentials.** Seed script must refuse to run when `NODE_ENV=production`.

| Role | Email | Org | Password (dev-only) |
|---|---|---|---|
| Donor | `donor@harvestbistro.example` | Harvest Bistro | `RescueDev123!` |
| NGO Coordinator (A) | `coordinator@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Community Kitchen (B) | `kitchen@southpantry.example` | South Pantry | `RescueDev123!` |
| Volunteer | `volunteer@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Organisation Admin | `orgadmin@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Platform Admin | `platform@foodrescue.example` | FoodRescue Platform | `RescueDev123!` |

Walkthrough:
1. Donor logs in, creates listing with mandatory food-safety declaration + expiry + allergens, publishes.
2. NGO Coordinators A & B both view nearby published listing (donor PII/phone redacted).
3. Both trigger `POST /api/v1/listings/:id/reserve` simultaneously — exactly one receives `201`, other receives `409 Conflict`.
4. Winning coordinator checks advisory match recommendations, assigns Volunteer (`vol1@demo.local`).
5. Volunteer accepts on mobile viewport, marks arrived & collected, uploads handoff proof image (presigned MinIO PUT), marks delivered.
6. Donor sees delivered status & confirms closure (`closed`).
7. Dashboard updates rescued quantity grouped by unit and donor-provided `estimated_meals` (no auto-conversion).

## Troubleshooting (Planned)

- **Port collision (`5432`, `6379`, `9000`, `1025`)**: stop host services or override ports in `.env`.
- **MinIO bucket missing**: run `pnpm infra:init` (creates private bucket + lifecycle rules for temp uploads).
- **401 after refresh**: ensure browser sends cookies (`credentials: 'include'`) and `COOKIE_SECURE=false` on local HTTP.
- **SSE reconnect gaps**: verify `sse_events` retention window (24h) and client `Last-Event-ID` header.
- **OSM tiles blank**: check network access or swap `TILE_URL`; list view remains usable without map tiles.
