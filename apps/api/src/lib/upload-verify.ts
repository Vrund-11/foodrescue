import { createHash, createHmac } from 'node:crypto';
import type { AppEnv } from '@foodrescue/config';
import { ERROR_CODES } from '@foodrescue/contracts';
import { AppError } from '../errors.js';

export const ALLOWED_UPLOAD_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export type AllowedUploadMime = (typeof ALLOWED_UPLOAD_MIMES)[number];

export function detectMimeFromMagicBytes(buf: Buffer): AllowedUploadMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function verifyUploadBuffer(
  buf: Buffer,
  options: { declaredMime?: string; maxBytes?: number } = {},
): { mimeType: AllowedUploadMime; byteSize: number; checksumSha256: string } {
  const maxBytes = options.maxBytes ?? 5_242_880;
  if (buf.length === 0) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, 'Uploaded file is empty.');
  }
  if (buf.length > maxBytes) {
    throw new AppError(
      413,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Uploaded file exceeds maximum size of ${maxBytes} bytes.`,
    );
  }

  const detectedMime = detectMimeFromMagicBytes(buf);
  if (!detectedMime) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      'Unsupported file magic bytes. Allowed: JPEG, PNG, WebP, PDF.',
    );
  }

  if (options.declaredMime && options.declaredMime !== detectedMime) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      `Declared MIME type (${options.declaredMime}) does not match file signature (${detectedMime}).`,
    );
  }

  return {
    mimeType: detectedMime,
    byteSize: buf.length,
    checksumSha256: sha256Hex(buf),
  };
}

// --- Minimal AWS SigV4 helpers for MinIO/S3 (zero external SDK deps) ---

function sha256HexStr(str: string): string {
  return createHash('sha256').update(str).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function deriveSigningKey(secretKey: string, dateStamp: string, region: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  return hmacSha256(kService, 'aws4_request');
}

function encodeS3Path(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function formatAmzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function buildS3Target(env: AppEnv, objectKey: string): {
  baseUrl: URL;
  canonicalUri: string;
  hostHeader: string;
} {
  const endpointUrl = new URL(env.S3_ENDPOINT);
  const encodedKey = encodeS3Path(objectKey);
  if (env.S3_FORCE_PATH_STYLE) {
    const canonicalUri = `/${encodeURIComponent(env.S3_BUCKET)}/${encodedKey}`;
    return {
      baseUrl: endpointUrl,
      canonicalUri,
      hostHeader: endpointUrl.host,
    };
  }
  const virtualUrl = new URL(endpointUrl.toString());
  virtualUrl.hostname = `${env.S3_BUCKET}.${endpointUrl.hostname}`;
  return {
    baseUrl: virtualUrl,
    canonicalUri: `/${encodedKey}`,
    hostHeader: virtualUrl.host,
  };
}

export function presignS3Url(params: {
  env: AppEnv;
  method: 'GET' | 'PUT';
  objectKey: string;
  expiresInSeconds?: number;
  now?: Date;
  contentType?: string;
  contentLength?: number;
  responseContentDisposition?: string;
  responseContentType?: string;
}): string {
  const {
    env,
    method,
    objectKey,
    expiresInSeconds = 300,
    now = new Date(),
    contentType,
    contentLength,
    responseContentDisposition,
    responseContentType,
  } = params;
  const { amzDate, dateStamp } = formatAmzDates(now);
  const { baseUrl, canonicalUri, hostHeader } = buildS3Target(env, objectKey);
  const credentialScope = `${dateStamp}/${env.S3_REGION}/s3/aws4_request`;

  const signedHeadersMap: Record<string, string> = { host: hostHeader };
  if (method === 'PUT') {
    if (contentType) {
      signedHeadersMap['content-type'] = contentType;
    }
    if (contentLength !== undefined) {
      signedHeadersMap['content-length'] = String(contentLength);
    }
  }
  const signedHeaderKeys = Object.keys(signedHeadersMap).sort();
  const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${signedHeadersMap[k]}\n`).join('');
  const signedHeadersStr = signedHeaderKeys.join(';');

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${env.S3_ACCESS_KEY}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresInSeconds),
    'X-Amz-SignedHeaders': signedHeadersStr,
  });
  if (method === 'GET') {
    if (responseContentDisposition) {
      queryParams.set('response-content-disposition', responseContentDisposition);
    }
    if (responseContentType) {
      queryParams.set('response-content-type', responseContentType);
    }
  }
  queryParams.sort();
  const canonicalQuery = queryParams.toString().replace(/\+/g, '%20');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256HexStr(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(env.S3_SECRET_KEY, dateStamp, env.S3_REGION);
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  return `${baseUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function buildSignedHeaders(params: {
  env: AppEnv;
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  objectKey: string;
  payloadHash: string;
  contentType?: string;
}): { url: string; headers: Record<string, string> } {
  const { env, method, objectKey, payloadHash, contentType } = params;
  const { amzDate, dateStamp } = formatAmzDates(new Date());
  const { baseUrl, canonicalUri, hostHeader } = buildS3Target(env, objectKey);
  const credentialScope = `${dateStamp}/${env.S3_REGION}/s3/aws4_request`;

  const hdrs: Record<string, string> = {
    host: hostHeader,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    hdrs['content-type'] = contentType;
  }

  const sortedKeys = Object.keys(hdrs).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${hdrs[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256HexStr(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(env.S3_SECRET_KEY, dateStamp, env.S3_REGION);
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  return {
    url: `${baseUrl.origin}${canonicalUri}`,
    headers: {
      ...hdrs,
      Authorization: `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export async function s3PutObject(params: {
  env: AppEnv;
  objectKey: string;
  body: Buffer;
  contentType: string;
}): Promise<void> {
  const payloadHash = sha256Hex(params.body);
  const { url, headers } = buildSignedHeaders({
    env: params.env,
    method: 'PUT',
    objectKey: params.objectKey,
    payloadHash,
    contentType: params.contentType,
  });

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'PUT',
      headers,
      body: new Uint8Array(params.body),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      'Object storage service is unavailable.',
    );
  }

  if (!res.ok) {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      `Object storage upload failed with status ${res.status}.`,
    );
  }
}

