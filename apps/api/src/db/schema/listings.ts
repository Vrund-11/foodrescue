import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Allergen } from '@foodrescue/contracts';
import { foodUnitPgEnum, listingStatusPgEnum, storageConditionPgEnum } from './enums.js';
import { organisations, users, zones } from './organisations.js';

export const foodListings = pgTable(
  'food_listings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    donorId: uuid('donor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    zoneId: uuid('zone_id').references(() => zones.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    category: text('category').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    unit: foodUnitPgEnum('unit').notNull(),
    estimatedMeals: integer('estimated_meals'),
    storageCondition: storageConditionPgEnum('storage_condition').notNull(),
    preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    pickupStartAt: timestamp('pickup_start_at', { withTimezone: true }).notNull(),
    pickupEndAt: timestamp('pickup_end_at', { withTimezone: true }).notNull(),
    allergensJson: jsonb('allergens_json').$type<Allergen[]>().notNull().default(sql`'[]'::jsonb`),
    allergensNoneConfirmed: boolean('allergens_none_confirmed').notNull().default(false),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    coarseAreaLabel: text('coarse_area_label'),
    exactAddress: text('exact_address').notNull(),
    pickupInstructions: text('pickup_instructions'),
    notes: text('notes'),
    photoObjectKey: text('photo_object_key'),
    status: listingStatusPgEnum('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_listings_org_status_exp').on(
      table.organisationId,
      table.status,
      table.expiresAt,
    ),
    index('idx_listings_status_pickup').on(
      table.status,
      table.pickupStartAt,
      table.pickupEndAt,
    ),
  ],
);

export const foodSafetyDeclarations = pgTable(
  'food_safety_declarations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'cascade' }),
    preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    storageCondition: storageConditionPgEnum('storage_condition').notNull(),
    allergensJson: jsonb('allergens_json').$type<Allergen[]>().notNull().default(sql`'[]'::jsonb`),
    allergensNoneConfirmed: boolean('allergens_none_confirmed').notNull().default(false),
    allergenOtherText: text('allergen_other_text'),
    handlingNotes: text('handling_notes'),
    declarationTextVersion: text('declaration_text_version').notNull(),
    declarationAccepted: boolean('declaration_accepted').notNull().default(false),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_safety_decl_listing').on(table.listingId)],
);
