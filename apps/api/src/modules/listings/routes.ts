import type { AppEnv } from '@foodrescue/config';
import {
  ALLERGEN_ENUM,
  DECLARATION_TEXT_VERSION,
  ERROR_CODES,
  OUTBOX_EVENT_TYPES,
  createListingSchema,
  createPaginatedResponseSchema,
  errorEnvelopeSchema,
  failPickupTaskSchema,
  listingDtoSchema,
  listingQuerySchema,
  matchRecommendationDtoSchema,
  publishListingSchema,
  redactedListingDtoSchema,
  updateListingSchema,
  uuidSchema,
  type Allergen,
} from '@foodrescue/contracts';
import {
  validateQuantityAndMeals,
  validateSafetyDeclaration,
} from '@foodrescue/contracts';
import { and, asc, desc, eq, exists, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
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
  reservations,
  zones,
} from '../../db/schema/index.js';
import { AppError } from '../../errors.js';
import { boundingBox, haversineKm } from '../../lib/geo.js';
import { withIdempotency } from '../../lib/idempotency.js';
import {
  computeAndStoreMatchesForListing,
  diagnoseZeroMatchesForListing,
  getStoredMatchesForListing,
} from '../../lib/matching.js';
import { publishSseEvents, recordDomainEvents } from '../../lib/outbox.js';
import { projectListing } from '../../lib/projection.js';
import {
  presignS3Url,
  s3DeleteObject,
  s3GetObject,
  s3HeadObject,
  s3PutObject,
  verifyUploadBuffer,
} from '../../lib/upload-verify.js';
import { createAuthGuards } from '../../plugins/auth.js';

const listingParamsSchema = z.object({
  listingId: uuidSchema,
});

const photoUploadUrlBodySchema = z
  .object({
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    byteSize: z.number().int().min(1).max(5_242_880),
  })
  .strict();

interface ListingCursor {
  sortAt: string;
  id: string;
}

function encodeCursor(c: ListingCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ListingCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as ListingCursor).sortAt === 'string' &&
      typeof (parsed as ListingCursor).id === 'string'
    ) {
      const d = new Date((parsed as ListingCursor).sortAt);
      if (!Number.isNaN(d.getTime())) {
        return parsed as ListingCursor;
      }
    }
  } catch {
    // fall through
  }
  throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Invalid pagination cursor.');
}

const listingResponseUnion = z.union([listingDtoSchema, redactedListingDtoSchema]);

