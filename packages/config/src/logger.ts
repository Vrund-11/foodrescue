import pino, { type Logger, type LoggerOptions } from 'pino';

export const PII_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.secret',
  '*.phone',
  '*.contactPhone',
  '*.email',
  '*.contactEmail',
  '*.exactAddress',
  '*.addressLine',
  '*.fullName',
];

export interface CreateLoggerOptions {
  level?: string;
  name?: string;
  stream?: pino.DestinationStream;
}

export function buildLoggerOptions(options: CreateLoggerOptions = {}): LoggerOptions {
  return {
    name: options.name ?? 'foodrescue',
    level: options.level ?? 'info',
    redact: {
      paths: PII_REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      err: pino.stdSerializers.err,
    },
  };
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const loggerOptions = buildLoggerOptions(options);
  return options.stream ? pino(loggerOptions, options.stream) : pino(loggerOptions);
}
