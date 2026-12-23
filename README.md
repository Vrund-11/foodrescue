# FoodRescue

![Release](https://img.shields.io/badge/release-v1.0.0--rc1-2563EB)
![Node](https://img.shields.io/badge/node-%3E%3D24.0.0-339933)
![pnpm](https://img.shields.io/badge/pnpm-%3E%3D10.0.0-F69220)
![CI](https://img.shields.io/badge/CI%20run-51319065552%20passed-16A34A)
![Vitest](https://img.shields.io/badge/vitest-70%2F70%20passed-16A34A)
![Playwright](https://img.shields.io/badge/playwright-5%2F5%20passed-16A34A)

FoodRescue coordinates surplus food from restaurants, hostels, caterers, and events with NGOs, community kitchens, and volunteer drivers before expiry.

> **Food-Safety & Liability Disclaimer:** FoodRescue is a **coordination and logistics platform only**. It **does not assure food safety**, verify kitchen hygiene, or replace local regulations or professional inspection. Donors must provide accurate timestamps, storage conditions, and allergen disclosures; recipients and volunteers must inspect food at handoff.

---

## Screenshots

Captured from the live React + Fastify + PostgreSQL 16 + Leaflet stack using seeded development data.

### Landing & Coordination Preview (`1440x900`)
![FoodRescue Landing Page](./docs/images/landing.png)

### NGO Surplus Food Feed & Live Map (`1440x900`)
![Surplus Food Feed with Redacted Address and Leaflet Map](./docs/images/listings-feed.png)

### Donor Listing Form & Mandatory Safety Declaration (`1440x900`)
![Post Surplus Food Listing Form and Safety Declaration](./docs/images/donor-create-listing.png)

### Impact & Unit-Accurate Telemetry Dashboard (`1440x900`)
![Impact and Live Dispatch Telemetry Dashboard](./docs/images/impact-dashboard.png)

### Volunteer Mobile Pickup Queue (`375x812`)
![Volunteer Mobile Pickup Queue](./docs/images/volunteer-mobile.png)

---

## Documentation Map

| Document | Purpose |
|---|---|
| [PRD.md](./docs/PRD.md) | Requirements, 6 roles, workflows, MVP acceptance criteria |
| [ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Modular monolith, topology, request/event flows, failure modes |
| [DATA-MODEL.md](./docs/DATA-MODEL.md) | PostgreSQL schema, Drizzle migrations, constraints, indexes, retention |
| [API-CONTRACT.md](./docs/API-CONTRACT.md) | `/api/v1` endpoints, PII redaction, idempotency, error codes, SSE replay |
| [SCREENS-AND-FLOWS.md](./docs/SCREENS-AND-FLOWS.md) | Role UI inventory, expiry badges, mobile volunteer UX, WCAG 2.1 AA |
| [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md) | Auth, tenant isolation, MinIO uploads, redaction, DLQ, ops runbook |
| [TEST-PLAN.md](./docs/TEST-PLAN.md) | Unit, concurrency/race, isolation, worker replay, Playwright E2E, k6 plans |
| [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) | Milestones 1–6 design checklist, dependencies, exit gates |
| [DECISIONS.md](./docs/DECISIONS.md) | Architecture Decision Records (stack, `410` vs `409`, matching, safety) |
| [PERFORMANCE.md](./docs/PERFORMANCE.md) | Performance targets, seed profile, k6 methodology, benchmark template |
| [load-test-report.md](./docs/performance/load-test-report.md) | Measured CI benchmarks (`EXPLAIN ANALYZE`, k6 smoke & contention, E2E, Vitest) |
| [MATCHING-AND-FOOD-SAFETY.md](./docs/MATCHING-AND-FOOD-SAFETY.md) | Weighted advisory matching formula, hard gates, allergen & declaration rules |
| [GAP-AUDIT-AND-REMEDIATION.md](./docs/GAP-AUDIT-AND-REMEDIATION.md) | Functional, API, UI, and operational gap audit & remediation tracker |
| [foodrescue-prd-techspec.md](./docs/foodrescue-prd-techspec.md) | Original full product and technical specification |

---

## Repository Layout

```text
foodrescue/
  .github/workflows/
    ci.yml                     # Full CI: build, lint, migrate, seed x2, Vitest, Playwright, EXPLAIN, k6
  apps/
    api/                       # Fastify 5 + Zod + OpenAPI + Drizzle ORM (default port 3000)
      drizzle/                 # SQL migrations & snapshots
      src/                     # Modules (auth, listings, reservations, pickup-tasks, sse, admin, etc.)
      test/                    # Unit, integration, and concurrency tests
    worker/                    # BullMQ workers, transactional outbox relay, expiry/cleanup/email jobs
    web/                       # React 19 + Vite 6 + Tailwind v4 + Leaflet + Recharts (default port 5173)
  packages/
    contracts/                 # Shared Zod schemas, enums, state machines, matching & safety validators
    config/                    # Shared Zod env loader (`loadEnv`), Pino logger config
    ui/                        # Shared UI utilities and design tokens CSS
  design-system/foodrescue/    # Design system master spec and token definitions
  e2e/                         # Playwright specs: a11y (axe), visual QA, full-stack E2E workflow
  infra/
    docker-compose.yml         # PostgreSQL 16, Redis 7, Chainguard MinIO (+ minio-init), Mailpit
    k6/                        # k6 load scripts (`smoke.js`, `reserve-contention.js`)
  docs/
    images/                    # Live application screenshots
    performance/               # Measured load-test and EXPLAIN ANALYZE report
  .env.example
  package.json
  playwright.config.ts
```

---

## Prerequisites

- **Node.js** `>= 24.0.0` & **pnpm** `>= 10.0.0` (`packageManager: pnpm@12.21.0`)
- **Docker** / Docker Compose v2 (PostgreSQL 16, Redis 7, MinIO, Mailpit)
- **Optional:** Playwright Chromium (`pnpm exec playwright install chromium`) for E2E specs, Grafana `k6` (or `grafana/k6` Docker image) for load tests

---

## Environment Variables

Copy `.env.example` to `.env` for local development. Full validation rules live in [packages/config/src/env.ts](./packages/config/src/env.ts) and [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md).

| Variable | Dev Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | Runtime mode (`development`, `test`, `production`) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Fastify API listen port and host |
| `DATABASE_URL` | `postgresql://foodrescue:foodrescue@127.0.0.1:5432/foodrescue` | PostgreSQL 16 connection string |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis 7 for BullMQ queues, rate limits, and cache |
| `JWT_ACCESS_SECRET` | dev-only 32+ char secret | Access token signing (must be unique in production) |
| `JWT_REFRESH_SECRET` | dev-only 32+ char secret | Refresh token signing (must differ from access secret in prod) |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowed browser origins (no `*` in production) |
| `COOKIE_SECURE` | `false` | Must be `true` in `production` (HTTPS) |
| `S3_ENDPOINT` / `S3_BUCKET` | `http://127.0.0.1:9000` / `foodrescue-proofs` | MinIO/S3 endpoint and private proof bucket |
| `S3_REGION` / `S3_FORCE_PATH_STYLE` | `us-east-1` / `true` | S3 client region and path-style addressing |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` | Dev-only MinIO credentials (forbidden in production) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM` | `127.0.0.1` / `1025` / `noreply@foodrescue.local` | Mailpit SMTP capture for worker notifications |
| `TILE_URL` / `VITE_TILE_URL` | `https://tile.openstreetmap.de/{z}/{x}/{y}.png` | OpenStreetMap DE basemap tile URL for Leaflet & CSP (with OSM-FR failover) |
| `MIN_PUBLISH_BUFFER_MIN` | `15` | Minimum minutes before expiry required to publish |
| `MIN_PICKUP_BUFFER_MIN` | `30` | Hard-gate pickup buffer before expiry |
| `REQUIRE_DELIVERY_PROOF` | `true` | Require verified handoff proof upload before delivery |
| `UPLOAD_MAX_BYTES` | `5242880` | Max upload size in bytes (5 MB) |
| `RATE_LIMIT_MAX` | `300` | Per-window API rate limit ceiling |
| `LOG_LEVEL` | `info` | Pino structured log level |
| `VITE_API_BASE_URL` | `http://localhost:3000/api/v1` | API base URL baked into Vite web client |

---

## Local Setup & Commands

```bash
# 1. Install workspace dependencies & create local env
pnpm install
cp .env.example .env

# 2. Start PostgreSQL 16, Redis 7, MinIO (+ bucket init), and Mailpit
pnpm infra:up

# 3. Build shared workspace packages & run migrations + dev seed
pnpm build
pnpm db:migrate
pnpm db:seed

# 4. Start API, worker, and web app (run each in its own terminal)
pnpm dev:api
pnpm dev:worker
pnpm dev:web
```

Default local service URLs:

| Service | URL |
|---|---|
| Web UI (Vite) | `http://localhost:5173` |
| API Base | `http://localhost:3000/api/v1` |
| Swagger / OpenAPI Docs | `http://localhost:3000/docs` |
| MinIO Console | `http://localhost:9001` |
| Mailpit Email UI | `http://localhost:8025` |

Quality, test, and benchmark scripts (exact `package.json` commands):

```bash
# Build, typecheck, lint
pnpm build
pnpm typecheck
pnpm lint

# Run all Vitest unit + API integration suites (requires PG16 + Redis7 running)
pnpm test

# Run Playwright visual QA & axe a11y specs (set E2E_FULL=1 with live API/Worker/MinIO for full E2E)
pnpm test:e2e

# Scale seed & query plan analysis
PERF_SEED_LISTINGS=5000 pnpm db:seed:perf
pnpm db:explain

# k6 smoke & reservation contention (with API running)
docker run --rm --network host -v "$PWD/infra/k6:/scripts" grafana/k6 run --env BASE_URL=http://127.0.0.1:3000 /scripts/smoke.js
docker run --rm --network host -v "$PWD/infra/k6:/scripts" grafana/k6 run --env BASE_URL=http://127.0.0.1:3000 /scripts/reserve-contention.js

# Stop local Docker containers
pnpm infra:down
```

---

## Demo Walkthrough & Dev-Only Seed Accounts

> **Dev-only credentials:** `pnpm db:seed` refuses to run when `NODE_ENV=production`. On `NODE_ENV=development`, `/login` includes one-click demo buttons for all six seeded accounts.

| Role | Email | Organisation | Password (dev-only) |
|---|---|---|---|
| Donor | `donor@harvestbistro.example` | Harvest Bistro (Indiranagar) | `RescueDev123!` |
| NGO Coordinator | `coordinator@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Community Kitchen | `kitchen@southpantry.example` | South Pantry Community Kitchen | `RescueDev123!` |
| Volunteer | `volunteer@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Organisation Admin | `orgadmin@hopekitchen.example` | HopeKitchen NGO | `RescueDev123!` |
| Platform Admin | `platform@foodrescue.example` | FoodRescue Platform | `RescueDev123!` |

End-to-end rescue workflow (automated in [e2e/foodrescue-e2e.spec.ts](./e2e/foodrescue-e2e.spec.ts)):
1. **Donor** signs in at `/login`, opens `/listings/new`, fills food quantity/unit, storage condition, expiry & pickup window, allergen disclosure, optional photo (presigned MinIO PUT with multipart `/photo-upload` offline fallback + preview), and accepts the mandatory food-safety declaration before publishing; published listings can be edited (`PATCH`) or withdrawn (`/withdraw`), and drafts deleted.
2. **HopeKitchen NGO** and **South Pantry Community Kitchen** browse `/listings` (OpenStreetMap DE basemap with automatic OpenStreetMap France failover), open the published listing (exact donor address and phone stay redacted until reservation), and track claimed listings under the **My Reservations** tab (`/recipient/reservations`).
3. Both submit `POST /api/v1/listings/:id/reserve` concurrently — PostgreSQL atomic row locking guarantees one receives `201 Created` (unlocking exact pickup address/contact) and the contender receives `409 Conflict`.
4. **NGO Coordinator** assigns or reassigns volunteers (`volunteer@hopekitchen.example`) on the pickup task from `/listings/:id` or `/pickups/:taskId`.
5. **Volunteer** opens `/pickups` on a `375x812` mobile viewport, steps through `Accept -> Arrived -> Collected`, uploads a handoff proof image directly to MinIO via presigned URL (with SHA-256 verification and multipart `/proofs/upload` offline fallback + thumbnail preview), and marks `Delivered`.
6. **Donor** confirms closure (`closed`) or files a dispute/pickup failure, and verifies unit-grouped rescued totals and independent donor meal estimates on `/impact`.

Additional workspace capabilities:
- **Account & Team Onboarding:** Switch active organisation/role on `/profile`, manage org settings/members/audit (`/org/settings`, `/org/members`, `/org/audit`), and accept team invitations via `/accept-invite`.
- **Platform Admin (`/admin`):** Manage dynamic food categories (`/api/v1/admin/categories`), inspect exceptions/audit logs, and inspect/replay dead-letter jobs (`/api/v1/admin/dlq`).

---

## Verified CI & Load-Test Benchmarks

Measured in GitHub Actions CI (`ubuntu-latest`, run `51319065552`) against live PostgreSQL 16, Redis 7, Chainguard MinIO, Mailpit, Node 24, and Grafana k6. Full numbers and caveats live in [docs/performance/load-test-report.md](./docs/performance/load-test-report.md).

- **Vitest (`pnpm test`)**: `70/70` passed across `packages/contracts` (`6`), `packages/config` (`6`), `packages/ui` (`1`), `apps/worker` (`26`), `apps/web` (`6`), and `apps/api` (`25` against live PG16/Redis7).
- **Playwright (`pnpm test:e2e`, `E2E_FULL=1`)**: `5/5` passed in `23.9s` (`e2e/a11y.spec.ts` WCAG 2.1 AA axe clean, `e2e/visual-qa.spec.ts` desktop + `375px` mobile, `e2e/foodrescue-e2e.spec.ts` full-stack flow).
- **`EXPLAIN ANALYZE` (`PERF_SEED_LISTINGS=5000 pnpm db:seed:perf && pnpm db:explain`)**:
  - Published listings browse cursor query: `0.165 ms` execution (`1.685 ms` planning)
  - Org-scoped listing status + expiry scan: `1.685 ms` execution (`0.201 ms` planning)
  - Pickup window escalation scan: `3.242 ms` execution (`0.117 ms` planning)
  - Impact quantity by unit aggregation: `1.886 ms` execution (`0.227 ms` planning)
- **k6 Load & Contention (`RATE_LIMIT_MAX=5000`)**:
  - `infra/k6/smoke.js` (`5 VUs`, `10s`): `222` iterations, `667/667` checks (`100%`), `p95 = 17.61 ms`, `0.00%` failed requests
  - `infra/k6/reserve-contention.js` (`20 VUs`, `20` shared iterations): `22/22` checks (`100%`), `p95 = 134.41 ms`, all 20 concurrent reserves resolved cleanly to `201` or `409` with zero `5xx` or duplicate reservations

---

## Troubleshooting

- **Port collision (`5432`, `6379`, `9000`, `9001`, `1025`, `8025`, `3000`, `5173`)**: Stop conflicting host services or override ports in `.env` (and pass matching `VITE_API_BASE_URL` to Vite if `PORT` is not `3000`).
- **MinIO bucket `foodrescue-proofs` missing**: `pnpm infra:up` runs the `minio-init` service in [infra/docker-compose.yml](./infra/docker-compose.yml) to create the bucket automatically; re-run `docker compose -f infra/docker-compose.yml up -d minio-init` if MinIO was reset.
- **`401 Unauthorized` after browser refresh or login**: Verify `CORS_ORIGINS` includes the exact frontend origin (e.g. `http://localhost:5173` or `http://localhost:5174`), `COOKIE_SECURE=false` on local HTTP, and `VITE_API_BASE_URL` points to the running API.
- **SSE live status indicator disconnected**: Check Redis is running (`REDIS_URL`), `apps/worker` is running to relay outbox events, and `sse_events` retention hasn't expired (>24h).
- **Map tiles blank or blocked**: `LeafletMap` defaults to `tile.openstreetmap.de` (`VITE_TILE_URL` / `TILE_URL`) with automatic failover to `{s}.tile.openstreetmap.fr/osmfr` after tile errors; set `TILE_URL` and `VITE_TILE_URL` in `.env` to another accessible XYZ tile endpoint if needed (list cards and forms remain usable without map tiles).