export async function s3HeadObject(params: {
  env: AppEnv;
  objectKey: string;
}): Promise<{ exists: boolean; contentLength: number | null; contentType: string | null }> {
  const payloadHash = sha256HexStr('');
  const { url, headers } = buildSignedHeaders({
    env: params.env,
    method: 'HEAD',
    objectKey: params.objectKey,
    payloadHash,
  });

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      'Object storage service is unavailable.',
    );
  }

  if (res.status === 404) {
    return { exists: false, contentLength: null, contentType: null };
  }
  if (!res.ok) {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      `Object storage HEAD check failed with status ${res.status}.`,
    );
  }

  const lenRaw = res.headers.get('content-length');
  const contentType = res.headers.get('content-type');
  return {
    exists: true,
    contentLength: lenRaw ? Number(lenRaw) : null,
    contentType,
  };
}

export async function s3GetObject(params: {
  env: AppEnv;
  objectKey: string;
  maxBytes?: number;
}): Promise<Buffer> {
  const maxBytes = params.maxBytes ?? params.env.UPLOAD_MAX_BYTES;
  const payloadHash = sha256HexStr('');
  const { url, headers } = buildSignedHeaders({
    env: params.env,
    method: 'GET',
    objectKey: params.objectKey,
    payloadHash,
  });

  const abortController = new AbortController();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(5000)]),
    });
  } catch {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      'Object storage service is unavailable.',
    );
  }

  if (res.status === 404) {
    throw new AppError(
      422,
      ERROR_CODES.VALIDATION_ERROR,
      'Proof object has not been uploaded to storage yet.',
    );
  }
  if (!res.ok) {
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      `Object storage GET failed with status ${res.status}.`,
    );
  }

  const lenRaw = res.headers.get('content-length');
  if (lenRaw && Number(lenRaw) > maxBytes) {
    abortController.abort();
    throw new AppError(
      413,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Uploaded file exceeds maximum size of ${maxBytes} bytes.`,
    );
  }

  if (!res.body) {
    return Buffer.alloc(0);
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          abortController.abort();
          await reader.cancel().catch(() => undefined);
          throw new AppError(
            413,
            ERROR_CODES.PAYLOAD_TOO_LARGE,
            `Uploaded file exceeds maximum size of ${maxBytes} bytes.`,
          );
        }
        chunks.push(Buffer.from(value));
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      'Object storage stream read failed.',
    );
  }

  return Buffer.concat(chunks);
}

export async function s3DeleteObject(params: {
  env: AppEnv;
  objectKey: string;
}): Promise<void> {
  const payloadHash = sha256HexStr('');
  const { url, headers } = buildSignedHeaders({
    env: params.env,
    method: 'DELETE',
    objectKey: params.objectKey,
    payloadHash,
  });

  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok && res.status !== 404) {
      throw new AppError(
        503,
        ERROR_CODES.STORAGE_UNAVAILABLE,
        `Object storage DELETE failed with status ${res.status}.`,
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      503,
      ERROR_CODES.STORAGE_UNAVAILABLE,
      'Object storage service is unavailable.',
    );
  }
}
