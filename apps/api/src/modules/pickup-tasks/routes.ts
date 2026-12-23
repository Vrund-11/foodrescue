import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  OUTBOX_EVENT_TYPES,
  acceptPickupTaskSchema,
  assignPickupTaskSchema,
  confirmProofSchema,
  createPaginatedResponseSchema,
  createProofPresignSchema,
  errorEnvelopeSchema,
  failPickupTaskSchema,
  listingDtoSchema,
  pickupStatusSchema,
  pickupTaskDtoSchema,
  pickMatchingCapacityRow,
  proofDtoSchema,
  proofTypeSchema,
  redactedListingDtoSchema,
  storageConditionSchema,
  unitSchema,
  uuidSchema,
  type ProofType,
} from '@foodrescue/contracts';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import {
  foodListings,
  handoffProofs,
  memberships,
  organisations,
  pickupTasks,
  recipientCapacities,
  reservations,
  users,
} from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { publishSseEvents, recordDomainEvents, type DbTx } from '../../lib/outbox.js';
import { projectListing } from '../../lib/projection.js';
import {
  presignS3Url,
  s3DeleteObject,
  s3GetObject,
  s3HeadObject,
  s3PutObject,
  verifyUploadBuffer,
} from '../../lib/upload-verify.js';
import { roundCoord3 } from '../../lib/geo.js';
import { createAuthGuards, type AuthContext } from '../../plugins/auth.js';

const listingParamsSchema = z.object({
  listingId: uuidSchema,
});

const taskParamsSchema = z.object({
  taskId: uuidSchema,
});

const taskProofParamsSchema = z.object({
  taskId: uuidSchema,
  proofId: uuidSchema,
});

const rejectBodySchema = z
  .object({
    reason: z.string().trim().min(2).max(500).optional(),
  })
  .strict();

const handoffConfirmBodySchema = z
  .object({
    notes: z.string().trim().max(500).optional(),
  })
  .strict();

const myTasksQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: pickupStatusSchema.optional(),
  activeOnly: z.coerce.boolean().optional(),
  volunteerId: uuidSchema.optional(),
  listingId: uuidSchema.optional(),
});

const myTaskItemSchema = pickupTaskDtoSchema.extend({
  listing: z.object({
    id: uuidSchema,
    title: z.string(),
    category: z.string(),
    quantity: z.number(),
    unit: unitSchema,
    storageCondition: storageConditionSchema,
    expiresAt: z.string(),
    pickupStartAt: z.string(),
    pickupEndAt: z.string(),
    coarseAreaLabel: z.string().nullable(),
    exactAddress: z.string().nullable(),
    pickupInstructions: z.string().nullable(),
  }),
});

interface TaskCursor {
  assignedAt: string;
  id: string;
}

function encodeTaskCursor(c: TaskCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeTaskCursor(raw: string): TaskCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as TaskCursor).assignedAt === 'string' &&
      typeof (parsed as TaskCursor).id === 'string'
    ) {
      const d = new Date((parsed as TaskCursor).assignedAt);
      if (!Number.isNaN(d.getTime())) {
        return parsed as TaskCursor;
      }
    }
  } catch {
    // fall through
  }
  throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Invalid pagination cursor.');
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code?: string }).code === '23505') return true;
  if ('cause' in err) return isPgUniqueViolation((err as { cause?: unknown }).cause);
  return false;
}

function formatPickupTask(t: typeof pickupTasks.$inferSelect) {
  return {
    id: t.id,
    listingId: t.listingId,
    reservationId: t.reservationId,
    recipientOrganisationId: t.recipientOrganisationId,
    volunteerId: t.volunteerId,
    status: t.status,
    version: t.version,
    pickupWindowStart: t.pickupWindowStart.toISOString(),
    pickupWindowEnd: t.pickupWindowEnd.toISOString(),
    acceptDeadlineAt: t.acceptDeadlineAt.toISOString(),
    assignedAt: t.assignedAt.toISOString(),
    failureReason: t.failureReason,
  };
}

function formatProof(p: typeof handoffProofs.$inferSelect) {
  return {
    id: p.id,
    pickupTaskId: p.pickupTaskId,
    listingId: p.listingId,
    type: p.type,
    objectKey: p.objectKey,
    mimeType: p.mimeType,
    byteSize: p.byteSize,
    checksumSha256: p.checksumSha256,
    confirmedAt: p.confirmedAt ? p.confirmedAt.toISOString() : null,
    createdAt: p.createdAt.toISOString(),
  };
}

function mimeToExtension(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'application/pdf') return 'pdf';
  return 'jpg';
}

const OPEN_TASK_STATUSES = ['assigned', 'accepted', 'arrived', 'collected'] as const;

