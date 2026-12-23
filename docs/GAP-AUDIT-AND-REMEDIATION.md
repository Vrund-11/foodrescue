# FoodRescue — Functional, UI, API & Logic Gap Audit

> **Status:** Spec Only — awaiting approval before implementation.
> **Scope:** Full audit of `apps/api`, `apps/web`, `apps/worker`, `packages/contracts`, `packages/config`, `e2e`, and `docs`.

---

## Summary Counts

- **P0 (Broken / Blocking):** 6
- **P1 (Missing Operational CRUD / Logic / Wiring):** 11
- **P2 (Polish / SSE / Doc & Test Drift):** 5

---

## P0 — Broken / Blocking

### F-P0-1: OpenStreetMap `403 Access blocked`, Ignored `TILE_URL` & CSP Mismatch
- **Where:**
  - `apps/web/index.html:6` — sets `<meta name="referrer" content="no-referrer" />`.
  - `apps/web/src/components/LeafletMap.tsx:62` — hardcodes `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` and ignores `TILE_URL` / `VITE_TILE_URL`.
  - `apps/api/src/app.ts:104, 110` — Helmet CSP `new URL(env.TILE_URL).origin` mismatches `{s}` subdomains (`a/b/c`).
  - `e2e/visual-qa.spec.ts:14` — suppresses `tile.openstreetmap.org` console errors.
- **Root Cause:** `no-referrer` triggers OSM HTTP `403` policy blocks (`http://osm.wiki/Blocked`); hardcoded tile URL + single-origin CSP breaks custom/CDN basemaps.
- **Implementation Plan:**
  1. Change `apps/web/index.html:6` referrer meta to `strict-origin-when-cross-origin`.
  2. Support `VITE_TILE_URL` in `packages/config`, `.env.example`, and `LeafletMap.tsx`, defaulting to CARTO Voyager/Positron (`https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png`) with proper attribution and automatic failover on `tileerror`.
  3. Expand `{s}` subdomains + `https://*.basemaps.cartocdn.com` in `apps/api/src/app.ts` CSP `imgSrc`.
  4. Remove tile error suppression in `e2e/visual-qa.spec.ts` and verify clean map tile loads.
  5. Retake `docs/images/listings-feed.png` after fix.

### F-P0-2: Self-Registered Organisations Locked Out of `org_admin` Flows
- **Where:** `apps/api/src/modules/auth/routes.ts:42-46, 77`, `apps/web/src/pages/RegisterPage.tsx`.
- **Root Cause:** Registration uses `defaultRoleForOrgType()` (`donor`, `ngo_coordinator`, or `community_kitchen`) and creates **zero** `org_admin` users when a new org is registered. Users cannot open `/zones`, configure service radius/coordinates, toggle `strictCapacity`, or invite teammates.
- **Implementation Plan:**
  1. Grant initial creator of a newly created org `org_admin` + operational role (dual membership OR `org_admin` permission / role selector on registration), OR bootstrap creator as `org_admin` alongside their domain role (`activeRole` switchable).

### F-P0-3: Newly Registered NGOs & Kitchens Permanently Disqualified from Matching
- **Where:**
  - `apps/api/src/lib/matching.ts:204-205` & `apps/worker/src/handlers/matching.ts:231-234`
  - `apps/api/src/modules/organisations/routes.ts:47-63` (`formatOrganisation`)
  - `apps/web/src/pages/RegisterPage.tsx` & `apps/web/src/pages/ZonesPage.tsx:310-360`
- **Root Cause:** Matching hard-fails with `missing_organisation_coordinates` if `baseLatitude`/`baseLongitude` are `null`. Neither `RegisterPage.tsx` nor `ZonesPage.tsx` exposes location/coordinates/accepted categories/supported storage/operating hours, and `formatOrganisation()` omits them from API responses.
- **Implementation Plan:**
  1. Return full org configuration fields (`baseLatitude`, `baseLongitude`, `addressLine`, `acceptedCategories`, `preferredCategories`, `supportedStorage`, `operatingHoursJson`, `contactPhone`, `contactEmail`, `timezone`) in `formatOrganisation()`.
  2. Add optional address + Leaflet map pin on `RegisterPage.tsx` when creating a new org, and full Org Settings form in `ZonesPage.tsx` (or `/org/settings`).

