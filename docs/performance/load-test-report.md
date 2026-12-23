# FoodRescue — Performance & Load-Test Report

## 1. Test Environment

- **Source Run**: GitHub Actions CI (`ubuntu-latest`), run `51319065552` on branch `chore/m6-qa-verify` (`03688f6`)
- **Stack**: PostgreSQL 16, Redis 7, Chainguard MinIO (`cgr.dev/chainguard/minio`), Mailpit (`axllent/mailpit`), Node 24, Grafana k6 (`grafana/k6:latest`)
- **Rate-Limit Configuration**: `RATE_LIMIT_MAX=5000` on benchmark API port (`3001`) during k6 runs; default `300/min` active on primary E2E server (`3000`).
- **Scope Caveat**: CI runs inside a single-runner GitHub container with 5,000 synthetically seeded listings (`PERF_SEED_LISTINGS=5000`). The larger 50,000-row / 500-VU local soak target in `docs/PERFORMANCE.md` remains unmeasured on local hardware (Windows Docker daemon offline in dev environment).

---

## 2. Scale Seeding & EXPLAIN ANALYZE (`5,000` Listings)

Command: `PERF_SEED_LISTINGS=5000 pnpm db:seed:perf && pnpm db:explain`

| Query | Planning Time | Execution Time |
|---|---:|---:|
| 1. Published listings browse cursor query (`idx_listings_published_exp_id`) | `1.685 ms` | `0.165 ms` |
| 2. Org-scoped listing status + expiry index scan | `0.201 ms` | `1.685 ms` |
| 3. Pickup window escalation scan | `0.117 ms` | `3.242 ms` |
| 4. Impact quantity by unit aggregation | `0.227 ms` | `1.886 ms` |

---

## 3. k6 Load & Concurrency Measurements

| Scenario | VUs / Config | Iterations | Checks | p95 Latency | Notes |
|---|---|---:|---|---|---|
| `infra/k6/smoke.js` | 5 VUs, 10s | 222 | 667/667 (100%) | `17.61 ms` | `http_req_failed=0.00%` |
| `infra/k6/reserve-contention.js` | 20 VUs, 20 shared iters | 20 | 22/22 (100%, `rate==1`) | `134.41 ms` | All 20 concurrent `POST /listings/:id/reserve` returned `201` or `409`; zero `5xx` or duplicate reservations |

---

## 4. End-to-End, Accessibility & Unit Verification

- **Playwright (`pnpm test:e2e`, `E2E_FULL=1`)**: `5/5` passed in `23.9s` (`a11y.spec.ts` 2/2 WCAG 2.1 AA axe clean, `foodrescue-e2e.spec.ts` 1/1 donor publish -> dual-org reserve 409 conflict -> MinIO proof upload -> close -> impact, `visual-qa.spec.ts` 2/2 desktop 1280px & mobile 375px `scrollWidth <= clientWidth`).
- **Vitest Unit & Integration**: `packages/contracts` (6/6), `packages/config` (6/6), `packages/ui` (1/1), `apps/worker` (26/26), `apps/web` (6/6), `apps/api` (25/25 against live PG16/Redis7) — `70/70` passed.
