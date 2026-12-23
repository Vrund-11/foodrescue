import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const DEV_ACCESS_DEFAULT = 'dev-only-access-secret-change-in-production-32chars';
const DEV_REFRESH_DEFAULT = 'dev-only-refresh-secret-change-in-production-32chars';

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Invalid boolean value: ${val}`,
    });
    return z.NEVER;
  });

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    DATABASE_URL: z
      .string()
      .url()
      .default('postgresql://foodrescue:foodrescue@127.0.0.1:5432/foodrescue'),
    REDIS_URL: z.string().url().default('redis://127.0.0.1:6379'),
    JWT_ACCESS_SECRET: z.string().min(32).default(DEV_ACCESS_DEFAULT),
    JWT_REFRESH_SECRET: z.string().min(32).default(DEV_REFRESH_DEFAULT),
    CORS_ORIGINS: z.string().min(1).default('http://localhost:5173,http://127.0.0.1:5173'),
    COOKIE_SECURE: booleanStringSchema.default(false),
    S3_ENDPOINT: z.string().url().default('http://127.0.0.1:9000'),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().min(1).default('foodrescue-proofs'),
    S3_ACCESS_KEY: z.string().min(1).default('minioadmin'),
    S3_SECRET_KEY: z.string().min(1).default('minioadmin'),
    S3_FORCE_PATH_STYLE: booleanStringSchema.default(true),
    SMTP_HOST: z.string().min(1).default('127.0.0.1'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_FROM: z.string().email().default('noreply@foodrescue.local'),
    TILE_URL: z
      .string()
      .min(1)
      .default('https://tile.openstreetmap.de/{z}/{x}/{y}.png'),
    VITE_TILE_URL: z
      .string()
      .min(1)
      .default('https://tile.openstreetmap.de/{z}/{x}/{y}.png'),
    MIN_PUBLISH_BUFFER_MIN: z.coerce.number().int().min(1).max(240).default(15),
    MIN_PICKUP_BUFFER_MIN: z.coerce.number().int().min(1).max(240).default(30),
    REQUIRE_DELIVERY_PROOF: booleanStringSchema.default(true),
    UPLOAD_MAX_BYTES: z.coerce.number().int().min(1024).max(20_971_520).default(5_242_880),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    VITE_API_BASE_URL: z.string().url().default('http://localhost:3000/api/v1'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') {
      return;
    }

    if (!env.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }

    if (
      env.JWT_ACCESS_SECRET === DEV_ACCESS_DEFAULT ||
      env.JWT_ACCESS_SECRET.toLowerCase().includes('dev-only')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: 'Production JWT_ACCESS_SECRET must not use dev placeholder',
      });
    }

    if (
      env.JWT_REFRESH_SECRET === DEV_REFRESH_DEFAULT ||
      env.JWT_REFRESH_SECRET.toLowerCase().includes('dev-only')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'Production JWT_REFRESH_SECRET must not use dev placeholder',
      });
    }

    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET in production',
      });
    }

    if (env.S3_ACCESS_KEY === 'minioadmin' || env.S3_SECRET_KEY === 'minioadmin') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['S3_ACCESS_KEY'],
        message: 'Production S3 credentials must not use default minioadmin credentials',
      });
    }

    const corsOrigins = parseCorsOrigins(env.CORS_ORIGINS);
    if (corsOrigins.length === 0 || corsOrigins.includes('*')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must not contain wildcard "*" in production',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

function findDotEnvPath(startDir: string): string | null {
  let current = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(current, '.env');
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * Loads key-value pairs from a `.env` file into `process.env` without overriding
 * variables already defined in the environment.
 */
export function loadDotEnvFile(filePath?: string): Record<string, string> {
  const resolved = filePath ?? findDotEnvPath(process.cwd());
  if (!resolved || !existsSync(resolved)) {
    return {};
  }

  const parsed: Record<string, string> = {};
  const content = readFileSync(resolved, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    parsed[key] = value;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return parsed;
}

/**
 * Validates environment configuration with Zod, merging `{ ...process.env, ...overrides }`.
 * Fails fast in production if required secrets or secure cookie settings are missing/weak.
 */
export function loadEnv(overrides?: Record<string, string | undefined>): AppEnv {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...overrides,
  };

  if (merged.NODE_ENV === 'production') {
    const requiredInProd = [
      'DATABASE_URL',
      'REDIS_URL',
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'CORS_ORIGINS',
      'S3_ENDPOINT',
      'S3_BUCKET',
      'S3_ACCESS_KEY',
      'S3_SECRET_KEY',
      'SMTP_HOST',
      'SMTP_FROM',
    ] as const;

    const missing = requiredInProd.filter((key) => !merged[key] || merged[key]?.trim() === '');
    if (missing.length > 0) {
      throw new Error(
        `Missing required production environment variables: ${missing.join(', ')}`,
      );
    }
  }

  const result = envSchema.safeParse(merged);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return result.data;
}

export function parseCorsOrigins(corsOrigins: string): string[] {
  return corsOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