### F-P0-4: NGO / Community Kitchen Cannot View Active Reservations After Claiming
- **Where:** `apps/api/src/modules/listings/routes.ts:250-278`, `apps/web/src/pages/ListingsPage.tsx:37-42`, `apps/web/src/App.tsx`.
- **Root Cause:** `GET /listings` forces `status = 'published'` for non-owners (`mine=true` filters donor org only). Once an NGO reserves a listing (`status = 'reserved'`), leaving `ListingDetailPage` makes it vanish from `/listings` AND it is absent from `/pickups` until a volunteer pickup task exists.
- **Implementation Plan:**
  1. Add recipient-scoped reservation listing support (`GET /api/v1/reservations` or `GET /listings?claimedByMe=true` returning listings where active `reservations.recipientOrgId = auth.activeOrganisationId` + status filter `reserved`, `pickup_assigned`, `collected`, `delivered`).
  2. Add **My Reservations** tab/filter on `ListingsPage.tsx` (and `/recipient/reservations` route).

### F-P0-5: Coordinator Cannot Reassign Volunteers in UI Once Assigned
- **Where:** `apps/api/src/modules/pickup-tasks/routes.ts:461-650`, `apps/web/src/pages/ListingDetailPage.tsx:444`, `apps/web/src/pages/PickupDetailPage.tsx`.
- **Root Cause:** API supports volunteer reassignment on `assigned`/`accepted` tasks, but `ListingDetailPage` hides `Assign Volunteer` & `Cancel Reservation` when `status === 'pickup_assigned'`, and `PickupDetailPage` shows zero coordinator controls.
- **Implementation Plan:**
  1. Enable `Reassign Volunteer` and `Cancel Reservation` on `ListingDetailPage` while `pickup_assigned` (and task `assigned`/`accepted`).
  2. Add Coordinator panel on `PickupDetailPage` (Reassign, Cancel Reservation, Mark No-Show, link back to `/listings/:id`) and hide volunteer-only step buttons from coordinators.

### F-P0-6: Staff Invitation Acceptance Completely Unwired in UI (+ No Email Outbox)
- **Where:** `apps/api/src/modules/auth/routes.ts:626-816`, `apps/api/src/modules/organisations/routes.ts:200-310`, `apps/web/src/pages/ZonesPage.tsx:86-97`, `apps/web/src/App.tsx`.
- **Root Cause:** `POST /organisations/:id/members` emits no notification/outbox email, `ZonesPage` discards the returned `inviteToken`, and `apps/web` has no `/accept-invite` route or form.
- **Implementation Plan:**
  1. Emit `organisation.member_invited` outbox notification (`notifications` worker handles direct email send to Mailpit/SMTP) and persist pending invites list (`GET /organisations/:id/members` showing status + copyable dev invite URL/resend/revoke).
  2. Build `/accept-invite` (`AcceptInvitePage.tsx`) wired to `POST /api/v1/auth/invitations/accept`.

---

## P1 — Missing Operational CRUD & Role Flows

