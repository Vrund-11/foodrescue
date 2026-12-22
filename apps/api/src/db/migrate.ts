import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export async function runMigrations(databaseUrl?: string): Promise<void> {
  loadDotEnvFile();
  const env = loadEnv(databaseUrl ? { DATABASE_URL: databaseUrl } : undefined);
  const { db, pool } = createDb(env.DATABASE_URL);
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS citext');
    const migrationsFolder = resolve(__dirname, '../../drizzle');
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]!) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  runMigrations()
    .then(() => {
      console.log('Migrations applied successfully.');
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
