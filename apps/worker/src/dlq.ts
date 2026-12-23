import type { QueueProducer, SqlExecutor } from './types.js';

export const REDACTED_VALUE = '[REDACTED]' as const;

const SENSITIVE_EXACT_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'secret',
  'secretkey',
  'secret_key',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'tokenhash',
  'token_hash',
  'authorization',
  'authheader',
  'cookie',
  'setcookie',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'phone',
  'contactphone',
  'contact_phone',
  'email',
  'contactemail',
  'contact_email',
  'exactaddress',
  'exact_address',
  'addressline',
  'address_line',
  'fullname',
  'full_name',
  'iphash',
  'ip_hash',
  'smtppass',
  'smtp_pass',
  's3secretkey',
  's3_secret_key',
  'jwtsecret',
  'jwt_secret',
  'databaseurl',
  'database_url',
  'uploadurl',
  'upload_url',
  'downloadurl',
  'download_url',
  'xamzsignature',
  'x_amz_signature',
  'signedurl',
  'signed_url',
  'presignedurl',
  'presigned_url',
]);

const SENSITIVE_SUFFIXES = ['password', 'secret', 'token', 'apikey', 'api_key', 'privatekey', 'private_key'];

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (SENSITIVE_EXACT_KEYS.has(normalized)) {
    return true;
  }
  const plain = normalized.replace(/_/g, '');
  if (SENSITIVE_EXACT_KEYS.has(plain)) {
    return true;
  }
  return SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

export function sanitizeErrorText(input: string | undefined, maxLen = 1000): string {
  if (!input) return '';
  const scrubbed = input
    .replace(/(postgresql|postgres|rediss?|amqps?|smtps?):\/\/([^:\s]*):([^@\s]+)@/gi, '$1://$2:[REDACTED]@')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s]+/gi, '$1[REDACTED]');
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen - 3)}...` : scrubbed;
}

/**
 * Recursively redacts sensitive keys (credentials, tokens, PII) from payloads before
 * storing in `dead_letter_jobs` or emitting to logs.
 */
export function redactSensitiveData(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return value
      .replace(/(postgresql|postgres|rediss?|amqps?|smtps?):\/\/([^:\s]*):([^@\s]+)@/gi, '$1://$2:[REDACTED]@')
      .replace(/([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s]+/gi, '$1[REDACTED]');
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(k)) {
      out[k] = REDACTED_VALUE;
    } else {
      out[k] = redactSensitiveData(v, seen);
    }
  }
  return out;
}

export async function ensureDeadLetterTable(db: SqlExecutor): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS dead_letter_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      queue_name text NOT NULL,
      job_id text,
      job_name text NOT NULL,
      payload_json jsonb NOT NULL,
      error_message text NOT NULL,
      error_stack text,
      attempts_made integer NOT NULL DEFAULT 0,
      failed_at timestamptz NOT NULL DEFAULT now(),
      replayed_at timestamptz
    )
  `);
}

export interface RecordDeadLetterInput {
  queueName: string;
  jobId?: string | null;
  jobName: string;
  payload: unknown;
  error: unknown;
  attemptsMade: number;
  dlqQueue?: QueueProducer;
}

export async function recordDeadLetterJob(
  db: SqlExecutor,
  input: RecordDeadLetterInput,
): Promise<{ id: string | null; redactedPayload: unknown }> {
  const redactedPayload = redactSensitiveData(input.payload ?? {});
  const errObj = input.error instanceof Error ? input.error : new Error(String(input.error));
  const errorMessage = sanitizeErrorText(errObj.message, 1000) || 'Unknown worker failure';
  const errorStack = errObj.stack ? sanitizeErrorText(errObj.stack, 2000) : null;

  const result = await db.query<{ id: string }>(
    `INSERT INTO dead_letter_jobs (
       queue_name, job_id, job_name, payload_json, error_message, error_stack, attempts_made
     ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
     RETURNING id`,
    [
      input.queueName,
      input.jobId ?? null,
      input.jobName,
      JSON.stringify(redactedPayload ?? {}),
      errorMessage,
      errorStack,
      input.attemptsMade,
    ],
  );

  if (input.dlqQueue) {
    const safeDlqJobId = input.jobId
      ? `dlq-${input.queueName}-${input.jobId.replace(/:/g, '_')}`
      : undefined;
    await input.dlqQueue.add(
      input.jobName,
      {
        originalQueue: input.queueName,
        originalJobId: input.jobId ?? null,
        payload: redactedPayload,
        errorMessage,
        attemptsMade: input.attemptsMade,
        failedAt: new Date().toISOString(),
      },
      safeDlqJobId ? { jobId: safeDlqJobId } : undefined,
    );
  }

  return {
    id: result.rows[0]?.id ?? null,
    redactedPayload,
  };
}
