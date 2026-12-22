import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  char,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { foodUnitPgEnum, outboxStatusPgEnum } from './enums.js';
import { foodListings } from './listings.js';
import { organisations, users } from './organisations.js';

export const impactEvents = pgTable(
  'impact_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventKey: text('event_key').notNull(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => foodListings.id, { onDelete: 'restrict' }),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    recipientOrganisationId: uuid('recipient_organisation_id').references(
      () => organisations.id,
      { onDelete: 'set null' },
    ),
    eventType: text('event_type').notNull(),
    previousStatus: text('previous_status'),
    nextStatus: text('next_status'),
    reason: text('reason'),
    quantity: numeric('quantity', { precision: 12, scale: 3 }),
    unit: foodUnitPgEnum('unit'),
    estimatedMeals: integer('estimated_meals'),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    metadataJson: jsonb('metadata_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    uniqueIndex('uq_impact_event_key').on(table.eventKey),
    index('idx_impact_listing_time').on(table.listingId, table.occurredAt),
    index('idx_impact_type_time').on(table.eventType, table.occurredAt),
    index('idx_impact_org_time').on(table.organisationId, table.occurredAt),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organisationId: uuid('organisation_id').references(() => organisations.id, {
      onDelete: 'set null',
    }),
    channel: text('channel').notNull(),
    eventType: text('event_type').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    resourceType: text('resource_type'),
    resourceId: uuid('resource_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_notifications_dedupe_key').on(table.dedupeKey)],
);

export const refreshSessions = pgTable(
  'refresh_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: char('token_hash', { length: 64 }).notNull(),
    userAgent: text('user_agent'),
    ipHash: char('ip_hash', { length: 64 }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedBySessionId: uuid('replaced_by_session_id').references(
      (): AnyPgColumn => refreshSessions.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_refresh_token_hash').on(table.tokenHash),
    index('idx_refresh_family').on(table.familyId),
    index('idx_refresh_expires').on(table.expiresAt),
  ],
);

export const outboxEvents = pgTable('outbox_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: uuid('aggregate_id').notNull(),
  eventType: text('event_type').notNull(),
  payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
  status: outboxStatusPgEnum('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organisationId: uuid('organisation_id').references(() => organisations.id, {
      onDelete: 'cascade',
    }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    httpMethod: text('http_method').notNull(),
    routePath: text('route_path').notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    responseStatus: smallint('response_status'),
    responseBodyJson: jsonb('response_body_json').$type<Record<string, unknown> | null>(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_idemp_exp').on(table.expiresAt)],
);

export const sseEvents = pgTable(
  'sse_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    eventType: text('event_type').notNull(),
    channelOrgId: uuid('channel_org_id'),
    channelUserId: uuid('channel_user_id'),
    platformBroadcast: boolean('platform_broadcast').notNull().default(false),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sse_org_id').on(table.channelOrgId, table.id),
    index('idx_sse_user_id').on(table.channelUserId, table.id),
    index('idx_sse_created').on(table.createdAt),
  ],
);
