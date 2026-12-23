# FoodRescue — Product Requirements Document (PRD)

> Source authority: [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md) > [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md) > [00-build-playbook.md](../../00-build-playbook.md). Conflicts recorded in [DECISIONS.md](./DECISIONS.md).
> **Status:** Implemented (MVP complete; see [GAP-AUDIT-AND-REMEDIATION.md](./GAP-AUDIT-AND-REMEDIATION.md)).

## 1. Problem Statement

Usable surplus food from restaurants, hostels, caterers, and events spoils because donors lack fast recipient discovery, NGOs lack real-time visibility into nearby supply, and volunteers lack coordinated pickup tracking with handoff proof.

## 2. Disclaimer & Safety Boundary

FoodRescue is a **logistics and coordination platform only**. It does **not** certify or assure food safety, verify donor hygiene, perform physical inspection, or replace local food-safety law or health authorities. Safety-critical decisions (expiry, allergen presence, pickup window feasibility) are enforced via deterministic rules—never solely by AI.

## 3. Goals & Non-Goals

### Goals (MVP)
- Fast surplus-food listing with mandatory food-safety declaration and expiry validation.
- Cross-org discovery of nearby published listings with donor PII protected until authorized claim.
- Advisory deterministic matching of listings to eligible recipients and volunteers with transparent score breakdown.
- Atomic, single-active-reservation claims preventing double-booking and expiry races.
- End-to-end pickup lifecycle tracking (`assigned` → `delivered`) with checksummed handoff proof.
- Expiry and missed-pickup alerting via background workers and SSE real-time updates.
- Separate transparent impact tracking: `quantity` (with `unit`) and donor-provided `estimated_meals` (never auto-converted).
- Multi-organisation RBAC, zones, moderation, and anonymised impact export.

### Non-Goals (v1)
- Automated food-safety certification or IoT cold-chain telemetry.
- Partial-quantity / split-lot reservations (deferred; schema notes extension point).
- In-app payment, billing, delivery fee marketplace, or SMS gateway (Mailpit + in-app only).
- Real-time turn-by-turn GPS navigation or continuous volunteer background location tracking.
- AI-only triage, auto-approval, or automated meal-weight conversion factors.
- Native iOS/Android binaries (mobile-first responsive web covers volunteer UX).

## 4. Users, Roles & Cross-Org Visibility

Users can belong to multiple organisations via `memberships` with distinct roles:

| Role Key | Label | Primary Responsibilities | Scope |
|---|---|---|---|
| `donor` | Donor | Create/edit/publish listings, attach food photo, sign safety declaration, confirm handoff/closure, report failed pickup, view org impact | Own org listings & assigned claim status |
| `ngo_coordinator` | NGO Coordinator | Manage recipient capacity/zones, browse nearby published listings (redacted PII), reserve/cancel, review advisory matches, assign/reassign volunteer, confirm delivery | Own org + published cross-org catalog |
| `community_kitchen` | Community Kitchen | Same core recipient flows as NGO coordinator (capacity, browse, reserve, receive) | Own org + published cross-org catalog |
| `volunteer` | Volunteer | Manage availability/preferred zone, view assigned pickups, accept/reject within window, mark arrived/collected/delivered, upload handoff proof | Own assigned tasks only |
| `org_admin` | Organisation Admin | Manage org members, roles, zones, operating hours, safety policy minimums, view org audit & failures | Single org |
| `platform_admin` | Platform Admin | Manage/suspend orgs & users, configure food categories, inspect expired/failed donations, export anonymised impact CSV/JSON | Cross-org platform |

Detailed PII matrix: [API-CONTRACT.md](./API-CONTRACT.md#pii-redaction-matrix).

## 5. Core Workflows & State Machine Summary

Happy path:
```text
draft → published → reserved → pickup_assigned → collected → delivered → closed
```
Exception paths:
- `published → expired` (expiry worker or reserve-time check)
- `reserved → reservation_cancelled` (transient audit state: re-opens to `published` if not expired, else `expired`)
- `reserved → expired` (if uncollected past `expires_at`)
- `pickup_assigned → pickup_failed` (missed window / donor/volunteer report; coordinator may reassign or cancel)
- `collected → delivery_failed` (spoilage/rejection/unreachable recipient)

Full transition tables including `pickup_tasks` sub-states: [DATA-MODEL.md](./DATA-MODEL.md#state-machines).

## 6. MVP Acceptance Criteria

1. **Auth & Tenancy**: User signs in via HTTP-only JWT + refresh rotation; switching orgs respects `memberships`; cross-org mutations and unauthorized donor PII reads return `403`/`404` or redacted payloads.
2. **Listing & Safety**: Donor cannot publish without `food_safety_declarations` (`prepared_at`, future `expires_at > prepared_at`, `storage_condition`, explicit `allergens_json` or `allergens_none_confirmed=true`, accepted checkbox + actor + timestamp). `estimated_meals` stays nullable and untouched if blank.
3. **Discovery**: Recipient searches published non-expired listings by bbox/radius, category, allergen exclusion, storage condition, expiry window using cursor pagination. Donor phone, email, and exact address remain hidden.
4. **Atomic Reserve**: Two concurrent `POST /listings/:id/reserve` requests yield exactly one `201 Created` and one `409 Conflict`. Expired listing reserve yields `410 Gone` (see [DECISIONS.md](./DECISIONS.md#adr-005)). Repeat with same `Idempotency-Key` replays original response without duplicate reservation.
5. **Cancellation & Expiry**: Cancelling reservation while unexpired atomically returns listing to `published` and records `reservation_cancelled` audit event. Expiry job running twice creates exactly one expiry event.
6. **Volunteer Pickup & Proof**: Coordinator assigns volunteer → volunteer accepts within SLA window (accepting after reassignment returns `409`) → marks arrived → collected → uploads SHA-256-verified proof to MinIO (deduped via checksum/idempotency) → marks delivered → donor closes.
7. **Advisory Matching**: System computes deterministic 5-factor score + explanation JSON after filtering hard eligibility gates; coordinator explicitly confirms or overrides.
8. **Real-Time & Notifications**: SSE delivers reservation/pickup/expiry updates; reconnect with `Last-Event-ID` replays missed events from `sse_events` or sends fresh snapshot on gap.
9. **Impact Metrics**: Dashboard displays rescued quantity grouped by `unit`, separate nullable `estimated_meals` sum + coverage count, expired/failed counts, and average delivery duration.
10. **Quality Gates**: Unit/integration/concurrency/isolation/Playwright E2E tests pass once built; zero unmeasured claims in docs.

## 7. Milestones Overview

Matches [IMPLEMENTATION-PLAN.md](./IMPLEMENTATION-PLAN.md):
- M1: Auth, organisations, memberships, Docker Compose
- M2: Listings, safety declarations, image upload, search, expiry validation
- M3: Atomic reservation, recipient capacity, pickup state machine
- M4: Volunteer assignment, handoff proofs, notifications, outbox
- M5: Advisory matching engine, Leaflet maps, SSE, operational dashboard
- M6: Load tests, race tests, accessibility audit, docs polish, demo script