- **F-P1-1 Org Member Role Edit & Suspension:** Implement `PATCH /api/v1/organisations/:id/members/:membershipId` (already defined in `schemas.ts:183` & `API-CONTRACT.md` §4.3) and wire role dropdown + suspend/reactivate buttons in `ZonesPage.tsx`.
- **F-P1-2 Org-Scoped Audit & Exceptions:** Allow `org_admin` on `GET /admin/audit` & `GET /admin/exceptions` (scoped strictly to `auth.activeOrganisationId`) per `API-CONTRACT.md` §4.7 and expose `/org/audit` tab.
- **F-P1-3 Donor Edit Listing, Delete Draft & Withdraw Published:** Wire existing `PATCH /listings/:id` (edit quantity/expiry/allergens/storage/pickup window/location) and `DELETE /listings/:id` (drafts) into `api.ts` and `ListingDetailPage.tsx`; add explicit withdraw/cancel for `published` listings with active-reservation race guard.
- **F-P1-4 Listing Photo Upload Offline Fallback & Photo Preview:** Expose `photoObjectKey` on `listingDtoSchema` (`projection.ts`) + `GET /listings/:id/photo-download-url` so uploaded food photos render on cards/detail; add multipart proxy upload fallback (or retry/save-without-photo preserving idempotency key on created draft) in `CreateListingPage.tsx` so MinIO-offline failures do not spawn duplicate drafts.
- **F-P1-5 Coordinator Match Visibility & Empty Volunteer UX:** Expose advisory match recommendations on `published` listings (`API-CONTRACT.md` §4.5); populate human-readable `targetLabel` in API (`matching.ts` / routes) instead of rendering raw UUID slices; include diagnostic reason when matching volunteers = 0; filter active-only volunteers in `Assign Volunteer` modal (`m.status === 'active'`) and replace raw UUID fallback input with an empty-state prompt linking to invite volunteers.
- **F-P1-6 Donor Pickup Visibility & Dispute Flow:** Allow donor org read-only view of linked `/pickups/:taskId` and add Dispute button on `collected` / `delivered` states (in addition to `Report Pickup Failed`).
- **F-P1-7 Volunteer Proof Multipart Fallback & Proof Viewer:** Expose `requireDeliveryProof` & `uploadMaxBytes` via `/api/v1/meta` or `/auth/me`; fallback from presigned PUT failure to existing `POST /pickup-tasks/:taskId/proofs/upload` (`pickup-tasks/routes.ts:2131`) cleanly; wire `GET /pickup-tasks/:taskId/proofs/:proofId/download-url` to preview uploaded proof thumbnails.
- **F-P1-8 Volunteer Availability Validation & Org Admin Access:** Validate `endTime > startTime` on client in `AvailabilityPage.tsx`; allow `org_admin` route access per backend permissions (`App.tsx:138`).
- **F-P1-9 Platform Admin DLQ Endpoints & UI:** Add `GET /api/v1/admin/dlq` & `POST /api/v1/admin/dlq/:id/replay` reading `dead_letter_jobs` and build DLQ management tab in `AdminPage.tsx`.
- **F-P1-10 Dynamic Category CRUD & Wiring:** Allow `GET /api/v1/admin/categories` for all authenticated users (align seed category `beverages` with contracts), wire `POST`/`DELETE` category creation/deactivation in `AdminPage.tsx`, and replace hardcoded `CATEGORY_OPTIONS` (`format.ts:71-78`) with live API query.
- **F-P1-11 Admin Export Filters, Exceptions Proof Viewer & Audit Pagination:** Add `from`/`to` date range + JSON/CSV format selector on `AdminPage.tsx`, add proof/timeline drawer on Exceptions, add Previous/page pagination on Audit, and allow `platform_admin` read access on `/pickups/:taskId`.

---

## P2 — Polish, SSE & Doc/Test Drift

1. Fix `apps/web/src/lib/sse.tsx` cache invalidation keys (`['listing']`, `['listing', id, 'matches']`, `['pickup-task-proofs']`) and reset `lastEventIdRef` whenever `session.activeOrganisationId` changes.
2. Add missing `/profile` route & spec path aliases in `App.tsx` (`/recipient/reservations`, `/org/members`, `/org/settings`, `/org/audit`, `/admin/*`).
3. Fix client-side MIME validation in `PickupDetailPage.tsx:148` (reject invalid file types instead of coercing to `image/jpeg`) and align `UPLOAD_MAX_BYTES` validation dynamically.
4. Fix stale `/volunteers/me/availability` mock path in `e2e/visual-qa.spec.ts` and `e2e/a11y.spec.ts`, and update stale `"Spec phase"` headers in `docs/{PRD,SCREENS-AND-FLOWS,API-CONTRACT}.md`.
5. Retake `docs/images/listings-feed.png` after F-P0-1 basemap fix.
