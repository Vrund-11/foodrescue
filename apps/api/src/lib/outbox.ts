import { EventEmitter } from 'node:events';
import type { FoodUnit } from '@foodrescue/contracts';
import type { Redis } from 'ioredis';
import type { DbClient } from '../db/client.js';
import {
  impactEvents,
  notifications,
  outboxEvents,
  sseEvents,
} from '../db/schema/index.js';

export const SSE_REDIS_CHANNEL = 'foodrescue:sse';

export interface SseBroadcastEvent {
  id: number;
  eventType: string;
  channelOrgId: string | null;
  channelUserId: string | null;
  platformBroadcast: boolean;
  payloadJson: Record<string, unknown>;
}

export const sseLocalBus = new EventEmitter();
sseLocalBus.setMaxListeners(500);

export type DbTx = Parameters<Parameters<DbClient['transaction']>[0]>[0];

export interface ImpactEventInput {
  eventKey: string;
  listingId: string;
  organisationId: string;
  recipientOrganisationId?: string | null;
  eventType: string;
  previousStatus?: string | null;
  nextStatus?: string | null;
  reason?: string | null;
  quantity?: string | number | null;
  unit?: FoodUnit | null;
  estimatedMeals?: number | null;
  actorId?: string | null;
  metadataJson?: Record<string, unknown>;
}

export interface OutboxEventInput {
  aggregateType: 'food_listing' | 'reservation' | 'pickup_task';
  aggregateId: string;
  eventType: string;
  payloadJson: Record<string, unknown>;
}

export interface SseEventInput {
  eventType: string;
  channelOrgId?: string | null;
  channelUserId?: string | null;
  platformBroadcast?: boolean;
  payloadJson: Record<string, unknown>;
}

export interface NotificationInput {
  userId: string;
  organisationId?: string | null;
  channel?: 'in_app' | 'email';
  eventType: string;
  dedupeKey: string;
  title: string;
  body: string;
  resourceType?: string | null;
  resourceId?: string | null;
}

export async function recordDomainEvents(
  tx: DbTx,
  input: {
    impact?: ImpactEventInput[];
    outbox?: OutboxEventInput[];
    sse?: SseEventInput[];
    notifications?: NotificationInput[];
  },
): Promise<SseBroadcastEvent[]> {
  if (input.impact && input.impact.length > 0) {
    await tx
      .insert(impactEvents)
      .values(
        input.impact.map((e) => ({
          eventKey: e.eventKey,
          listingId: e.listingId,
          organisationId: e.organisationId,
          recipientOrganisationId: e.recipientOrganisationId ?? null,
          eventType: e.eventType,
          previousStatus: e.previousStatus ?? null,
          nextStatus: e.nextStatus ?? null,
          reason: e.reason ?? null,
          quantity: e.quantity !== undefined && e.quantity !== null ? String(e.quantity) : null,
          unit: e.unit ?? null,
          estimatedMeals: e.estimatedMeals ?? null,
          actorId: e.actorId ?? null,
          metadataJson: e.metadataJson ?? {},
        })),
      )
      .onConflictDoNothing({ target: impactEvents.eventKey });
  }

  if (input.outbox && input.outbox.length > 0) {
    await tx.insert(outboxEvents).values(
      input.outbox.map((o) => ({
        aggregateType: o.aggregateType,
        aggregateId: o.aggregateId,
        eventType: o.eventType,
        payloadJson: o.payloadJson,
      })),
    );
  }

  let insertedSse: SseBroadcastEvent[] = [];
  if (input.sse && input.sse.length > 0) {
    const rows = await tx
      .insert(sseEvents)
      .values(
        input.sse.map((s) => ({
          eventType: s.eventType,
          channelOrgId: s.channelOrgId ?? null,
          channelUserId: s.channelUserId ?? null,
          platformBroadcast: s.platformBroadcast ?? false,
          payloadJson: s.payloadJson,
        })),
      )
      .returning({
        id: sseEvents.id,
        eventType: sseEvents.eventType,
        channelOrgId: sseEvents.channelOrgId,
        channelUserId: sseEvents.channelUserId,
        platformBroadcast: sseEvents.platformBroadcast,
        payloadJson: sseEvents.payloadJson,
      });
    insertedSse = rows;
  }

  if (input.notifications && input.notifications.length > 0) {
    await tx
      .insert(notifications)
      .values(
        input.notifications.map((n) => ({
          userId: n.userId,
          organisationId: n.organisationId ?? null,
          channel: n.channel ?? 'in_app',
          eventType: n.eventType,
          dedupeKey: n.dedupeKey,
          title: n.title,
          body: n.body,
          resourceType: n.resourceType ?? null,
          resourceId: n.resourceId ?? null,
        })),
      )
      .onConflictDoNothing({ target: notifications.dedupeKey });
  }

  return insertedSse;
}

export async function publishSseEvents(
  events: SseBroadcastEvent[],
  redis?: Redis | null,
): Promise<void> {
  if (events.length === 0) return;

  for (const evt of events) {
    sseLocalBus.emit('sse', evt);
    if (redis && redis.status === 'ready') {
      await redis.publish(SSE_REDIS_CHANNEL, JSON.stringify(evt)).catch(() => undefined);
    }
  }
}