export async function registerPickupTaskRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  const { db, env, redis } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireRole } = createAuthGuards(db, env);

  async function loadAndLockTaskContext(tx: DbTx, taskId: string) {
    const [preview] = await tx
      .select({ listingId: pickupTasks.listingId })
      .from(pickupTasks)
      .where(eq(pickupTasks.id, taskId))
      .limit(1);

    if (!preview) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
    }

    const [listing] = await tx
      .select()
      .from(foodListings)
      .where(eq(foodListings.id, preview.listingId))
      .for('update')
      .limit(1);

    if (!listing) {
      throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
    }

    const [activeRes] = await tx
      .select()
      .from(reservations)
      .where(and(eq(reservations.listingId, listing.id), eq(reservations.status, 'active')))
      .for('update')
      .limit(1);

    const [task] = await tx
      .select()
      .from(pickupTasks)
      .where(eq(pickupTasks.id, taskId))
      .for('update')
      .limit(1);

    if (!task) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
    }

    return { listing, activeRes: activeRes ?? null, task };
  }

  async function transitionToCollected(params: {
    tx: DbTx;
    task: typeof pickupTasks.$inferSelect;
    listing: typeof foodListings.$inferSelect;
    actorId: string;
    now: Date;
  }) {
    const { tx, task, listing, actorId, now } = params;
    const [updatedTask] = await tx
      .update(pickupTasks)
      .set({
        status: 'collected',
        collectedAt: now,
        version: task.version + 1,
        updatedAt: now,
      })
      .where(eq(pickupTasks.id, task.id))
      .returning();

    const [updatedListing] = await tx
      .update(foodListings)
      .set({
        status: 'collected',
        version: listing.version + 1,
        updatedAt: now,
      })
      .where(eq(foodListings.id, listing.id))
      .returning();

    const sseRows = await recordDomainEvents(tx, {
      impact: [
        {
          eventKey: `task.collected:${task.id}`,
          listingId: listing.id,
          organisationId: listing.organisationId,
          recipientOrganisationId: task.recipientOrganisationId,
          eventType: 'task.collected',
          previousStatus: listing.status,
          nextStatus: 'collected',
          quantity: listing.quantity,
          unit: listing.unit,
          estimatedMeals: listing.estimatedMeals,
          actorId,
        },
      ],
      outbox: [
        {
          aggregateType: 'pickup_task',
          aggregateId: task.id,
          eventType: OUTBOX_EVENT_TYPES.PICKUP_TASK_COLLECTED,
          payloadJson: {
            taskId: task.id,
            listingId: listing.id,
            organisationId: listing.organisationId,
            recipientOrganisationId: task.recipientOrganisationId,
            volunteerId: task.volunteerId,
          },
        },
      ],
      sse: [
        {
          eventType: 'task.status_changed',
          channelOrgId: task.recipientOrganisationId,
          channelUserId: task.volunteerId,
          payloadJson: {
            taskId: task.id,
            listingId: listing.id,
            status: 'collected',
            version: updatedTask!.version,
          },
        },
        {
          eventType: 'listing.updated',
          channelOrgId: listing.organisationId,
          platformBroadcast: true,
          payloadJson: {
            listingId: listing.id,
            status: 'collected',
            version: updatedListing!.version,
          },
        },
      ],
    });

    return { updatedTask: updatedTask!, sseRows };
  }

  async function transitionToDelivered(params: {
    tx: DbTx;
    task: typeof pickupTasks.$inferSelect;
    listing: typeof foodListings.$inferSelect;
    actorId: string;
    now: Date;
  }) {
    const { tx, task, listing, actorId, now } = params;

    if (env.REQUIRE_DELIVERY_PROOF) {
      const [confirmedProof] = await tx
        .select({
          id: handoffProofs.id,
          uploadedBy: handoffProofs.uploadedBy,
        })
        .from(handoffProofs)
        .where(
          and(
            eq(handoffProofs.pickupTaskId, task.id),
            eq(handoffProofs.type, 'delivery_photo'),
            isNotNull(handoffProofs.confirmedAt),
          ),
        )
        .limit(1);

      if (!confirmedProof) {
        throw new AppError(
          422,
          ERROR_CODES.VALIDATION_ERROR,
          'A confirmed delivery_photo proof is required before marking the task delivered.',
        );
      }

      if (confirmedProof.uploadedBy !== task.volunteerId) {
        const [authorizedUploader] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.userId, confirmedProof.uploadedBy),
              eq(memberships.status, 'active'),
              isNull(memberships.deletedAt),
              or(
                eq(memberships.organisationId, task.recipientOrganisationId),
                eq(memberships.role, 'platform_admin'),
              ),
            ),
          )
          .limit(1);

        if (!authorizedUploader) {
          throw new AppError(
            422,
            ERROR_CODES.VALIDATION_ERROR,
            'Delivery proof must be uploaded by the assigned volunteer, recipient organisation, or platform admin.',
          );
        }
      }
    }

    const [updatedTask] = await tx
      .update(pickupTasks)
      .set({
        status: 'delivered',
        deliveredAt: now,
        version: task.version + 1,
        updatedAt: now,
      })
      .where(eq(pickupTasks.id, task.id))
      .returning();

    const [updatedListing] = await tx
      .update(foodListings)
      .set({
        status: 'delivered',
        version: listing.version + 1,
        updatedAt: now,
      })
      .where(eq(foodListings.id, listing.id))
      .returning();

    const [fulfilledRes] = await tx
      .update(reservations)
      .set({ status: 'fulfilled', updatedAt: now })
      .where(and(eq(reservations.id, task.reservationId), eq(reservations.status, 'active')))
      .returning({ id: reservations.id });

    if (fulfilledRes) {
      const capRows = await tx
        .select()
        .from(recipientCapacities)
        .where(
          and(
            eq(recipientCapacities.organisationId, task.recipientOrganisationId),
            eq(recipientCapacities.unit, listing.unit),
          ),
        )
        .for('update');
      const matchingCap = pickMatchingCapacityRow(capRows, {
        storageCondition: listing.storageCondition,
        zoneId: listing.zoneId,
      });
      if (matchingCap) {
        const released = Math.max(
          0,
          Number(matchingCap.reservedQuantity) - Number(listing.quantity),
        );
        await tx
          .update(recipientCapacities)
          .set({ reservedQuantity: released.toFixed(3), updatedAt: now })
          .where(eq(recipientCapacities.id, matchingCap.id));
      }
    }

    const sseRows = await recordDomainEvents(tx, {
      impact: [
        {
          eventKey: `task.delivered:${task.id}`,
          listingId: listing.id,
          organisationId: listing.organisationId,
          recipientOrganisationId: task.recipientOrganisationId,
          eventType: 'task.delivered',
          previousStatus: listing.status,
          nextStatus: 'delivered',
          quantity: listing.quantity,
          unit: listing.unit,
          estimatedMeals: listing.estimatedMeals,
          actorId,
        },
      ],
      outbox: [
        {
          aggregateType: 'pickup_task',
          aggregateId: task.id,
          eventType: OUTBOX_EVENT_TYPES.PICKUP_TASK_DELIVERED,
          payloadJson: {
            taskId: task.id,
            listingId: listing.id,
            organisationId: listing.organisationId,
            recipientOrganisationId: task.recipientOrganisationId,
            volunteerId: task.volunteerId,
          },
        },
      ],
      sse: [
        {
          eventType: 'task.status_changed',
          channelOrgId: task.recipientOrganisationId,
          channelUserId: task.volunteerId,
          payloadJson: {
            taskId: task.id,
            listingId: listing.id,
            status: 'delivered',
            version: updatedTask!.version,
          },
        },
        {
          eventType: 'listing.updated',
          channelOrgId: listing.organisationId,
          platformBroadcast: true,
          payloadJson: {
            listingId: listing.id,
            status: 'delivered',
            version: updatedListing!.version,
          },
        },
        {
          eventType: 'dashboard.counters_dirty',
          channelOrgId: listing.organisationId,
          platformBroadcast: true,
          payloadJson: { listingId: listing.id },
        },
      ],
    });

    return { updatedTask: updatedTask!, sseRows };
  }

  // 1. Assign or reassign volunteer to reserved listing
  typedApp.post(
    '/listings/:listingId/pickup-tasks',
    {
      preHandler: [
        authenticate,
        requireRole('ngo_coordinator', 'community_kitchen', 'org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['pickup-tasks'],
        params: listingParamsSchema,
        body: assignPickupTaskSchema,
        response: {
          201: z.object({
            task: pickupTaskDtoSchema,
            listing: z.union([listingDtoSchema, redactedListingDtoSchema]),
          }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          410: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const { volunteerId, acceptDeadlineMinutes } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings/:listingId/pickup-tasks',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (!listing) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            const [activeRes] = await tx
              .select()
              .from(reservations)
              .where(and(eq(reservations.listingId, listingId), eq(reservations.status, 'active')))
              .for('update')
              .limit(1);

            if (
              !activeRes ||
              (auth.activeRole !== 'platform_admin' &&
                activeRes.recipientOrganisationId !== auth.activeOrganisationId)
            ) {
              throw new AppError(
                404,
                ERROR_CODES.NOT_FOUND,
                'Active reservation not found for this organisation.',
              );
            }

            const now = new Date();
            if (listing.expiresAt.getTime() <= now.getTime() || listing.pickupEndAt.getTime() <= now.getTime()) {
              throw new AppError(
                410,
                ERROR_CODES.LISTING_EXPIRED,
                'Listing has expired and cannot be assigned.',
              );
            }

            if (
              listing.status !== 'reserved' &&
              listing.status !== 'pickup_assigned' &&
              listing.status !== 'pickup_failed'
            ) {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot assign pickup task when listing is in status "${listing.status}".`,
              );
            }

            const [volMembership] = await tx
              .select({
                userId: users.id,
                maxConcurrentTasks: users.maxConcurrentTasks,
                fullName: users.fullName,
              })
              .from(memberships)
              .innerJoin(users, eq(memberships.userId, users.id))
              .where(
                and(
                  eq(memberships.organisationId, activeRes.recipientOrganisationId),
                  eq(memberships.userId, volunteerId),
                  eq(memberships.role, 'volunteer'),
                  eq(memberships.status, 'active'),
                  isNull(memberships.deletedAt),
                  eq(users.status, 'active'),
                  isNull(users.deletedAt),
                ),
              )
              .limit(1);

            if (!volMembership) {
              throw new AppError(
                404,
                ERROR_CODES.NOT_FOUND,
                'Active volunteer not found in reserving organisation.',
              );
            }

            const [existingOpenTask] = await tx
              .select()
              .from(pickupTasks)
              .where(
                and(
                  eq(pickupTasks.listingId, listingId),
                  inArray(pickupTasks.status, [...OPEN_TASK_STATUSES]),
                ),
              )
              .for('update')
              .limit(1);

            if (existingOpenTask) {
              if (
                existingOpenTask.status !== 'assigned' &&
                existingOpenTask.status !== 'accepted'
              ) {
                throw new AppError(
                  409,
                  ERROR_CODES.INVALID_STATE_TRANSITION,
                  `Cannot reassign pickup task already in status "${existingOpenTask.status}".`,
                );
              }
            }

            const openCountRows = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(pickupTasks)
              .where(
                and(
                  eq(pickupTasks.volunteerId, volunteerId),
                  inArray(pickupTasks.status, [...OPEN_TASK_STATUSES]),
                  existingOpenTask ? ne(pickupTasks.id, existingOpenTask.id) : sql`true`,
                ),
              );

            const activeTaskCount = openCountRows[0]?.count ?? 0;
            if (activeTaskCount >= volMembership.maxConcurrentTasks) {
              throw new AppError(
                409,
                ERROR_CODES.INSUFFICIENT_CAPACITY,
                'Volunteer has reached their maximum concurrent pickup tasks.',
              );
            }

            if (existingOpenTask) {
              await tx
                .update(pickupTasks)
                .set({
                  status: 'reassigned',
                  reassignedAt: now,
                  version: existingOpenTask.version + 1,
                  updatedAt: now,
                })
                .where(eq(pickupTasks.id, existingOpenTask.id));
            }

            const deadlineMs = now.getTime() + acceptDeadlineMinutes * 60_000;
            const acceptDeadlineAt = new Date(
              Math.min(deadlineMs, listing.pickupEndAt.getTime()),
            );

            const [newTask] = await tx
              .insert(pickupTasks)
              .values({
                listingId,
                reservationId: activeRes.id,
                recipientOrganisationId: activeRes.recipientOrganisationId,
                volunteerId,
                assignedBy: auth.userId,
                status: 'assigned',
                version: 1,
                pickupWindowStart: listing.pickupStartAt,
                pickupWindowEnd: listing.pickupEndAt,
                acceptDeadlineAt,
                assignedAt: now,
              })
              .returning();

            if (existingOpenTask) {
              await tx
                .update(pickupTasks)
                .set({ supersededByTaskId: newTask!.id })
                .where(eq(pickupTasks.id, existingOpenTask.id));
            }

            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: 'pickup_assigned',
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `${existingOpenTask ? 'task.reassigned' : 'task.assigned'}:${newTask!.id}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: activeRes.recipientOrganisationId,
                  eventType: existingOpenTask ? 'task.reassigned' : 'task.assigned',
                  previousStatus: listing.status,
                  nextStatus: 'pickup_assigned',
                  actorId: auth.userId,
                  metadataJson: {
                    taskId: newTask!.id,
                    volunteerId,
                    ...(existingOpenTask ? { previousTaskId: existingOpenTask.id } : {}),
                  },
                },
              ],
              outbox: [
                {
                  aggregateType: 'pickup_task',
                  aggregateId: newTask!.id,
                  eventType: existingOpenTask
                    ? OUTBOX_EVENT_TYPES.PICKUP_TASK_REASSIGNED
                    : OUTBOX_EVENT_TYPES.PICKUP_TASK_ASSIGNED,
                  payloadJson: {
                    taskId: newTask!.id,
                    listingId,
                    listingTitle: listing.title,
                    coarseAreaLabel: listing.coarseAreaLabel,
                    volunteerId,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: activeRes.recipientOrganisationId,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'task.assigned',
                  channelOrgId: activeRes.recipientOrganisationId,
                  channelUserId: volunteerId,
                  payloadJson: {
                    taskId: newTask!.id,
                    listingId,
                    status: 'assigned',
                    acceptDeadlineAt: acceptDeadlineAt.toISOString(),
                  },
                },
                ...(existingOpenTask
                  ? [
                      {
                        eventType: 'task.reassigned',
                        channelOrgId: activeRes.recipientOrganisationId,
                        channelUserId: existingOpenTask.volunteerId,
                        payloadJson: {
                          taskId: existingOpenTask.id,
                          supersededByTaskId: newTask!.id,
                          listingId,
                          status: 'reassigned',
                        },
                      },
                    ]
                  : []),
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'pickup_assigned',
                    version: updatedListing!.version,
                  },
                },
              ],
              notifications: [
                {
                  userId: volunteerId,
                  organisationId: activeRes.recipientOrganisationId,
                  channel: 'in_app',
                  eventType: 'task.assigned',
                  dedupeKey: `${volunteerId}:task.assigned:${newTask!.id}:in_app`,
                  title: 'New pickup task assigned',
                  body: `Pickup assigned for "${listing.title}" (${listing.coarseAreaLabel ?? 'see task details'}).`,
                  resourceType: 'pickup_task',
                  resourceId: newTask!.id,
                },
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return {
              task: newTask!,
              listing: updatedListing!,
              donorOrg: donorOrg!,
              recipientOrgId: activeRes.recipientOrganisationId,
              sseRows,
            };
          });

          await publishSseEvents(txResult.sseRows, redis);

          const projected = projectListing(txResult.listing, txResult.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
            activeReservationOrgId: txResult.recipientOrgId,
          });

          return {
            status: 201,
            body: {
              task: formatPickupTask(txResult.task),
              listing: projected,
            },
          };
        },
      });
    },
  );

  // 2. List volunteer/org pickup tasks (both /pickup-tasks/mine and /volunteers/pickup-tasks)
  async function handleListMyTasks(request: {
    auth: AuthContext;
    query: z.infer<typeof myTasksQuerySchema>;
  }) {
    const { auth, query } = request;
    const conditions: SQL[] = [];

    if (auth.activeRole === 'volunteer') {
      conditions.push(eq(pickupTasks.volunteerId, auth.userId));
      conditions.push(eq(pickupTasks.recipientOrganisationId, auth.activeOrganisationId));
    } else if (auth.activeRole === 'donor') {
      conditions.push(eq(foodListings.organisationId, auth.activeOrganisationId));
    } else if (auth.activeRole === 'platform_admin') {
      if (query.volunteerId) {
        conditions.push(eq(pickupTasks.volunteerId, query.volunteerId));
      }
    } else {
      conditions.push(eq(pickupTasks.recipientOrganisationId, auth.activeOrganisationId));
      if (query.volunteerId) {
        conditions.push(eq(pickupTasks.volunteerId, query.volunteerId));
      }
    }

    if (query.listingId) {
      conditions.push(eq(pickupTasks.listingId, query.listingId));
    }

    if (query.status) {
      conditions.push(eq(pickupTasks.status, query.status));
    } else if (query.activeOnly) {
      conditions.push(inArray(pickupTasks.status, [...OPEN_TASK_STATUSES]));
    }

    if (query.cursor) {
      const cur = decodeTaskCursor(query.cursor);
      const curDate = new Date(cur.assignedAt);
      conditions.push(
        or(
          sql`${pickupTasks.assignedAt} < ${curDate}`,
          and(
            sql`${pickupTasks.assignedAt} = ${curDate}`,
            sql`${pickupTasks.id} < ${cur.id}`,
          ),
        )!,
      );
    }

    const rows = await db
      .select({
        task: pickupTasks,
        listing: foodListings,
      })
      .from(pickupTasks)
      .innerJoin(foodListings, eq(pickupTasks.listingId, foodListings.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(pickupTasks.assignedAt), desc(pickupTasks.id))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);

    const data = pageRows.map(({ task, listing }) => {
      const isOpen = (OPEN_TASK_STATUSES as readonly string[]).includes(task.status);
      return {
        ...formatPickupTask(task),
        listing: {
          id: listing.id,
          title: listing.title,
          category: listing.category,
          quantity: Number(listing.quantity),
          unit: listing.unit,
          storageCondition: listing.storageCondition,
          expiresAt: listing.expiresAt.toISOString(),
          pickupStartAt: listing.pickupStartAt.toISOString(),
          pickupEndAt: listing.pickupEndAt.toISOString(),
          coarseAreaLabel: listing.coarseAreaLabel,
          exactAddress: isOpen ? listing.exactAddress : null,
          pickupInstructions: isOpen ? listing.pickupInstructions : null,
        },
      };
    });

    const last = pageRows.at(-1);
    const nextCursor =
      hasMore && last
        ? encodeTaskCursor({
            assignedAt: last.task.assignedAt.toISOString(),
            id: last.task.id,
          })
        : null;

    return { data, nextCursor, hasMore };
  }

  for (const path of ['/pickup-tasks/mine', '/volunteers/pickup-tasks'] as const) {
    typedApp.get(
      path,
      {
        preHandler: [
          authenticate,
          requireRole(
            'volunteer',
            'donor',
            'ngo_coordinator',
            'community_kitchen',
            'org_admin',
            'platform_admin',
          ),
        ],
        schema: {
          tags: ['pickup-tasks'],
          querystring: myTasksQuerySchema,
          response: {
            200: createPaginatedResponseSchema(myTaskItemSchema),
            400: errorEnvelopeSchema,
          },
        },
      },
      async (request, reply) => {
        const result = await handleListMyTasks({
          auth: request.auth!,
          query: request.query,
        });
        return reply.status(200).send(result);
      },
    );
  }

  const taskDetailSchema = myTaskItemSchema.extend({
    exactAddress: z.string().nullable(),
    pickupInstructions: z.string().nullable(),
    latitude: z.number(),
    longitude: z.number(),
    donorContact: z
      .object({
        organisationName: z.string(),
        phone: z.string().nullable(),
        email: z.string().nullable(),
      })
      .optional(),
  });

  typedApp.get(
    '/pickup-tasks/:taskId',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        response: {
          200: z.object({ task: taskDetailSchema }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const { task } = await loadAuthorizedTaskForProof(taskId, auth);

      const [listingRow] = await db
        .select({
          listing: foodListings,
          donorOrg: {
            id: organisations.id,
            name: organisations.name,
            type: organisations.type,
            publicDisplayName: organisations.publicDisplayName,
            contactPhone: organisations.contactPhone,
            contactEmail: organisations.contactEmail,
          },
        })
        .from(foodListings)
        .innerJoin(organisations, eq(foodListings.organisationId, organisations.id))
        .where(eq(foodListings.id, task.listingId))
        .limit(1);

      if (!listingRow) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const { listing, donorOrg } = listingRow;
      const isOpen = (OPEN_TASK_STATUSES as readonly string[]).includes(task.status);
      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const isDonorOrg = listing.organisationId === auth.activeOrganisationId;
      const isAssignedVol = task.volunteerId === auth.userId;
      const authorizedForDetails = isOpen || isPlatformAdmin || isDonorOrg;

      const lat = authorizedForDetails ? listing.latitude : roundCoord3(listing.latitude);
      const lng = authorizedForDetails ? listing.longitude : roundCoord3(listing.longitude);

      return reply.status(200).send({
        task: {
          ...formatPickupTask(task),
          exactAddress: authorizedForDetails ? listing.exactAddress : null,
          pickupInstructions: authorizedForDetails ? listing.pickupInstructions : null,
          latitude: lat,
          longitude: lng,
          ...(authorizedForDetails
            ? {
                donorContact: {
                  organisationName: donorOrg.name,
                  phone: donorOrg.contactPhone,
                  email: isAssignedVol && !isDonorOrg && !isPlatformAdmin ? null : donorOrg.contactEmail,
                },
              }
            : {}),
          listing: {
            id: listing.id,
            title: listing.title,
            category: listing.category,
            quantity: Number(listing.quantity),
            unit: listing.unit,
            storageCondition: listing.storageCondition,
            expiresAt: listing.expiresAt.toISOString(),
            pickupStartAt: listing.pickupStartAt.toISOString(),
            pickupEndAt: listing.pickupEndAt.toISOString(),
            coarseAreaLabel: listing.coarseAreaLabel,
            exactAddress: authorizedForDetails ? listing.exactAddress : null,
            pickupInstructions: authorizedForDetails ? listing.pickupInstructions : null,
          },
        },
      });
    },
  );

  typedApp.get(
    '/pickup-tasks/:taskId/proofs',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['pickup-tasks', 'proofs'],
        params: taskParamsSchema,
        response: {
          200: z.object({ data: z.array(proofDtoSchema) }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      await loadAuthorizedTaskForProof(taskId, auth);

      const rows = await db
        .select()
        .from(handoffProofs)
        .where(eq(handoffProofs.pickupTaskId, taskId))
        .orderBy(desc(handoffProofs.createdAt));

      return reply.status(200).send({
        data: rows.map(formatProof),
      });
    },
  );

  // 3. Accept task (guards accept-after-reassign race via expectedVersion + status)
  typedApp.post(
    '/pickup-tasks/:taskId/accept',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        body: acceptPickupTaskSchema,
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          410: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const { expectedVersion } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/accept',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            if (
              auth.activeRole !== 'platform_admin' &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }
            if (auth.activeRole !== 'platform_admin' && task.volunteerId !== auth.userId) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer can accept this task.',
              );
            }

            if (task.status === 'reassigned' || task.supersededByTaskId !== null) {
              throw new AppError(
                409,
                ERROR_CODES.TASK_REASSIGNED,
                'This pickup task has been reassigned to another volunteer.',
                { taskId, currentStatus: task.status, version: task.version },
              );
            }
            if (task.version !== expectedVersion) {
              throw new AppError(
                409,
                ERROR_CODES.TASK_REASSIGNED,
                'Pickup task version is stale.',
                { expectedVersion, currentVersion: task.version },
              );
            }
            if (task.status !== 'assigned') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot accept task in status "${task.status}".`,
              );
            }

            const now = new Date();
            if (listing.expiresAt.getTime() <= now.getTime()) {
              throw new AppError(410, ERROR_CODES.LISTING_EXPIRED, 'Listing has expired.');
            }

            if (now.getTime() > task.acceptDeadlineAt.getTime()) {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                'Task accept deadline has passed.',
              );
            }

            const [updated] = await tx
              .update(pickupTasks)
              .set({
                status: 'accepted',
                acceptedAt: now,
                version: task.version + 1,
                updatedAt: now,
              })
              .where(eq(pickupTasks.id, taskId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `task.accepted:${taskId}`,
                  listingId: listing.id,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: task.recipientOrganisationId,
                  eventType: 'task.accepted',
                  previousStatus: 'assigned',
                  nextStatus: 'accepted',
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'pickup_task',
                  aggregateId: taskId,
                  eventType: OUTBOX_EVENT_TYPES.PICKUP_TASK_ACCEPTED,
                  payloadJson: {
                    taskId,
                    listingId: listing.id,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: task.recipientOrganisationId,
                    volunteerId: task.volunteerId,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'task.accepted',
                  channelOrgId: task.recipientOrganisationId,
                  payloadJson: {
                    taskId,
                    listingId: listing.id,
                    status: 'accepted',
                    version: updated!.version,
                  },
                },
              ],
            });

            return { task: updated!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.task) } };
        },
      });
    },
  );

  // 4. Reject task (leaves listing reserved)
  typedApp.post(
    '/pickup-tasks/:taskId/reject',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        body: rejectBodySchema.nullable().optional(),
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const reason = request.body?.reason ?? null;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/reject',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            if (
              auth.activeRole !== 'platform_admin' &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }
            if (auth.activeRole !== 'platform_admin' && task.volunteerId !== auth.userId) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer can reject this task.',
              );
            }
            if (task.status === 'reassigned') {
              throw new AppError(
                409,
                ERROR_CODES.TASK_REASSIGNED,
                'This pickup task was reassigned.',
              );
            }
            if (task.status !== 'assigned') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot reject task in status "${task.status}".`,
              );
            }

            const now = new Date();
            const [updatedTask] = await tx
              .update(pickupTasks)
              .set({
                status: 'rejected',
                rejectedAt: now,
                failureReason: reason,
                version: task.version + 1,
                updatedAt: now,
              })
              .where(eq(pickupTasks.id, taskId))
              .returning();

            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: 'reserved',
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listing.id))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `task.rejected:${taskId}`,
                  listingId: listing.id,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: task.recipientOrganisationId,
                  eventType: 'task.rejected',
                  previousStatus: 'assigned',
                  nextStatus: 'rejected',
                  reason,
                  actorId: auth.userId,
                },
              ],
              sse: [
                {
                  eventType: 'task.status_changed',
                  channelOrgId: task.recipientOrganisationId,
                  payloadJson: { taskId, listingId: listing.id, status: 'rejected' },
                },
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId: listing.id,
                    status: 'reserved',
                    version: updatedListing!.version,
                  },
                },
              ],
            });

            return { task: updatedTask!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.task) } };
        },
      });
    },
  );

  // 5. Arrive at donor pickup location
  typedApp.post(
    '/pickup-tasks/:taskId/arrive',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          410: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/arrive',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            if (
              auth.activeRole !== 'platform_admin' &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }
            if (auth.activeRole !== 'platform_admin' && task.volunteerId !== auth.userId) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer can mark arrival.',
              );
            }
            if (task.status === 'reassigned') {
              throw new AppError(409, ERROR_CODES.TASK_REASSIGNED, 'Task was reassigned.');
            }
            if (task.status !== 'accepted') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot mark arrived from status "${task.status}".`,
              );
            }

            const now = new Date();
            if (listing.expiresAt.getTime() <= now.getTime()) {
              throw new AppError(410, ERROR_CODES.LISTING_EXPIRED, 'Listing has expired.');
            }

            const [updated] = await tx
              .update(pickupTasks)
              .set({
                status: 'arrived',
                arrivedAt: now,
                version: task.version + 1,
                updatedAt: now,
              })
              .where(eq(pickupTasks.id, taskId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              sse: [
                {
                  eventType: 'task.status_changed',
                  channelOrgId: task.recipientOrganisationId,
                  payloadJson: {
                    taskId,
                    listingId: listing.id,
                    status: 'arrived',
                    version: updated!.version,
                  },
                },
              ],
            });

            return { task: updated!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.task) } };
        },
      });
    },
  );

  // 6. Collect food from donor
  typedApp.post(
    '/pickup-tasks/:taskId/collect',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          410: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/collect',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            if (
              auth.activeRole !== 'platform_admin' &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }
            if (auth.activeRole !== 'platform_admin' && task.volunteerId !== auth.userId) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer can mark collection.',
              );
            }
            if (task.status !== 'arrived') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot collect from status "${task.status}".`,
              );
            }

            const now = new Date();
            if (listing.expiresAt.getTime() <= now.getTime()) {
              throw new AppError(410, ERROR_CODES.LISTING_EXPIRED, 'Listing has expired.');
            }

            return transitionToCollected({
              tx,
              task,
              listing,
              actorId: auth.userId,
              now,
            });
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.updatedTask) } };
        },
      });
    },
  );

  // 7. Deliver food to recipient
  typedApp.post(
    '/pickup-tasks/:taskId/deliver',
    {
      preHandler: [authenticate, requireRole('volunteer', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/deliver',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            if (
              auth.activeRole !== 'platform_admin' &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }
            if (auth.activeRole !== 'platform_admin' && task.volunteerId !== auth.userId) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer can mark delivery.',
              );
            }
            if (task.status !== 'collected') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot deliver from status "${task.status}".`,
              );
            }

            return transitionToDelivered({
              tx,
              task,
              listing,
              actorId: auth.userId,
              now: new Date(),
            });
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.updatedTask) } };
        },
      });
    },
  );

  // 8. Handoff confirm (supports donor/volunteer pickup confirm AND recipient/volunteer delivery confirm)
  typedApp.post(
    '/pickup-tasks/:taskId/handoff-confirm',
    {
      preHandler: [
        authenticate,
        requireRole(
          'donor',
          'volunteer',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        body: handoffConfirmBodySchema.nullable().optional(),
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          410: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/handoff-confirm',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            const isPlatformAdmin = auth.activeRole === 'platform_admin';
            const isDonorOrg = listing.organisationId === auth.activeOrganisationId;
            const isRecipientOrg = task.recipientOrganisationId === auth.activeOrganisationId;
            const isAssignedVol = task.volunteerId === auth.userId;

            if (!isPlatformAdmin && !isDonorOrg && !isRecipientOrg && !isAssignedVol) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }

            const now = new Date();
            if (task.status === 'arrived') {
              if (!isPlatformAdmin && !isDonorOrg && !isAssignedVol) {
                throw new AppError(
                  403,
                  ERROR_CODES.FORBIDDEN,
                  'Only donor or assigned volunteer can confirm pickup handoff.',
                );
              }
              if (listing.expiresAt.getTime() <= now.getTime()) {
                throw new AppError(410, ERROR_CODES.LISTING_EXPIRED, 'Listing has expired.');
              }
              return transitionToCollected({
                tx,
                task,
                listing,
                actorId: auth.userId,
                now,
              });
            }

            if (task.status === 'collected') {
              if (!isPlatformAdmin && !isRecipientOrg && !isAssignedVol) {
                throw new AppError(
                  403,
                  ERROR_CODES.FORBIDDEN,
                  'Only recipient organisation or assigned volunteer can confirm delivery handoff.',
                );
              }
              return transitionToDelivered({
                tx,
                task,
                listing,
                actorId: auth.userId,
                now,
              });
            }

            throw new AppError(
              409,
              ERROR_CODES.INVALID_STATE_TRANSITION,
              `Cannot confirm handoff from task status "${task.status}".`,
            );
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.updatedTask) } };
        },
      });
    },
  );

  // 9. Fail pickup/delivery task
  typedApp.post(
    '/pickup-tasks/:taskId/fail',
    {
      preHandler: [
        authenticate,
        requireRole(
          'volunteer',
          'donor',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['pickup-tasks'],
        params: taskParamsSchema,
        body: failPickupTaskSchema,
        response: {
          200: z.object({ task: pickupTaskDtoSchema }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const { reason } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/fail',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const { listing, task } = await loadAndLockTaskContext(tx, taskId);

            const authorized =
              auth.activeRole === 'platform_admin' ||
              task.volunteerId === auth.userId ||
              task.recipientOrganisationId === auth.activeOrganisationId ||
              listing.organisationId === auth.activeOrganisationId;

            if (!authorized) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
            }

            if (
              task.status !== 'assigned' &&
              task.status !== 'accepted' &&
              task.status !== 'arrived' &&
              task.status !== 'collected'
            ) {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot fail task in status "${task.status}".`,
              );
            }

            const now = new Date();
            const nextListingStatus =
              task.status === 'collected' ? ('delivery_failed' as const) : ('pickup_failed' as const);

            const [updatedTask] = await tx
              .update(pickupTasks)
              .set({
                status: 'failed',
                failedAt: now,
                failureReason: reason,
                version: task.version + 1,
                updatedAt: now,
              })
              .where(eq(pickupTasks.id, taskId))
              .returning();

            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: nextListingStatus,
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listing.id))
              .returning();

            if (nextListingStatus === 'delivery_failed') {
              await tx
                .update(reservations)
                .set({
                  status: 'cancelled',
                  cancelledAt: now,
                  cancelledBy: auth.userId,
                  cancellationReason: `delivery_failed: ${reason}`,
                  updatedAt: now,
                })
                .where(
                  and(eq(reservations.id, task.reservationId), eq(reservations.status, 'active')),
                );

              const capRows = await tx
                .select()
                .from(recipientCapacities)
                .where(
                  and(
                    eq(recipientCapacities.organisationId, task.recipientOrganisationId),
                    eq(recipientCapacities.unit, listing.unit),
                  ),
                )
                .for('update');
              const matchingCap = pickMatchingCapacityRow(capRows, {
                storageCondition: listing.storageCondition,
                zoneId: listing.zoneId,
              });
              if (matchingCap) {
                const released = Math.max(
                  0,
                  Number(matchingCap.reservedQuantity) - Number(listing.quantity),
                );
                await tx
                  .update(recipientCapacities)
                  .set({ reservedQuantity: released.toFixed(3), updatedAt: now })
                  .where(eq(recipientCapacities.id, matchingCap.id));
              }
            }

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `task.failed:${taskId}`,
                  listingId: listing.id,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: task.recipientOrganisationId,
                  eventType:
                    nextListingStatus === 'delivery_failed'
                      ? 'listing.delivery_failed'
                      : 'listing.pickup_failed',
                  previousStatus: listing.status,
                  nextStatus: nextListingStatus,
                  reason,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'pickup_task',
                  aggregateId: taskId,
                  eventType: OUTBOX_EVENT_TYPES.PICKUP_TASK_FAILED,
                  payloadJson: {
                    taskId,
                    listingId: listing.id,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: task.recipientOrganisationId,
                    volunteerId: task.volunteerId,
                    nextListingStatus,
                    reason,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'task.status_changed',
                  channelOrgId: task.recipientOrganisationId,
                  channelUserId: task.volunteerId,
                  payloadJson: {
                    taskId,
                    listingId: listing.id,
                    status: 'failed',
                    version: updatedTask!.version,
                  },
                },
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId: listing.id,
                    status: nextListingStatus,
                    version: updatedListing!.version,
                  },
                },
                {
                  eventType: 'dashboard.counters_dirty',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: { listingId: listing.id },
                },
              ],
            });

            return { task: updatedTask!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          return { status: 200, body: { task: formatPickupTask(txResult.task) } };
        },
      });
    },
  );

  // Helper to authorize proof upload/read on a task
  async function loadAuthorizedTaskForProof(taskId: string, auth: AuthContext) {
    const [row] = await db
      .select({
        task: pickupTasks,
        donorOrgId: foodListings.organisationId,
      })
      .from(pickupTasks)
      .innerJoin(foodListings, eq(pickupTasks.listingId, foodListings.id))
      .where(eq(pickupTasks.id, taskId))
      .limit(1);

    if (!row) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
    }

    const authorized =
      auth.activeRole === 'platform_admin' ||
      row.task.volunteerId === auth.userId ||
      row.task.recipientOrganisationId === auth.activeOrganisationId ||
      row.donorOrgId === auth.activeOrganisationId;

    if (!authorized) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Pickup task not found.');
    }

    return row;
  }

  // 10a. Proof presign (Step 1)
  typedApp.post(
    '/pickup-tasks/:taskId/proofs',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      preHandler: [
        authenticate,
        requireRole(
          'volunteer',
          'donor',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['pickup-tasks', 'proofs'],
        params: taskParamsSchema,
        body: createProofPresignSchema,
        response: {
          201: z.object({
            proof: proofDtoSchema,
            uploadUrl: z.string(),
            method: z.literal('PUT'),
            expiresInSeconds: z.number().int(),
          }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          413: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const { type, mimeType, byteSize, checksumSha256 } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/pickup-tasks/:taskId/proofs',
        required: true,
        handler: async () => {
          const { task } = await loadAuthorizedTaskForProof(taskId, auth);

          if (
            task.status === 'reassigned' ||
            task.status === 'cancelled' ||
            task.status === 'rejected'
          ) {
            throw new AppError(
              409,
              ERROR_CODES.INVALID_STATE_TRANSITION,
              `Cannot attach proof to task in status "${task.status}".`,
            );
          }

          if (type === 'delivery_photo') {
            if (task.status !== 'collected') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                'delivery_photo proofs can only be uploaded when task is in "collected" status.',
              );
            }
            if (
              auth.activeRole !== 'platform_admin' &&
              task.volunteerId !== auth.userId &&
              task.recipientOrganisationId !== auth.activeOrganisationId
            ) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only the assigned volunteer, recipient organisation, or platform admin can upload delivery_photo proofs.',
              );
            }
          }

          if (byteSize > env.UPLOAD_MAX_BYTES) {
            throw new AppError(
              413,
              ERROR_CODES.PAYLOAD_TOO_LARGE,
              `Proof exceeds maximum size of ${env.UPLOAD_MAX_BYTES} bytes.`,
            );
          }

          const ext = mimeToExtension(mimeType);
          const objectKey = `proofs/${task.recipientOrganisationId}/${task.listingId}/${taskId}/${crypto.randomUUID()}.${ext}`;
          const uploadUrl = presignS3Url({
            env,
            method: 'PUT',
            objectKey,
            contentType: mimeType,
            contentLength: byteSize,
            expiresInSeconds: 300,
          });

          try {
            const [inserted] = await db
              .insert(handoffProofs)
              .values({
                pickupTaskId: taskId,
                listingId: task.listingId,
                type,
                objectKey,
                mimeType,
                byteSize,
                checksumSha256,
                uploadedBy: auth.userId,
              })
              .returning();

            return {
              status: 201,
              body: {
                proof: formatProof(inserted!),
                uploadUrl,
                method: 'PUT' as const,
                expiresInSeconds: 300,
              },
            };
          } catch (err) {
            if (isPgUniqueViolation(err)) {
              throw new AppError(
                409,
                ERROR_CODES.DUPLICATE_PROOF,
                'A proof with identical checksum and type already exists for this task.',
              );
            }
            throw err;
          }
        },
      });
    },
  );

  // 10b. Proof confirm / complete (Step 2: HEAD + magic-byte + 5MB + SHA-256 verify)
  for (const suffix of ['confirm', 'complete'] as const) {
    typedApp.post(
      `/pickup-tasks/:taskId/proofs/:proofId/${suffix}`,
      {
        preHandler: [
          authenticate,
          requireRole(
            'volunteer',
            'donor',
            'ngo_coordinator',
            'community_kitchen',
            'org_admin',
            'platform_admin',
          ),
        ],
        schema: {
          tags: ['pickup-tasks', 'proofs'],
          params: taskProofParamsSchema,
          body: confirmProofSchema.nullable().optional(),
          response: {
            200: z.object({ proof: proofDtoSchema }),
            400: errorEnvelopeSchema,
            404: errorEnvelopeSchema,
            409: errorEnvelopeSchema,
            413: errorEnvelopeSchema,
            415: errorEnvelopeSchema,
            422: errorEnvelopeSchema,
            503: errorEnvelopeSchema,
          },
        },
      },
      async (request, reply) => {
        const auth = request.auth!;
        const { taskId, proofId } = request.params;
        const bodyChecksum = request.body?.checksumSha256;

        return withIdempotency({
          db,
          request,
          reply,
          routePath: `/api/v1/pickup-tasks/:taskId/proofs/:proofId/${suffix}`,
          required: true,
          handler: async () => {
            await loadAuthorizedTaskForProof(taskId, auth);

            const [proof] = await db
              .select()
              .from(handoffProofs)
              .where(
                and(
                  eq(handoffProofs.id, proofId),
                  eq(handoffProofs.pickupTaskId, taskId),
                ),
              )
              .limit(1);

            if (!proof) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Proof record not found.');
            }

            if (proof.confirmedAt) {
              return { status: 200, body: { proof: formatProof(proof) } };
            }

            const head = await s3HeadObject({ env, objectKey: proof.objectKey });
            if (!head.exists) {
              throw new AppError(
                422,
                ERROR_CODES.VALIDATION_ERROR,
                'Proof object has not been uploaded to storage yet.',
              );
            }
            const headContentType = head.contentType?.split(';')[0]?.trim().toLowerCase() ?? null;
            if (!headContentType || headContentType !== proof.mimeType) {
              await s3DeleteObject({ env, objectKey: proof.objectKey }).catch(() => undefined);
              throw new AppError(
                415,
                ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
                `Uploaded object Content-Type (${headContentType ?? 'missing'}) does not match proof MIME type (${proof.mimeType}).`,
              );
            }
            if (head.contentLength !== null && head.contentLength > env.UPLOAD_MAX_BYTES) {
              await s3DeleteObject({ env, objectKey: proof.objectKey }).catch(() => undefined);
              throw new AppError(
                413,
                ERROR_CODES.PAYLOAD_TOO_LARGE,
                `Uploaded file exceeds maximum size of ${env.UPLOAD_MAX_BYTES} bytes.`,
              );
            }

            let verified: ReturnType<typeof verifyUploadBuffer>;
            try {
              const buf = await s3GetObject({
                env,
                objectKey: proof.objectKey,
                maxBytes: env.UPLOAD_MAX_BYTES,
              });
              verified = verifyUploadBuffer(buf, {
                declaredMime: proof.mimeType,
                maxBytes: env.UPLOAD_MAX_BYTES,
              });

              if (verified.byteSize !== proof.byteSize) {
                throw new AppError(
                  422,
                  ERROR_CODES.VALIDATION_ERROR,
                  'Uploaded file byteSize does not match declared byteSize.',
                );
              }

              const expectedHash = bodyChecksum ?? proof.checksumSha256;
              if (
                verified.checksumSha256 !== proof.checksumSha256 ||
                verified.checksumSha256 !== expectedHash
              ) {
                throw new AppError(
                  422,
                  ERROR_CODES.VALIDATION_ERROR,
                  'Uploaded file SHA-256 checksum does not match declared checksum.',
                );
              }
            } catch (err) {
              await s3DeleteObject({ env, objectKey: proof.objectKey }).catch(() => undefined);
              throw err;
            }

            const [updated] = await db
              .update(handoffProofs)
              .set({ confirmedAt: new Date() })
              .where(eq(handoffProofs.id, proof.id))
              .returning();

            return { status: 200, body: { proof: formatProof(updated!) } };
          },
        });
      },
    );
  }

  // 10c. Multipart direct upload (magic-byte + 5MB + SHA-256 + S3 PUT + dedupe)
  typedApp.post(
    '/pickup-tasks/:taskId/proofs/upload',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      preHandler: [
        authenticate,
        requireRole(
          'volunteer',
          'donor',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['pickup-tasks', 'proofs'],
        params: taskParamsSchema,
        response: {
          201: z.object({ proof: proofDtoSchema }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          413: errorEnvelopeSchema,
          415: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
          503: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { taskId } = request.params;
      const { task } = await loadAuthorizedTaskForProof(taskId, auth);

      if (
        task.status === 'reassigned' ||
        task.status === 'cancelled' ||
        task.status === 'rejected'
      ) {
        throw new AppError(
          409,
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Cannot attach proof to task in status "${task.status}".`,
        );
      }

      if (!request.isMultipart()) {
        throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Expected multipart/form-data upload.');
      }

      const part = await request.file();
      if (!part) {
        throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, 'Missing uploaded file field.');
      }

      const rawTypeField = part.fields?.type;
      const rawType =
        rawTypeField && !Array.isArray(rawTypeField) && 'value' in rawTypeField
          ? String(rawTypeField.value)
          : 'delivery_photo';
      const parsedType = proofTypeSchema.safeParse(rawType);
      if (!parsedType.success) {
        throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, 'Invalid proof type.');
      }
      const proofType: ProofType = parsedType.data;

      if (proofType === 'delivery_photo') {
        if (task.status !== 'collected') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            'delivery_photo proofs can only be uploaded when task is in "collected" status.',
          );
        }
        if (
          auth.activeRole !== 'platform_admin' &&
          task.volunteerId !== auth.userId &&
          task.recipientOrganisationId !== auth.activeOrganisationId
        ) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Only the assigned volunteer, recipient organisation, or platform admin can upload delivery_photo proofs.',
          );
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of part.file) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += b.length;
        if (totalBytes > env.UPLOAD_MAX_BYTES) {
          throw new AppError(
            413,
            ERROR_CODES.PAYLOAD_TOO_LARGE,
            `Uploaded file exceeds maximum size of ${env.UPLOAD_MAX_BYTES} bytes.`,
          );
        }
        chunks.push(b);
      }
      if (part.file.truncated) {
        throw new AppError(
          413,
          ERROR_CODES.PAYLOAD_TOO_LARGE,
          `Uploaded file exceeds maximum size of ${env.UPLOAD_MAX_BYTES} bytes.`,
        );
      }

      const buf = Buffer.concat(chunks);
      const verified = verifyUploadBuffer(buf, {
        declaredMime: part.mimetype,
        maxBytes: env.UPLOAD_MAX_BYTES,
      });

      const ext = mimeToExtension(verified.mimeType);
      const objectKey = `proofs/${task.recipientOrganisationId}/${task.listingId}/${taskId}/${crypto.randomUUID()}.${ext}`;

      const [existing] = await db
        .select({ id: handoffProofs.id })
        .from(handoffProofs)
        .where(
          and(
            eq(handoffProofs.pickupTaskId, taskId),
            eq(handoffProofs.type, proofType),
            eq(handoffProofs.checksumSha256, verified.checksumSha256),
          ),
        )
        .limit(1);

      if (existing) {
        throw new AppError(
          409,
          ERROR_CODES.DUPLICATE_PROOF,
          'A proof with identical checksum and type already exists for this task.',
        );
      }

      await s3PutObject({
        env,
        objectKey,
        body: buf,
        contentType: verified.mimeType,
      });

      try {
        const [inserted] = await db
          .insert(handoffProofs)
          .values({
            pickupTaskId: taskId,
            listingId: task.listingId,
            type: proofType,
            objectKey,
            mimeType: verified.mimeType,
            byteSize: verified.byteSize,
            checksumSha256: verified.checksumSha256,
            uploadedBy: auth.userId,
            confirmedAt: new Date(),
          })
          .returning();

        return reply.status(201).send({ proof: formatProof(inserted!) });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            ERROR_CODES.DUPLICATE_PROOF,
            'A proof with identical checksum and type already exists for this task.',
          );
        }
        throw err;
      }
    },
  );

  // 10d. Proof presigned download URL (5 min)
  for (const suffix of ['download-url', 'download'] as const) {
    typedApp.get(
      `/pickup-tasks/:taskId/proofs/:proofId/${suffix}`,
      {
        preHandler: [authenticate],
        schema: {
          tags: ['pickup-tasks', 'proofs'],
          params: taskProofParamsSchema,
          response: {
            200: z.object({
              downloadUrl: z.string(),
              expiresInSeconds: z.number().int(),
              proof: proofDtoSchema,
            }),
            404: errorEnvelopeSchema,
          },
        },
      },
      async (request, reply) => {
        const auth = request.auth!;
        const { taskId, proofId } = request.params;

        await loadAuthorizedTaskForProof(taskId, auth);

        const [proof] = await db
          .select()
          .from(handoffProofs)
          .where(
            and(
              eq(handoffProofs.id, proofId),
              eq(handoffProofs.pickupTaskId, taskId),
            ),
          )
          .limit(1);

        if (!proof) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Proof record not found.');
        }

        const downloadUrl = presignS3Url({
          env,
          method: 'GET',
          objectKey: proof.objectKey,
          responseContentDisposition: 'attachment',
          responseContentType: proof.mimeType,
          expiresInSeconds: 300,
        });

        return reply.status(200).send({
          downloadUrl,
          expiresInSeconds: 300,
          proof: formatProof(proof),
        });
      },
    );
  }
}
