import { sql } from 'drizzle-orm';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { createDb } from './client.js';

loadDotEnvFile();
const env = loadEnv();
const { pool, db } = createDb(env.DATABASE_URL);

async function runPlan(label: string, query: ReturnType<typeof sql>) {
  console.log(`\n=== EXPLAIN ANALYZE: ${label} ===`);
  const res = await db.execute(query);
  for (const row of res.rows as Array<{ 'QUERY PLAN'?: string }>) {
    console.log(row['QUERY PLAN'] ?? JSON.stringify(row));
  }
}

try {
  const orgRes = await db.execute(
    sql`SELECT id FROM organisations WHERE name = 'harvest-bistro' LIMIT 1`,
  );
  const orgId = (orgRes.rows[0] as { id: string } | undefined)?.id;
  if (!orgId) {
    console.log('No seeded org found; run db:seed first.');
    process.exit(0);
  }

  await runPlan(
    '1. Published listings browse cursor query',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, title, status, expires_at
      FROM food_listings
      WHERE deleted_at IS NULL AND status = 'published'
      ORDER BY expires_at ASC, id ASC
      LIMIT 21`,
  );

  await runPlan(
    '2. Org-scoped listing status + expiry index scan',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, status, expires_at
      FROM food_listings
      WHERE organisation_id = ${orgId}
        AND deleted_at IS NULL
        AND status IN ('published', 'reserved', 'pickup_assigned')
      ORDER BY expires_at ASC
      LIMIT 25`,
  );

  await runPlan(
    '3. Pickup window escalation scan',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, status, pickup_start_at, pickup_end_at
      FROM food_listings
      WHERE deleted_at IS NULL
        AND status IN ('published', 'reserved')
        AND pickup_end_at < now()
      LIMIT 100`,
  );

  await runPlan(
    '4. Impact quantity by unit aggregation',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT unit, count(*)::int, sum(quantity)::numeric(12,3)
      FROM food_listings
      WHERE deleted_at IS NULL
        AND status IN ('delivered', 'closed')
      GROUP BY unit`,
  );
} finally {
  await pool.end();
}
