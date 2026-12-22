import {
  boolean,
  char,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  matchTargetTypePgEnum,
  pickupTaskStatusPgEnum,
  proofTypePgEnum,
  reservationStatusPgEnum,
} from './enums.js';
import { foodListings } from './listings.js';
import { organisations, users, zones } from './organisations.js';

export const reservations = pgTable(
  'reservations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'restrict' }),
    recipientOrganisationId: uuid('recipient_organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    reservedBy: uuid('reserved_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: reservationStatusPgEnum('status').notNull().default('active'),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => users.id, { onDelete: 'set null' }),
    cancellationReason: text('cancellation_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_reservations_recipient_status').on(
      table.recipientOrganisationId,
      table.status,
      table.reservedAt,
    ),
  ],
);

export const pickupTasks = pgTable(
  'pickup_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'restrict' }),
    reservationId: uuid('reservation_id')
      .notNull()
      .references(() => reservations.id, { onDelete: 'restrict' }),
    recipientOrganisationId: uuid('recipient_organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    volunteerId: uuid('volunteer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    assignedBy: uuid('assigned_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: pickupTaskStatusPgEnum('status').notNull().default('assigned'),
    version: integer('version').notNull().default(1),
    pickupWindowStart: timestamp('pickup_window_start', { withTimezone: true }).notNull(),
    pickupWindowEnd: timestamp('pickup_window_end', { withTimezone: true }).notNull(),
    acceptDeadlineAt: timestamp('accept_deadline_at', { withTimezone: true }).notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    reassignedAt: timestamp('reassigned_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    supersededByTaskId: uuid('superseded_by_task_id').references(
      (): AnyPgColumn => pickupTasks.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pickup_tasks_volunteer_status').on(
      table.volunteerId,
      table.status,
      table.pickupWindowStart,
    ),
  ],
);

export const handoffProofs = pgTable(
  'handoff_proofs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    pickupTaskId: uuid('pickup_task_id')
      .notNull()
      .references(() => pickupTasks.id, { onDelete: 'restrict' }),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'restrict' }),
    type: proofTypePgEnum('type').notNull(),
    objectKey: text('object_key').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    checksumSha256: char('checksum_sha256', { length: 64 }).notNull(),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_handoff_proof_object_key').on(table.objectKey)],
);

export const availability = pgTable(
  'availability',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    volunteerId: uuid('volunteer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    zoneId: uuid('zone_id').references(() => zones.id, { onDelete: 'set null' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_avail_vol').on(table.volunteerId, table.weekday)],
);

export const matchRecommendations = pgTable(
  'match_recommendations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'cascade' }),
    targetType: matchTargetTypePgEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    score: numeric('score', { precision: 5, scale: 4 }).notNull(),
    formulaVersion: text('formula_version').notNull(),
    explanationJson: jsonb('explanation_json').$type<Record<string, unknown>>().notNull(),
    rank: smallint('rank').notNull(),
    advisoryOnly: boolean('advisory_only').notNull().default(true),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_match_listing_score').on(table.listingId, table.targetType, table.score),
  ],
);
