import { parseCorsOrigins, type AppEnv } from '@foodrescue/config';
import { ERROR_CODES, type SseBroadcastEvent } from '@foodrescue/contracts';
import { and, asc, eq, gt, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { decodeJwt } from 'jose';
import type { DbClient } from '../../db/client.js';
import { sseEvents } from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { SSE_REDIS_CHANNEL, sseLocalBus } from '../../lib/outbox.js';
import {
  ACCESS_COOKIE_NAME,
  createAuthGuards,
  type AuthContext,
} from '../../plugins/auth.js';

const MAX_REPLAY_EVENTS = 500;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 15_000;

export function isAuthorizedSseEvent(
  evt: Pick<
    SseBroadcastEvent,
    'channelOrgId' | 'channelUserId' | 'platformBroadcast'
  > & { eventType?: string },
  auth: Pick<AuthContext, 'userId' | 'activeOrganisationId' | 'activeRole'>,
): boolean {
  if (evt.channelUserId !== null) {
    if (evt.channelUserId !== auth.userId) return false;
    if (evt.channelOrgId !== null && evt.channelOrgId !== auth.activeOrganisationId) {
      return false;
    }
    return true;
  }

  if (evt.channelOrgId !== null && evt.channelOrgId === auth.activeOrganisationId) {
    return true;
  }

  if (evt.eventType === 'listing.updated' && evt.platformBroadcast) {
    return true;
  }

  if (auth.activeRole === 'platform_admin' && evt.platformBroadcast) {
    return true;
  }

  return false;
}

function buildSseScopeWhere(auth: AuthContext): SQL {
  const userMatch = and(
    eq(sseEvents.channelUserId, auth.userId),
    or(
      isNull(sseEvents.channelOrgId),
      eq(sseEvents.channelOrgId, auth.activeOrganisationId),
    ),
  )!;

  const orgMatch = and(
    isNull(sseEvents.channelUserId),
    eq(sseEvents.channelOrgId, auth.activeOrganisationId),
  )!;

  const publicListingFeedMatch = and(
    isNull(sseEvents.channelUserId),
    eq(sseEvents.eventType, 'listing.updated'),
    eq(sseEvents.platformBroadcast, true),
  )!;

  if (auth.activeRole === 'platform_admin') {
    return or(userMatch, orgMatch, eq(sseEvents.platformBroadcast, true))!;
  }

  return or(userMatch, orgMatch, publicListingFeedMatch)!;
}

function formatSseFrame(id: number | string, event: string, data: Record<string, unknown>): string {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function registerSseRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  const { db, env, redis } = deps;
  const { authenticate } = createAuthGuards(db, env);
  const allowedOrigins = new Set(
    parseCorsOrigins(env.CORS_ORIGINS)
      .filter((o) => o !== '*')
      .map((o) => {
        try {
          return new URL(o).origin;
        } catch {
          return o;
        }
      }),
  );
  const activeCleanups = new Set<() => void>();

  let redisSub: Redis | null = null;
  if (
    redis &&
    typeof redis.duplicate === 'function' &&
    (redis.status === 'ready' || redis.status === 'connecting')
  ) {
    const sub = redis.duplicate({
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    sub.on('error', () => undefined);
    sub.on('message', (channel, rawMessage) => {
      if (channel !== SSE_REDIS_CHANNEL) return;
      try {
        const parsed = JSON.parse(rawMessage) as Partial<SseBroadcastEvent>;
        if (
          typeof parsed.id === 'number' &&
          Number.isFinite(parsed.id) &&
          typeof parsed.eventType === 'string' &&
          parsed.payloadJson &&
          typeof parsed.payloadJson === 'object'
        ) {
          sseLocalBus.emit('sse', {
            id: parsed.id,
            eventType: parsed.eventType,
            channelOrgId: parsed.channelOrgId ?? null,
            channelUserId: parsed.channelUserId ?? null,
            platformBroadcast: Boolean(parsed.platformBroadcast),
            payloadJson: parsed.payloadJson,
          });
        }
      } catch {
        // Ignore malformed pub/sub message
      }
    });
    try {
      await sub.connect();
      await sub.subscribe(SSE_REDIS_CHANNEL);
      redisSub = sub;
    } catch {
      sub.disconnect();
    }
  }

  app.addHook('onClose', async () => {
    for (const fn of [...activeCleanups]) {
      fn();
    }
    if (redisSub) {
      await redisSub.unsubscribe(SSE_REDIS_CHANNEL).catch(() => undefined);
      redisSub.disconnect();
      redisSub = null;
    }
  });

  app.get(
    '/events/stream',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['events'],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const token = request.cookies?.[ACCESS_COOKIE_NAME];
      let expMs: number | null = null;
      if (token) {
        try {
          const payload = decodeJwt(token);
          if (typeof payload.exp === 'number') {
            expMs = payload.exp * 1000;
          }
        } catch {
          throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Invalid access token.');
        }
      }

      const nowMs = Date.now();
      if (expMs !== null && expMs <= nowMs) {
        throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Access token expired.');
      }

      const rawLastEventId =
        request.headers['last-event-id'] ??
        (request.query as Record<string, unknown> | undefined)?.lastEventId;
      let parsedLastId: number | null = null;
      let forceSnapshotReason: string | null = null;

      if (rawLastEventId !== undefined) {
        const str = (Array.isArray(rawLastEventId)
          ? rawLastEventId[0]
          : String(rawLastEventId)
        )?.trim();
        if (!str || !/^\d{1,16}$/.test(str)) {
          forceSnapshotReason = 'invalid_last_event_id';
        } else {
          const parsed = Number(str);
          if (!Number.isSafeInteger(parsed) || parsed < 0) {
            forceSnapshotReason = 'invalid_last_event_id';
          } else {
            parsedLastId = parsed;
          }
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': request.id,
      };
      const origin = request.headers.origin;
      if (origin && allowedOrigins.has(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Credentials'] = 'true';
        headers['Vary'] = 'Origin';
      }

      reply.hijack();
      reply.raw.writeHead(200, headers);

      const writeChunk = (chunk: string) => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(chunk);
        }
      };

      const scopeWhere = buildSseScopeWhere(auth);
      let latestSentId = parsedLastId ?? 0;

      if (forceSnapshotReason) {
        const [latestRow] = await db
          .select({ maxId: sql<number | null>`max(${sseEvents.id})::int` })
          .from(sseEvents);
        writeChunk(
          formatSseFrame(latestRow?.maxId ?? 0, 'snapshot_required', {
            reason: forceSnapshotReason,
            latestEventId: latestRow?.maxId ?? 0,
          }),
        );
      } else if (parsedLastId !== null) {
        const retentionCutoff = new Date(nowMs - RETENTION_MS);
        const [bounds] = await db
          .select({
            oldestId: sql<number | null>`min(${sseEvents.id})::int`,
            latestId: sql<number | null>`max(${sseEvents.id})::int`,
          })
          .from(sseEvents);

        const [lastRow] = await db
          .select({ createdAt: sseEvents.createdAt })
          .from(sseEvents)
          .where(eq(sseEvents.id, parsedLastId))
          .limit(1);

        const oldestPrunedGap =
          bounds?.oldestId !== null &&
          bounds?.oldestId !== undefined &&
          bounds.oldestId > 1 &&
          parsedLastId < bounds.oldestId - 1;

        const expiredRetention =
          lastRow !== undefined && lastRow.createdAt.getTime() < retentionCutoff.getTime();

        if (oldestPrunedGap || expiredRetention) {
          const latestEventId = bounds?.latestId ?? 0;
          latestSentId = latestEventId;
          writeChunk(
            formatSseFrame(latestEventId, 'snapshot_required', {
              reason: 'last_event_id_expired',
              latestEventId,
            }),
          );
        } else {
          const missed = await db
            .select()
            .from(sseEvents)
            .where(and(gt(sseEvents.id, parsedLastId), scopeWhere))
            .orderBy(asc(sseEvents.id))
            .limit(MAX_REPLAY_EVENTS + 1);

          if (missed.length > MAX_REPLAY_EVENTS) {
            const latestEventId = bounds?.latestId ?? missed.at(-1)!.id;
            latestSentId = latestEventId;
            writeChunk(
              formatSseFrame(latestEventId, 'snapshot_required', {
                reason: 'missed_event_limit_exceeded',
                latestEventId,
              }),
            );
          } else {
            for (const evt of missed) {
              latestSentId = Math.max(latestSentId, evt.id);
              writeChunk(formatSseFrame(evt.id, evt.eventType, evt.payloadJson));
            }
          }
        }
      } else {
        writeChunk(': connected\n\n');
      }

      const onLiveEvent = (evt: SseBroadcastEvent) => {
        if (evt.id <= latestSentId) return;
        if (!isAuthorizedSseEvent(evt, auth)) return;
        latestSentId = evt.id;
        writeChunk(formatSseFrame(evt.id, evt.eventType, evt.payloadJson));
      };

      sseLocalBus.on('sse', onLiveEvent);

      const heartbeatTimer = setInterval(() => {
        writeChunk(': ping\n\n');
      }, HEARTBEAT_MS);
      heartbeatTimer.unref?.();

      let expTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        activeCleanups.delete(cleanup);
        sseLocalBus.off('sse', onLiveEvent);
        clearInterval(heartbeatTimer);
        if (expTimer) clearTimeout(expTimer);
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.end();
        }
      };
      activeCleanups.add(cleanup);

      if (expMs !== null) {
        const delayMs = Math.min(2_147_483_647, Math.max(1, expMs - Date.now()));
        expTimer = setTimeout(() => {
          writeChunk(': token_expired\n\n');
          cleanup();
        }, delayMs);
        expTimer.unref?.();
      }

      request.raw.on('close', cleanup);
    },
  );
}
