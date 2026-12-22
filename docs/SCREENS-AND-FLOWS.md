# FoodRescue — Screens and Flows (`SCREENS-AND-FLOWS.md`)

> Mobile-first responsive web (`apps/web`), Tailwind CSS, Leaflet + OpenStreetMap, WCAG 2.1 AA target.
> References: [PRD.md](./PRD.md), [API-CONTRACT.md](./API-CONTRACT.md), [MATCHING-AND-FOOD-SAFETY.md](./MATCHING-AND-FOOD-SAFETY.md).
> **Status:** UX specification (UI not yet implemented).

## 1. Global UX & Accessibility Standards (WCAG 2.1 AA)

- **Expiry countdown badges (color + text + icon, never color alone)**:
  - `> 3h`: slate badge + clock icon + `"Expires in 3h 20m"`
  - `60m–180m`: amber badge + warning triangle + `"Urgent · 1h 45m left"`
  - `< 60m`: red high-contrast badge + alert icon + `"Critical · 38m left"`
  - `<= 0`: dark neutral + slash icon + `"Expired"` (reserve button disabled + `aria-disabled="true"`)
  - Live ticker updates every 30s (`aria-live="off"` to prevent screen-reader spam; polite announcement only when crossing `60m` or `0m`).
- **Food-safety disclaimer banner**: Visible on Donor Create/Publish, Listing Detail, Reserve Modal, and Volunteer Collect screens. Clear plain text, dismissible only per-session on read-only dashboards (never bypassable on publish/reserve checkbox).
- **Allergen visibility**: Standardized high-contrast chips with text labels (`Dairy`, `Peanuts`, `Gluten`, etc.). Explicit `"No known listed allergens (donor confirmed)"` badge when empty + confirmed.
- **Quantity vs Meals**: Rendered separately everywhere (`18.5 kg` never converted; optional `"Donor est.: 40 meals"` labeled `"donor-provided"` or `"Meal estimate not provided"`).
- **A11y baseline**: Keyboard navigable (tab order, `Esc` closes modals, visible `:focus-visible` ring), `>= 4.5:1` text contrast (`>= 3:1` UI controls), `>= 44×44px` touch targets (volunteer flow), `<label htmlFor>` + `aria-describedby` errors, `prefers-reduced-motion` honored, semantic landmarks (`header`, `nav`, `main`, `aside`), list alternative alongside every Leaflet map (maps never only way to select a listing).
- **Standard states on every screen**:
  - **Loading**: Skeleton cards/rows matching layout height (no layout shift).
  - **Empty**: Actionable copy + primary CTA (e.g., `"No active listings in 10 km — widen radius or adjust allergen filter"`).
  - **Error**: Inline banner with human message, `requestId` copy chip, and Retry action (`409` → `"Claimed by another org — Refresh list"`, `410` → `"Listing expired — Removed from available feed"`).
- **Org Switcher**: Persistent top-bar dropdown when user has `>= 2` active memberships (`POST /auth/switch-org`); resets TanStack Query cache & reconnects SSE stream on switch.

## 2. Route & Screen Inventory by Role

### Public / Shared
| Route | Screen | Key Elements |
|---|---|---|
| `/login` | Sign In | Email/password, validation, link to register, dev-mode hint hidden in prod |
| `/register` | Register Org / User | Org type selector (`donor`, `ngo`, `community_kitchen`), name, email, password strength |
| `/notifications` | Notification Inbox | Unread filter, mark-read, deep links to listing/task, cursor load-more |
| `/profile` | Account & Org Switch | Active orgs, session logout, safety disclaimer link |

### 2.1 Donor (`donor`)
| Route | Screen | Primary Actions & States |
|---|---|---|
| `/donor/listings` | My Listings | Tabs (`Draft`, `Published`, `Active Claim`, `Delivered/Closed`, `Expired/Failed`), SSE status pills, quick expiry badges |
| `/donor/listings/new` | Create / Edit Listing | 2-step form (1: food, qty+unit, optional nullable `estimated_meals`, category, photo upload; 2: **mandatory safety declaration** — `prepared_at`, `expires_at`, pickup window, `storage_condition`, allergen checklist or explicit `None confirmed`, safety disclaimer checkbox). Buttons: `Save Draft`, `Publish`. |
| `/donor/listings/:id` | Listing Detail & Timeline | Status timeline from `impact_events`, active claim status & assigned volunteer name (once assigned), `Confirm Closure` (`delivered → closed`), `Report Pickup Failed` modal (reason required). |
| `/donor/impact` | Donor Impact | Rescued quantity grouped by `unit`, separate donor-provided `estimated_meals` coverage, expired/failed count. |

