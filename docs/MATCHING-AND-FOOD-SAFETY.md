# FoodRescue — Matching Engine & Food Safety Specification

> Authoritative rules for advisory matching, eligibility gates, safety declarations, allergens, and impact metric separation.
> References: [foodrescue-prd-techspec.md](./foodrescue-prd-techspec.md) (§5, §9), [DECISIONS.md](./DECISIONS.md) (ADR-007, ADR-008), [DATA-MODEL.md](./DATA-MODEL.md).

## 1. Food-Safety Disclaimer (Mandatory Everywhere)

> **FoodRescue is a coordination and logistics platform only.** It does **not** certify, verify, inspect, or assure the safety, freshness, temperature history, allergen accuracy, or regulatory compliance of any food listing. Donors remain responsible for lawful handling and accurate disclosures; recipients remain responsible for inspecting food at handoff and complying with local food-safety regulations.

Placement required:
- Donor listing creation & publish confirmation screen (checkbox required)
- Listing detail view & recipient reserve confirmation modal
- Volunteer pickup collection confirmation screen
- API documentation header & `/meta` response disclaimer field
- Anonymised impact export footer/metadata

**Hard rule:** AI/ML models must **never** override expiry gates, approve missing allergen data, mark food safe, or auto-resolve failed deliveries.

## 2. Mandatory Donor Food-Safety Declaration

Table: `food_safety_declarations` (1:1 required before `draft → published`).

| Field | Rule | Failure Error |
|---|---|---|
| `prepared_at` | `timestamptz NOT NULL`, `<= NOW()` (no future preparation time) | `422 INVALID_PREPARED_TIME` |
| `expires_at` | `timestamptz NOT NULL`, `> prepared_at`, and `> NOW() + MIN_PUBLISH_BUFFER_MIN` (default `15m`) | `422 INVALID_EXPIRY_TIME` |
| `storage_condition` | Enum: `hot_held`, `chilled`, `frozen`, `ambient`, `dry_packaged` | `422 MISSING_STORAGE_CONDITION` |
| `allergens_json` | Non-null JSON array of canonical codes (see §3). If empty `[]`, `allergens_none_confirmed` **must** be `true`. | `422 MISSING_ALLERGEN_DECLARATION` |
| `allergens_none_confirmed` | Boolean; explicit donor confirmation that no listed allergens are present | `422 MISSING_ALLERGEN_DECLARATION` |
| `handling_notes` | Optional text (e.g., "kept in insulated cambro box; reheat before serving"), max 500 chars | `422 VALIDATION_ERROR` |
| `declaration_accepted` | Must be `true` on publish | `422 DECLARATION_NOT_ACCEPTED` |
| `declaration_text_version` | Immutable version string (e.g., `2026-12-v1`) | Stored server-side |
| `accepted_at` / `accepted_by` | Server timestamp + authenticated donor `user_id` (never trusted from client) | Stored server-side |

Immutability: Once a listing moves to `reserved` or later, its `food_safety_declarations` row is immutable. Edits while `published` reset `accepted_at`/`accepted_by`, require re-checking `declaration_accepted`, bump `food_listings.version`, and trigger re-matching + notification if previously matched.

## 3. Canonical Allergen Codes & Visibility

Standardized array values (Zod enum in `packages/contracts`):
`gluten`, `dairy`, `eggs`, `nuts`, `peanuts`, `soy`, `fish`, `shellfish`, `sesame`, `mustard`, `celery`, `sulphites`, `other`.

If `other` included, `allergen_other_text` required (max 200 chars). UI must display:
- Present allergens as high-contrast text chips (never color alone) with warning icon
- Explicit `"No known listed allergens (donor confirmed)"` badge when `[]` + `allergens_none_confirmed = true`
- `"Allergen info missing — cannot publish/reserve"` block if corrupted/legacy draft lacks declaration

## 4. Quantity vs Estimated Meals Separation

- `quantity`: `numeric(12,3) NOT NULL CHECK (quantity > 0)`
- `unit`: enum `'kg' | 'litres' | 'trays' | 'packets' | 'boxes' | 'pieces'`
- `estimated_meals`: `integer NULL CHECK (estimated_meals IS NULL OR estimated_meals > 0)`

**Strict prohibition:** Backend, worker, analytics, and frontend must **never** compute `estimated_meals` from `quantity` (no `kg * 2.5`, no `trays * 10`, etc.).
- Dashboard rescued metrics render separate rows/cards per unit (`42.5 kg`, `18 trays`, `60 packets`, `12 litres`).
- Meals card displays sum strictly over listings where `estimated_meals IS NOT NULL` plus explicit qualifier: `"Donor-provided estimate across X of Y delivered listings (Z listings omitted estimate)."`
- CSV/JSON export preserves `quantity`, `unit`, and `estimated_meals` (empty/`null` when unprovided) as distinct columns.

## 5. Matching Engine — Advisory Only

Recommendations are **suggestions**. A human `ngo_coordinator` / `community_kitchen` (or `org_admin`) explicitly reserves a listing or assigns a volunteer. Nothing auto-reserves or auto-assigns in v1.

### 5.1 Hard Eligibility Gates (Pre-Score Filtering)

Evaluated deterministically in SQL/TS before scoring. Any failed gate **excludes** candidate and records `disqualified_reason` in diagnostics (not returned as a top recommendation):

