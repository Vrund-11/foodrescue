import { createHash } from 'node:crypto';
import { ERROR_CODES } from '@foodrescue/contracts';
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DbClient } from '../db/client.js';
import { idempotencyKeys } from '../db/schema/index.js';
import { AppError } from '../errors.js';

const IDEMP_LOCK_MS = 30_000;
const IDEMP_TTL_MS = 24 * 60 * 60_000;

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = canonicalize(v);
    }
  }
  return sorted;
}

export function hashCanonicalBody(body: unknown): string {
  const canonical = JSON.stringify(canonicalize(body ?? {}));
  return createHash('sha256').update(canonical).digest('hex');
}

export function extractIdempotencyKey(
  request: FastifyRequest,
  required: boolean,
): string | null {
  const raw = request.headers['idempotency-key'];
  if (raw === undefined) {
    if (required) {
      throw new AppError(
        400,
        ERROR_CODES.BAD_REQUEST,
        'Idempotency-Key header (8-128 chars) is required.',
      );
    }
    return null;
  }
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      ERROR_CODES.BAD_REQUEST,
      'Idempotency-Key header must be a single string.',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length < 8 || trimmed.length > 128) {
    throw new AppError(
      400,
      ERROR_CODES.BAD_REQUEST,
      'Idempotency-Key header must be between 8 and 128 characters.',
    );
  }
  return trimmed;
}

export interface IdempotentResult<T extends Record<string, unknown>> {
  status: number;
  body: T;
}

export async function withIdempotency<T extends Record<string, unknown>>(params: {
  db: DbClient;
  request: FastifyRequest;
  reply: FastifyReply;
  routePath?: string;
  required?: boolean;
  handler: () => Promise<IdempotentResult<T>>;
}): Promise<T> {
  const { db, request, reply, routePath, required = true, handler } = params;
  const scopedRoutePath = (request.url.split('?')[0] || routePath || '/').trim();
  const key = extractIdempotencyKey(request, required);
  if (!key) {
    const result = await handler();
    reply.status(result.status);
    return result.body;
  }

  const auth = request.auth;
  if (!auth) {
    throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
  }

  const requestHash = hashCanonicalBody(request.body);
  const method = request.method.toUpperCase();
  const orgId = auth.activeOrganisationId;
  const userId = auth.userId;
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + IDEMP_LOCK_MS);
  const expiresAt = new Date(now.getTime() + IDEMP_TTL_MS);

  const scopeWhere = and(
    eq(idempotencyKeys.userId, userId),
    orgId ? eq(idempotencyKeys.organisationId, orgId) : isNull(idempotencyKeys.organisationId),
    eq(idempotencyKeys.idempotencyKey, key),
    eq(idempotencyKeys.httpMethod, method),
    eq(idempotencyKeys.routePath, scopedRoutePath),
  );

  // Prune expired record for this key if present
  await db.delete(idempotencyKeys).where(and(scopeWhere, lte(idempotencyKeys.expiresAt, now)));

  let inserted = await db
    .insert(idempotencyKeys)
    .values({
      organisationId: orgId,
      userId,
      idempotencyKey: key,
      httpMethod: method,
      routePath: scopedRoutePath,
      requestHash,
      lockedUntil,
      expiresAt,
    })
    .onConflictDoNothing()
    .returning({ id: idempotencyKeys.id });

  if (inserted.length === 0) {
    const [existing] = await db.select().from(idempotencyKeys).where(scopeWhere).limit(1);

    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new AppError(
          422,
          ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
          'Idempotency-Key cannot be reused with a different request payload.',
        );
      }

      if (existing.responseStatus !== null && existing.responseBodyJson !== null) {
        reply.header('X-Idempotent-Replay', 'true');
        reply.status(existing.responseStatus);
        return existing.responseBodyJson as T;
      }

      if (existing.lockedUntil.getTime() > now.getTime()) {
        throw new AppError(
          409,
          ERROR_CODES.IDEMPOTENCY_IN_FLIGHT,
          'A request with this Idempotency-Key is currently in progress.',
        );
      }

      // Take over stale lock
      const stolen = await db
        .update(idempotencyKeys)
        .set({ lockedUntil })
        .where(
          and(
            eq(idempotencyKeys.id, existing.id),
            isNull(idempotencyKeys.responseStatus),
            lte(idempotencyKeys.lockedUntil, now),
          ),
        )
        .returning({ id: idempotencyKeys.id });

      if (stolen.length === 0) {
        throw new AppError(
          409,
          ERROR_CODES.IDEMPOTENCY_IN_FLIGHT,
          'A request with this Idempotency-Key is currently in progress.',
        );
      }
      inserted = stolen;
    } else {
      // Concurrent delete/insert race: attempt insert once more
      inserted = await db
        .insert(idempotencyKeys)
        .values({
          organisationId: orgId,
          userId,
          idempotencyKey: key,
          httpMethod: method,
          routePath: scopedRoutePath,
          requestHash,
          lockedUntil,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning({ id: idempotencyKeys.id });

      if (inserted.length === 0) {
        throw new AppError(
          409,
          ERROR_CODES.IDEMPOTENCY_IN_FLIGHT,
          'A request with this Idempotency-Key is currently in progress.',
        );
      }
    }
  }

  const lockId = inserted[0]!.id;

  try {
    const result = await handler();
    await db
      .update(idempotencyKeys)
      .set({
        responseStatus: result.status,
        responseBodyJson: result.body,
        lockedUntil: sql`now()`,
      })
      .where(eq(idempotencyKeys.id, lockId));

    reply.status(result.status);
    return result.body;
  } catch (err) {
    // Release lock so transient/validation failures do not wedge the key
    await db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, lockId)).catch(() => undefined);
    throw err;
  }
}
