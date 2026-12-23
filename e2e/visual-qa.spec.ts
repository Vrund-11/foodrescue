import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const SAVE_SCREENSHOTS = process.env.SAVE_SCREENSHOTS === '1';

function collectErrors(page: Page, options?: { allowUnauth401?: boolean }) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (text.includes('tile.openstreetmap.org')) return;
      if (options?.allowUnauth401 && text.includes('status of 401')) return;
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  return { consoleErrors, pageErrors };
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
}

async function mockFoodRescueApi(
  page: Page,
  role: 'donor' | 'ngo_coordinator' | 'volunteer' | 'org_admin' | 'platform_admin' = 'ngo_coordinator',
) {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const userId = '22222222-2222-4222-8222-222222222202';
  const orgId = '11111111-1111-4111-8111-111111111102';
  const donorOrgId = '11111111-1111-4111-8111-111111111101';
  const listingId = '44444444-4444-4444-8444-444444444401';
  const taskId = '66666666-6666-4666-8666-666666666601';
  const zoneId = '33333333-3333-4333-8333-333333333302';
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');

    if (path === '/events/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ping\n\n' });
    }
    if (path === '/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: {
            id: userId,
            email: `${role}@hopekitchen.example`,
            fullName: 'Visual QA Operator',
            phone: '+91-90000-20002',
            status: 'active',
          },
          activeOrganisationId: orgId,
          activeRole: role,
          memberships: [
            {
              id: '22222222-2222-4222-8222-000000000002',
              organisationId: orgId,
              organisationName: 'HopeKitchen NGO',
              organisationType: role === 'donor' ? 'donor' : role === 'platform_admin' ? 'platform' : 'ngo',
              organisationStatus: 'active',
              role,
              status: 'active',
            },
          ],
        }),
      });
    }
    if (path === '/notifications') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [], nextCursor: null, hasMore: false }),
      });
    }
    if (path === '/listings') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: listingId,
              organisationId: donorOrgId,
              donorDisplayName: 'Harvest Bistro (Indiranagar)',
              title: 'Fresh cooked vegetable pulao & lentil trays',
              category: 'cooked_meals',
              quantity: 18.5,
              unit: 'kg',
              estimatedMeals: 45,
              storageCondition: 'hot_held',
              preparedAt: iso(-3600_000),
              expiresAt: iso(4 * 3600_000),
              pickupStartAt: iso(-900_000),
              pickupEndAt: iso(3 * 3600_000),
              allergens: ['dairy'],
              allergensNoneConfirmed: false,
              latitude: 12.9784,
              longitude: 77.6408,
              coarseAreaLabel: 'Indiranagar 100ft Rd Corridor',
              status: 'published',
              version: 1,
              publishedAt: iso(-1800_000),
              safetyDisclaimer: 'Coordination platform only.',
            },
          ],
          nextCursor: null,
          hasMore: false,
        }),
      });
    }
    if (path === `/listings/${listingId}`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: listingId,
          organisationId: donorOrgId,
          donorDisplayName: 'Harvest Bistro (Indiranagar)',
          title: 'Fresh cooked vegetable pulao & lentil trays',
          category: 'cooked_meals',
          quantity: 18.5,
          unit: 'kg',
          estimatedMeals: 45,
          storageCondition: 'hot_held',
          preparedAt: iso(-3600_000),
          expiresAt: iso(4 * 3600_000),
          pickupStartAt: iso(-900_000),
          pickupEndAt: iso(3 * 3600_000),
          allergens: ['dairy'],
          allergensNoneConfirmed: false,
          latitude: 12.9784,
          longitude: 77.6408,
          coarseAreaLabel: 'Indiranagar 100ft Rd Corridor',
          status: 'published',
          version: 1,
          publishedAt: iso(-1800_000),
          safetyDisclaimer: 'Coordination platform only.',
        }),
      });
    }
    if (path === '/volunteers/pickup-tasks') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: taskId,
              listingId,
              reservationId: '55555555-5555-4555-8555-555555555501',
              recipientOrganisationId: orgId,
              volunteerId: userId,
              status: 'assigned',
              version: 1,
              pickupWindowStart: iso(-900_000),
              pickupWindowEnd: iso(3 * 3600_000),
              acceptDeadlineAt: iso(1800_000),
              assignedAt: iso(-600_000),
              failureReason: null,
              listing: {
                title: 'Fresh cooked vegetable pulao & lentil trays',
                exactAddress: '100 Feet Road, Gate 2 Dock',
                latitude: 12.9784,
                longitude: 77.6408,
              },
              donorContact: { organisationName: 'Harvest Bistro', phone: '+91-90000-10001', email: null },
            },
          ],
          nextCursor: null,
          hasMore: false,
        }),
      });
    }
    if (path === `/pickup-tasks/${taskId}`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          task: {
            id: taskId,
            listingId,
            reservationId: '55555555-5555-4555-8555-555555555501',
            recipientOrganisationId: orgId,
            volunteerId: userId,
            status: 'collected',
            version: 4,
            pickupWindowStart: iso(-900_000),
            pickupWindowEnd: iso(3 * 3600_000),
            acceptDeadlineAt: iso(1800_000),
            assignedAt: iso(-600_000),
            failureReason: null,
            listing: { title: 'Fresh cooked vegetable pulao & lentil trays', exactAddress: '100 Feet Rd Dock', latitude: 12.9784, longitude: 77.6408 },
            donorContact: { organisationName: 'Harvest Bistro', phone: '+91-90000-10001', email: null },
            latitude: 12.9784,
            longitude: 77.6408,
          },
        }),
      });
    }
    if (path === `/pickup-tasks/${taskId}/proofs`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    }
    if (path === '/volunteers/me/availability') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    }
    if (path === `/organisations/${orgId}`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: orgId,
          name: 'HopeKitchen NGO',
          publicDisplayName: 'HopeKitchen NGO',
          type: 'ngo',
          status: 'active',
          strictCapacity: true,
          serviceRadiusKm: 12,
          maxConcurrentTasks: 10,
        }),
      });
    }
    if (path === `/organisations/${orgId}/zones`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: zoneId,
              organisationId: orgId,
              name: 'Koramangala-Indiranagar Corridor',
              centerLatitude: 12.95,
              centerLongitude: 77.63,
              radiusKm: 12,
              isActive: true,
              createdAt: iso(-86_400_000),
            },
          ],
        }),
      });
    }
    if (path === `/organisations/${orgId}/capacity`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: '33333333-3333-4333-8333-100000000001',
              organisationId: orgId,
              zoneId,
              unit: 'kg',
              maxQuantity: 150,
              reservedQuantity: 15,
              storageCondition: 'hot_held',
              updatedAt: iso(-3600_000),
            },
          ],
        }),
      });
    }
    if (path === '/dashboard/donations') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          countsByStatus: { published: 4, reserved: 2, delivered: 5, closed: 11 },
          expiringSoonCount: 1,
          recentFailureCount: 0,
        }),
      });
    }
    if (path === '/dashboard/impact') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          range: { from: iso(-30 * 86_400_000), to: iso(0) },
          deliveredListings: 16,
          expiredListings: 1,
          failedPickups: 0,
          avgDeliveryMinutes: 42,
          quantityRescuedByUnit: [
            { unit: 'kg', total: 285.5, listingCount: 10 },
            { unit: 'trays', total: 48, listingCount: 6 },
          ],
          estimatedMeals: {
            donorProvidedTotal: 640,
            listingsWithEstimate: 12,
            listingsWithoutEstimate: 4,
            note: 'Reported independently from physical units.',
          },
          safetyDisclaimer: 'FoodRescue is a coordination platform only.',
        }),
      });
    }
    if (path === '/admin/organisations' || path === '/admin/users' || path === '/admin/exceptions' || path === '/admin/audit') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    }
    if (path === '/admin/categories') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ slug: 'cooked_meals', label: 'Cooked Meals', minPickupBufferMinutes: 30, isActive: true }] }),
      });
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

