import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  PII_REDACT_PATHS,
  createLogger,
  loadDotEnvFile,
  loadEnv,
  parseCorsOrigins,
} from './index.js';

describe('@foodrescue/config', () => {
  it('loads development defaults and applies overrides over process.env', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      PORT: '4100',
      MIN_PUBLISH_BUFFER_MIN: '20',
      COOKIE_SECURE: 'false',
    });

    expect(env.NODE_ENV).toBe('test');
    expect(env.PORT).toBe(4100);
    expect(env.MIN_PUBLISH_BUFFER_MIN).toBe(20);
    expect(env.COOKIE_SECURE).toBe(false);
    expect(env.UPLOAD_MAX_BYTES).toBe(5_242_880);
  });

  it('parses comma-separated CORS origins cleanly', () => {
    expect(parseCorsOrigins('http://localhost:5173, https://app.foodrescue.org ')).toEqual([
      'http://localhost:5173',
      'https://app.foodrescue.org',
    ]);
  });

  it('fails fast in production when required vars are missing or dev defaults are used', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: '',
      }),
    ).toThrow(/Missing required production environment variables/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/foodrescue',
        REDIS_URL: 'redis://redis.example.com:6379',
        JWT_ACCESS_SECRET: 'dev-only-access-secret-change-in-production-32chars',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-at-least-32-chars-long-1234',
        CORS_ORIGINS: 'https://app.foodrescue.org',
        COOKIE_SECURE: 'true',
        S3_ENDPOINT: 'https://s3.example.com',
        S3_BUCKET: 'foodrescue-prod',
        S3_ACCESS_KEY: 'prod-key',
        S3_SECRET_KEY: 'prod-secret',
        SMTP_HOST: 'smtp.example.com',
        SMTP_FROM: 'noreply@foodrescue.org',
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/foodrescue',
        REDIS_URL: 'redis://redis.example.com:6379',
        JWT_ACCESS_SECRET: 'prod-access-secret-at-least-32-chars-long-1234',
        JWT_REFRESH_SECRET: 'prod-refresh-secret-at-least-32-chars-long-1234',
        CORS_ORIGINS: 'https://app.foodrescue.org',
        COOKIE_SECURE: 'false',
        S3_ENDPOINT: 'https://s3.example.com',
        S3_BUCKET: 'foodrescue-prod',
        S3_ACCESS_KEY: 'prod-key',
        S3_SECRET_KEY: 'prod-secret',
        SMTP_HOST: 'smtp.example.com',
        SMTP_FROM: 'noreply@foodrescue.org',
      }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('loads valid production env without throwing', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/foodrescue',
      REDIS_URL: 'redis://redis.example.com:6379',
      JWT_ACCESS_SECRET: 'prod-access-secret-at-least-32-chars-long-1234',
      JWT_REFRESH_SECRET: 'prod-refresh-secret-at-least-32-chars-long-5678',
      CORS_ORIGINS: 'https://app.foodrescue.org',
      COOKIE_SECURE: 'true',
      S3_ENDPOINT: 'https://s3.example.com',
      S3_BUCKET: 'foodrescue-prod',
      S3_ACCESS_KEY: 'prod-key',
      S3_SECRET_KEY: 'prod-secret',
      SMTP_HOST: 'smtp.example.com',
      SMTP_FROM: 'noreply@foodrescue.org',
    });
    expect(env.NODE_ENV).toBe('production');
    expect(env.COOKIE_SECURE).toBe(true);
  });

  it('loadDotEnvFile parses file and preserves existing process.env keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fr-env-'));
    const envPath = join(dir, '.env');
    writeFileSync(envPath, 'FR_TEST_ONLY=from-file\nFR_QUOTED="hello world"\n# comment\n', 'utf8');
    process.env.FR_TEST_EXISTING = 'already-set';
    writeFileSync(
      envPath,
      'FR_TEST_ONLY=from-file\nFR_QUOTED="hello world"\nFR_TEST_EXISTING=override-attempt\n',
      'utf8',
    );

    try {
      const parsed = loadDotEnvFile(envPath);
      expect(parsed.FR_TEST_ONLY).toBe('from-file');
      expect(parsed.FR_QUOTED).toBe('hello world');
      expect(process.env.FR_TEST_ONLY).toBe('from-file');
      expect(process.env.FR_TEST_EXISTING).toBe('already-set');
    } finally {
      delete process.env.FR_TEST_ONLY;
      delete process.env.FR_QUOTED;
      delete process.env.FR_TEST_EXISTING;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts sensitive PII and auth secrets in Pino logger output', () => {
    let output = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        output += chunk.toString();
        cb();
      },
    });
    const logger = createLogger({ level: 'info', stream });
    logger.info(
      {
        payload: {
          password: 'secret-password',
          email: 'donor@example.com',
          phone: '+91-90000-00001',
          exactAddress: '14 MG Road',
          fullName: 'Asha Donor',
          listingId: '123',
        },
      },
      'test redaction',
    );

    expect(PII_REDACT_PATHS.length).toBeGreaterThan(10);
    expect(output).not.toContain('secret-password');
    expect(output).not.toContain('donor@example.com');
    expect(output).not.toContain('+91-90000-00001');
    expect(output).not.toContain('14 MG Road');
    expect(output).not.toContain('Asha Donor');
    expect(output).toContain('[REDACTED]');
    expect(output).toContain('123');
  });
});
