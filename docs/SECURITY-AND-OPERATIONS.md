# FoodRescue — Security and Operations (`SECURITY-AND-OPERATIONS.md`)

> References: [ARCHITECTURE.md](./ARCHITECTURE.md), [DATA-MODEL.md](./DATA-MODEL.md), [API-CONTRACT.md](./API-CONTRACT.md).
> **Status:** Target operational controls (not yet deployed or penetration-tested).

## 1. Authentication & Session Security

- **Password hashing**: Argon2id (`memoryCost: 65536 KiB`, `timeCost: 3`, `parallelism: 1` via `argon2` package). Reject passwords `< 10` chars; check basic common-password list.
- **Tokens & Cookies**:
  - `fr_access`: JWT HS256 (or EdDSA), 15m TTL, `HttpOnly`, `SameSite=Lax`, `Secure` when `COOKIE_SECURE=true` (prod mandatory), `Path=/`. Claims: `sub`, `orgId`, `role`, `tv` (`token_version`).
  - `fr_refresh`: 32-byte CSPRNG opaque token, 7d TTL, `HttpOnly`, `SameSite=Lax`, `Secure` in prod, `Path=/api/v1/auth`. Stored SHA-256 hashed in `refresh_sessions` with `family_id`.
  - **Rotation & Reuse Detection**: Every `/auth/refresh` invalidates old row and links `replaced_by_session_id`. Presenting a revoked/rotated token immediately revokes the entire `family_id` and logs security event.
  - **User/Org Suspension**: Admin suspension increments `users.token_version` (checked on auth guard or Redis cache invalidated immediately) and revokes active `refresh_sessions`.
- **CSRF**: `SameSite=Lax` + strict `Origin`/`Referer` allowlist check on state-changing routes (`POST`/`PUT`/`PATCH`/`DELETE`) using cookies (`CORS_ORIGINS`).

## 2. Authorization & Tenant Isolation

- Fastify preHandler enforces: `authenticated → active user → active org membership matching X-Organisation-Id (or JWT orgId) → role permission → resource ownership`.
- **Cross-org boundary**:
  - Strictly denied (`403`/`404`) for `zones`, `recipient_capacities`, `memberships`, `availability`, `notifications`, non-published listings, and unowned `pickup_tasks`.
  - Exception: authenticated `ngo_coordinator` / `community_kitchen` / `org_admin` may browse `status='published'` cross-org listings ONLY through explicit redaction DTO serializer (allowlist projection, never raw DB row spread!).
  - Authorized donor PII (`exact_address`, `phone`, `email`) unlocked only when caller org holds an `active` reservation or caller user is the assigned `volunteer` on an open task (`assigned`/`accepted`/`arrived`/`collected`). Closed/cancelled/expired relationships drop back to redacted view (except `platform_admin` audited access).
- **No ID enumeration leak**: Cross-org access to private resource IDs returns `404 NOT_FOUND` where appropriate.
- **Mass-assignment protection**: All inputs parsed via strict Zod schemas (`.strict()`); server sets `donor_id`, `organisation_id`, `accepted_by`, `accepted_at`, `status`, `version`.

## 3. Proof & Photo Upload Security (MinIO / S3)

- **Bucket**: Private bucket `foodrescue-proofs` (public read **disabled**). All reads via 5-minute presigned GET URLs issued after auth check.
- **Allowed MIME types**: `image/jpeg`, `image/png`, `image/webp` (plus `application/pdf` for optional `safety_doc` only). SVG explicitly banned (XSS).
- **Size limit**: `UPLOAD_MAX_BYTES` default `5242880` (5 MB), enforced on presigned policy AND server `HEAD` check.
- **Upload flow & verification**:
  1. Client computes SHA-256 hex digest and calls `POST /pickup-tasks/:taskId/proofs` (or photo-upload-url).
  2. API checks duplicate `(pickup_task_id, type, checksum_sha256)` → `409 DUPLICATE_PROOF` before issuing presign.
  3. Object key server-generated UUID path: `proofs/<orgId>/<listingId>/<taskId>/<uuid>.<ext>` (never uses client filename — zero path traversal).
  4. Client uploads directly to MinIO via presigned PUT (`Content-Type`, `Content-Length`, `x-amz-checksum-sha256` if supported).
  5. Client calls `/confirm`; API fetches object header + magic-bytes prefix (`file-type` / manual header check) to verify declared MIME matches bytes (prevents disguised HTML/EXE), computes/verifies SHA-256, sets `confirmed_at`.