test.describe('FoodRescue Visual & Responsive QA', () => {
  test('renders public landing, login, and register routes cleanly on desktop and mobile', async ({ page }) => {
    await page.route('**/api/v1/auth/me', (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"code":"UNAUTHORIZED"}}' }),
    );
    const { consoleErrors, pageErrors } = collectErrors(page, { allowUnauth401: true });
    if (SAVE_SCREENSHOTS) mkdirSync('screenshots/desktop', { recursive: true });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    if (SAVE_SCREENSHOTS) await page.screenshot({ path: join('screenshots/desktop', 'landing.png') });

    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('renders authenticated workspace pages cleanly without errors or overflow', async ({ page }) => {
    const { consoleErrors, pageErrors } = collectErrors(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await mockFoodRescueApi(page, 'ngo_coordinator');
    for (const route of ['/listings', '/listings/44444444-4444-4444-8444-444444444401', '/impact', '/notifications']) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await assertNoHorizontalOverflow(page);
    }

    await mockFoodRescueApi(page, 'donor');
    await page.goto('/listings/new');
    await expect(page.getByRole('heading', { name: 'Post Surplus Food Listing' })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await mockFoodRescueApi(page, 'org_admin');
    for (const route of ['/zones', '/capacity']) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await assertNoHorizontalOverflow(page);
    }

    await mockFoodRescueApi(page, 'platform_admin');
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 375, height: 812 });
    await mockFoodRescueApi(page, 'volunteer');
    for (const route of ['/pickups', '/pickups/66666666-6666-4666-8666-666666666601', '/availability']) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await assertNoHorizontalOverflow(page);
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