### 2.2 NGO Coordinator (`ngo_coordinator`) & 2.3 Community Kitchen (`community_kitchen`)
| Route | Screen | Primary Actions & States |
|---|---|---|
| `/discover` | Nearby Surplus Feed (List + Map) | Split view (desktop) / toggle `List | Map` (mobile). Leaflet pins + accessible list cards. Filters: radius, category, storage, exclude allergens, expiring window. Donor PII visibly marked `"Contact revealed after reservation"`. |
| `/discover/listings/:id` | Listing Detail & Reserve | Allergen chips, safety declaration summary (read-only), expiry countdown, disclaimer ack, **Atomic Reserve** button (`Idempotency-Key` generated per click). Handles `409` / `410` gracefully. |
| `/recipient/reservations` | Active Reservations | Cancel reservation modal (notes listing re-opens if unexpired), exact donor pickup address & phone revealed here, assign/reassign volunteer CTA. |
| `/recipient/reservations/:id/assign` | Advisory Match & Assign Volunteer | Shows ranked **advisory** volunteer suggestions with expandable score breakdown (`distance 30%`, `expiry 25%`, `capacity 20%`, `category 15%`, `workload 10%`) + manual override selector. |
| `/recipient/capacity` | Capacity & Preferences | Per-unit capacity editor (`kg`, `trays`, `litres`, etc. — no auto-conversion), supported storage (`chilled`/`frozen`/`hot_held`), preferred/accepted categories, operating hours, strict capacity toggle. |
| `/recipient/impact` | Recipient Impact | Received qty by unit, meal estimates coverage, avg delivery duration. |

### 2.4 Volunteer (`volunteer` — Mobile-First `360px–430px`)
| Route | Screen | Primary Actions & States |
|---|---|---|
| `/volunteer/tasks` | My Pickup Queue | Bottom-nav app shell (`Queue`, `Availability`, `Notifications`, `Profile`). Pending offers show accept deadline countdown (`"Accept within 12m"`). |
| `/volunteer/tasks/:id` | Task Execution Stepper | Single-column sticky CTA buttons (`>= 48px` height): `Accept` / `Reject` → `I've Arrived` → `Mark Collected` (food-safety inspection reminder) → `Upload Proof Photo` (camera/file picker, client SHA-256 + size check + upload progress) → `Mark Delivered`. Shows donor exact address + tap-to-call `tel:` only while active. `Report Issue / Fail` sheet. Stale `409 TASK_REASSIGNED` shows clear alert and returns to queue. |
| `/volunteer/availability` | Availability & Zone | Weekly day/time slot toggles + preferred service zone dropdown. |

### 2.5 Organisation Admin (`org_admin`)
| Route | Screen | Primary Actions & States |
|---|---|---|
| `/org/members` | Members & Roles | Invite user, change role, suspend member (cannot self-demote last admin). |
| `/org/zones` | Service Zones | Leaflet center-pin + radius slider (1–50 km), active toggle. |
| `/org/settings` | Org Profile & Safety Minimums | Service radius, public display name, operating hours, default storage capabilities. |
| `/org/audit` | Audit & Exceptions | Org-scoped `impact_events`, expired/failed pickup table. |

### 2.6 Platform Admin (`platform_admin`)
| Route | Screen | Primary Actions & States |
|---|---|---|
| `/admin/dashboard` | Operations Overview | Live SSE counters: published, expiring `<60m`, active pickups, expired today, failed pickups. |
| `/admin/organisations` | Org Moderation | Search/filter, `Suspend` / `Activate` confirmation with reason. |
| `/admin/users` | User Moderation | Search, suspend user (revokes sessions). |
| `/admin/categories` | Category & Safety Config | CRUD food categories, global min pickup buffer config. |
| `/admin/exceptions` | Expired & Failed Donations | Cross-org investigation view, timeline drawer, proof image viewer. |
| `/admin/exports` | Anonymised Impact Export | Date range picker, CSV/JSON download (shows explicit notice: zero PII, separate units & nullable meal estimates). |

## 3. Primary End-to-End Flows

```mermaid
flowchart TD
  D1["Donor creates draft + safety declaration"] --> D2["Publishes listing (allergens + future expiry)"]
  D2 --> N1["NGO/Kitchen browses /discover (PII redacted)"]
  N1 --> N2{"Concurrent Reserve"}
  N2 -- "201 Winner" --> R1["Exact address & phone revealed"]
  N2 -- "409 Loser / 410 Expired" --> N1
  R1 --> R2["Coordinator checks advisory volunteer match & assigns"]
  R2 --> V1["Volunteer accepts before deadline (mobile)"]
  V1 --> V2["Arrived -> Collected -> Upload proof -> Delivered"]
  V2 --> D3["Donor confirms Closed"]
  D3 --> I1["Impact dashboard updates by unit + donor meal est"]
```

## 4. Volunteer Reconnect & Offline-Tolerance Note
- v1 is online-first web (no offline mutation queue). Network loss during proof upload preserves selected file preview and allows one-tap retry with the **same** `Idempotency-Key`.
- SSE disconnect triggers visual subtle pill `"Reconnecting live updates..."` and auto-replays via `Last-Event-ID`; `snapshot_required` triggers quiet TanStack Query invalidation.
