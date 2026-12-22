# FoodRescue — Product Requirements and Technical Specification

## 1. Product summary

FoodRescue coordinates surplus food from restaurants, hostels, caterers and events with NGOs, community kitchens and volunteers before the food expires.

The product must prioritise safety, expiry time, pickup capacity and transparent handoff. It is a logistics and coordination platform; it is not a replacement for local food-safety regulations or professional inspection.

## 2. Problem

Usable surplus food is often wasted because donors cannot find a recipient quickly, NGOs cannot see available supply, and volunteers do not have a coordinated pickup workflow.

## 3. Goals

- Allow donors to list surplus food quickly.
- Match donations with eligible recipients and pickup capacity.
- Prevent two volunteers from claiming the same pickup.
- Track food from listing to handoff.
- Alert users before expiry or missed pickup.
- Provide transparent impact metrics.
- Support multiple organisations and delivery zones.

## 4. Users and permissions

| Role | Responsibilities |
|---|---|
| Donor | Create listings, confirm handoff and view impact |
| NGO coordinator | Claim or approve donations, manage recipient capacity |
| Volunteer | Accept pickup tasks and submit proof of handoff |
| Community kitchen | Request or receive suitable donations |
| Organisation admin | Manage members, zones and safety policies |
| Platform admin | Manage organisations and moderation |

## 5. Core workflow

```text
draft → published → reserved → pickup_assigned → collected → delivered → closed
```

Exception states:

```text
published → expired
reserved → reservation_cancelled
pickup_assigned → pickup_failed
collected → delivery_failed
```

### Donation listing

The donor supplies food type, quantity, preparation time, pickup window, expiry time, location and allergen information. The system validates that expiry is after the current time and stores the donor declaration.

### Matching

Matching scores recipients and volunteers by:

- distance;
- available pickup capacity;
- food category compatibility;
- expiry urgency;
- organisation preference;
- volunteer availability;
- current workload.

The system proposes a match. A human recipient coordinator confirms it.

### Reservation

Reservation must be atomic. If two NGOs attempt to claim the same donation, one succeeds and the other receives a conflict response.

## 6. Functional requirements

### Donor

- Create and edit a listing while it is draft or published.
- Upload a food image or proof document.
- See reservation and pickup status.
- Confirm handoff.
- Report a failed pickup.

### Recipient

- Set service zones and capacity.
- Browse suitable nearby listings.
- Reserve a listing.
- Assign a volunteer.
- Confirm delivery.

### Volunteer

- Set availability and preferred zone.
- See assigned pickups.
- Accept or reject within a time window.
- Mark arrived, collected and delivered.
- Upload proof-of-handoff image.

### Administration

- Configure categories, operating hours and minimum information.
- Suspend users or organisations.
- View expired and failed donations.
- Export anonymised impact data.

## 7. Data model

### organisations

```text
id, name, type, status, service_radius_km, created_at, updated_at
```

### users and memberships

Use the shared structure from the build playbook. A user may belong to multiple organisations with different roles.

### food_listings

```text
id, organisation_id, donor_id, title, category, quantity,
unit, prepared_at, expires_at, pickup_start_at, pickup_end_at,
allergens_json, latitude, longitude, notes, status, version,
created_at, updated_at
```

Indexes:

- `(organisation_id, status, expires_at)`
- `(status, pickup_start_at, pickup_end_at)`
- category and location index

### reservations

```text
id, listing_id, recipient_organisation_id, reserved_by,
status, reserved_at, expires_at, cancelled_at, created_at
```

Use a unique constraint or lock to allow only one active reservation per listing unless the listing supports partial quantities.

### pickup_tasks

```text
id, listing_id, volunteer_id, status, pickup_window_start,
pickup_window_end, assigned_at, accepted_at, collected_at, delivered_at
```

### handoff_proofs

```text
id, pickup_task_id, type, object_key, checksum, uploaded_by, created_at
```

### availability

```text
id, organisation_id, volunteer_id, weekday, start_time, end_time, zone_id
```

### impact_events

```text
id, listing_id, event_type, quantity, actor_id, occurred_at, metadata_json
```

