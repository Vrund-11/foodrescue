import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '@node-rs/argon2';
import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { DECLARATION_TEXT_VERSION } from '@foodrescue/contracts';
import { eq } from 'drizzle-orm';
import { createDb, type DbClient } from './client.js';
import {
  availability,
  foodListings,
  foodSafetyDeclarations,
  memberships,
  organisations,
  pickupTasks,
  recipientCapacities,
  reservations,
  users,
  zones,
} from './schema/index.js';

const IDS = {
  orgs: {
    harvestBistro: '11111111-1111-4111-8111-111111111101',
    hopeKitchen: '11111111-1111-4111-8111-111111111102',
    southPantry: '11111111-1111-4111-8111-111111111103',
    platform: '11111111-1111-4111-8111-111111111104',
  },
  users: {
    donor: '22222222-2222-4222-8222-222222222201',
    coordinator: '22222222-2222-4222-8222-222222222202',
    volunteer: '22222222-2222-4222-8222-222222222203',
    kitchen: '22222222-2222-4222-8222-222222222204',
    orgAdmin: '22222222-2222-4222-8222-222222222205',
    platformAdmin: '22222222-2222-4222-8222-222222222206',
  },
  zones: {
    harvestCentral: '33333333-3333-4333-8333-333333333301',
    hopeKoramangala: '33333333-3333-4333-8333-333333333302',
    southJayanagar: '33333333-3333-4333-8333-333333333303',
  },
  listings: [
    '44444444-4444-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444402',
    '44444444-4444-4444-8444-444444444403',
    '44444444-4444-4444-8444-444444444404',
    '44444444-4444-4444-8444-444444444405',
    '44444444-4444-4444-8444-444444444406',
    '44444444-4444-4444-8444-444444444407',
    '44444444-4444-4444-8444-444444444408',
    '44444444-4444-4444-8444-444444444409',
    '44444444-4444-4444-8444-444444444410',
  ],
  reservationReserved: '55555555-5555-4555-8555-555555555501',
  reservationAssigned: '55555555-5555-4555-8555-555555555502',
  reservationCollected: '55555555-5555-4555-8555-555555555503',
  reservationDelivered: '55555555-5555-4555-8555-555555555504',
  reservationClosed: '55555555-5555-4555-8555-555555555505',
  pickupAssigned: '66666666-6666-4666-8666-666666666601',
  pickupCollected: '66666666-6666-4666-8666-666666666602',
  pickupDelivered: '66666666-6666-4666-8666-666666666603',
  pickupClosed: '66666666-6666-4666-8666-666666666604',
} as const;

export const DEV_SEED_PASSWORD = 'RescueDev123!';

