import { createHash, createHmac } from 'node:crypto';
import type { AppEnv } from '@foodrescue/config';
import type { Logger } from 'pino';
import type { PoolLike } from '../types.js';

export const RETENTION_HOURS = {
  pendingProofs: 24,
  idempotencyKeys: 48,
  outboxDispatchedDays: 7,
  refreshSessionsDays: 30,
  sseEvents: 24,
} as const;

export interface CleanupResult {
  deletedPendingProofs: number;
  deletedIdempotencyKeys: number;
  deletedOutboxEvents: number;
  deletedRefreshSessions: number;
  deletedSseEvents: number;
}

function sha256HexStr(str: string): string {
  return createHash('sha256').update(str).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function buildS3DeleteRequest(
  s3Env: Pick<AppEnv, 'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY' | 'S3_SECRET_KEY' | 'S3_FORCE_PATH_STYLE'>,
  objectKey: string,
): { url: string; headers: Record<string, string> } {
  const iso = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const amzDate = iso;
  const dateStamp = iso.slice(0, 8);
  const encodedKey = objectKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');

  const endpointUrl = new URL(s3Env.S3_ENDPOINT);
  let baseOrigin = endpointUrl.origin;
  let hostHeader = endpointUrl.host;
  let canonicalUri = `/${encodedKey}`;
  if (s3Env.S3_FORCE_PATH_STYLE) {
    canonicalUri = `/${encodeURIComponent(s3Env.S3_BUCKET)}/${encodedKey}`;
  } else {
    const virtualUrl = new URL(endpointUrl.toString());
    virtualUrl.hostname = `${s3Env.S3_BUCKET}.${endpointUrl.hostname}`;
    baseOrigin = virtualUrl.origin;
    hostHeader = virtualUrl.host;
  }

  const payloadHash = sha256HexStr('');
  const credentialScope = `${dateStamp}/${s3Env.S3_REGION}/s3/aws4_request`;
  const hdrs: Record<string, string> = {
    host: hostHeader,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const sortedKeys = Object.keys(hdrs).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${hdrs[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = ['DELETE', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256HexStr(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${s3Env.S3_SECRET_KEY}`, dateStamp);
  const kRegion = hmacSha256(kDate, s3Env.S3_REGION);
  const kService = hmacSha256(kRegion, 's3');
  const signingKey = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  return {
    url: `${baseOrigin}${canonicalUri}`,
    headers: {
      ...hdrs,
      Authorization: `AWS4-HMAC-SHA256 Credential=${s3Env.S3_ACCESS_KEY}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export async function runCleanupSweep(
  pool: PoolLike,
  options: {
    now?: Date;
    logger?: Logger;
    s3Env?: Pick<
      AppEnv,
      'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY' | 'S3_SECRET_KEY' | 'S3_FORCE_PATH_STYLE'
    >;
  } = {},
): Promise<CleanupResult> {
  const now = options.now ?? new Date();
  const proofsCutoff = new Date(now.getTime() - RETENTION_HOURS.pendingProofs * 3_600_000);
  const idempCutoff = new Date(now.getTime() - RETENTION_HOURS.idempotencyKeys * 3_600_000);
  const outboxCutoff = new Date(now.getTime() - RETENTION_HOURS.outboxDispatchedDays * 86_400_000);
  const refreshCutoff = new Date(now.getTime() - RETENTION_HOURS.refreshSessionsDays * 86_400_000);
  const sseCutoff = new Date(now.getTime() - RETENTION_HOURS.sseEvents * 3_600_000);

  const proofsRes = await pool.query<{ object_key: string }>(
    `DELETE FROM handoff_proofs
     WHERE confirmed_at IS NULL
       AND created_at < $1
     RETURNING object_key`,
    [proofsCutoff],
  );

  const s3Env = options.s3Env;
  if (s3Env?.S3_ENDPOINT && s3Env?.S3_BUCKET && s3Env?.S3_ACCESS_KEY && s3Env?.S3_SECRET_KEY) {
    for (const row of proofsRes.rows) {
      if (!row.object_key) continue;
      try {
        const req = buildS3DeleteRequest(s3Env, row.object_key);
        await fetch(req.url, {
          method: 'DELETE',
          headers: req.headers,
          signal: AbortSignal.timeout(3000),
        });
      } catch (err) {
        options.logger?.warn({ err, objectKey: row.object_key }, 'Failed to delete orphaned S3 proof object');
      }
    }
  }

  const idempRes = await pool.query(
    `DELETE FROM idempotency_keys
     WHERE expires_at < $1`,
    [idempCutoff],
  );

  const outboxRes = await pool.query(
    `DELETE FROM outbox_events
     WHERE status = 'dispatched'
       AND created_at < $1`,
    [outboxCutoff],
  );

  const refreshRes = await pool.query(
    `DELETE FROM refresh_sessions
     WHERE expires_at < $1
        OR (revoked_at IS NOT NULL AND revoked_at < $1)`,
    [refreshCutoff],
  );

  const sseRes = await pool.query(
    `DELETE FROM sse_events
     WHERE created_at < $1`,
    [sseCutoff],
  );

  const result: CleanupResult = {
    deletedPendingProofs: proofsRes.rowCount ?? 0,
    deletedIdempotencyKeys: idempRes.rowCount ?? 0,
    deletedOutboxEvents: outboxRes.rowCount ?? 0,
    deletedRefreshSessions: refreshRes.rowCount ?? 0,
    deletedSseEvents: sseRes.rowCount ?? 0,
  };

  options.logger?.info(result, 'Cleanup sweep complete');
  return result;
}
