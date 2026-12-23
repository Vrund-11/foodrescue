import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  REDACTED_VALUE,
  recordDeadLetterJob,
  redactSensitiveData,
  sanitizeErrorText,
} from '../src/dlq.js';
import { createWorkerLogger } from '../src/logger.js';
import type { PoolLike } from '../src/types.js';

describe('DLQ redaction & worker logger', () => {
  it('recursively redacts credentials, tokens, and PII keys in nested objects and arrays', () => {
    const payload = {
      listingId: 'listing-1',
      password: 'plain-password',
      auth: {
        accessToken: 'jwt-123',
        refresh_token: 'rt-456',
        nested: [{ apiKey: 'secret-key', safeField: 'keep-me' }],
      },
      donor: {
        fullName: 'Asha Donor',
        contactPhone: '+91-99999-00000',
        contact_email: 'asha@example.com',
        exactAddress: '123 Secret Lane',
      },
      quantity: 12,
    };

    const redacted = redactSensitiveData(payload) as Record<string, unknown>;
    expect(redacted.listingId).toBe('listing-1');
    expect(redacted.quantity).toBe(12);
    expect(redacted.password).toBe(REDACTED_VALUE);

    const auth = redacted.auth as Record<string, unknown>;
    expect(auth.accessToken).toBe(REDACTED_VALUE);
    expect(auth.refresh_token).toBe(REDACTED_VALUE);
    const nested = auth.nested as Array<Record<string, unknown>>;
    expect(nested[0]?.apiKey).toBe(REDACTED_VALUE);
    expect(nested[0]?.safeField).toBe('keep-me');

    const donor = redacted.donor as Record<string, unknown>;
    expect(donor.fullName).toBe(REDACTED_VALUE);
    expect(donor.contactPhone).toBe(REDACTED_VALUE);
    expect(donor.contact_email).toBe(REDACTED_VALUE);
    expect(donor.exactAddress).toBe(REDACTED_VALUE);
  });

  it('handles circular object references without infinite recursion', () => {
    const obj: Record<string, unknown> = { secret: 'abc', count: 1 };
    obj.self = obj;
    const redacted = redactSensitiveData(obj) as Record<string, unknown>;
    expect(redacted.secret).toBe(REDACTED_VALUE);
    expect(redacted.self).toBe('[Circular]');
  });

  it('scrubs connection-string passwords (including empty username), bearer tokens, and presigned URL secrets', () => {
    const msg = sanitizeErrorText(
      'Connection failed to postgresql://foodrescue:superpass@127.0.0.1:5432/db and redis://:redispass@127.0.0.1:6379 with Bearer abc.def.ghi and https://minio:9000/b/k?X-Amz-Signature=deadbeef&X-Amz-Expires=300',
    );
    expect(msg).not.toContain('superpass');
    expect(msg).not.toContain('redispass');
    expect(msg).not.toContain('abc.def.ghi');
    expect(msg).not.toContain('deadbeef');
    expect(msg).toContain('postgresql://foodrescue:[REDACTED]@');
    expect(msg).toContain('redis://:[REDACTED]@');
    expect(msg).toContain('Bearer [REDACTED]');
    expect(msg).toContain('X-Amz-Signature=[REDACTED]');

    const redactedUrlPayload = redactSensitiveData({
      uploadUrl: 'https://minio:9000/b/k?X-Amz-Signature=secret1',
      downloadUrl: 'https://minio:9000/b/k?X-Amz-Signature=secret2',
      nestedUrl: 'https://minio:9000/b/k?X-Amz-Signature=secret3',
    }) as Record<string, unknown>;
    expect(redactedUrlPayload.uploadUrl).toBe(REDACTED_VALUE);
    expect(redactedUrlPayload.downloadUrl).toBe(REDACTED_VALUE);
    expect(redactedUrlPayload.nestedUrl).toContain('X-Amz-Signature=[REDACTED]');
    expect(redactedUrlPayload.nestedUrl).not.toContain('secret3');
  });

  it('inserts redacted payload into dead_letter_jobs and enqueues DLQ job', async () => {
    const inserted: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
    const dlqJobs: Array<{ name: string; data: Record<string, unknown>; jobId?: string }> = [];

    const pool: PoolLike = {
      async connect() {
        throw new Error('unused');
      },
      async query(sql: string, values?: readonly unknown[]) {
        inserted.push({ sql, values });
        return { rows: [{ id: 'dlq-row-1' }], rowCount: 1 } as never;
      },
      async end() {},
    };

    const result = await recordDeadLetterJob(pool, {
      queueName: 'notifications',
      jobId: 'repeat:job:99',
      jobName: 'send_email',
      payload: {
        listingId: 'listing-1',
        contactEmail: 'donor@example.com',
        smtpPass: 'secret123',
      },
      error: new Error('SMTP connection refused for postgresql://u:p@localhost/db'),
      attemptsMade: 5,
      dlqQueue: {
        async add(name, data, opts) {
          dlqJobs.push({ name, data, jobId: opts?.jobId });
          return {};
        },
      },
    });

    expect(result.id).toBe('dlq-row-1');
    expect(inserted).toHaveLength(1);
    const storedJson = String(inserted[0]?.values?.[3]);
    expect(storedJson).not.toContain('donor@example.com');
    expect(storedJson).not.toContain('secret123');
    expect(storedJson).toContain('[REDACTED]');
    expect(String(inserted[0]?.values?.[4])).not.toContain(':p@');
    expect(dlqJobs).toHaveLength(1);
    expect(dlqJobs[0]?.name).toBe('send_email');
    expect(dlqJobs[0]?.jobId).not.toContain(':');
  });

  it('configures Pino worker logger to redact camelCase and snake_case PII fields', () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    });

    const logger = createWorkerLogger({ level: 'info', stream });
    logger.info(
      {
        payload: {
          email: 'hidden@example.com',
          contact_phone: '+91-12345',
          exact_address: '42 Secret Rd',
          listingId: 'listing-safe',
        },
      },
      'test redaction',
    );

    const parsed = JSON.parse(chunks.join('')) as { payload: Record<string, unknown> };
    expect(parsed.payload.email).toBe('[REDACTED]');
    expect(parsed.payload.contact_phone).toBe('[REDACTED]');
    expect(parsed.payload.exact_address).toBe('[REDACTED]');
    expect(parsed.payload.listingId).toBe('listing-safe');
  });
});
