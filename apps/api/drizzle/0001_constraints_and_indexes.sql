-- Partial unique indexes & critical concurrency invariants
CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_email_active" ON "users" ("email") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_membership_org_user_role" ON "memberships" ("organisation_id", "user_id", "role") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_zones_org_name" ON "zones" ("organisation_id", "name") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_rec_cap_org_unit_zone_storage" ON "recipient_capacities" ("organisation_id", "unit", "zone_id", "storage_condition") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_reservation_per_listing" ON "reservations" ("listing_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_open_pickup_task_per_listing" ON "pickup_tasks" ("listing_id") WHERE "status" IN ('assigned', 'accepted', 'arrived', 'collected');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_proof_dedupe" ON "handoff_proofs" ("pickup_task_id", "type", "checksum_sha256");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_match_listing_target_ver" ON "match_recommendations" ("listing_id", "target_type", "target_id", "formula_version");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_idemp_scope" ON "idempotency_keys" ("user_id", "organisation_id", "idempotency_key", "http_method", "route_path") NULLS NOT DISTINCT;--> statement-breakpoint

-- Partial & GIN performance indexes
CREATE INDEX IF NOT EXISTS "idx_listings_published_exp_id" ON "food_listings" ("expires_at" ASC, "id" ASC) WHERE "status" = 'published' AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_listings_cat_geo" ON "food_listings" ("status", "category", "latitude", "longitude") WHERE "status" = 'published' AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_listings_allergens_gin" ON "food_listings" USING GIN ("allergens_json") WHERE "status" = 'published';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reservations_exp" ON "reservations" ("status", "expires_at") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_pickup_tasks_deadline" ON "pickup_tasks" ("status", "accept_deadline_at") WHERE "status" = 'assigned';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_pickup_tasks_missed" ON "pickup_tasks" ("status", "pickup_window_end") WHERE "status" IN ('assigned', 'accepted', 'arrived');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_avail_org_day" ON "availability" ("organisation_id", "weekday", "start_time", "end_time") WHERE "is_active" = true AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notif_user_unread" ON "notifications" ("user_id", "created_at" DESC) WHERE "read_at" IS NULL AND "channel" = 'in_app';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_outbox_pending" ON "outbox_events" ("status", "next_attempt_at") WHERE "status" IN ('pending', 'processing');--> statement-breakpoint

-- Domain CHECK constraints
ALTER TABLE "organisations"
  ADD CONSTRAINT "chk_orgs_name_len" CHECK (char_length("name") BETWEEN 2 AND 160),
  ADD CONSTRAINT "chk_orgs_radius" CHECK ("service_radius_km" > 0 AND "service_radius_km" <= 50),
  ADD CONSTRAINT "chk_orgs_coords" CHECK (
    ("base_latitude" IS NULL AND "base_longitude" IS NULL)
    OR ("base_latitude" BETWEEN -90 AND 90 AND "base_longitude" BETWEEN -180 AND 180)
  ),
  ADD CONSTRAINT "chk_orgs_max_tasks" CHECK ("max_concurrent_tasks" > 0);--> statement-breakpoint

ALTER TABLE "users"
  ADD CONSTRAINT "chk_users_max_tasks" CHECK ("max_concurrent_tasks" > 0);--> statement-breakpoint

ALTER TABLE "zones"
  ADD CONSTRAINT "chk_zones_coords" CHECK ("center_latitude" BETWEEN -90 AND 90 AND "center_longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "chk_zones_radius" CHECK ("radius_km" > 0 AND "radius_km" <= 50);--> statement-breakpoint

ALTER TABLE "recipient_capacities"
  ADD CONSTRAINT "chk_rec_cap_max_nonneg" CHECK ("max_quantity" >= 0),
  ADD CONSTRAINT "chk_rec_cap_res_nonneg" CHECK ("reserved_quantity" >= 0);--> statement-breakpoint

ALTER TABLE "food_listings"
  ADD CONSTRAINT "chk_listings_title_len" CHECK (char_length("title") BETWEEN 3 AND 140),
  ADD CONSTRAINT "chk_listings_qty_pos" CHECK ("quantity" > 0),
  ADD CONSTRAINT "chk_listings_meals_pos" CHECK ("estimated_meals" IS NULL OR "estimated_meals" > 0),
  ADD CONSTRAINT "chk_listings_prep_before_exp" CHECK ("prepared_at" < "expires_at"),
  ADD CONSTRAINT "chk_listings_pickup_window" CHECK ("pickup_start_at" < "pickup_end_at"),
  ADD CONSTRAINT "chk_listings_pickup_before_exp" CHECK ("pickup_end_at" <= "expires_at"),
  ADD CONSTRAINT "chk_listings_coords" CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "chk_listings_non_draft_allergens" CHECK (
    "status" = 'draft' OR jsonb_array_length("allergens_json") > 0 OR "allergens_none_confirmed" = true
  );--> statement-breakpoint

ALTER TABLE "food_safety_declarations"
  ADD CONSTRAINT "chk_safety_exp_after_prep" CHECK ("expires_at" > "prepared_at"),
  ADD CONSTRAINT "chk_safety_allergens_or_accepted" CHECK (
    jsonb_array_length("allergens_json") > 0
    OR "allergens_none_confirmed" = true
    OR "declaration_accepted" = false
  );--> statement-breakpoint

ALTER TABLE "pickup_tasks"
  ADD CONSTRAINT "chk_pickup_window" CHECK ("pickup_window_end" > "pickup_window_start");--> statement-breakpoint

ALTER TABLE "handoff_proofs"
  ADD CONSTRAINT "chk_proof_byte_size" CHECK ("byte_size" > 0 AND "byte_size" <= 5242880),
  ADD CONSTRAINT "chk_proof_mime" CHECK ("mime_type" IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf'));--> statement-breakpoint

ALTER TABLE "availability"
  ADD CONSTRAINT "chk_avail_weekday" CHECK ("weekday" BETWEEN 0 AND 6),
  ADD CONSTRAINT "chk_avail_time" CHECK ("end_time" > "start_time");--> statement-breakpoint

ALTER TABLE "match_recommendations"
  ADD CONSTRAINT "chk_match_score" CHECK ("score" >= 0 AND "score" <= 1),
  ADD CONSTRAINT "chk_match_rank" CHECK ("rank" >= 1),
  ADD CONSTRAINT "chk_match_advisory_only" CHECK ("advisory_only" = true);--> statement-breakpoint

ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "chk_idemp_key_len" CHECK (char_length("idempotency_key") BETWEEN 8 AND 128);
