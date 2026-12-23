import { createHash } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { DECLARATION_TEXT_VERSION } from '@foodrescue/contracts';
import { createDb } from './client.js';
import {
  foodListings,
  foodSafetyDeclarations,
  memberships,
  organisations,
  users,
  zones,
} from './schema/index.js';

function makeRng(seed = 20261223) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

function detId(key: string): string {
  const h = createHash('sha256').update(`foodrescue-perf:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

loadDotEnvFile();
const env = loadEnv();
const TOTAL_LISTINGS = Number(process.env.PERF_SEED_LISTINGS ?? 50_000);
const { pool, db } = createDb(env.DATABASE_URL);
const rng = makeRng();

try {
  if (env.NODE_ENV === 'production') {
    throw new Error('Perf seeder is forbidden in production.');
  }

  const passwordHash = await hash('RescueDev123!', {
    algorithm: 2,
    memoryCost: 16384,
    timeCost: 2,
    parallelism: 1,
  });

  const donorOrgId = '11111111-1111-4111-8111-111111111101';
  const donorUserId = '22222222-2222-4222-8222-222222222201';
  const zoneId = '33333333-3333-4333-8333-333333333301';

  await db
    .insert(organisations)
    .values({
      id: donorOrgId,
      name: 'harvest-bistro',
      publicDisplayName: 'Harvest Bistro (Indiranagar)',
      type: 'donor',
      status: 'active',
      serviceRadiusKm: '12.00',
      acceptedCategories: ['cooked_meals', 'bakery', 'produce'],
      preferredCategories: ['cooked_meals'],
      supportedStorage: ['hot_held', 'chilled', 'ambient', 'dry_packaged'],
      timezone: 'Asia/Kolkata',
      baseLatitude: 12.9784,
      baseLongitude: 77.6408,
    })
    .onConflictDoNothing();

  await db
    .insert(users)
    .values({
      id: donorUserId,
      email: 'donor@harvestbistro.example',
      passwordHash,
      fullName: 'Asha Rao',
      status: 'active',
      emailVerifiedAt: new Date(),
    })
    .onConflictDoNothing();

  await db
    .insert(memberships)
    .values({
      id: '22222222-2222-4222-8222-000000000001',
      organisationId: donorOrgId,
      userId: donorUserId,
      role: 'donor',
      status: 'active',
    })
    .onConflictDoNothing();

  await db
    .insert(zones)
    .values({
      id: zoneId,
      organisationId: donorOrgId,
      name: 'Indiranagar Central',
      centerLatitude: 12.9784,
      centerLongitude: 77.6408,
      radiusKm: '8.00',
      isActive: true,
    })
    .onConflictDoNothing();

  const categories = ['cooked_meals', 'bakery', 'produce', 'dairy', 'dry_goods'] as const;
  const units = ['kg', 'trays', 'boxes', 'packets'] as const;
  const storages = ['hot_held', 'chilled', 'ambient', 'dry_packaged'] as const;
  const statuses = ['published', 'reserved', 'delivered', 'closed', 'expired', 'draft'] as const;
  const allergensPool = ['dairy', 'gluten', 'nuts', 'soy', 'sesame'] as const;

  const baseNow = Date.now();
  const batchSize = 500;
  let inserted = 0;

  while (inserted < TOTAL_LISTINGS) {
    const count = Math.min(batchSize, TOTAL_LISTINGS - inserted);
    const listingRows = [];
    const declRows = [];

    for (let i = 0; i < count; i += 1) {
      const idx = inserted + i;
      const id = detId(`listing:${idx}`);
      const status = statuses[Math.floor(rng() * statuses.length)] ?? 'published';
      const offsetHours = Math.floor(rng() * 144) - 48;
      const preparedAt = new Date(baseNow - (Math.floor(rng() * 12) + 1) * 3600_000);
      const expiresAt = new Date(baseNow + (status === 'published' ? Math.abs(offsetHours) + 2 : offsetHours) * 3600_000);
      const pickupStartAt = new Date(preparedAt.getTime() + 1800_000);
      const pickupEndAt = new Date(expiresAt.getTime() - 1800_000);
      const storageCondition = storages[Math.floor(rng() * storages.length)] ?? 'chilled';
      const unit = units[Math.floor(rng() * units.length)] ?? 'kg';
      const allergens = rng() < 0.35 ? [] : [allergensPool[Math.floor(rng() * allergensPool.length)] ?? 'dairy'];

      listingRows.push({
        id,
        organisationId: donorOrgId,
        donorId: donorUserId,
        zoneId,
        title: `Synthetic Surplus Batch #${idx + 1}`,
        category: categories[Math.floor(rng() * categories.length)] ?? 'cooked_meals',
        quantity: (1 + Math.floor(rng() * 50)).toFixed(3),
        unit,
        estimatedMeals: rng() < 0.7 ? 10 + Math.floor(rng() * 100) : null,
        storageCondition,
        preparedAt,
        expiresAt,
        pickupStartAt: pickupStartAt < pickupEndAt ? pickupStartAt : new Date(pickupEndAt.getTime() - 1800_000),
        pickupEndAt,
        allergensJson: [...allergens],
        allergensNoneConfirmed: allergens.length === 0,
        latitude: 12.9784 + (rng() - 0.5) * 0.1,
        longitude: 77.6408 + (rng() - 0.5) * 0.1,
        coarseAreaLabel: 'Indiranagar Corridor',
        exactAddress: `Dock ${(idx % 20) + 1}, Indiranagar`,
        status,
        publishedAt: status === 'draft' ? null : preparedAt,
        closedAt: status === 'closed' ? expiresAt : null,
      });

      declRows.push({
        id: detId(`decl:${idx}`),
        listingId: id,
        preparedAt,
        expiresAt,
        storageCondition,
        allergensJson: [...allergens],
        allergensNoneConfirmed: allergens.length === 0,
        declarationTextVersion: DECLARATION_TEXT_VERSION,
        declarationAccepted: true,
        acceptedAt: preparedAt,
        acceptedBy: donorUserId,
      });
    }

    await db.insert(foodListings).values(listingRows).onConflictDoNothing();
    await db.insert(foodSafetyDeclarations).values(declRows).onConflictDoNothing();
    inserted += count;
  }

  await db.execute('ANALYZE food_listings');
  console.log(`Seeded up to ${TOTAL_LISTINGS} synthetic listings cleanly.`);
} finally {
  await pool.end();
}
