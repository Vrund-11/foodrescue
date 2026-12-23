import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import {
  buildLoggerOptions,
  loadEnv,
  parseCorsOrigins,
  type AppEnv,
} from '@foodrescue/config';
import {
  ALLERGEN_ENUM,
  ERROR_CODES,
  FOOD_SAFETY_DISCLAIMER,
  STORAGE_CONDITION_ENUM,
  UNIT_ENUM,
} from '@foodrescue/contracts';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { createDb, type DbClient } from './db/client.js';
import { fastifyErrorHandler } from './errors.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import { registerOrganisationRoutes } from './modules/organisations/routes.js';
import { createCsrfOriginHook } from './plugins/auth.js';

export interface BuildAppOptions {
  env?: AppEnv;
  db?: DbClient;
  redis?: Redis | null;
  registerModules?: (
    app: FastifyInstance,
    deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
  ) => Promise<void> | void;
}

export async function registerCoreModules(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv },
): Promise<void> {
  await registerAuthRoutes(app, deps);
  await registerOrganisationRoutes(app, deps);
}

export async function buildApp(options: BuildAppOptions = {}): Promise<{
  app: FastifyInstance;
  db: DbClient;
  env: AppEnv;
  closeDeps: () => Promise<void>;
}> {
  const env = options.env ?? loadEnv();
  const dbConn = options.db ? null : createDb(env.DATABASE_URL);
  const db = options.db ?? dbConn!.db;
  const redis =
    options.redis !== undefined
      ? options.redis
      : new Redis(env.REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        });

  if (redis && options.redis === undefined) {
    try {
      await redis.connect();
    } catch {
      // Redis optional for degraded readiness/in-memory rate-limit fallback
    }
  }

  const app = Fastify({
    logger: buildLoggerOptions({ level: env.LOG_LEVEL, name: 'foodrescue-api' }),
    genReqId: (req) => {
      const header = req.headers['x-request-id'];
      if (typeof header === 'string' && header.trim().length > 0 && header.length <= 128) {
        return header.trim();
      }
      return crypto.randomUUID();
    },
  });

  app.decorateRequest('auth', null);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(fastifyErrorHandler);

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Request-Id', request.id);
    return payload;
  });

  const allowedOrigins = parseCorsOrigins(env.CORS_ORIGINS);
  const s3Origin = new URL(env.S3_ENDPOINT).origin;
  const tileImgOrigins = new Set<string>([
    'https://tile.openstreetmap.de',
    'https://*.tile.openstreetmap.fr',
    'https://*.tile.openstreetmap.org',
  ]);
  for (const rawTileUrl of [env.TILE_URL, env.VITE_TILE_URL]) {
    if (!rawTileUrl || !rawTileUrl.startsWith('http')) continue;
    const expanded = rawTileUrl.includes('{s}')
      ? ['a', 'b', 'c', 'd'].map((sub) => rawTileUrl.replace(/\{s\}/g, sub))
      : [rawTileUrl];
    for (const candidate of expanded) {
      try {
        tileImgOrigins.add(new URL(candidate.replace(/\{[a-zA-Z]+\}/g, '0')).origin);
      } catch {
        // Ignore unparseable custom tile template
      }
    }
  }

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', s3Origin, ...tileImgOrigins],
        connectSrc: ["'self'", s3Origin, ...allowedOrigins],
      },
    },
  });

  await app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
  });

  await app.register(cookie);

  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    ...(redis && redis.status === 'ready' ? { redis } : {}),
  });

  await app.register(multipart, {
    limits: {
      fileSize: env.UPLOAD_MAX_BYTES,
    },
  });

  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: 'FoodRescue API',
        version: '0.1.0',
        description: FOOD_SAFETY_DISCLAIMER,
      },
      servers: [{ url: '/api/v1' }],
    },
    transform: jsonSchemaTransform,
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
  });

  app.get('/openapi.json', { schema: { hide: true } }, async () => {
    return app.swagger();
  });

  const csrfHook = createCsrfOriginHook(env);

  await app.register(
    async (v1) => {
      v1.addHook('preHandler', csrfHook);

      const typedV1 = v1.withTypeProvider<ZodTypeProvider>();

      typedV1.get(
        '/health',
        {
          schema: {
            tags: ['system'],
            response: {
              200: z.object({
                status: z.literal('ok'),
                uptimeSec: z.number(),
              }),
            },
          },
        },
        async () => ({
          status: 'ok' as const,
          uptimeSec: Math.round(process.uptime()),
        }),
      );

      typedV1.get(
        '/ready',
        {
          schema: {
            tags: ['system'],
            response: {
              200: z.object({
                status: z.literal('ready'),
                checks: z.object({
                  postgres: z.enum(['up', 'down']),
                  redis: z.enum(['up', 'down', 'skipped']),
                }),
              }),
              503: z.object({
                error: z.object({
                  code: z.string(),
                  message: z.string(),
                  requestId: z.string(),
                  details: z.record(z.unknown()).optional(),
                }),
              }),
            },
          },
        },
        async (request, reply) => {
          let pgStatus: 'up' | 'down' = 'down';
          let redisStatus: 'up' | 'down' | 'skipped' = redis ? 'down' : 'skipped';

          try {
            await db.execute(sql`SELECT 1`);
            pgStatus = 'up';
          } catch {
            pgStatus = 'down';
          }

          if (redis) {
            try {
              const pong = await Promise.race([
                redis.ping(),
                new Promise<string>((_, reject) =>
                  setTimeout(() => reject(new Error('Redis timeout')), 1500),
                ),
              ]);
              redisStatus = pong === 'PONG' ? 'up' : 'down';
            } catch {
              redisStatus = 'down';
            }
          }

          if (pgStatus === 'down' || redisStatus === 'down') {
            return reply.status(503).send({
              error: {
                code: ERROR_CODES.SERVICE_UNAVAILABLE,
                message: 'One or more required backing services are unavailable.',
                requestId: request.id,
                details: { postgres: pgStatus, redis: redisStatus },
              },
            });
          }

          return reply.status(200).send({
            status: 'ready' as const,
            checks: { postgres: pgStatus, redis: redisStatus },
          });
        },
      );

      typedV1.get(
        '/meta',
        {
          schema: {
            tags: ['system'],
            response: {
              200: z.object({
                version: z.string(),
                formulaVersion: z.string(),
                allergens: z.array(z.string()),
                units: z.array(z.string()),
                storageConditions: z.array(z.string()),
                safetyDisclaimer: z.string(),
                requireDeliveryProof: z.boolean(),
                uploadMaxBytes: z.number().int(),
              }),
            },
          },
        },
        async () => ({
          version: '0.1.0',
          formulaVersion: 'v1.0.0',
          allergens: [...ALLERGEN_ENUM],
          units: [...UNIT_ENUM],
          storageConditions: [...STORAGE_CONDITION_ENUM],
          safetyDisclaimer: FOOD_SAFETY_DISCLAIMER,
          requireDeliveryProof: env.REQUIRE_DELIVERY_PROOF,
          uploadMaxBytes: env.UPLOAD_MAX_BYTES,
        }),
      );

      await registerCoreModules(v1, { db, env });

      if (options.registerModules) {
        await options.registerModules(v1, { db, env, redis });
      }
    },
    { prefix: '/api/v1' },
  );

  async function closeDeps(): Promise<void> {
    if (redis && options.redis === undefined) {
      redis.disconnect();
    }
    if (dbConn) {
      await dbConn.pool.end();
    }
  }

  return { app, db, env, closeDeps };
}
