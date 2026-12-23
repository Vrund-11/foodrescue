import type { AppEnv } from '@foodrescue/config';
import {
  ERROR_CODES,
  FOOD_SAFETY_DISCLAIMER,
  OUTBOX_EVENT_TYPES,
  cancelReservationSchema,
  errorEnvelopeSchema,
  listingDtoSchema,
  pickMatchingCapacityRow,
  redactedListingDtoSchema,
  reservationDtoSchema,
  reserveListingSchema,
  resolveReservationCancelOutcome,
  uuidSchema,
} from '@foodrescue/contracts';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { DbClient } from '../../db/client.js';
import {
  foodListings,
  foodSafetyDeclarations,
  organisations,
  pickupTasks,
  recipientCapacities,
  reservations,
} from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { computeAndStoreMatchesForListing } from '../../lib/matching.js';
import { publishSseEvents, recordDomainEvents } from '../../lib/outbox.js';
import { projectListing } from '../../lib/projection.js';
import { createAuthGuards } from '../../plugins/auth.js';

const listingParamsSchema = z.object({
  listingId: uuidSchema,
});

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code?: string }).code === '23505') return true;
  if ('cause' in err) return isPgUniqueViolation((err as { cause?: unknown }).cause);
  return false;
}

function formatReservation(r: typeof reservations.$inferSelect) {
  return {
    id: r.id,
    listingId: r.listingId,
    recipientOrganisationId: r.recipientOrganisationId,
    reservedBy: r.reservedBy,
    status: r.status,
    reservedAt: r.reservedAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    cancelledAt: r.cancelledAt ? r.cancelledAt.toISOString() : null,
    cancellationReason: r.cancellationReason,
  };
}

