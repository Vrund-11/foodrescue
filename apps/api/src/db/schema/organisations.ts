import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  citext,
  foodUnitPgEnum,
  membershipRolePgEnum,
  membershipStatusPgEnum,
  orgStatusPgEnum,
  orgTypePgEnum,
  storageConditionPgEnum,
  userStatusPgEnum,
} from './enums.js';

export const organisations = pgTable(
  'organisations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    type: orgTypePgEnum('type').notNull(),
    status: orgStatusPgEnum('status').notNull().default('active'),
    serviceRadiusKm: numeric('service_radius_km', { precision: 5, scale: 2 })
      .notNull()
      .default('10.00'),
    acceptedCategories: text('accepted_categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    preferredCategories: text('preferred_categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    supportedStorage: storageConditionPgEnum('supported_storage')
      .array()
      .notNull()
      .default(sql`ARRAY['ambient','dry_packaged']::storage_condition[]`),
    operatingHoursJson: jsonb('operating_hours_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    publicDisplayName: text('public_display_name'),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),
    baseLatitude: doublePrecision('base_latitude'),
    baseLongitude: doublePrecision('base_longitude'),
    addressLine: text('address_line'),
    strictCapacity: boolean('strict_capacity').notNull().default(false),
    maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(10),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_orgs_status_type').on(table.status, table.type),
    index('idx_orgs_geo').on(table.baseLatitude, table.baseLongitude),
  ],
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: citext('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    status: userStatusPgEnum('status').notNull().default('active'),
    tokenVersion: integer('token_version').notNull().default(1),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(3),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_users_status').on(table.status)],
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    role: membershipRolePgEnum('role').notNull(),
    status: membershipStatusPgEnum('status').notNull().default('active'),
    inviteTokenHash: char('invite_token_hash', { length: 64 }),
    inviteTokenExpiresAt: timestamp('invite_token_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_memberships_user').on(table.userId, table.status)],
);

export const zones = pgTable(
  'zones',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    centerLatitude: doublePrecision('center_latitude').notNull(),
    centerLongitude: doublePrecision('center_longitude').notNull(),
    radiusKm: numeric('radius_km', { precision: 5, scale: 2 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_zones_org_active').on(table.organisationId, table.isActive)],
);

export const recipientCapacities = pgTable('recipient_capacities', {
  id: uuid('id').defaultRandom().primaryKey(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'restrict' }),
  zoneId: uuid('zone_id').references(() => zones.id, { onDelete: 'set null' }),
  unit: foodUnitPgEnum('unit').notNull(),
  maxQuantity: numeric('max_quantity', { precision: 12, scale: 3 }).notNull(),
  reservedQuantity: numeric('reserved_quantity', { precision: 12, scale: 3 })
    .notNull()
    .default('0'),
  storageCondition: storageConditionPgEnum('storage_condition'),
  updatedBy: uuid('updated_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