### outbox_events and idempotency_keys

Use the shared definitions from the build playbook.

## 8. API design

Base path: `/api/v1`.

```text
POST /listings
GET  /listings?status=published&near_lat=&near_lng=&cursor=
GET  /listings/:listingId
PATCH /listings/:listingId
POST /listings/:listingId/reserve
POST /listings/:listingId/cancel-reservation
```

```text
POST /listings/:listingId/pickup-tasks
POST /pickup-tasks/:taskId/accept
POST /pickup-tasks/:taskId/arrive
POST /pickup-tasks/:taskId/collect
POST /pickup-tasks/:taskId/deliver
POST /pickup-tasks/:taskId/proofs
```

```text
GET /dashboard/donations
GET /dashboard/impact
GET /organisations/:organisationId/capacity
GET /notifications
GET /events/stream
```

API rules:

- Reservation and pickup mutations require idempotency keys.
- Use `409 Conflict` when a listing has already been reserved.
- Use cursor pagination.
- Never expose donor phone or exact personal information to unauthorised recipients.

## 9. Matching engine

The first version can use a deterministic score:

```text
score =
  distance_score * 0.30
  + expiry_urgency_score * 0.25
  + capacity_score * 0.20
  + category_score * 0.15
  + workload_score * 0.10
```

Store the score explanation with every recommendation so a coordinator can understand why it was suggested.

Never make safety decisions solely through an AI model. Use explicit rules for expired food, missing allergen data, capacity and pickup windows.

## 10. Background jobs

| Queue | Job |
|---|---|
| expiry | mark listings expired |
| matching | calculate nearby recipients and volunteers |
| notifications | send reservation and pickup reminders |
| pickup | escalate missed pickup windows |
| analytics | aggregate food rescued and delivery metrics |
| cleanup | delete temporary uploads after retention period |

Jobs must be idempotent. For example, running `expire_listing` twice must not create two expiry events.

## 11. Real-time behaviour

Use SSE for the first version:

- donor receives reservation status;
- recipient sees pickup progress;
- volunteer sees assignment changes;
- admin sees expiring listings;
- dashboard refreshes operational counters.

On reconnect, the client sends the last event ID and the server returns missed events from a short event history.

## 12. Scalability and reliability

### Important concurrency cases

- Two recipients reserve one listing.
- A listing expires while a reservation request is in progress.
- A volunteer accepts a task after it has been reassigned.
- A delivery proof is uploaded twice.
- A notification worker crashes after sending but before marking success.

Use database transactions, row locks or optimistic version checks, idempotency keys and an outbox event record.

### Portfolio validation targets

- 50,000 listings
- 10,000 organisations and users in seeded data
- 500 concurrent listing searches
- 100 concurrent reservation attempts against the same listing
- zero duplicate active reservations
- expiry worker processing 10,000 expired listings safely
- p95 search latency below 500 ms with indexed queries

## 13. Testing plan

- Unit test matching score and eligibility rules.
- Integration test reservation transaction.
- Test exact same listing under concurrent requests.
- Test expiry and reservation race conditions.
- Test cross-organisation access.
- Test worker retry and duplicate execution.
- Playwright test: donor listing → NGO reservation → volunteer pickup → delivery proof → impact dashboard.

## 14. Implementation sequence

### Milestone 1

Authentication, organisations, memberships and Docker setup.

### Milestone 2

Food listing, image upload, search, filters and expiry validation.

### Milestone 3

Reservation transaction, recipient capacity and pickup state machine.

### Milestone 4

Volunteer assignment, proof upload and notifications.

### Milestone 5

Matching engine, maps, SSE and operational dashboard.

### Milestone 6

Load tests, race-condition tests, documentation and demo recording.

## 15. Demo script

1. Donor creates a surplus-food listing.
2. NGO coordinator sees nearby available food.
3. Two browser sessions attempt to reserve it; only one succeeds.
4. Coordinator assigns a volunteer.
5. Volunteer accepts, collects and delivers the donation.
6. Volunteer uploads proof of handoff.
7. Donor sees the final status.
8. Dashboard shows quantity rescued and average delivery time.

