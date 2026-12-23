import type { AppEnv } from '@foodrescue/config';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { DbClient } from './db/client.js';
import { registerAdminRoutes } from './modules/admin/routes.js';
import { registerAvailabilityRoutes } from './modules/availability/routes.js';
import { registerCapacityRoutes } from './modules/capacities/routes.js';
import { registerDashboardRoutes } from './modules/dashboard/routes.js';
import { registerSseRoutes } from './modules/events-sse/routes.js';
import { registerListingRoutes } from './modules/listings/routes.js';
import { registerPickupTaskRoutes } from './modules/pickup-tasks/routes.js';
import { registerReservationRoutes } from './modules/reservations/routes.js';
import { registerZoneRoutes } from './modules/zones/routes.js';

export async function registerDomainModules(
  app: FastifyInstance,
  deps: { db: DbClient; env: AppEnv; redis?: Redis | null },
): Promise<void> {
  await registerAdminRoutes(app, deps);
  await registerZoneRoutes(app, deps);
  await registerCapacityRoutes(app, deps);
  await registerAvailabilityRoutes(app, deps);
  await registerListingRoutes(app, deps);
  await registerReservationRoutes(app, deps);
  await registerPickupTaskRoutes(app, deps);
  await registerDashboardRoutes(app, deps);
  await registerSseRoutes(app, deps);
}
