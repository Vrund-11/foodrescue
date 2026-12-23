import { OUTBOX_EVENT_TYPES } from '@foodrescue/contracts';
import type { Logger } from 'pino';
import type { Transporter } from 'nodemailer';
import type { PoolLike } from '../types.js';

export interface NotificationJobData {
  outboxEventId?: string;
  eventId?: string;
  eventType: string;
  listingId?: string;
  listingTitle?: string;
  coarseAreaLabel?: string;
  reservationId?: string;
  pickupTaskId?: string;
  organisationId?: string;
  organisationName?: string;
  recipientOrganisationId?: string;
  volunteerId?: string;
  userId?: string;
  userIds?: string[];
  email?: string;
  fullName?: string;
  role?: string;
  membershipId?: string;
  inviteToken?: string;
  pickupWindowEnd?: string;
  expiresAt?: string;
}

export interface NotificationCopy {
  title: string;
  body: string;
  emailSubject: string;
  resourceType: string | null;
  resourceId: string | null;
}

export interface ActiveRecipientMember {
  userId: string;
  email: string;
  organisationId: string;
}

export function buildNotificationCopy(data: NotificationJobData): NotificationCopy {
  const safeTitle = data.listingTitle ? `"${data.listingTitle}"` : 'Food listing';
  const areaHint = data.coarseAreaLabel ? ` (${data.coarseAreaLabel})` : '';

  switch (data.eventType) {
    case OUTBOX_EVENT_TYPES.RESERVATION_CREATED:
    case 'reservation_created':
      return {
        title: 'Listing reserved',
        body: `${safeTitle}${areaHint} has been reserved. Assign a volunteer to coordinate pickup.`,
        emailSubject: `[FoodRescue] Reservation confirmed: ${safeTitle}`,
        resourceType: data.listingId ? 'food_listing' : 'reservation',
        resourceId: data.listingId ?? data.reservationId ?? null,
      };

    case OUTBOX_EVENT_TYPES.RESERVATION_CANCELLED:
    case 'reservation_cancelled':
      return {
        title: 'Reservation cancelled',
        body: `Reservation for ${safeTitle}${areaHint} was cancelled. Check listing status for updates.`,
        emailSubject: `[FoodRescue] Reservation cancelled: ${safeTitle}`,
        resourceType: 'food_listing',
        resourceId: data.listingId ?? data.reservationId ?? null,
      };

    case OUTBOX_EVENT_TYPES.RESERVATION_EXPIRED:
    case 'reservation_expired':
      return {
        title: 'Reservation hold expired',
        body: `Unconfirmed hold for ${safeTitle}${areaHint} expired and was released.`,
        emailSubject: `[FoodRescue] Reservation hold expired: ${safeTitle}`,
        resourceType: 'food_listing',
        resourceId: data.listingId ?? data.reservationId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_ASSIGNED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_REASSIGNED:
    case 'pickup.assigned':
    case 'task.assigned':
    case 'pickup_assigned':
      return {
        title: 'New pickup task assigned',
        body: `You have a new pickup task for ${safeTitle}${areaHint}. Please accept before the deadline.`,
        emailSubject: `[FoodRescue] Pickup task assigned: ${safeTitle}`,
        resourceType: 'pickup_task',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_ACCEPTED:
    case 'pickup.accepted':
    case 'task.accepted':
    case 'pickup_task_accepted':
      return {
        title: 'Pickup task accepted',
        body: `A volunteer accepted pickup for ${safeTitle}${areaHint}.`,
        emailSubject: `[FoodRescue] Pickup accepted: ${safeTitle}`,
        resourceType: 'pickup_task',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_COLLECTED:
    case 'pickup.collected':
    case 'task.collected':
    case 'pickup_task_collected':
      return {
        title: 'Food collected from donor',
        body: `${safeTitle}${areaHint} has been collected and is in transit.`,
        emailSubject: `[FoodRescue] Food collected: ${safeTitle}`,
        resourceType: 'pickup_task',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_TASK_DELIVERED:
    case 'pickup.delivered':
    case 'task.delivered':
    case 'pickup_task_delivered':
      return {
        title: 'Delivery completed',
        body: `${safeTitle}${areaHint} has been delivered to the recipient organisation.`,
        emailSubject: `[FoodRescue] Delivery completed: ${safeTitle}`,
        resourceType: 'pickup_task',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_REMINDER:
    case 'pickup_reminder':
      return {
        title: 'Pickup window reminder',
        body: `Reminder: pickup window for ${safeTitle}${areaHint} is closing soon.`,
        emailSubject: `[FoodRescue] Pickup reminder: ${safeTitle}`,
        resourceType: 'pickup_task',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.PICKUP_MISSED:
    case OUTBOX_EVENT_TYPES.PICKUP_ESCALATED:
    case OUTBOX_EVENT_TYPES.LISTING_PICKUP_FAILED:
    case OUTBOX_EVENT_TYPES.PICKUP_TASK_FAILED:
    case 'pickup.failed':
    case 'task.failed':
    case 'pickup_escalated':
      return {
        title: 'Pickup escalation required',
        body: `Action needed: pickup for ${safeTitle}${areaHint} missed its window or deadline.`,
        emailSubject: `[FoodRescue] Urgent pickup escalation: ${safeTitle}`,
        resourceType: data.pickupTaskId ? 'pickup_task' : 'food_listing',
        resourceId: data.pickupTaskId ?? data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.LISTING_EXPIRING_SOON:
    case 'listing_expiring_soon':
      return {
        title: 'Listing expiring soon',
        body: `${safeTitle}${areaHint} expires soon. Complete handoff or review availability.`,
        emailSubject: `[FoodRescue] Expiring soon: ${safeTitle}`,
        resourceType: 'food_listing',
        resourceId: data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.LISTING_EXPIRED:
    case 'listing_expired_alert':
      return {
        title: 'Listing expired',
        body: `${safeTitle}${areaHint} reached its expiry window and is no longer available.`,
        emailSubject: `[FoodRescue] Listing expired: ${safeTitle}`,
        resourceType: 'food_listing',
        resourceId: data.listingId ?? null,
      };

    case OUTBOX_EVENT_TYPES.ORGANISATION_MEMBER_INVITED:
    case 'organisation_member_invited': {
      const orgLabel = data.organisationName ?? 'your organisation';
      const roleLabel = data.role ?? 'team member';
      const baseOrigin = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
        .split(',')[0]
        ?.trim() || 'http://localhost:5173';
      const inviteUrl =
        data.membershipId && data.inviteToken
          ? `${baseOrigin}/accept-invite?membershipId=${encodeURIComponent(data.membershipId)}&token=${encodeURIComponent(data.inviteToken)}`
          : `${baseOrigin}/accept-invite`;
      return {
        title: `Invitation to join ${orgLabel}`,
        body: `Hello ${data.fullName ?? 'teammate'}, you were invited to join ${orgLabel} as ${roleLabel}. Accept your invitation here: ${inviteUrl}`,
        emailSubject: `[FoodRescue] Invitation to join ${orgLabel}`,
        resourceType: 'membership',
        resourceId: data.membershipId ?? null,
      };
    }

    default:
      return {
        title: 'FoodRescue activity update',
        body: `Update recorded for ${safeTitle}${areaHint}.`,
        emailSubject: `[FoodRescue] Activity update: ${safeTitle}`,
        resourceType: data.listingId ? 'food_listing' : null,
        resourceId: data.listingId ?? null,
      };
  }
}

export function resolveNotificationDedupeKey(
  userId: string,
  eventId: string,
  channel: 'in_app' | 'email',
): string {
  return `${userId}:${eventId}:${channel}`;
}

export async function findActiveRecipients(
  pool: PoolLike,
  data: NotificationJobData,
): Promise<ActiveRecipientMember[]> {
  const targetUserIds = new Set<string>(data.userIds ?? []);
  if (data.volunteerId) {
    targetUserIds.add(data.volunteerId);
  }

  if (targetUserIds.size > 0) {
    const orgFilter = data.recipientOrganisationId ?? data.organisationId ?? null;
    const params: unknown[] = [[...targetUserIds]];
    const orgSql = orgFilter ? ' AND m.organisation_id = $2' : '';
    if (orgFilter) {
      params.push(orgFilter);
    }

    const res = await pool.query<{ user_id: string; email: string; organisation_id: string }>(
      `SELECT DISTINCT ON (u.id)
              u.id AS user_id,
              u.email::text AS email,
              m.organisation_id
       FROM users u
       JOIN memberships m ON m.user_id = u.id
       JOIN organisations o ON o.id = m.organisation_id
       WHERE u.id = ANY($1::uuid[])
         AND u.status = 'active'
         AND u.deleted_at IS NULL
         AND m.status = 'active'
         AND m.deleted_at IS NULL
         AND o.status = 'active'
         AND o.deleted_at IS NULL${orgSql}`,
      params,
    );

    return res.rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      organisationId: r.organisation_id,
    }));
  }

  const orgIds = [data.organisationId, data.recipientOrganisationId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  if (orgIds.length === 0) {
    return [];
  }

  const res = await pool.query<{ user_id: string; email: string; organisation_id: string }>(
    `SELECT DISTINCT ON (u.id, m.organisation_id)
            u.id AS user_id,
            u.email::text AS email,
            m.organisation_id
     FROM memberships m
     JOIN users u ON u.id = m.user_id
     JOIN organisations o ON o.id = m.organisation_id
     WHERE m.organisation_id = ANY($1::uuid[])
       AND m.status = 'active'
       AND m.deleted_at IS NULL
       AND m.role IN ('donor', 'ngo_coordinator', 'community_kitchen', 'org_admin')
       AND u.status = 'active'
       AND u.deleted_at IS NULL
       AND o.status = 'active'
       AND o.deleted_at IS NULL`,
    [orgIds],
  );

  return res.rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    organisationId: r.organisation_id,
  }));
}

export async function runNotificationJob(
  pool: PoolLike,
  transporter: Pick<Transporter, 'sendMail'>,
  data: NotificationJobData,
  options: { smtpFrom?: string; logger?: Logger } = {},
): Promise<{ inAppSent: number; emailSent: number; skippedInactive: boolean }> {
  const eventId =
    data.eventId ??
    data.outboxEventId ??
    `${data.eventType}:${data.pickupTaskId ?? data.reservationId ?? data.listingId ?? data.membershipId ?? 'global'}`;

  const smtpFrom = options.smtpFrom ?? 'noreply@foodrescue.local';

  if (
    (data.eventType === OUTBOX_EVENT_TYPES.ORGANISATION_MEMBER_INVITED ||
      data.eventType === 'organisation_member_invited') &&
    data.email
  ) {
    const copy = buildNotificationCopy(data);
    await transporter.sendMail({
      from: smtpFrom,
      to: data.email,
      subject: copy.emailSubject,
      text: copy.body,
    });
    if (data.userId && data.organisationId) {
      const emailKey = resolveNotificationDedupeKey(data.userId, eventId, 'email');
      await pool.query(
        `INSERT INTO notifications (
           user_id, organisation_id, channel, event_type, dedupe_key,
           title, body, resource_type, resource_id, sent_at
         ) VALUES ($1, $2, 'email', $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          data.userId,
          data.organisationId,
          data.eventType,
          emailKey,
          copy.emailSubject,
          copy.body,
          copy.resourceType,
          copy.resourceId,
        ],
      );
    }
    return { inAppSent: 0, emailSent: 1, skippedInactive: false };
  }

  const recipients = await findActiveRecipients(pool, data);
  if (recipients.length === 0) {
    return { inAppSent: 0, emailSent: 0, skippedInactive: true };
  }

  const copy = buildNotificationCopy(data);
  let inAppSent = 0;
  let emailSent = 0;

  for (const recipient of recipients) {
    const inAppKey = resolveNotificationDedupeKey(recipient.userId, eventId, 'in_app');
    const inAppInsert = await pool.query<{ id: string }>(
      `INSERT INTO notifications (
         user_id, organisation_id, channel, event_type, dedupe_key,
         title, body, resource_type, resource_id
       ) VALUES ($1, $2, 'in_app', $3, $4, $5, $6, $7, $8)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id`,
      [
        recipient.userId,
        recipient.organisationId,
        data.eventType,
        inAppKey,
        copy.title,
        copy.body,
        copy.resourceType,
        copy.resourceId,
      ],
    );
    if ((inAppInsert.rowCount ?? inAppInsert.rows.length) > 0) {
      inAppSent += 1;
    }

    const emailKey = resolveNotificationDedupeKey(recipient.userId, eventId, 'email');
    const existingEmail = await pool.query<{ id: string; sent_at: Date | null }>(
      `SELECT id, sent_at
       FROM notifications
       WHERE dedupe_key = $1`,
      [emailKey],
    );

    if (existingEmail.rows[0]?.sent_at) {
      continue;
    }

    if (existingEmail.rows.length === 0) {
      await pool.query(
        `INSERT INTO notifications (
           user_id, organisation_id, channel, event_type, dedupe_key,
           title, body, resource_type, resource_id
         ) VALUES ($1, $2, 'email', $3, $4, $5, $6, $7, $8)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          recipient.userId,
          recipient.organisationId,
          data.eventType,
          emailKey,
          copy.emailSubject,
          copy.body,
          copy.resourceType,
          copy.resourceId,
        ],
      );
    }

    await transporter.sendMail({
      from: smtpFrom,
      to: recipient.email,
      subject: copy.emailSubject,
      text: copy.body,
    });

    await pool.query(
      `UPDATE notifications
       SET sent_at = now()
       WHERE dedupe_key = $1
         AND sent_at IS NULL`,
      [emailKey],
    );
    emailSent += 1;
  }

  options.logger?.debug(
    { eventType: data.eventType, eventId, inAppSent, emailSent },
    'Notification job processed',
  );

  return { inAppSent, emailSent, skippedInactive: false };
}
