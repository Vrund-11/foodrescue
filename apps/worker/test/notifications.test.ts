import { describe, expect, it, vi } from 'vitest';
import {
  buildNotificationCopy,
  resolveNotificationDedupeKey,
  runNotificationJob,
  type NotificationJobData,
} from '../src/handlers/notifications.js';
import type { PoolLike } from '../src/types.js';

function createFakeNotificationsPool(options: {
  recipients?: Array<{ user_id: string; email: string; organisation_id: string }>;
  existingEmailSentAt?: Date | null;
} = {}) {
  const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];

  const pool: PoolLike = {
    async connect() {
      throw new Error('Not expected in notifications unit test');
    },
    async query(sql: string, values?: readonly unknown[]) {
      queries.push({ sql, values });

      if (sql.includes('FROM users u') || sql.includes('FROM memberships m')) {
        return {
          rows: options.recipients ?? [],
          rowCount: options.recipients?.length ?? 0,
        } as never;
      }

      if (sql.includes('SELECT id, sent_at') && sql.includes('FROM notifications')) {
        if (options.existingEmailSentAt !== undefined) {
          return {
            rows: [{ id: 'notif-email-1', sent_at: options.existingEmailSentAt }],
            rowCount: 1,
          } as never;
        }
        return { rows: [], rowCount: 0 } as never;
      }

      if (sql.includes("channel, event_type, dedupe_key") && sql.includes("'in_app'")) {
        return { rows: [{ id: 'notif-inapp-1' }], rowCount: 1 } as never;
      }

      return { rows: [], rowCount: 1 } as never;
    },
    async end() {},
  };

  return { pool, queries };
}

describe('notifications handler', () => {
  it('skips suspended/inactive members when active membership query returns empty', async () => {
    const { pool, queries } = createFakeNotificationsPool({ recipients: [] });
    const sendMail = vi.fn();

    const res = await runNotificationJob(
      pool,
      { sendMail },
      {
        eventId: 'evt-1',
        eventType: 'pickup.assigned',
        volunteerId: 'user-suspended',
        recipientOrganisationId: 'org-1',
      },
    );

    expect(res).toEqual({ inAppSent: 0, emailSent: 0, skippedInactive: true });
    expect(sendMail).not.toHaveBeenCalled();
    expect(queries.filter((q) => q.sql.includes('INSERT INTO notifications'))).toHaveLength(0);
  });

  it('sends in_app notification and Mailpit email for active tenant members with dedupe keys', async () => {
    const { pool, queries } = createFakeNotificationsPool({
      recipients: [
        {
          user_id: '22222222-2222-4222-8222-222222222202',
          email: 'coord@hopekitchen.example',
          organisation_id: '11111111-1111-4111-8111-111111111102',
        },
      ],
    });
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<msg-1@mailpit>' });

    const res = await runNotificationJob(
      pool,
      { sendMail },
      {
        outboxEventId: 'evt-reserve-1',
        eventType: 'reservation.created',
        listingId: 'listing-1',
        listingTitle: 'Hot Veg Biryani',
        coarseAreaLabel: 'Indiranagar East',
        recipientOrganisationId: '11111111-1111-4111-8111-111111111102',
      },
      { smtpFrom: 'noreply@foodrescue.local' },
    );

    expect(res).toEqual({ inAppSent: 1, emailSent: 1, skippedInactive: false });
    expect(sendMail).toHaveBeenCalledWith({
      from: 'noreply@foodrescue.local',
      to: 'coord@hopekitchen.example',
      subject: '[FoodRescue] Reservation confirmed: "Hot Veg Biryani"',
      text: '"Hot Veg Biryani" (Indiranagar East) has been reserved. Assign a volunteer to coordinate pickup.',
    });

    const dedupeInApp = resolveNotificationDedupeKey(
      '22222222-2222-4222-8222-222222222202',
      'evt-reserve-1',
      'in_app',
    );
    const inAppInsert = queries.find((q) => q.values?.includes(dedupeInApp));
    expect(inAppInsert).toBeDefined();

    const sentUpdate = queries.find((q) => q.sql.includes('SET sent_at = now()'));
    expect(sentUpdate).toBeDefined();
  });

  it('prevents duplicate SMTP email sends when sent_at is already recorded', async () => {
    const { pool } = createFakeNotificationsPool({
      recipients: [
        {
          user_id: '22222222-2222-4222-8222-222222222203',
          email: 'vol@hopekitchen.example',
          organisation_id: '11111111-1111-4111-8111-111111111102',
        },
      ],
      existingEmailSentAt: new Date('2026-12-22T11:55:00Z'),
    });
    const sendMail = vi.fn();

    const res = await runNotificationJob(
      pool,
      { sendMail },
      {
        eventId: 'evt-dup',
        eventType: 'pickup.reminder',
        volunteerId: '22222222-2222-4222-8222-222222222203',
        listingTitle: 'Bakery Assortment',
      },
    );

    expect(res.emailSent).toBe(0);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('builds safe notification copy across reservation, pickup reminder, escalation, and expiry events', () => {
    const cases: Array<[NotificationJobData['eventType'], string]> = [
      ['reservation.created', 'Listing reserved'],
      ['pickup.assigned', 'New pickup task assigned'],
      ['pickup.reminder', 'Pickup window reminder'],
      ['pickup.missed', 'Pickup escalation required'],
      ['listing.expiring_soon', 'Listing expiring soon'],
      ['listing.expired', 'Listing expired'],
    ];

    for (const [eventType, expectedTitle] of cases) {
      const copy = buildNotificationCopy({
        eventType,
        listingId: 'listing-99',
        listingTitle: 'Fresh Produce Box',
        coarseAreaLabel: 'Koramangala',
      });
      expect(copy.title).toBe(expectedTitle);
      expect(copy.body).toContain('Fresh Produce Box');
      expect(copy.emailSubject).toContain('[FoodRescue]');
    }
  });

  it('dispatches invitation email via SMTP for organisation.member_invited', async () => {
    const { pool, queries } = createFakeNotificationsPool();
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<inv-1@mailpit>' });

    const res = await runNotificationJob(
      pool,
      { sendMail },
      {
        outboxEventId: 'evt-inv-1',
        eventType: 'organisation.member_invited',
        organisationId: '11111111-1111-4111-8111-111111111102',
        organisationName: 'HopeKitchen NGO',
        userId: '22222222-2222-4222-8222-222222222299',
        email: 'newstaff@hopekitchen.example',
        fullName: 'New Volunteer',
        role: 'volunteer',
        membershipId: '33333333-3333-4333-8333-333333333399',
        inviteToken: 'tok-abc-12345678901234567890123456',
      },
      { smtpFrom: 'noreply@foodrescue.local' },
    );

    expect(res).toEqual({ inAppSent: 0, emailSent: 1, skippedInactive: false });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mailArg = sendMail.mock.calls[0]![0] as { to: string; subject: string; text: string };
    expect(mailArg.to).toBe('newstaff@hopekitchen.example');
    expect(mailArg.subject).toContain('HopeKitchen NGO');
    expect(mailArg.text).toContain('/accept-invite?membershipId=');
    expect(queries.some((q) => q.sql.includes('INSERT INTO notifications'))).toBe(true);
  });
});