**Recipient Candidate Gates (`target_type = 'organisation'`):**
1. `listing.status = 'published'`
2. `listing.organisation_id != candidate_org.id` (no self-matching)
3. `listing.expires_at > NOW() + (MIN_PICKUP_BUFFER_MIN || 30) minutes`
4. `listing.pickup_end_at > NOW() + (MIN_PICKUP_BUFFER_MIN || 30) minutes`
5. `food_safety_declarations` exists with `declaration_accepted = true`, valid timestamps, non-null `storage_condition`, valid allergen declaration
6. `candidate_org.status = 'active'` and `candidate_org.type IN ('ngo', 'community_kitchen')`
7. Distance `distance_km <= min(candidate_org.service_radius_km, MAX_MATCH_RADIUS_KM=25)`
8. Category compatibility: `listing.category` in recipient's `accepted_categories` (preferred or secondary)
9. Storage compatibility: `listing.storage_condition` in recipient's `supported_storage` (e.g., chilled/frozen requires cold capability)
10. Capacity non-zero: if recipient tracks `recipient_capacities` for `listing.unit`, `remaining_quantity > 0` (when `strict_capacity = true`, must be `>= listing.quantity`)
11. Window overlap: `max(listing.pickup_start_at, org_window_start) < min(listing.pickup_end_at, org_window_end)` (with at least `MIN_PICKUP_BUFFER_MIN` overlap)

**Volunteer Candidate Gates (`target_type = 'volunteer'`):**
1. Active `memberships` row with `role = 'volunteer'` in the reserving recipient org (or authorized shared pool flag, disabled by default)
2. `availability` slot covers listing pickup window (matching weekday + start/end time in org timezone)
3. `active_open_tasks < max_concurrent_tasks` (default `3`)
4. Distance from volunteer preferred zone center `<= zone.radius_km + 5 km` (or zone match)
5. Listing is `reserved` (unassigned) or `pickup_failed` (awaiting reassignment) and still unexpired

### 5.2 Weighted Deterministic Formula (`formula_version = 'v1.0.0'`)

```text
score =
  (distance_score       * 0.30)
+ (expiry_urgency_score * 0.25)
+ (capacity_score       * 0.20)
+ (category_score       * 0.15)
+ (workload_score       * 0.10)
```

All sub-scores clamped to `[0.0000, 1.0000]`. Final `score` rounded to 4 decimal places (`numeric(5,4)`).

| Component | Weight | Exact Normalization Formula | Edge / Missing-Data Rule |
|---|---|---|---|
| `distance_score` | `0.30` | `clamp(1 - (distance_km / max_radius_km), 0, 1)` where `max_radius_km = min(candidate.service_radius_km, 25)` | Exact Haversine (`R = 6371 km`). `distance_km = 0` → `1.0`. |
| `expiry_urgency_score` | `0.25` | `minutes_left = (expires_at - now) / 60`; `clamp(1 - (minutes_left / 360), 0, 1)` (6h horizon) | Items expiring in 45m → `0.875`; 3h → `0.500`; >=6h → `0.000`. Infeasible `< 30m` excluded by gate #3 before scoring. Optional travel feasibility check: `minutes_left - ceil(distance_km * 3)` must be `>= 15m` (20 km/h urban heuristic, flagged as `estimated_travel_min` advisory only). |
| `capacity_score` | `0.20` | If compatible unit capacity tracked: `clamp(remaining_capacity / listing.quantity, 0, 1)` (for volunteer, `remaining_vehicle_cap / listing.quantity`). | If capacity row not configured for that unit (non-strict), assign neutral `0.5000` and set `explanation.capacity.note = 'unit_capacity_untracked'`. |
| `category_score` | `0.15` | `1.0000` if `listing.category` in `preferred_categories`; `0.6000` if in `accepted_categories` (secondary); `0.0000` otherwise (excluded by gate #8) | For volunteers without category restriction, defaults to `1.0000`. |
| `workload_score` | `0.10` | `clamp(1 - (active_open_tasks / max_concurrent_tasks), 0, 1)` | Default `max_concurrent_tasks`: recipient org `10`, volunteer `3`. `0` active → `1.0000`; at cap → `0.0000`. |

**Tie-breaking (deterministic, preserves exact §9 weights):**
1. Higher `score`
2. Higher `org_preference_flag` (boolean donor/recipient preferred pair, `1` before `0` — resolves spec §5 mention without altering §9 weights)
3. Shorter `distance_km`
4. Lexicographic `target_id ASC`

### 5.3 Stored Explanation JSON (`match_recommendations.explanation_json`)

```json
{
  "formula_version": "v1.0.0",
  "computed_at": "2026-12-22T12:00:00Z",
  "advisory_only": true,
  "gates_passed": [
    "listing_published",
    "not_expired",
    "safety_declaration_complete",
    "within_radius",
    "category_compatible",
    "storage_compatible",
    "window_overlap",
    "capacity_available"
  ],
  "inputs": {
    "distance_km": 3.4,
    "max_radius_km": 10.0,
    "minutes_until_expiry": 95,
    "estimated_travel_min": 11,
    "listing_quantity": 20,
    "listing_unit": "trays",
    "remaining_capacity": 30,
    "category": "cooked_meals",
    "category_tier": "preferred",
    "active_open_tasks": 2,
    "max_concurrent_tasks": 10
  },
  "scores": {
    "distance":       { "raw": 0.6600, "weight": 0.30, "weighted": 0.1980 },
    "expiry_urgency": { "raw": 0.7361, "weight": 0.25, "weighted": 0.1840 },
    "capacity":       { "raw": 1.0000, "weight": 0.20, "weighted": 0.2000 },
    "category":       { "raw": 1.0000, "weight": 0.15, "weighted": 0.1500 },
    "workload":       { "raw": 0.8000, "weight": 0.10, "weighted": 0.0800 }
  },
  "total_score": 0.8120,
  "tie_breaker": { "preferred_pair": false, "distance_km": 3.4 },
  "notes": []
}
```
UI surfaces `"Advisory match (81%)"` with expandable breakdown tooltip showing each factor's raw value, weight, and note — zero black-box recommendations.