- **Exif metadata**: Optional image re-encode/strip GPS EXIF in v2 (noted limitation for v1: local proof images may retain phone EXIF — warn users or strip on worker if `sharp` added).

## 4. Rate Limiting & Input Hardening

Redis-backed `@fastify/rate-limit` (fallback strict in-memory limiter if Redis down):
- `/auth/login`, `/auth/register`: `10 req / min` per IP + `5 failed / 15 min` per email.
- `/listings/:id/reserve`: `30 req / min` per org + `10 req / 10s` per user.
- `/listings` (search): `120 req / min` per user.
- Proof presign endpoints: `20 req / min` per user.
- Global default: `300 req / min` per IP.
- HTTP security headers via `@fastify/helmet` (CSP allowing `TILE_URL` & `S3_ENDPOINT`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`).
- CSV export formula-injection protection: prefix cell values starting with `=`, `+`, `-`, `@`, `\t`, `\r` with `'`.

## 5. Logging & PII Redaction (Pino)

Structured JSON logs with `requestId`, `userId` (UUID), `organisationId` (UUID), `route`, `statusCode`, `latencyMs`, `err.code`.
Mandatory Pino `redact` paths (censor: `"[REDACTED]"`):
- `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`
- `*.password`, `*.passwordHash`, `*.refreshToken`, `*.accessToken`, `*.secret`
- `*.phone`, `*.contactPhone`, `*.email`, `*.contactEmail`, `*.exactAddress`, `*.addressLine`, `*.fullName`
- Never log request bodies on `/auth/*`, `/listings` create/reserve PII payloads, or presigned URL query signatures.

## 6. Environment Variables (`.env.example`)

All validated at startup via Zod in `packages/config`. App exits code `1` on missing/invalid values. In `NODE_ENV=production`, dev placeholder secrets and `COOKIE_SECURE=false` are **hard-rejected**.

| Variable | Dev Default | Required in Prod | Description |
|---|---|---|---|
| `NODE_ENV` | `development` | Yes (`production`) | Runtime mode |
| `PORT` | `3000` | No | API listen port |
| `DATABASE_URL` | `postgresql://foodrescue:foodrescue@localhost:5432/foodrescue` | Yes | PG connection string |
| `REDIS_URL` | `redis://localhost:6379` | Yes | Redis URL |
| `JWT_ACCESS_SECRET` | *(dev-only 32+ char string)* | Yes (unique secret) | Access token signing key |
| `JWT_REFRESH_SECRET` | *(dev-only 32+ char string)* | Yes (unique secret) | Refresh pepper / HMAC key |
| `CORS_ORIGINS` | `http://localhost:5173` | Yes | Comma-separated allowed origins |
| `COOKIE_SECURE` | `false` | Yes (`true`) | Secure flag on auth cookies |
| `S3_ENDPOINT` | `http://localhost:9000` | Yes | S3/MinIO endpoint |
| `S3_REGION` | `us-east-1` | Yes | Bucket region |
| `S3_BUCKET` | `foodrescue-proofs` | Yes | Private bucket name |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` | Yes (IAM/non-default) | Storage creds |
| `S3_FORCE_PATH_STYLE` | `true` | Depends on provider | `true` for MinIO |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Yes (real SMTP if prod) | Mailpit locally |
| `SMTP_FROM` | `noreply@foodrescue.local` | Yes | Sender address |
| `TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | No | Map tiles |
| `MIN_PUBLISH_BUFFER_MIN` | `15` | No | Min minutes before expiry to publish |
| `MIN_PICKUP_BUFFER_MIN` | `30` | No | Hard gate matching buffer |
| `REQUIRE_DELIVERY_PROOF` | `true` | No | Enforce photo proof before `delivered` |
| `UPLOAD_MAX_BYTES` | `5242880` | No | Max upload bytes (5 MB) |
| `LOG_LEVEL` | `info` | No | Pino level |
| `VITE_API_BASE_URL` | `http://localhost:3000/api/v1` | Yes | Web API base URL |

## 7. Health, Readiness & Graceful Shutdown

- `GET /health`: returns `200 { status: "ok", uptimeSec }` unconditionally (container liveness).
- `GET /ready`: pings Postgres (`SELECT 1`), Redis (`PING`), MinIO (`HeadBucket`) with 2s timeout each; returns `503` if PG unavailable (or degraded flag clearly noted for non-fatal deps if configured; default fails ready on PG or Redis).
- **Shutdown (`SIGTERM` / `SIGINT`)**:
  - API: stop accepting new connections → drain in-flight HTTP requests (10s timeout) → close SSE streams cleanly → close PG pool & Redis clients.
  - Worker: pause BullMQ queues → finish active jobs (15s timeout) → release `outbox_events` leases → disconnect PG/Redis.

## 8. Backup, Restore & DLQ Replay Runbook

### PostgreSQL Backup / Restore (Local or Single-Host)
```bash
# Backup (custom compressed format)
pg_dump "$DATABASE_URL" -Fc --no-owner --no-acl -f "backups/foodrescue-$(date +%Y%m%d-%H%M).dump"

# Verify archive table of contents
pg_restore --list backups/foodrescue-YYYYMMDD-HHMM.dump | head -n 30

# Restore into clean DB
createdb foodrescue_restore
pg_restore -d foodrescue_restore --no-owner --no-acl backups/foodrescue-YYYYMMDD-HHMM.dump
```
Pair with periodic MinIO bucket mirror (`mc mirror local/foodrescue-proofs backups/minio/`). Test restore quarterly onto throwaway DB.

### Outbox & BullMQ DLQ Replay
1. Inspect stuck outbox rows: `SELECT id, event_type, attempts, last_error FROM outbox_events WHERE status = 'failed' ORDER BY created_at DESC LIMIT 50;`
2. After fixing root cause (e.g., Mailpit back up), reset: `UPDATE outbox_events SET status = 'pending', attempts = 0, next_attempt_at = NOW() WHERE status = 'failed' AND id IN (...);`
3. Inspect BullMQ DLQs (`expiry-dlq`, `matching-dlq`, `notifications-dlq`, `pickup-dlq`, `analytics-dlq`, `cleanup-dlq`) via planned CLI script `pnpm worker:dlq list <queue>` / `pnpm worker:dlq replay <queue> <jobId>`. All jobs are idempotent (replay safe against duplicate DB state; email SMTP remains at-least-once).

## 9. Local-Only Limitations & Known Security Gaps (Pre-Prod)

- **Not production-ready**: Local HTTP (`COOKIE_SECURE=false`), Mailpit SMTP capture (no real email delivery, no DKIM/SPF/DMARC), MinIO default creds, OSM public tile server (rate-limited for production apps).
- **No external antivirus / EXIF stripping**: Uploaded photos validated by magic bytes + size only in v1; add ClamAV + `sharp` EXIF strip before public production use.
- **No WAF / DDoS edge / multi-region DR**: Single-host local target only.
- **No formal food-safety compliance workflow**: Disclaimer does not replace legal counsel or regional food donation Good Samaritan/FSSAI/FDA compliance review.
- **No automated SMS**: Missed pickup escalations use in-app + SSE + local Mailpit email only.