export async function registerReservationRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  const { db, env, redis } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireRole } = createAuthGuards(db, env);

  typedApp.get(
    '/reservations',
    {
      preHandler: [
        authenticate,
        requireRole('ngo_coordinator', 'community_kitchen', 'org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['reservations'],
        querystring: z.object({
          status: z.enum(['active', 'cancelled', 'fulfilled', 'expired']).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(40),
        }),
        response: {
          200: z.object({
            data: z.array(
              z.object({
                reservation: reservationDtoSchema,
                listing: z.union([listingDtoSchema, redactedListingDtoSchema]),
              }),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { status, limit } = request.query;
      const conditions = [
        eq(reservations.recipientOrganisationId, auth.activeOrganisationId),
        isNull(foodListings.deletedAt),
        ...(status ? [eq(reservations.status, status)] : []),
      ];

      const rows = await db
        .select({
          reservation: reservations,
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
        .from(reservations)
        .innerJoin(foodListings, eq(reservations.listingId, foodListings.id))
        .innerJoin(organisations, eq(foodListings.organisationId, organisations.id))
        .where(and(...conditions))
        .orderBy(desc(reservations.reservedAt))
        .limit(limit);

      return reply.status(200).send({
        data: rows.map(({ reservation, listing, donorOrg }) => ({
          reservation: formatReservation(reservation),
          listing: projectListing(listing, donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
            activeReservationOrgId:
              reservation.status === 'active' ? reservation.recipientOrganisationId : null,
          }),
        })),
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/reserve',
    {
      preHandler: [
        authenticate,
        requireRole('ngo_coordinator', 'community_kitchen', 'org_admin'),
      ],
      schema: {
        tags: ['reservations'],
        params: listingParamsSchema,
        body: reserveListingSchema.nullable().optional(),
        response: {
          201: z.object({
            reservation: reservationDtoSchema,
            listing: listingDtoSchema,
            safetyDisclaimer: z.string(),
          }),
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
      const { listingId } = request.params;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings/:listingId/reserve',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const [recipientOrg] = await tx
              .select()
              .from(organisations)
              .where(
                and(
                  eq(organisations.id, auth.activeOrganisationId),
                  eq(organisations.status, 'active'),
                  isNull(organisations.deletedAt),
                ),
              )
              .limit(1);

            if (
              !recipientOrg ||
              (recipientOrg.type !== 'ngo' && recipientOrg.type !== 'community_kitchen')
            ) {
              throw new AppError(
                403,
                ERROR_CODES.FORBIDDEN,
                'Only active NGO or Community Kitchen organisations can reserve listings.',
              );
            }

            // 1. Lock target listing row exclusively
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (!listing) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (listing.organisationId === auth.activeOrganisationId) {
              throw new AppError(
                422,
                ERROR_CODES.CANNOT_RESERVE_OWN_LISTING,
                'An organisation cannot reserve its own listing.',
              );
            }

            const now = new Date();
            if (
              listing.status === 'expired' ||
              (listing.status === 'published' &&
                (listing.expiresAt.getTime() <= now.getTime() ||
                  listing.pickupEndAt.getTime() <= now.getTime()))
            ) {
              throw new AppError(
                410,
                ERROR_CODES.LISTING_EXPIRED,
                'This listing has expired and can no longer be reserved.',
                { listingId, currentStatus: listing.status },
              );
            }

            if (listing.status !== 'published') {
              const code =
                listing.status === 'reserved' ||
                listing.status === 'pickup_assigned' ||
                listing.status === 'collected' ||
                listing.status === 'delivered' ||
                listing.status === 'closed'
                  ? ERROR_CODES.LISTING_ALREADY_RESERVED
                  : ERROR_CODES.INVALID_STATE_TRANSITION;
              throw new AppError(
                409,
                code,
                'This listing has already been reserved or is not available.',
                { listingId, currentStatus: listing.status },
              );
            }

            // 2. Verify safety declaration is complete and accepted
            const [decl] = await tx
              .select()
              .from(foodSafetyDeclarations)
              .where(eq(foodSafetyDeclarations.listingId, listingId))
              .limit(1);

            if (!decl || !decl.declarationAccepted) {
              throw new AppError(
                422,
                ERROR_CODES.SAFETY_DECLARATION_INCOMPLETE,
                'Listing lacks an accepted food-safety declaration.',
              );
            }

            // 3. Capacity check / reserve if tracked
            const capRows = await tx
              .select()
              .from(recipientCapacities)
              .where(
                and(
                  eq(recipientCapacities.organisationId, auth.activeOrganisationId),
                  eq(recipientCapacities.unit, listing.unit),
                ),
              )
              .for('update');

            const matchingCap = pickMatchingCapacityRow(capRows, {
              storageCondition: listing.storageCondition,
              zoneId: listing.zoneId,
            });

            const qtyNum = Number(listing.quantity);
            if (recipientOrg.strictCapacity) {
              if (!matchingCap) {
                throw new AppError(
                  409,
                  ERROR_CODES.INSUFFICIENT_CAPACITY,
                  `No configured capacity for unit "${listing.unit}".`,
                );
              }
              const remaining =
                Number(matchingCap.maxQuantity) - Number(matchingCap.reservedQuantity);
              if (remaining < qtyNum) {
                throw new AppError(
                  409,
                  ERROR_CODES.INSUFFICIENT_CAPACITY,
                  'Insufficient recipient capacity for this listing.',
                );
              }
            }

            if (matchingCap) {
              await tx
                .update(recipientCapacities)
                .set({
                  reservedQuantity: (Number(matchingCap.reservedQuantity) + qtyNum).toFixed(3),
                  updatedAt: now,
                })
                .where(eq(recipientCapacities.id, matchingCap.id));
            }

            // 4. Insert active reservation (backed by uq_active_reservation_per_listing)
            const holdCapMs = now.getTime() + 2 * 60 * 60_000;
            const reservationExpiresAt = new Date(
              Math.min(listing.pickupEndAt.getTime(), holdCapMs),
            );

            let createdRes: typeof reservations.$inferSelect;
            try {
              const [inserted] = await tx
                .insert(reservations)
                .values({
                  listingId,
                  recipientOrganisationId: auth.activeOrganisationId,
                  reservedBy: auth.userId,
                  status: 'active',
                  reservedAt: now,
                  expiresAt: reservationExpiresAt,
                })
                .returning();
              createdRes = inserted!;
            } catch (err) {
              if (isPgUniqueViolation(err)) {
                throw new AppError(
                  409,
                  ERROR_CODES.LISTING_ALREADY_RESERVED,
                  'This listing has already been reserved by another organisation.',
                  { listingId },
                );
              }
              throw err;
            }

            // 5. Update listing status + optimistic version
            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: 'reserved',
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(
                and(
                  eq(foodListings.id, listingId),
                  eq(foodListings.status, 'published'),
                  eq(foodListings.version, listing.version),
                ),
              )
              .returning();

            if (!updatedListing) {
              throw new AppError(
                409,
                ERROR_CODES.LISTING_ALREADY_RESERVED,
                'Listing was claimed concurrently.',
              );
            }

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.reserved:${createdRes.id}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: auth.activeOrganisationId,
                  eventType: 'listing.reserved',
                  previousStatus: 'published',
                  nextStatus: 'reserved',
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'reservation',
                  aggregateId: createdRes.id,
                  eventType: OUTBOX_EVENT_TYPES.RESERVATION_CREATED,
                  payloadJson: {
                    reservationId: createdRes.id,
                    listingId,
                    listingTitle: listing.title,
                    coarseAreaLabel: listing.coarseAreaLabel,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: auth.activeOrganisationId,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'reservation.created',
                  channelOrgId: listing.organisationId,
                  payloadJson: {
                    reservationId: createdRes.id,
                    listingId,
                    status: 'reserved',
                  },
                },
                {
                  eventType: 'reservation.created',
                  channelOrgId: auth.activeOrganisationId,
                  payloadJson: {
                    reservationId: createdRes.id,
                    listingId,
                    status: 'reserved',
                  },
                },
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'reserved',
                    version: updatedListing.version,
                  },
                },
                {
                  eventType: 'dashboard.counters_dirty',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: { listingId },
                },
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return {
              reservation: createdRes,
              listing: updatedListing,
              donorOrg: donorOrg!,
              sseRows,
            };
          });

          await publishSseEvents(txResult.sseRows, redis);

          const projected = projectListing(txResult.listing, txResult.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
            activeReservationOrgId: auth.activeOrganisationId,
          }) as z.infer<typeof listingDtoSchema>;

          return {
            status: 201,
            body: {
              reservation: formatReservation(txResult.reservation),
              listing: projected,
              safetyDisclaimer: FOOD_SAFETY_DISCLAIMER,
            },
          };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/cancel-reservation',
    {
      preHandler: [
        authenticate,
        requireRole('ngo_coordinator', 'community_kitchen', 'org_admin', 'platform_admin'),
      ],
      schema: {
        tags: ['reservations'],
        params: listingParamsSchema,
        body: cancelReservationSchema,
        response: {
          200: z.object({
            reservation: reservationDtoSchema,
            listing: z.union([listingDtoSchema, redactedListingDtoSchema]),
          }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const { reason } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings/:listingId/cancel-reservation',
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

            if (
              listing.status !== 'reserved' &&
              listing.status !== 'pickup_assigned' &&
              listing.status !== 'pickup_failed'
            ) {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot cancel reservation when listing is in status "${listing.status}".`,
              );
            }

            const now = new Date();
            const [cancelledRes] = await tx
              .update(reservations)
              .set({
                status: 'cancelled',
                cancelledAt: now,
                cancelledBy: auth.userId,
                cancellationReason: reason,
                updatedAt: now,
              })
              .where(eq(reservations.id, activeRes.id))
              .returning();

            // Cancel any open uncollected pickup tasks
            const cancelledTasks = await tx
              .update(pickupTasks)
              .set({
                status: 'cancelled',
                cancelledAt: now,
                version: sql`${pickupTasks.version} + 1`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(pickupTasks.listingId, listingId),
                  inArray(pickupTasks.status, ['assigned', 'accepted', 'arrived']),
                ),
              )
              .returning();

            // Release tracked capacity if any
            const capRows = await tx
              .select()
              .from(recipientCapacities)
              .where(
                and(
                  eq(recipientCapacities.organisationId, activeRes.recipientOrganisationId),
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

            const nextStatus = resolveReservationCancelOutcome({
              expiresAt: listing.expiresAt,
              pickupEndAt: listing.pickupEndAt,
              now,
            });

            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: nextStatus,
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.reservation_cancelled:${activeRes.id}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: activeRes.recipientOrganisationId,
                  eventType: 'listing.reservation_cancelled',
                  previousStatus: listing.status,
                  nextStatus: 'reservation_cancelled',
                  reason,
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
                {
                  eventKey: `listing.${nextStatus === 'published' ? 'reopened' : 'expired'}:${activeRes.id}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: activeRes.recipientOrganisationId,
                  eventType: nextStatus === 'published' ? 'listing.reopened' : 'listing.expired',
                  previousStatus: 'reservation_cancelled',
                  nextStatus,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'reservation',
                  aggregateId: activeRes.id,
                  eventType: OUTBOX_EVENT_TYPES.RESERVATION_CANCELLED,
                  payloadJson: {
                    reservationId: activeRes.id,
                    listingId,
                    listingTitle: listing.title,
                    coarseAreaLabel: listing.coarseAreaLabel,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: activeRes.recipientOrganisationId,
                    nextListingStatus: nextStatus,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'reservation.cancelled',
                  channelOrgId: listing.organisationId,
                  payloadJson: {
                    reservationId: activeRes.id,
                    listingId,
                    nextStatus,
                  },
                },
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: nextStatus,
                    version: updatedListing!.version,
                  },
                },
                ...cancelledTasks.map((t) => ({
                  eventType: 'task.status_changed',
                  channelOrgId: t.recipientOrganisationId,
                  channelUserId: t.volunteerId,
                  payloadJson: {
                    taskId: t.id,
                    listingId,
                    status: 'cancelled',
                  },
                })),
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return {
              reservation: cancelledRes!,
              listing: updatedListing!,
              donorOrg: donorOrg!,
              sseRows,
            };
          });

          if (txResult.listing.status === 'published') {
            await computeAndStoreMatchesForListing({
              db,
              listingId,
              minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
            });
          }
          await publishSseEvents(txResult.sseRows, redis);

          const projected = projectListing(txResult.listing, txResult.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          });

          return {
            status: 200,
            body: {
              reservation: formatReservation(txResult.reservation),
              listing: projected,
            },
          };
        },
      });
    },
  );
}