export async function seedDatabase(db: DbClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Seed script is forbidden when NODE_ENV=production');
  }

  const passwordHash = await hash(DEV_SEED_PASSWORD, {
    algorithm: 2,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });

  // 1. Organisations
  await db
    .insert(organisations)
    .values([
      {
        id: IDS.orgs.harvestBistro,
        name: 'harvest-bistro',
        publicDisplayName: 'Harvest Bistro (Indiranagar)',
        type: 'donor',
        status: 'active',
        serviceRadiusKm: '12.00',
        acceptedCategories: ['cooked_meals', 'bakery', 'produce'],
        preferredCategories: ['cooked_meals'],
        supportedStorage: ['hot_held', 'chilled', 'ambient', 'dry_packaged'],
        timezone: 'Asia/Kolkata',
        contactPhone: '+91-90000-10001',
        contactEmail: 'kitchen@harvestbistro.example',
        baseLatitude: 12.9784,
        baseLongitude: 77.6408,
        addressLine: '100 Feet Road, Indiranagar, Bengaluru',
      },
      {
        id: IDS.orgs.hopeKitchen,
        name: 'hopekitchen-ngo',
        publicDisplayName: 'HopeKitchen NGO',
        type: 'ngo',
        status: 'active',
        serviceRadiusKm: '15.00',
        acceptedCategories: ['cooked_meals', 'bakery', 'produce', 'dry_goods'],
        preferredCategories: ['cooked_meals', 'bakery'],
        supportedStorage: ['hot_held', 'chilled', 'ambient', 'dry_packaged'],
        timezone: 'Asia/Kolkata',
        contactPhone: '+91-90000-20001',
        contactEmail: 'dispatch@hopekitchen.example',
        baseLatitude: 12.9352,
        baseLongitude: 77.6245,
        addressLine: '4th Block, Koramangala, Bengaluru',
      },
      {
        id: IDS.orgs.southPantry,
        name: 'south-pantry',
        publicDisplayName: 'South Pantry Community Kitchen',
        type: 'community_kitchen',
        status: 'active',
        serviceRadiusKm: '10.00',
        acceptedCategories: ['cooked_meals', 'produce', 'dry_goods'],
        preferredCategories: ['cooked_meals'],
        supportedStorage: ['hot_held', 'ambient', 'dry_packaged'],
        timezone: 'Asia/Kolkata',
        contactPhone: '+91-90000-30001',
        contactEmail: 'ops@southpantry.example',
        baseLatitude: 12.925,
        baseLongitude: 77.5938,
        addressLine: '9th Main, Jayanagar, Bengaluru',
      },
      {
        id: IDS.orgs.platform,
        name: 'foodrescue-platform',
        publicDisplayName: 'FoodRescue Platform',
        type: 'platform',
        status: 'active',
        serviceRadiusKm: '50.00',
        acceptedCategories: [],
        preferredCategories: [],
        supportedStorage: ['ambient'],
        timezone: 'Asia/Kolkata',
      },
    ])
    .onConflictDoNothing();

  // 2. Users (6 roles)
  await db
    .insert(users)
    .values([
      {
        id: IDS.users.donor,
        email: 'donor@harvestbistro.example',
        passwordHash,
        fullName: 'Asha Rao',
        phone: '+91-90000-10002',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
      {
        id: IDS.users.coordinator,
        email: 'coordinator@hopekitchen.example',
        passwordHash,
        fullName: 'Rohan Mehta',
        phone: '+91-90000-20002',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
      {
        id: IDS.users.volunteer,
        email: 'volunteer@hopekitchen.example',
        passwordHash,
        fullName: 'Vikram Nair',
        phone: '+91-90000-20003',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
      {
        id: IDS.users.kitchen,
        email: 'kitchen@southpantry.example',
        passwordHash,
        fullName: 'Meera Iyer',
        phone: '+91-90000-30002',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
      {
        id: IDS.users.orgAdmin,
        email: 'orgadmin@hopekitchen.example',
        passwordHash,
        fullName: 'Kiran Desai',
        phone: '+91-90000-20004',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
      {
        id: IDS.users.platformAdmin,
        email: 'platform@foodrescue.example',
        passwordHash,
        fullName: 'Platform Operations Admin',
        phone: '+91-90000-99999',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
    ])
    .onConflictDoNothing();

  // 3. Memberships
  await db
    .insert(memberships)
    .values([
      {
        id: '22222222-2222-4222-8222-000000000001',
        organisationId: IDS.orgs.harvestBistro,
        userId: IDS.users.donor,
        role: 'donor',
        status: 'active',
      },
      {
        id: '22222222-2222-4222-8222-000000000002',
        organisationId: IDS.orgs.hopeKitchen,
        userId: IDS.users.coordinator,
        role: 'ngo_coordinator',
        status: 'active',
      },
      {
        id: '22222222-2222-4222-8222-000000000003',
        organisationId: IDS.orgs.hopeKitchen,
        userId: IDS.users.volunteer,
        role: 'volunteer',
        status: 'active',
      },
      {
        id: '22222222-2222-4222-8222-000000000004',
        organisationId: IDS.orgs.southPantry,
        userId: IDS.users.kitchen,
        role: 'community_kitchen',
        status: 'active',
      },
      {
        id: '22222222-2222-4222-8222-000000000005',
        organisationId: IDS.orgs.hopeKitchen,
        userId: IDS.users.orgAdmin,
        role: 'org_admin',
        status: 'active',
      },
      {
        id: '22222222-2222-4222-8222-000000000006',
        organisationId: IDS.orgs.platform,
        userId: IDS.users.platformAdmin,
        role: 'platform_admin',
        status: 'active',
      },
    ])
    .onConflictDoNothing();

  // 4. Zones
  await db
    .insert(zones)
    .values([
      {
        id: IDS.zones.harvestCentral,
        organisationId: IDS.orgs.harvestBistro,
        name: 'Indiranagar Central',
        centerLatitude: 12.9784,
        centerLongitude: 77.6408,
        radiusKm: '8.00',
        isActive: true,
      },
      {
        id: IDS.zones.hopeKoramangala,
        organisationId: IDS.orgs.hopeKitchen,
        name: 'Koramangala-Indiranagar Corridor',
        centerLatitude: 12.95,
        centerLongitude: 77.63,
        radiusKm: '12.00',
        isActive: true,
      },
      {
        id: IDS.zones.southJayanagar,
        organisationId: IDS.orgs.southPantry,
        name: 'Jayanagar South',
        centerLatitude: 12.925,
        centerLongitude: 77.5938,
        radiusKm: '10.00',
        isActive: true,
      },
    ])
    .onConflictDoNothing();

  // 5. Recipient Capacities
  await db
    .insert(recipientCapacities)
    .values([
      {
        id: '33333333-3333-4333-8333-100000000001',
        organisationId: IDS.orgs.hopeKitchen,
        zoneId: IDS.zones.hopeKoramangala,
        unit: 'kg',
        maxQuantity: '150.000',
        reservedQuantity: '15.000',
        storageCondition: 'hot_held',
        updatedBy: IDS.users.orgAdmin,
      },
      {
        id: '33333333-3333-4333-8333-100000000002',
        organisationId: IDS.orgs.hopeKitchen,
        zoneId: IDS.zones.hopeKoramangala,
        unit: 'trays',
        maxQuantity: '40.000',
        reservedQuantity: '4.000',
        storageCondition: 'chilled',
        updatedBy: IDS.users.orgAdmin,
      },
      {
        id: '33333333-3333-4333-8333-100000000003',
        organisationId: IDS.orgs.southPantry,
        zoneId: IDS.zones.southJayanagar,
        unit: 'kg',
        maxQuantity: '80.000',
        reservedQuantity: '0.000',
        storageCondition: 'hot_held',
        updatedBy: IDS.users.kitchen,
      },
    ])
    .onConflictDoNothing();

  // 6. Volunteer Availability (weekdays 0..6)
  const availRows = [1, 2, 3, 4, 5, 6].map((weekday) => ({
    id: `77777777-7777-4777-8777-77777777770${weekday}`,
    organisationId: IDS.orgs.hopeKitchen,
    volunteerId: IDS.users.volunteer,
    weekday,
    startTime: '09:00:00',
    endTime: '21:00:00',
    zoneId: IDS.zones.hopeKoramangala,
    isActive: true,
  }));
  await db.insert(availability).values(availRows).onConflictDoNothing();

  // 7. 10 realistic surplus listings across statuses (relative to fixed or current UTC time)
  const now = new Date();
  const hoursFromNow = (h: number) => new Date(now.getTime() + h * 3_600_000);

  const listingSpecs = [
    {
      id: IDS.listings[0],
      title: 'Vegetable pulao & dal makhani trays',
      category: 'cooked_meals',
      quantity: '18.500',
      unit: 'kg' as const,
      estimatedMeals: 45,
      storageCondition: 'hot_held' as const,
      preparedAt: hoursFromNow(-1),
      expiresAt: hoursFromNow(5),
      pickupStartAt: hoursFromNow(0.25),
      pickupEndAt: hoursFromNow(4),
      allergens: ['dairy'] as const,
      allergensNoneConfirmed: false,
      status: 'published' as const,
      publishedAt: hoursFromNow(-0.5),
    },
    {
      id: IDS.listings[1],
      title: 'Artisan sourdough & multigrain loaves',
      category: 'bakery',
      quantity: '24.000',
      unit: 'pieces' as const,
      estimatedMeals: null,
      storageCondition: 'ambient' as const,
      preparedAt: hoursFromNow(-3),
      expiresAt: hoursFromNow(10),
      pickupStartAt: hoursFromNow(0.5),
      pickupEndAt: hoursFromNow(8),
      allergens: ['gluten'] as const,
      allergensNoneConfirmed: false,
      status: 'published' as const,
      publishedAt: hoursFromNow(-1),
    },
    {
      id: IDS.listings[2],
      title: 'Fresh paneer & spinach curry batch',
      category: 'cooked_meals',
      quantity: '12.000',
      unit: 'kg' as const,
      estimatedMeals: 30,
      storageCondition: 'chilled' as const,
      preparedAt: hoursFromNow(-2),
      expiresAt: hoursFromNow(6),
      pickupStartAt: hoursFromNow(0.5),
      pickupEndAt: hoursFromNow(5),
      allergens: ['dairy'] as const,
      allergensNoneConfirmed: false,
      status: 'published' as const,
      publishedAt: hoursFromNow(-0.25),
    },
    {
      id: IDS.listings[3],
      title: 'Steamed idli & sambar lunch packs',
      category: 'cooked_meals',
      quantity: '30.000',
      unit: 'packets' as const,
      estimatedMeals: 30,
      storageCondition: 'hot_held' as const,
      preparedAt: hoursFromNow(-1),
      expiresAt: hoursFromNow(4),
      pickupStartAt: hoursFromNow(0.25),
      pickupEndAt: hoursFromNow(3),
      allergens: ['mustard'] as const,
      allergensNoneConfirmed: false,
      status: 'draft' as const,
      publishedAt: null,
    },
    {
      id: IDS.listings[4],
      title: 'Mixed fruit & vegetable salad bowls',
      category: 'produce',
      quantity: '15.000',
      unit: 'kg' as const,
      estimatedMeals: null,
      storageCondition: 'chilled' as const,
      preparedAt: hoursFromNow(-1.5),
      expiresAt: hoursFromNow(4.5),
      pickupStartAt: hoursFromNow(0.25),
      pickupEndAt: hoursFromNow(3.5),
      allergens: [] as const,
      allergensNoneConfirmed: true,
      status: 'reserved' as const,
      publishedAt: hoursFromNow(-1),
    },
    {
      id: IDS.listings[5],
      title: 'Jeera rice & rajma catering trays',
      category: 'cooked_meals',
      quantity: '4.000',
      unit: 'trays' as const,
      estimatedMeals: 40,
      storageCondition: 'hot_held' as const,
      preparedAt: hoursFromNow(-1.5),
      expiresAt: hoursFromNow(5),
      pickupStartAt: hoursFromNow(0.25),
      pickupEndAt: hoursFromNow(4),
      allergens: [] as const,
      allergensNoneConfirmed: true,
      status: 'pickup_assigned' as const,
      publishedAt: hoursFromNow(-1),
    },
    {
      id: IDS.listings[6],
      title: 'Whole wheat chapati & kurma boxes',
      category: 'cooked_meals',
      quantity: '20.000',
      unit: 'boxes' as const,
      estimatedMeals: 20,
      storageCondition: 'hot_held' as const,
      preparedAt: hoursFromNow(-2),
      expiresAt: hoursFromNow(3),
      pickupStartAt: hoursFromNow(-1),
      pickupEndAt: hoursFromNow(2),
      allergens: ['gluten'] as const,
      allergensNoneConfirmed: false,
      status: 'collected' as const,
      publishedAt: hoursFromNow(-1.5),
    },
    {
      id: IDS.listings[7],
      title: 'Lentil soup & bread rolls',
      category: 'cooked_meals',
      quantity: '14.000',
      unit: 'litres' as const,
      estimatedMeals: 35,
      storageCondition: 'hot_held' as const,
      preparedAt: hoursFromNow(-4),
      expiresAt: hoursFromNow(2),
      pickupStartAt: hoursFromNow(-3),
      pickupEndAt: hoursFromNow(1),
      allergens: ['gluten'] as const,
      allergensNoneConfirmed: false,
      status: 'delivered' as const,
      publishedAt: hoursFromNow(-3.5),
    },
    {
      id: IDS.listings[8],
      title: 'Dry pantry rice & lentil sacks',
      category: 'dry_goods',
      quantity: '25.000',
      unit: 'kg' as const,
      estimatedMeals: null,
      storageCondition: 'dry_packaged' as const,
      preparedAt: hoursFromNow(-24),
      expiresAt: hoursFromNow(240),
      pickupStartAt: hoursFromNow(-20),
      pickupEndAt: hoursFromNow(-10),
      allergens: [] as const,
      allergensNoneConfirmed: true,
      status: 'closed' as const,
      publishedAt: hoursFromNow(-22),
      closedAt: hoursFromNow(-8),
    },
    {
      id: IDS.listings[9],
      title: 'Evening sandwich platter surplus',
      category: 'bakery',
      quantity: '6.000',
      unit: 'trays' as const,
      estimatedMeals: 24,
      storageCondition: 'chilled' as const,
      preparedAt: hoursFromNow(-8),
      expiresAt: hoursFromNow(-2),
      pickupStartAt: hoursFromNow(-7),
      pickupEndAt: hoursFromNow(-3),
      allergens: ['gluten', 'dairy'] as const,
      allergensNoneConfirmed: false,
      status: 'expired' as const,
      publishedAt: hoursFromNow(-7.5),
    },
  ];

  for (const item of listingSpecs) {
    const existing = await db
      .select({ id: foodListings.id })
      .from(foodListings)
      .where(eq(foodListings.id, item.id))
      .limit(1);

    if (existing.length === 0) {
      await db.insert(foodListings).values({
        id: item.id,
        organisationId: IDS.orgs.harvestBistro,
        donorId: IDS.users.donor,
        zoneId: IDS.zones.harvestCentral,
        title: item.title,
        category: item.category,
        quantity: item.quantity,
        unit: item.unit,
        estimatedMeals: item.estimatedMeals,
        storageCondition: item.storageCondition,
        preparedAt: item.preparedAt,
        expiresAt: item.expiresAt,
        pickupStartAt: item.pickupStartAt,
        pickupEndAt: item.pickupEndAt,
        allergensJson: [...item.allergens],
        allergensNoneConfirmed: item.allergensNoneConfirmed,
        latitude: 12.9784,
        longitude: 77.6408,
        coarseAreaLabel: 'Indiranagar Central',
        exactAddress: '100 Feet Road, Indiranagar, Bengaluru',
        pickupInstructions: 'Ask for kitchen supervisor at rear dock.',
        notes: 'Seeded demo listing',
        status: item.status,
        publishedAt: item.publishedAt,
        closedAt: 'closedAt' in item ? (item.closedAt ?? null) : null,
      });

      await db
        .insert(foodSafetyDeclarations)
        .values({
          listingId: item.id,
          preparedAt: item.preparedAt,
          expiresAt: item.expiresAt,
          storageCondition: item.storageCondition,
          allergensJson: [...item.allergens],
          allergensNoneConfirmed: item.allergensNoneConfirmed,
          declarationTextVersion: DECLARATION_TEXT_VERSION,
          declarationAccepted: item.status !== 'draft',
          acceptedAt: item.status !== 'draft' ? (item.publishedAt ?? now) : null,
          acceptedBy: item.status !== 'draft' ? IDS.users.donor : null,
        })
        .onConflictDoNothing();
    }
  }

  // Reservations & Pickup Tasks for reserved / pickup_assigned / collected / delivered / closed listings
  await db
    .insert(reservations)
    .values([
      {
        id: IDS.reservationReserved,
        listingId: IDS.listings[4],
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        reservedBy: IDS.users.coordinator,
        status: 'active',
        expiresAt: hoursFromNow(2),
      },
      {
        id: IDS.reservationAssigned,
        listingId: IDS.listings[5],
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        reservedBy: IDS.users.coordinator,
        status: 'active',
        expiresAt: hoursFromNow(2),
      },
      {
        id: IDS.reservationCollected,
        listingId: IDS.listings[6],
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        reservedBy: IDS.users.coordinator,
        status: 'active',
        expiresAt: hoursFromNow(2),
      },
      {
        id: IDS.reservationDelivered,
        listingId: IDS.listings[7],
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        reservedBy: IDS.users.coordinator,
        status: 'fulfilled',
        expiresAt: hoursFromNow(1),
      },
      {
        id: IDS.reservationClosed,
        listingId: IDS.listings[8],
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        reservedBy: IDS.users.coordinator,
        status: 'fulfilled',
        expiresAt: hoursFromNow(-10),
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(pickupTasks)
    .values([
      {
        id: IDS.pickupAssigned,
        listingId: IDS.listings[5],
        reservationId: IDS.reservationAssigned,
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        volunteerId: IDS.users.volunteer,
        assignedBy: IDS.users.coordinator,
        status: 'assigned',
        pickupWindowStart: hoursFromNow(0.25),
        pickupWindowEnd: hoursFromNow(4),
        acceptDeadlineAt: hoursFromNow(0.5),
      },
      {
        id: IDS.pickupCollected,
        listingId: IDS.listings[6],
        reservationId: IDS.reservationCollected,
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        volunteerId: IDS.users.volunteer,
        assignedBy: IDS.users.coordinator,
        status: 'collected',
        pickupWindowStart: hoursFromNow(-1),
        pickupWindowEnd: hoursFromNow(2),
        acceptDeadlineAt: hoursFromNow(-0.5),
        acceptedAt: hoursFromNow(-0.75),
        arrivedAt: hoursFromNow(-0.5),
        collectedAt: hoursFromNow(-0.25),
      },
      {
        id: IDS.pickupDelivered,
        listingId: IDS.listings[7],
        reservationId: IDS.reservationDelivered,
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        volunteerId: IDS.users.volunteer,
        assignedBy: IDS.users.coordinator,
        status: 'delivered',
        pickupWindowStart: hoursFromNow(-3),
        pickupWindowEnd: hoursFromNow(1),
        acceptDeadlineAt: hoursFromNow(-2.5),
        acceptedAt: hoursFromNow(-2.75),
        arrivedAt: hoursFromNow(-2),
        collectedAt: hoursFromNow(-1.5),
        deliveredAt: hoursFromNow(-1),
      },
      {
        id: IDS.pickupClosed,
        listingId: IDS.listings[8],
        reservationId: IDS.reservationClosed,
        recipientOrganisationId: IDS.orgs.hopeKitchen,
        volunteerId: IDS.users.volunteer,
        assignedBy: IDS.users.coordinator,
        status: 'delivered',
        pickupWindowStart: hoursFromNow(-20),
        pickupWindowEnd: hoursFromNow(-10),
        acceptDeadlineAt: hoursFromNow(-19),
        acceptedAt: hoursFromNow(-19.5),
        arrivedAt: hoursFromNow(-15),
        collectedAt: hoursFromNow(-14),
        deliveredAt: hoursFromNow(-12),
      },
    ])
    .onConflictDoNothing();
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]!) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  loadDotEnvFile();
  const env = loadEnv();
  const { db, pool } = createDb(env.DATABASE_URL);
  seedDatabase(db)
    .then(() => {
      console.log('Seed completed successfully.');
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