export async function registerListingRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  const { db, env, redis } = deps;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { authenticate, requireRole } = createAuthGuards(db, env);

  typedApp.post(
    '/listings',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        body: createListingSchema,
        response: {
          201: listingDtoSchema,
          404: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const body = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings',
        required: false,
        handler: async () => {
          const qtyCheck = validateQuantityAndMeals({
            quantity: body.quantity,
            unit: body.unit,
            estimatedMeals: body.estimatedMeals ?? null,
          });
          if (!qtyCheck.ok) {
            throw new AppError(422, qtyCheck.code, qtyCheck.message, { field: qtyCheck.field });
          }

          const preparedAt = new Date(body.preparedAt);
          const expiresAt = new Date(body.expiresAt);
          const pickupStartAt = new Date(body.pickupStartAt);
          const pickupEndAt = new Date(body.pickupEndAt);
          const now = new Date();

          if (preparedAt.getTime() > now.getTime()) {
            throw new AppError(
              422,
              ERROR_CODES.INVALID_PREPARED_TIME,
              'preparedAt cannot be in the future.',
              { field: 'preparedAt' },
            );
          }
          if (expiresAt.getTime() <= preparedAt.getTime()) {
            throw new AppError(
              422,
              ERROR_CODES.INVALID_EXPIRY_TIME,
              'expiresAt must be after preparedAt.',
              { field: 'expiresAt' },
            );
          }
          if (
            pickupStartAt.getTime() >= pickupEndAt.getTime() ||
            pickupEndAt.getTime() > expiresAt.getTime()
          ) {
            throw new AppError(
              422,
              ERROR_CODES.INVALID_EXPIRY_TIME,
              'pickupStartAt must precede pickupEndAt, and pickupEndAt cannot exceed expiresAt.',
              { field: 'pickupEndAt' },
            );
          }
          if (
            body.allergens.includes('other') &&
            (!body.allergenOtherText || body.allergenOtherText.trim().length === 0)
          ) {
            throw new AppError(
              422,
              ERROR_CODES.MISSING_ALLERGEN_DECLARATION,
              'allergenOtherText is required when "other" allergen is selected.',
              { field: 'allergenOtherText' },
            );
          }

          const [donorOrg] = await db
            .select()
            .from(organisations)
            .where(
              and(
                eq(organisations.id, auth.activeOrganisationId),
                isNull(organisations.deletedAt),
              ),
            )
            .limit(1);

          if (!donorOrg) {
            throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Donor organisation not found.');
          }

          if (body.zoneId) {
            const [zoneRow] = await db
              .select({ id: zones.id })
              .from(zones)
              .where(
                and(
                  eq(zones.id, body.zoneId),
                  eq(zones.organisationId, auth.activeOrganisationId),
                  isNull(zones.deletedAt),
                ),
              )
              .limit(1);
            if (!zoneRow) {
              throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found for organisation.');
            }
          }

          const created = await db.transaction(async (tx) => {
            const [listing] = await tx
              .insert(foodListings)
              .values({
                organisationId: auth.activeOrganisationId,
                donorId: auth.userId,
                zoneId: body.zoneId ?? null,
                title: body.title,
                category: body.category,
                quantity: qtyCheck.quantity.toFixed(3),
                unit: qtyCheck.unit,
                estimatedMeals: qtyCheck.estimatedMeals,
                storageCondition: body.storageCondition,
                preparedAt,
                expiresAt,
                pickupStartAt,
                pickupEndAt,
                allergensJson: body.allergens,
                allergensNoneConfirmed: body.allergensNoneConfirmed,
                latitude: body.latitude,
                longitude: body.longitude,
                coarseAreaLabel: body.coarseAreaLabel ?? null,
                exactAddress: body.exactAddress,
                pickupInstructions: body.pickupInstructions ?? null,
                notes: body.notes ?? null,
                status: 'draft',
                version: 1,
              })
              .returning();

            await tx.insert(foodSafetyDeclarations).values({
              listingId: listing!.id,
              preparedAt,
              expiresAt,
              storageCondition: body.storageCondition,
              allergensJson: body.allergens,
              allergensNoneConfirmed: body.allergensNoneConfirmed,
              allergenOtherText: body.allergenOtherText ?? null,
              handlingNotes: body.handlingNotes ?? null,
              declarationTextVersion: DECLARATION_TEXT_VERSION,
              declarationAccepted: body.declarationAccepted,
              acceptedAt: body.declarationAccepted ? now : null,
              acceptedBy: body.declarationAccepted ? auth.userId : null,
            });

            await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.created:${listing!.id}`,
                  listingId: listing!.id,
                  organisationId: auth.activeOrganisationId,
                  eventType: 'listing.created',
                  previousStatus: null,
                  nextStatus: 'draft',
                  quantity: listing!.quantity,
                  unit: listing!.unit,
                  estimatedMeals: listing!.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
            });

            return listing!;
          });

          const dto = projectListing(created, donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }) as z.infer<typeof listingDtoSchema>;

          return { status: 201, body: dto };
        },
      });
    },
  );

  typedApp.get(
    '/listings',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['listings'],
        querystring: listingQuerySchema,
        response: {
          200: createPaginatedResponseSchema(listingResponseUnion),
          400: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const q = request.query;
      const now = new Date();
      const isMine = q.mine === true;
      const isClaimedByMe = q.claimedByMe === true;
      const isPlatformAdmin = auth.activeRole === 'platform_admin';

      if (!isMine && !isClaimedByMe && !isPlatformAdmin && q.status && q.status !== 'published') {
        return reply.status(200).send({ data: [], nextCursor: null, hasMore: false });
      }

      const conditions: SQL[] = [isNull(foodListings.deletedAt)];

      if (isMine) {
        conditions.push(eq(foodListings.organisationId, auth.activeOrganisationId));
        if (q.status) {
          conditions.push(eq(foodListings.status, q.status));
        }
      } else if (isClaimedByMe) {
        conditions.push(
          exists(
            db
              .select({ id: reservations.id })
              .from(reservations)
              .where(
                and(
                  eq(reservations.listingId, foodListings.id),
                  eq(reservations.recipientOrganisationId, auth.activeOrganisationId),
                  inArray(reservations.status, ['active', 'fulfilled']),
                ),
              ),
          ),
        );
        if (q.status) {
          conditions.push(eq(foodListings.status, q.status));
        } else {
          conditions.push(
            inArray(foodListings.status, [
              'reserved',
              'pickup_assigned',
              'collected',
              'delivered',
              'closed',
              'pickup_failed',
              'delivery_failed',
            ]),
          );
        }
      } else if (isPlatformAdmin) {
        if (q.status) {
          conditions.push(eq(foodListings.status, q.status));
        }
      } else {
        conditions.push(eq(foodListings.status, 'published'));
        conditions.push(sql`${foodListings.expiresAt} > ${now}`);
        conditions.push(sql`${foodListings.pickupEndAt} > ${now}`);
      }

      if (q.category) {
        conditions.push(eq(foodListings.category, q.category));
      }
      if (q.storage_condition) {
        conditions.push(eq(foodListings.storageCondition, q.storage_condition));
      }
      if (q.expires_before) {
        conditions.push(lte(foodListings.expiresAt, new Date(q.expires_before)));
      }
      if (q.exclude_allergens) {
        const excluded = q.exclude_allergens
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is Allergen =>
            (ALLERGEN_ENUM as readonly string[]).includes(s),
          );
        if (excluded.length > 0) {
          const pgArray = sql.join(
            excluded.map((a) => sql`${a}`),
            sql`, `,
          );
          conditions.push(
            sql`NOT (${foodListings.allergensJson} ?| ARRAY[${pgArray}]::text[])`,
          );
        }
      }

      const hasGeo = q.near_lat !== undefined && q.near_lng !== undefined;
      const radiusKm = q.radius_km ?? 10;
      if (hasGeo) {
        const bbox = boundingBox(q.near_lat!, q.near_lng!, radiusKm);
        conditions.push(gte(foodListings.latitude, bbox.minLat));
        conditions.push(lte(foodListings.latitude, bbox.maxLat));
        conditions.push(gte(foodListings.longitude, bbox.minLng));
        conditions.push(lte(foodListings.longitude, bbox.maxLng));
      }

      if (q.cursor) {
        const cur = decodeCursor(q.cursor);
        const curDate = new Date(cur.sortAt);
        if (isMine || isClaimedByMe) {
          conditions.push(
            or(
              sql`${foodListings.createdAt} < ${curDate}`,
              and(
                sql`${foodListings.createdAt} = ${curDate}`,
                sql`${foodListings.id} < ${cur.id}`,
              ),
            )!,
          );
        } else {
          conditions.push(
            or(
              sql`${foodListings.expiresAt} > ${curDate}`,
              and(
                sql`${foodListings.expiresAt} = ${curDate}`,
                sql`${foodListings.id} > ${cur.id}`,
              ),
            )!,
          );
        }
      }

      const fetchLimit = hasGeo ? Math.min((q.limit + 1) * 3, 250) : q.limit + 1;
      const rows = await db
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
        .where(and(...conditions))
        .orderBy(
          ...(isMine || isClaimedByMe
            ? [desc(foodListings.createdAt), desc(foodListings.id)]
            : [asc(foodListings.expiresAt), asc(foodListings.id)]),
        )
        .limit(fetchLimit);

      const geoFiltered = hasGeo
        ? rows.filter(
            (r) =>
              haversineKm(q.near_lat!, q.near_lng!, r.listing.latitude, r.listing.longitude) <=
              radiusKm,
          )
        : rows;

      const hasMore = geoFiltered.length > q.limit;
      const pageRows = geoFiltered.slice(0, q.limit);

      const listingIds = pageRows.map((r) => r.listing.id);
      const activeResMap = new Map<string, string>();
      const openTaskMap = new Map<string, string>();

      if (listingIds.length > 0) {
        const [resRows, taskRows] = await Promise.all([
          db
            .select({
              listingId: reservations.listingId,
              recipientOrgId: reservations.recipientOrganisationId,
            })
            .from(reservations)
            .where(
              and(
                inArray(reservations.listingId, listingIds),
                eq(reservations.status, 'active'),
              ),
            ),
          db
            .select({
              listingId: pickupTasks.listingId,
              volunteerId: pickupTasks.volunteerId,
            })
            .from(pickupTasks)
            .where(
              and(
                inArray(pickupTasks.listingId, listingIds),
                inArray(pickupTasks.status, ['assigned', 'accepted', 'arrived', 'collected']),
              ),
            ),
        ]);
        for (const r of resRows) activeResMap.set(r.listingId, r.recipientOrgId);
        for (const t of taskRows) openTaskMap.set(t.listingId, t.volunteerId);
      }

      const data = pageRows.map(({ listing, donorOrg }) =>
        projectListing(listing, donorOrg, {
          userId: auth.userId,
          activeOrganisationId: auth.activeOrganisationId,
          activeRole: auth.activeRole,
          activeReservationOrgId: activeResMap.get(listing.id) ?? null,
          assignedVolunteerId: openTaskMap.get(listing.id) ?? null,
        }),
      );

      const lastRow = pageRows.at(-1);
      const nextCursor =
        hasMore && lastRow
          ? encodeCursor({
              sortAt:
                isMine || isClaimedByMe
                  ? lastRow.listing.createdAt.toISOString()
                  : lastRow.listing.expiresAt.toISOString(),
              id: lastRow.listing.id,
            })
          : null;

      return reply.status(200).send({ data, nextCursor, hasMore });
    },
  );

  typedApp.get(
    '/listings/:listingId',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        response: {
          200: listingResponseUnion,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;

      const [row] = await db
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
        .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
        .limit(1);

      if (!row) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const [activeRes] = await db
        .select({
          recipientOrgId: reservations.recipientOrganisationId,
          status: reservations.status,
        })
        .from(reservations)
        .where(
          and(
            eq(reservations.listingId, listingId),
            inArray(reservations.status, ['active', 'fulfilled']),
          ),
        )
        .orderBy(desc(reservations.reservedAt))
        .limit(1);

      const [openTask] = await db
        .select({ volunteerId: pickupTasks.volunteerId })
        .from(pickupTasks)
        .where(
          and(
            eq(pickupTasks.listingId, listingId),
            inArray(pickupTasks.status, ['assigned', 'accepted', 'arrived', 'collected']),
          ),
        )
        .limit(1);

      const isDonorOwner = row.listing.organisationId === auth.activeOrganisationId;
      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const isReservingOrg = activeRes?.recipientOrgId === auth.activeOrganisationId;
      const isAssignedVol = openTask?.volunteerId === auth.userId;
      const isPublishedBrowse = row.listing.status === 'published';

      if (
        !isDonorOwner &&
        !isPlatformAdmin &&
        !isReservingOrg &&
        !isAssignedVol &&
        !isPublishedBrowse
      ) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const dto = projectListing(row.listing, row.donorOrg, {
        userId: auth.userId,
        activeOrganisationId: auth.activeOrganisationId,
        activeRole: auth.activeRole,
        activeReservationOrgId:
          activeRes?.status === 'active' ? activeRes.recipientOrgId : null,
        assignedVolunteerId: openTask?.volunteerId ?? null,
      });

      return reply.status(200).send(dto);
    },
  );

  typedApp.patch(
    '/listings/:listingId',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: updateListingSchema,
        response: {
          200: listingDtoSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const body = request.body;

      const updatedResult = await db.transaction(async (tx) => {
        const [listing] = await tx
          .select()
          .from(foodListings)
          .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
          .for('update')
          .limit(1);

        if (
          !listing ||
          (auth.activeRole !== 'platform_admin' &&
            listing.organisationId !== auth.activeOrganisationId)
        ) {
          throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
        }

        if (listing.status !== 'draft' && listing.status !== 'published') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Cannot edit listing in status "${listing.status}".`,
          );
        }

        if (listing.version !== body.expectedVersion) {
          throw new AppError(
            409,
            ERROR_CODES.VERSION_CONFLICT,
            'Listing was modified by another request.',
            { expectedVersion: body.expectedVersion, currentVersion: listing.version },
          );
        }

        const [decl] = await tx
          .select()
          .from(foodSafetyDeclarations)
          .where(eq(foodSafetyDeclarations.listingId, listingId))
          .limit(1);

        const nextQuantity = body.quantity ?? Number(listing.quantity);
        const nextUnit = body.unit ?? listing.unit;
        const nextEstimatedMeals =
          body.estimatedMeals !== undefined ? body.estimatedMeals : listing.estimatedMeals;

        const qtyCheck = validateQuantityAndMeals({
          quantity: nextQuantity,
          unit: nextUnit,
          estimatedMeals: nextEstimatedMeals,
        });
        if (!qtyCheck.ok) {
          throw new AppError(422, qtyCheck.code, qtyCheck.message, { field: qtyCheck.field });
        }

        const nextPreparedAt = body.preparedAt ? new Date(body.preparedAt) : listing.preparedAt;
        const nextExpiresAt = body.expiresAt ? new Date(body.expiresAt) : listing.expiresAt;
        const nextPickupStart = body.pickupStartAt
          ? new Date(body.pickupStartAt)
          : listing.pickupStartAt;
        const nextPickupEnd = body.pickupEndAt ? new Date(body.pickupEndAt) : listing.pickupEndAt;
        const nextStorage = body.storageCondition ?? listing.storageCondition;
        const nextAllergens = body.allergens ?? listing.allergensJson;
        const nextNoneConfirmed = body.allergensNoneConfirmed ?? listing.allergensNoneConfirmed;
        const nextOtherText =
          body.allergenOtherText !== undefined
            ? body.allergenOtherText
            : (decl?.allergenOtherText ?? null);
        const nextHandlingNotes =
          body.handlingNotes !== undefined ? body.handlingNotes : (decl?.handlingNotes ?? null);
        const nextDeclAccepted =
          listing.status === 'published'
            ? body.declarationAccepted === true
            : (body.declarationAccepted ?? decl?.declarationAccepted ?? false);

        const now = new Date();
        if (listing.status === 'published') {
          const safetyCheck = validateSafetyDeclaration(
            {
              preparedAt: nextPreparedAt,
              expiresAt: nextExpiresAt,
              pickupStartAt: nextPickupStart,
              pickupEndAt: nextPickupEnd,
              storageCondition: nextStorage,
              allergens: nextAllergens,
              allergensNoneConfirmed: nextNoneConfirmed,
              allergenOtherText: nextOtherText,
              handlingNotes: nextHandlingNotes,
              declarationAccepted: nextDeclAccepted,
            },
            { now, minPublishBufferMin: env.MIN_PUBLISH_BUFFER_MIN },
          );
          if (!safetyCheck.ok) {
            throw new AppError(422, safetyCheck.code, safetyCheck.message, {
              field: safetyCheck.field,
            });
          }
        } else {
          if (nextPreparedAt.getTime() > now.getTime()) {
            throw new AppError(
              422,
              ERROR_CODES.INVALID_PREPARED_TIME,
              'preparedAt cannot be in the future.',
            );
          }
          if (
            nextExpiresAt.getTime() <= nextPreparedAt.getTime() ||
            nextPickupStart.getTime() >= nextPickupEnd.getTime() ||
            nextPickupEnd.getTime() > nextExpiresAt.getTime()
          ) {
            throw new AppError(
              422,
              ERROR_CODES.INVALID_EXPIRY_TIME,
              'Invalid expiry or pickup window timestamps.',
            );
          }
        }

        const [updated] = await tx
          .update(foodListings)
          .set({
            zoneId: body.zoneId !== undefined ? body.zoneId : listing.zoneId,
            title: body.title ?? listing.title,
            category: body.category ?? listing.category,
            quantity: qtyCheck.quantity.toFixed(3),
            unit: qtyCheck.unit,
            estimatedMeals: qtyCheck.estimatedMeals,
            storageCondition: nextStorage,
            preparedAt: nextPreparedAt,
            expiresAt: nextExpiresAt,
            pickupStartAt: nextPickupStart,
            pickupEndAt: nextPickupEnd,
            allergensJson: nextAllergens,
            allergensNoneConfirmed: nextNoneConfirmed,
            latitude: body.latitude ?? listing.latitude,
            longitude: body.longitude ?? listing.longitude,
            coarseAreaLabel:
              body.coarseAreaLabel !== undefined
                ? body.coarseAreaLabel
                : listing.coarseAreaLabel,
            exactAddress: body.exactAddress ?? listing.exactAddress,
            pickupInstructions:
              body.pickupInstructions !== undefined
                ? body.pickupInstructions
                : listing.pickupInstructions,
            notes: body.notes !== undefined ? body.notes : listing.notes,
            version: listing.version + 1,
            updatedAt: now,
          })
          .where(eq(foodListings.id, listingId))
          .returning();

        await tx
          .update(foodSafetyDeclarations)
          .set({
            preparedAt: nextPreparedAt,
            expiresAt: nextExpiresAt,
            storageCondition: nextStorage,
            allergensJson: nextAllergens,
            allergensNoneConfirmed: nextNoneConfirmed,
            allergenOtherText: nextOtherText,
            handlingNotes: nextHandlingNotes,
            declarationAccepted: nextDeclAccepted,
            acceptedAt: nextDeclAccepted ? now : null,
            acceptedBy: nextDeclAccepted ? auth.userId : null,
            updatedAt: now,
          })
          .where(eq(foodSafetyDeclarations.listingId, listingId));

        const sseRows = await recordDomainEvents(tx, {
          impact: [
            {
              eventKey: `listing.updated:${listingId}:v${updated!.version}`,
              listingId,
              organisationId: listing.organisationId,
              eventType: 'listing.updated',
              previousStatus: listing.status,
              nextStatus: listing.status,
              quantity: updated!.quantity,
              unit: updated!.unit,
              estimatedMeals: updated!.estimatedMeals,
              actorId: auth.userId,
            },
          ],
          outbox:
            listing.status === 'published'
              ? [
                  {
                    aggregateType: 'food_listing',
                    aggregateId: listingId,
                    eventType: OUTBOX_EVENT_TYPES.LISTING_UPDATED,
                    payloadJson: { listingId, version: updated!.version },
                  },
                ]
              : [],
          sse: [
            {
              eventType: 'listing.updated',
              channelOrgId: listing.organisationId,
              payloadJson: {
                listingId,
                status: updated!.status,
                version: updated!.version,
              },
            },
          ],
        });

        const [donorOrg] = await tx
          .select()
          .from(organisations)
          .where(eq(organisations.id, listing.organisationId))
          .limit(1);

        return { updated: updated!, donorOrg: donorOrg!, sseRows };
      });

      if (updatedResult.updated.status === 'published') {
        await computeAndStoreMatchesForListing({
          db,
          listingId,
          minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
        });
      }
      await publishSseEvents(updatedResult.sseRows, redis);

      const dto = projectListing(updatedResult.updated, updatedResult.donorOrg, {
        userId: auth.userId,
        activeOrganisationId: auth.activeOrganisationId,
        activeRole: auth.activeRole,
      }) as z.infer<typeof listingDtoSchema>;

      return reply.status(200).send(dto);
    },
  );

  typedApp.delete(
    '/listings/:listingId',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        response: {
          200: z.object({ deleted: z.boolean(), id: uuidSchema }),
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;

      await db.transaction(async (tx) => {
        const [listing] = await tx
          .select()
          .from(foodListings)
          .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
          .for('update')
          .limit(1);

        if (
          !listing ||
          (auth.activeRole !== 'platform_admin' &&
            listing.organisationId !== auth.activeOrganisationId)
        ) {
          throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
        }

        if (listing.status !== 'draft') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            'Only draft listings can be deleted.',
          );
        }

        await tx
          .update(foodListings)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(foodListings.id, listingId));
      });

      return reply.status(200).send({ deleted: true, id: listingId });
    },
  );

  typedApp.post(
    '/listings/:listingId/publish',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: publishListingSchema,
        response: {
          200: listingDtoSchema,
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const body = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings/:listingId/publish',
        required: true,
        handler: async () => {
          const result = await db.transaction(async (tx) => {
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (
              !listing ||
              (auth.activeRole !== 'platform_admin' &&
                listing.organisationId !== auth.activeOrganisationId)
            ) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (
              body.expectedVersion !== undefined &&
              listing.version !== body.expectedVersion
            ) {
              throw new AppError(
                409,
                ERROR_CODES.VERSION_CONFLICT,
                'Listing version conflict.',
              );
            }

            if (listing.status !== 'draft') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot publish listing from status "${listing.status}".`,
              );
            }

            const [decl] = await tx
              .select()
              .from(foodSafetyDeclarations)
              .where(eq(foodSafetyDeclarations.listingId, listingId))
              .limit(1);

            if (!decl) {
              throw new AppError(
                422,
                ERROR_CODES.SAFETY_DECLARATION_INCOMPLETE,
                'Food safety declaration is missing.',
              );
            }

            const now = new Date();
            const safetyCheck = validateSafetyDeclaration(
              {
                preparedAt: listing.preparedAt,
                expiresAt: listing.expiresAt,
                pickupStartAt: listing.pickupStartAt,
                pickupEndAt: listing.pickupEndAt,
                storageCondition: listing.storageCondition,
                allergens: listing.allergensJson,
                allergensNoneConfirmed: listing.allergensNoneConfirmed,
                allergenOtherText: decl.allergenOtherText,
                handlingNotes: decl.handlingNotes,
                declarationAccepted: body.declarationAccepted,
              },
              { now, minPublishBufferMin: env.MIN_PUBLISH_BUFFER_MIN },
            );

            if (!safetyCheck.ok) {
              throw new AppError(422, safetyCheck.code, safetyCheck.message, {
                field: safetyCheck.field,
              });
            }

            await tx
              .update(foodSafetyDeclarations)
              .set({
                declarationAccepted: true,
                acceptedAt: now,
                acceptedBy: auth.userId,
                updatedAt: now,
              })
              .where(eq(foodSafetyDeclarations.id, decl.id));

            const [published] = await tx
              .update(foodListings)
              .set({
                status: 'published',
                publishedAt: now,
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.published:${listingId}`,
                  listingId,
                  organisationId: listing.organisationId,
                  eventType: 'listing.published',
                  previousStatus: 'draft',
                  nextStatus: 'published',
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'food_listing',
                  aggregateId: listingId,
                  eventType: OUTBOX_EVENT_TYPES.LISTING_PUBLISHED,
                  payloadJson: { listingId, organisationId: listing.organisationId },
                },
              ],
              sse: [
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'published',
                    version: published!.version,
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

            return { published: published!, donorOrg: donorOrg!, sseRows };
          });

          await computeAndStoreMatchesForListing({
            db,
            listingId,
            minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
          });
          await publishSseEvents(result.sseRows, redis);

          const dto = projectListing(result.published, result.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }) as z.infer<typeof listingDtoSchema>;

          return { status: 200, body: dto };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/close',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        response: {
          200: listingDtoSchema,
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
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
        routePath: '/api/v1/listings/:listingId/close',
        required: true,
        handler: async () => {
          const result = await db.transaction(async (tx) => {
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (
              !listing ||
              (auth.activeRole !== 'platform_admin' &&
                listing.organisationId !== auth.activeOrganisationId)
            ) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (listing.status !== 'delivered') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Only delivered listings can be closed (current: "${listing.status}").`,
              );
            }

            const now = new Date();
            const [closed] = await tx
              .update(foodListings)
              .set({
                status: 'closed',
                closedAt: now,
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.closed:${listingId}`,
                  listingId,
                  organisationId: listing.organisationId,
                  eventType: 'listing.closed',
                  previousStatus: 'delivered',
                  nextStatus: 'closed',
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'food_listing',
                  aggregateId: listingId,
                  eventType: OUTBOX_EVENT_TYPES.LISTING_CLOSED,
                  payloadJson: { listingId, organisationId: listing.organisationId },
                },
              ],
              sse: [
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: { listingId, status: 'closed', version: closed!.version },
                },
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return { closed: closed!, donorOrg: donorOrg!, sseRows };
          });

          await publishSseEvents(result.sseRows, redis);
          const dto = projectListing(result.closed, result.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }) as z.infer<typeof listingDtoSchema>;
          return { status: 200, body: dto };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/report-pickup-failed',
    {
      preHandler: [
        authenticate,
        requireRole(
          'donor',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: failPickupTaskSchema,
        response: {
          200: listingResponseUnion,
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
        routePath: '/api/v1/listings/:listingId/report-pickup-failed',
        required: true,
        handler: async () => {
          const result = await db.transaction(async (tx) => {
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
              .limit(1);

            const authorized =
              auth.activeRole === 'platform_admin' ||
              listing.organisationId === auth.activeOrganisationId ||
              activeRes?.recipientOrganisationId === auth.activeOrganisationId;

            if (!authorized) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (listing.status !== 'pickup_assigned') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Cannot report pickup failed in status "${listing.status}".`,
              );
            }

            const now = new Date();
            const [updatedListing] = await tx
              .update(foodListings)
              .set({
                status: 'pickup_failed',
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const [failedTask] = await tx
              .update(pickupTasks)
              .set({
                status: 'failed',
                failedAt: now,
                failureReason: reason,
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

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.pickup_failed:${listingId}:v${updatedListing!.version}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: activeRes?.recipientOrganisationId ?? null,
                  eventType: 'listing.pickup_failed',
                  previousStatus: 'pickup_assigned',
                  nextStatus: 'pickup_failed',
                  reason,
                  actorId: auth.userId,
                },
              ],
              outbox: [
                {
                  aggregateType: 'food_listing',
                  aggregateId: listingId,
                  eventType: OUTBOX_EVENT_TYPES.LISTING_PICKUP_FAILED,
                  payloadJson: {
                    listingId,
                    organisationId: listing.organisationId,
                    recipientOrganisationId: activeRes?.recipientOrganisationId ?? null,
                    reason,
                  },
                },
              ],
              sse: [
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'pickup_failed',
                    version: updatedListing!.version,
                  },
                },
                ...(failedTask
                  ? [
                      {
                        eventType: 'task.status_changed',
                        channelOrgId: failedTask.recipientOrganisationId,
                        channelUserId: failedTask.volunteerId,
                        payloadJson: {
                          taskId: failedTask.id,
                          listingId,
                          status: 'failed',
                        },
                      },
                    ]
                  : []),
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return {
              updatedListing: updatedListing!,
              donorOrg: donorOrg!,
              activeResOrgId: activeRes?.recipientOrganisationId ?? null,
              sseRows,
            };
          });

          await publishSseEvents(result.sseRows, redis);
          const dto = projectListing(result.updatedListing, result.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
            activeReservationOrgId: result.activeResOrgId,
          });
          return { status: 200, body: dto };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/photo-upload-url',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: photoUploadUrlBodySchema,
        response: {
          200: z.object({
            objectKey: z.string(),
            uploadUrl: z.string(),
            method: z.literal('PUT'),
            expiresInSeconds: z.number().int(),
          }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const { mimeType, byteSize } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        required: true,
        handler: async () => {
          const [listing] = await db
            .select()
            .from(foodListings)
            .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
            .limit(1);

          if (
            !listing ||
            (auth.activeRole !== 'platform_admin' &&
              listing.organisationId !== auth.activeOrganisationId)
          ) {
            throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
          }

          const ext =
            mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
          const objectKey = `listings/${listingId}/${crypto.randomUUID()}.${ext}`;
          const uploadUrl = presignS3Url({
            env,
            method: 'PUT',
            objectKey,
            contentType: mimeType,
            contentLength: byteSize,
            expiresInSeconds: 300,
          });

          return {
            status: 200,
            body: {
              objectKey,
              uploadUrl,
              method: 'PUT' as const,
              expiresInSeconds: 300,
            },
          };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/photo-confirm',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: z
          .object({
            objectKey: z.string().min(1).max(512),
            mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
          })
          .strict(),
        response: {
          200: z.object({
            objectKey: z.string(),
            mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
            byteSize: z.number().int(),
            checksumSha256: z.string(),
          }),
          404: errorEnvelopeSchema,
          413: errorEnvelopeSchema,
          415: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
          503: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const { objectKey, mimeType } = request.body;

      return withIdempotency({
        db,
        request,
        reply,
        required: false,
        handler: async () => {
          const [listing] = await db
            .select()
            .from(foodListings)
            .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
            .limit(1);

          if (
            !listing ||
            (auth.activeRole !== 'platform_admin' &&
              listing.organisationId !== auth.activeOrganisationId)
          ) {
            throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
          }

          const expectedPrefix = `listings/${listingId}/`;
          if (!objectKey.startsWith(expectedPrefix) || objectKey.includes('..')) {
            throw new AppError(
              422,
              ERROR_CODES.VALIDATION_ERROR,
              'Invalid listing photo objectKey.',
              { field: 'objectKey' },
            );
          }

          const head = await s3HeadObject({ env, objectKey });
          if (!head.exists) {
            throw new AppError(
              422,
              ERROR_CODES.VALIDATION_ERROR,
              'Listing photo object has not been uploaded to storage yet.',
            );
          }

          if (head.contentLength !== null && head.contentLength > env.UPLOAD_MAX_BYTES) {
            await s3DeleteObject({ env, objectKey }).catch(() => undefined);
            throw new AppError(
              413,
              ERROR_CODES.PAYLOAD_TOO_LARGE,
              `Uploaded file exceeds maximum size of ${env.UPLOAD_MAX_BYTES} bytes.`,
            );
          }

          const headMime = head.contentType?.split(';')[0]?.trim().toLowerCase() ?? null;
          if (mimeType && headMime && headMime !== mimeType) {
            await s3DeleteObject({ env, objectKey }).catch(() => undefined);
            throw new AppError(
              415,
              ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
              `Uploaded object Content-Type (${headMime}) does not match declared type (${mimeType}).`,
            );
          }

          let verified: ReturnType<typeof verifyUploadBuffer>;
          try {
            const buf = await s3GetObject({
              env,
              objectKey,
              maxBytes: env.UPLOAD_MAX_BYTES,
            });
            verified = verifyUploadBuffer(buf, {
              declaredMime: mimeType,
              maxBytes: env.UPLOAD_MAX_BYTES,
            });
            if (verified.mimeType === 'application/pdf') {
              throw new AppError(
                415,
                ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
                'Listing photo must be JPEG, PNG, or WebP.',
              );
            }
          } catch (err) {
            await s3DeleteObject({ env, objectKey }).catch(() => undefined);
            throw err;
          }

          await db
            .update(foodListings)
            .set({ photoObjectKey: objectKey, updatedAt: new Date() })
            .where(eq(foodListings.id, listingId));

          return {
            status: 200,
            body: {
              objectKey,
              mimeType: verified.mimeType as 'image/jpeg' | 'image/png' | 'image/webp',
              byteSize: verified.byteSize,
              checksumSha256: verified.checksumSha256,
            },
          };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/photo-upload',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        response: {
          200: z.object({
            objectKey: z.string(),
            mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
            byteSize: z.number().int(),
            checksumSha256: z.string(),
          }),
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          413: errorEnvelopeSchema,
          415: errorEnvelopeSchema,
          422: errorEnvelopeSchema,
          503: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const [listing] = await db
        .select()
        .from(foodListings)
        .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
        .limit(1);

      if (
        !listing ||
        (auth.activeRole !== 'platform_admin' &&
          listing.organisationId !== auth.activeOrganisationId)
      ) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      if (!request.isMultipart()) {
        throw new AppError(400, ERROR_CODES.BAD_REQUEST, 'Expected multipart/form-data upload.');
      }
      const part = await request.file();
      if (!part) {
        throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, 'Missing uploaded file field.');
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

      const buf = Buffer.concat(chunks);
      const verified = verifyUploadBuffer(buf, {
        declaredMime: part.mimetype,
        maxBytes: env.UPLOAD_MAX_BYTES,
      });
      if (verified.mimeType === 'application/pdf') {
        throw new AppError(
          415,
          ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
          'Listing photo must be JPEG, PNG, or WebP.',
        );
      }

      const ext =
        verified.mimeType === 'image/png'
          ? 'png'
          : verified.mimeType === 'image/webp'
            ? 'webp'
            : 'jpg';
      const objectKey = `listings/${listingId}/${crypto.randomUUID()}.${ext}`;

      await s3PutObject({
        env,
        objectKey,
        body: buf,
        contentType: verified.mimeType,
      });

      await db
        .update(foodListings)
        .set({ photoObjectKey: objectKey, updatedAt: new Date() })
        .where(eq(foodListings.id, listingId));

      return reply.status(200).send({
        objectKey,
        mimeType: verified.mimeType as 'image/jpeg' | 'image/png' | 'image/webp',
        byteSize: verified.byteSize,
        checksumSha256: verified.checksumSha256,
      });
    },
  );

  typedApp.get(
    '/listings/:listingId/photo-download-url',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        response: {
          200: z.object({
            objectKey: z.string(),
            downloadUrl: z.string(),
            expiresInSeconds: z.number().int(),
          }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const [listing] = await db
        .select()
        .from(foodListings)
        .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
        .limit(1);

      if (!listing || !listing.photoObjectKey) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Listing photo not found.');
      }

      const [activeRes] = await db
        .select({ recipientOrgId: reservations.recipientOrganisationId })
        .from(reservations)
        .where(
          and(
            eq(reservations.listingId, listingId),
            inArray(reservations.status, ['active', 'fulfilled']),
          ),
        )
        .limit(1);

      const authorized =
        auth.activeRole === 'platform_admin' ||
        listing.organisationId === auth.activeOrganisationId ||
        activeRes?.recipientOrgId === auth.activeOrganisationId ||
        listing.status === 'published';

      if (!authorized) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const downloadUrl = presignS3Url({
        env,
        method: 'GET',
        objectKey: listing.photoObjectKey,
        expiresInSeconds: 300,
      });

      return reply.status(200).send({
        objectKey: listing.photoObjectKey,
        downloadUrl,
        expiresInSeconds: 300,
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/withdraw',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: z
          .object({
            reason: z.string().trim().min(2).max(500).optional(),
          })
          .strict()
          .nullable()
          .optional(),
        response: {
          200: listingDtoSchema,
          400: errorEnvelopeSchema,
          404: errorEnvelopeSchema,
          409: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const reason = request.body?.reason ?? 'Withdrawn by donor';

      return withIdempotency({
        db,
        request,
        reply,
        routePath: '/api/v1/listings/:listingId/withdraw',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (
              !listing ||
              (auth.activeRole !== 'platform_admin' &&
                listing.organisationId !== auth.activeOrganisationId)
            ) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (listing.status === 'reserved' || listing.status === 'pickup_assigned') {
              throw new AppError(
                409,
                ERROR_CODES.LISTING_ALREADY_RESERVED,
                'Listing was already reserved by a recipient organisation.',
              );
            }

            if (listing.status !== 'published') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Only published listings can be withdrawn (current: "${listing.status}").`,
              );
            }

            const [activeRes] = await tx
              .select({ id: reservations.id })
              .from(reservations)
              .where(and(eq(reservations.listingId, listingId), eq(reservations.status, 'active')))
              .limit(1);

            if (activeRes) {
              throw new AppError(
                409,
                ERROR_CODES.LISTING_ALREADY_RESERVED,
                'Listing has an active reservation.',
              );
            }

            const now = new Date();
            const [updated] = await tx
              .update(foodListings)
              .set({
                status: 'expired',
                closedAt: now,
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.withdrawn:${listingId}:v${updated!.version}`,
                  listingId,
                  organisationId: listing.organisationId,
                  eventType: 'listing.withdrawn',
                  previousStatus: 'published',
                  nextStatus: 'expired',
                  reason,
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
              sse: [
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'expired',
                    version: updated!.version,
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

            return { updated: updated!, donorOrg: donorOrg!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          const dto = projectListing(txResult.updated, txResult.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }) as z.infer<typeof listingDtoSchema>;
          return { status: 200, body: dto };
        },
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/dispute',
    {
      preHandler: [authenticate, requireRole('donor', 'org_admin', 'platform_admin')],
      schema: {
        tags: ['listings'],
        params: listingParamsSchema,
        body: failPickupTaskSchema,
        response: {
          200: listingDtoSchema,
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
        routePath: '/api/v1/listings/:listingId/dispute',
        required: true,
        handler: async () => {
          const txResult = await db.transaction(async (tx) => {
            const [listing] = await tx
              .select()
              .from(foodListings)
              .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
              .for('update')
              .limit(1);

            if (
              !listing ||
              (auth.activeRole !== 'platform_admin' &&
                listing.organisationId !== auth.activeOrganisationId)
            ) {
              throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
            }

            if (listing.status !== 'collected' && listing.status !== 'delivered') {
              throw new AppError(
                409,
                ERROR_CODES.INVALID_STATE_TRANSITION,
                `Dispute only permitted in collected or delivered state (current: "${listing.status}").`,
              );
            }

            const now = new Date();
            const [updated] = await tx
              .update(foodListings)
              .set({
                status: 'delivery_failed',
                version: listing.version + 1,
                updatedAt: now,
              })
              .where(eq(foodListings.id, listingId))
              .returning();

            const [openTask] = await tx
              .select()
              .from(pickupTasks)
              .where(eq(pickupTasks.listingId, listingId))
              .orderBy(desc(pickupTasks.assignedAt))
              .limit(1);

            if (openTask && openTask.status === 'collected') {
              await tx
                .update(pickupTasks)
                .set({
                  status: 'failed',
                  failedAt: now,
                  failureReason: reason,
                  version: openTask.version + 1,
                  updatedAt: now,
                })
                .where(eq(pickupTasks.id, openTask.id));
            }

            const sseRows = await recordDomainEvents(tx, {
              impact: [
                {
                  eventKey: `listing.disputed:${listingId}:v${updated!.version}`,
                  listingId,
                  organisationId: listing.organisationId,
                  recipientOrganisationId: openTask?.recipientOrganisationId ?? null,
                  eventType: 'listing.delivery_disputed',
                  previousStatus: listing.status,
                  nextStatus: 'delivery_failed',
                  reason,
                  quantity: listing.quantity,
                  unit: listing.unit,
                  estimatedMeals: listing.estimatedMeals,
                  actorId: auth.userId,
                },
              ],
              sse: [
                {
                  eventType: 'listing.updated',
                  channelOrgId: listing.organisationId,
                  platformBroadcast: true,
                  payloadJson: {
                    listingId,
                    status: 'delivery_failed',
                    version: updated!.version,
                  },
                },
                ...(openTask
                  ? [
                      {
                        eventType: 'task.status_changed',
                        channelOrgId: openTask.recipientOrganisationId,
                        channelUserId: openTask.volunteerId,
                        payloadJson: {
                          taskId: openTask.id,
                          listingId,
                          status: openTask.status === 'collected' ? 'failed' : openTask.status,
                        },
                      },
                    ]
                  : []),
              ],
            });

            const [donorOrg] = await tx
              .select()
              .from(organisations)
              .where(eq(organisations.id, listing.organisationId))
              .limit(1);

            return { updated: updated!, donorOrg: donorOrg!, sseRows };
          });

          await publishSseEvents(txResult.sseRows, redis);
          const dto = projectListing(txResult.updated, txResult.donorOrg, {
            userId: auth.userId,
            activeOrganisationId: auth.activeOrganisationId,
            activeRole: auth.activeRole,
          }) as z.infer<typeof listingDtoSchema>;
          return { status: 200, body: dto };
        },
      });
    },
  );

  typedApp.get(
    '/listings/:listingId/matches',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['listings', 'matching'],
        params: listingParamsSchema,
        response: {
          200: z.object({
            listingId: uuidSchema,
            advisoryOnly: z.literal(true),
            diagnosticReason: z.string().nullable().optional(),
            data: z.array(matchRecommendationDtoSchema),
          }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;

      const [listing] = await db
        .select()
        .from(foodListings)
        .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
        .limit(1);

      if (!listing) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const [activeRes] = await db
        .select({ recipientOrgId: reservations.recipientOrganisationId })
        .from(reservations)
        .where(and(eq(reservations.listingId, listingId), eq(reservations.status, 'active')))
        .limit(1);

      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const isDonorOwner = listing.organisationId === auth.activeOrganisationId;
      const isReservingOrg = activeRes?.recipientOrgId === auth.activeOrganisationId;
      const isRecipientRole =
        auth.activeRole === 'ngo_coordinator' ||
        auth.activeRole === 'community_kitchen' ||
        auth.activeRole === 'org_admin';

      if (listing.status === 'published') {
        if (!isPlatformAdmin && !isDonorOwner && !isRecipientRole) {
          throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
        }
        let matches = await getStoredMatchesForListing(db, listingId, 'organisation');
        if (matches.length === 0) {
          matches = await computeAndStoreMatchesForListing({
            db,
            listingId,
            minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
          });
        }

        const scopedMatches =
          isPlatformAdmin || isDonorOwner
            ? matches
            : matches.filter((m) => m.targetId === auth.activeOrganisationId);

        const diagnosticReason =
          scopedMatches.length === 0
            ? await diagnoseZeroMatchesForListing({
                db,
                listingId,
                targetType: 'organisation',
                viewerOrgId: isPlatformAdmin || isDonorOwner ? undefined : auth.activeOrganisationId,
                minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
              })
            : null;

        return reply.status(200).send({
          listingId,
          advisoryOnly: true,
          diagnosticReason,
          data: scopedMatches,
        });
      }

      if (!isPlatformAdmin && !isDonorOwner && !isReservingOrg) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      if (listing.status === 'reserved' || listing.status === 'pickup_failed') {
        if (!isPlatformAdmin && !isReservingOrg) {
          return reply.status(200).send({
            listingId,
            advisoryOnly: true,
            diagnosticReason: null,
            data: [],
          });
        }
        let matches = await getStoredMatchesForListing(db, listingId, 'volunteer');
        if (matches.length === 0) {
          matches = await computeAndStoreMatchesForListing({
            db,
            listingId,
            minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
            targetOrgIdForVolunteers: activeRes?.recipientOrgId,
          });
        }
        const diagnosticReason =
          matches.length === 0
            ? await diagnoseZeroMatchesForListing({
                db,
                listingId,
                targetType: 'volunteer',
                viewerOrgId: activeRes?.recipientOrgId,
                minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
              })
            : null;

        return reply.status(200).send({
          listingId,
          advisoryOnly: true,
          diagnosticReason,
          data: matches,
        });
      }

      return reply.status(200).send({
        listingId,
        advisoryOnly: true,
        diagnosticReason: null,
        data: [],
      });
    },
  );

  typedApp.post(
    '/listings/:listingId/matches/refresh',
    {
      preHandler: [
        authenticate,
        requireRole(
          'donor',
          'ngo_coordinator',
          'community_kitchen',
          'org_admin',
          'platform_admin',
        ),
      ],
      schema: {
        tags: ['listings', 'matching'],
        params: listingParamsSchema,
        response: {
          202: z.object({
            listingId: uuidSchema,
            advisoryOnly: z.literal(true),
            diagnosticReason: z.string().nullable().optional(),
            data: z.array(matchRecommendationDtoSchema),
          }),
          404: errorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      const { listingId } = request.params;
      const [listing] = await db
        .select()
        .from(foodListings)
        .where(and(eq(foodListings.id, listingId), isNull(foodListings.deletedAt)))
        .limit(1);

      if (!listing) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const [activeRes] = await db
        .select({ recipientOrgId: reservations.recipientOrganisationId })
        .from(reservations)
        .where(and(eq(reservations.listingId, listingId), eq(reservations.status, 'active')))
        .limit(1);

      const isPlatformAdmin = auth.activeRole === 'platform_admin';
      const isDonorOwner = listing.organisationId === auth.activeOrganisationId;
      const isReservingOrg = activeRes?.recipientOrgId === auth.activeOrganisationId;

      if (!isPlatformAdmin && !isDonorOwner && !isReservingOrg) {
        throw new AppError(404, ERROR_CODES.LISTING_NOT_FOUND, 'Listing not found.');
      }

      const matches = await computeAndStoreMatchesForListing({
        db,
        listingId,
        minPickupBufferMin: env.MIN_PICKUP_BUFFER_MIN,
        targetOrgIdForVolunteers: activeRes?.recipientOrgId,
      });

      if (
        (listing.status === 'reserved' || listing.status === 'pickup_failed') &&
        !isPlatformAdmin &&
        !isReservingOrg
      ) {
        return reply.status(202).send({
          listingId,
          advisoryOnly: true,
          diagnosticReason: null,
          data: [],
        });
      }

      return reply.status(202).send({
        listingId,
        advisoryOnly: true,
        diagnosticReason: null,
        data: matches,
      });
    },
  );
}
