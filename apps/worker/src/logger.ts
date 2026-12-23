import { buildLoggerOptions, PII_REDACT_PATHS, type CreateLoggerOptions } from '@foodrescue/config';
import pino, { type Logger } from 'pino';

export const WORKER_PII_REDACT_PATHS: readonly string[] = [
  ...PII_REDACT_PATHS,
  '*.password_hash',
  '*.refresh_token',
  '*.access_token',
  '*.token_hash',
  '*.api_key',
  '*.private_key',
  '*.contact_phone',
  '*.contact_email',
  '*.exact_address',
  '*.address_line',
  '*.full_name',
  '*.smtp_pass',
  '*.s3_secret_key',
];

export function createWorkerLogger(options: CreateLoggerOptions = {}): Logger {
  const base = buildLoggerOptions({
    level: options.level ?? 'info',
    name: options.name ?? 'foodrescue-worker',
    stream: options.stream,
  });

  const merged = {
    ...base,
    redact: {
      paths: [...WORKER_PII_REDACT_PATHS],
      censor: '[REDACTED]',
    },
  };

  return options.stream ? pino(merged, options.stream) : pino(merged);
}
